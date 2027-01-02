//! 历史邮件迁移服务（#36）：支持 EML / MBOX 预览、本机归档导入与按文件夹导出 MBOX。
//!
//! 设计边界：
//! * 默认导入至本机「本地归档」文件夹（`remote_name = "local:archive"`），绝不自动上传至任何邮箱服务器；
//! * 重复检测综合 `Message-ID` 与正文内容指纹（SHA-256），相同主题但正文不同的邮件绝不误合并；
//! * 单个损坏文件/坏记录单独报告，不阻断同一批次中其他合法邮件的处理；
//! * 导出绝不混入邮箱授权码或应用配置，且显式统计本地未完整下载正文的邮件数（不谎称完整备份）。

use std::collections::HashSet;
use std::path::PathBuf;

use ring::digest;
use serde::Serialize;
use smail_core::model::{Address, Folder, Message, MessageBody, MessageFlags};
use smail_store::dao::{folder as folder_dao, message as message_dao};
use sqlx::SqlitePool;

use crate::service::current_time_ms;

pub const LOCAL_ARCHIVE_REMOTE_NAME: &str = "local:archive";
pub const LOCAL_ARCHIVE_DISPLAY_NAME: &str = "本地归档";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewDto {
    pub file_count: usize,
    pub message_count: usize,
    pub corrupted_files: Vec<String>,
    pub sample_subjects: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMailResultDto {
    pub imported: usize,
    pub skipped_duplicates: usize,
    pub failed_count: usize,
    pub errors: Vec<String>,
    pub target_folder_id: String,
    pub target_folder_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMailResultDto {
    pub exported: usize,
    pub incomplete_count: usize,
    pub output_path: String,
}

/// 将单个 `.eml` 或 `.mbox` 文件字节流切分为一封或多封原始 RFC 5322 邮件字节。
///
/// * 若以 `From ` 开头，按标准 MBOX 边界切分并还原 `>From ` 转义行；
/// * 否则视作单封 `.eml` 原文直接返回（空文件返回空列表）。
pub fn split_raw_messages(raw: &[u8]) -> Vec<Vec<u8>> {
    if raw.iter().all(|b| b.is_ascii_whitespace()) {
        return Vec::new();
    }

    let starts_mbox = raw.starts_with(b"From ")
        || raw
            .windows(6)
            .take(4)
            .any(|w| w == b"\nFrom " || w == b"\r\nFrom");
    if !starts_mbox {
        return vec![raw.to_vec()];
    }

    let mut messages: Vec<Vec<u8>> = Vec::new();
    let mut current: Option<Vec<u8>> = None;

    for line in raw.split_inclusive(|&b| b == b'\n') {
        if is_mbox_separator_line(line) {
            if let Some(buf) = current.take()
                && !buf.iter().all(|b| b.is_ascii_whitespace())
            {
                messages.push(buf);
            }
            current = Some(Vec::new());
            continue;
        }
        let target = current.get_or_insert_with(Vec::new);
        if line.starts_with(b">From ") {
            target.extend_from_slice(&line[1..]);
        } else {
            target.extend_from_slice(line);
        }
    }

    if let Some(buf) = current
        && !buf.iter().all(|b| b.is_ascii_whitespace())
    {
        messages.push(buf);
    }

    messages
}

fn is_mbox_separator_line(line: &[u8]) -> bool {
    if !line.starts_with(b"From ") {
        return false;
    }
    // 至少包含 `From <addr> <rest>`，避免把普通正文行误切。
    let trimmed = line
        .strip_suffix(b"\r\n")
        .or_else(|| line.strip_suffix(b"\n"))
        .unwrap_or(line);
    trimmed[5..].contains(&b' ')
}

/// 单个 EML / MBOX 导入文件上限（100 MiB，防超大畸形文件引发 OOM）。
const MAX_IMPORT_FILE_BYTES: u64 = 100 * 1024 * 1024;

fn read_bounded_import_file(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("无法访问文件（{e}）"))?;
    if !meta.is_file() {
        return Err("目标不是普通文件".to_string());
    }
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "文件体积超过单文件上限（{} MB）",
            MAX_IMPORT_FILE_BYTES / (1024 * 1024)
        ));
    }
    std::fs::read(path).map_err(|e| format!("读取失败（{e}）"))
}

/// 预览一组 EML / MBOX 文件的邮件数量、样例主题与损坏文件列表。
pub fn preview_import_files(paths: &[String]) -> ImportPreviewDto {
    let mut file_count = 0usize;
    let mut message_count = 0usize;
    let mut corrupted_files = Vec::new();
    let mut sample_subjects = Vec::new();

    for path in paths {
        let p = PathBuf::from(path.trim());
        file_count += 1;
        let bytes = match read_bounded_import_file(&p) {
            Ok(b) => b,
            Err(reason) => {
                corrupted_files.push(format!("{path}：{reason}"));
                continue;
            }
        };
        let chunks = split_raw_messages(&bytes);
        if chunks.is_empty() {
            corrupted_files.push(format!("{path}：文件为空或不含有效邮件"));
            continue;
        }
        let mut valid_in_file = 0usize;
        for chunk in chunks {
            if !looks_like_rfc5322(&chunk) {
                continue;
            }
            if let Ok(parsed) = smail_message::parse_message(&chunk) {
                valid_in_file += 1;
                message_count += 1;
                if sample_subjects.len() < 5 {
                    sample_subjects.push(
                        parsed
                            .headers
                            .subject
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| "（无主题）".to_string()),
                    );
                }
            }
        }
        if valid_in_file == 0 {
            corrupted_files.push(format!("{path}：未解析出合法邮件头"));
        }
    }

    ImportPreviewDto {
        file_count,
        message_count,
        corrupted_files,
        sample_subjects,
    }
}

fn looks_like_rfc5322(raw: &[u8]) -> bool {
    let head = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .or_else(|| raw.windows(2).position(|w| w == b"\n\n"))
        .map(|pos| &raw[..pos])
        .unwrap_or(raw);
    let head_str = String::from_utf8_lossy(head);
    head_str.lines().any(|line| {
        if let Some((k, _)) = line.split_once(':') {
            let k = k.trim();
            !k.is_empty()
                && k.len() <= 64
                && k.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        } else {
            false
        }
    })
}

fn content_fingerprint(
    message_id: Option<&str>,
    subject: Option<&str>,
    from: &[Address],
    date: Option<i64>,
    text_plain: Option<&str>,
    html_raw: Option<&str>,
) -> String {
    let mut ctx = digest::Context::new(&digest::SHA256);
    if let Some(mid) = message_id {
        ctx.update(b"mid:");
        ctx.update(mid.trim().as_bytes());
        ctx.update(b"\0");
    }
    ctx.update(b"subj:");
    ctx.update(subject.unwrap_or("").trim().as_bytes());
    ctx.update(b"\0from:");
    for a in from {
        ctx.update(a.email.to_ascii_lowercase().as_bytes());
        ctx.update(b",");
    }
    ctx.update(b"\0date:");
    ctx.update(date.unwrap_or(0).to_string().as_bytes());
    ctx.update(b"\0plain:");
    ctx.update(text_plain.unwrap_or("").as_bytes());
    ctx.update(b"\0html:");
    ctx.update(html_raw.unwrap_or("").as_bytes());
    let d = ctx.finish();
    d.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// 将 EML / MBOX 文件导入指定账号下的「本地归档」文件夹（不自动上传至任何服务器）。
pub async fn import_mail_files(
    pool: &SqlitePool,
    account_id: &str,
    folder_display_name: Option<&str>,
    paths: &[String],
) -> Result<ImportMailResultDto, String> {
    let display_name = folder_display_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(LOCAL_ARCHIVE_DISPLAY_NAME)
        .to_string();
    let folder_id = format!("local-archive-{account_id}");

    let existing_folder = folder_dao::get_folder(pool, &folder_id)
        .await
        .map_err(|e| format!("查询本地归档文件夹失败：{e}"))?;
    if existing_folder.is_none() {
        let folder = Folder {
            id: folder_id.clone(),
            account_id: account_id.to_string(),
            remote_name: LOCAL_ARCHIVE_REMOTE_NAME.to_string(),
            remote_id: None,
            local_name: Some(display_name.clone()),
            delimiter: Some("/".to_string()),
            subscribed: true,
            selectable: true,
            last_sync_at: None,
            last_uid: None,
            highest_modseq: None,
            uidvalidity: Some(1),
            role: Some("archive".to_string()),
        };
        folder_dao::upsert_folder(pool, &folder)
            .await
            .map_err(|e| format!("创建本地归档文件夹失败：{e}"))?;
    }

    // 读取目标文件夹已有邮件指纹，避免重复导入，同时确保同主题不同正文不会被误合并。
    let existing_msgs = message_dao::list_messages(pool, account_id, &folder_id)
        .await
        .map_err(|e| format!("读取本地归档已有邮件失败：{e}"))?;
    let mut seen_fingerprints: HashSet<String> = HashSet::with_capacity(existing_msgs.len());
    let mut next_uid: i64 = 1;
    for msg in &existing_msgs {
        if msg.uid >= next_uid {
            next_uid = msg.uid + 1;
        }
        let body = message_dao::get_message_body(pool, &msg.id)
            .await
            .ok()
            .flatten();
        let fp = content_fingerprint(
            msg.message_id.as_deref(),
            msg.subject.as_deref(),
            &msg.from,
            msg.date_sent,
            body.as_ref().and_then(|b| b.text_plain.as_deref()),
            body.as_ref().and_then(|b| b.html_raw.as_deref()),
        );
        seen_fingerprints.insert(fp);
    }

    let mut imported = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut failed_count = 0usize;
    let mut errors = Vec::new();
    let now_ms = current_time_ms();

    for path in paths {
        let p = PathBuf::from(path.trim());
        let bytes = match read_bounded_import_file(&p) {
            Ok(b) => b,
            Err(reason) => {
                failed_count += 1;
                errors.push(format!("{path}：{reason}"));
                continue;
            }
        };
        let chunks = split_raw_messages(&bytes);
        if chunks.is_empty() {
            failed_count += 1;
            errors.push(format!("{path}：文件为空或不含有效邮件"));
            continue;
        }
        for (idx, chunk) in chunks.into_iter().enumerate() {
            if !looks_like_rfc5322(&chunk) {
                failed_count += 1;
                errors.push(format!(
                    "{path} 第 {} 封：缺少有效 RFC 5322 邮件头",
                    idx + 1
                ));
                continue;
            }
            let parsed = match smail_message::parse_message(&chunk) {
                Ok(m) => m,
                Err(e) => {
                    failed_count += 1;
                    errors.push(format!("{path} 第 {} 封：解析失败（{e}）", idx + 1));
                    continue;
                }
            };

            let fp = content_fingerprint(
                parsed.headers.message_id.as_deref(),
                parsed.headers.subject.as_deref(),
                &parsed.headers.from,
                parsed.headers.date,
                parsed.text_plain.as_deref(),
                parsed.html_raw.as_deref(),
            );
            if !seen_fingerprints.insert(fp.clone()) {
                skipped_duplicates += 1;
                continue;
            }

            let uid = next_uid;
            next_uid += 1;
            let msg_id = format!("imp-{}-{}", account_id, &fp[..16]);
            let snippet = build_snippet(parsed.text_plain.as_deref(), parsed.html_raw.as_deref());
            let message = Message {
                id: msg_id.clone(),
                account_id: account_id.to_string(),
                folder_id: folder_id.clone(),
                uid,
                uidvalidity: 1,
                message_id: parsed.headers.message_id,
                subject: parsed.headers.subject,
                snippet,
                from: parsed.headers.from,
                to: parsed.headers.to,
                cc: parsed.headers.cc,
                bcc: parsed.headers.bcc,
                date_sent: parsed.headers.date,
                internal_date: Some(parsed.headers.date.unwrap_or(now_ms)),
                flags: MessageFlags(MessageFlags::SEEN),
                size: Some(chunk.len() as i64),
                has_attachment: parsed.has_attachment,
            };
            let body = MessageBody {
                message_id: msg_id,
                text_plain: parsed.text_plain,
                html_raw: parsed.html_raw,
                charset: parsed.charset,
            };

            if let Err(e) = message_dao::upsert_message(pool, &message).await {
                failed_count += 1;
                errors.push(format!("{path} 第 {} 封：入库失败（{e}）", idx + 1));
                continue;
            }
            if let Err(e) = message_dao::upsert_message_body(pool, &body).await {
                failed_count += 1;
                errors.push(format!("{path} 第 {} 封：写入正文失败（{e}）", idx + 1));
                continue;
            }
            imported += 1;
        }
    }

    Ok(ImportMailResultDto {
        imported,
        skipped_duplicates,
        failed_count,
        errors,
        target_folder_id: folder_id,
        target_folder_name: display_name,
    })
}

fn build_snippet(plain: Option<&str>, html: Option<&str>) -> Option<String> {
    let source = match plain.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => p.to_string(),
        None => html.map(smail_core::html::html_to_text).unwrap_or_default(),
    };
    let clean: String = source.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        None
    } else {
        Some(clean.chars().take(160).collect())
    }
}

/// 将指定文件夹内（可按起止时间戳过滤）的邮件导出为标准 `.mbox` 文件。
///
/// 明确统计尚未拉取完整正文的邮件数（`incomplete_count`），不将其伪装成完整备份，
/// 且绝不混入任何账号授权码或应用设置。
pub async fn export_folder_mbox(
    pool: &SqlitePool,
    account_id: &str,
    folder_id: &str,
    target_path: &str,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Result<ExportMailResultDto, String> {
    let messages = message_dao::list_messages(pool, account_id, folder_id)
        .await
        .map_err(|e| format!("读取待导出邮件失败：{e}"))?;

    let mut out = String::new();
    let mut exported = 0usize;
    let mut incomplete_count = 0usize;

    for msg in messages {
        let ts = msg.date_sent.or(msg.internal_date).unwrap_or(0);
        if let Some(since) = since_ms
            && ts < since
        {
            continue;
        }
        if let Some(until) = until_ms
            && ts > until
        {
            continue;
        }
        let body = message_dao::get_message_body(pool, &msg.id)
            .await
            .map_err(|e| format!("读取邮件正文失败：{e}"))?;
        if body.is_none() {
            incomplete_count += 1;
        }

        let envelope_sender = msg
            .from
            .first()
            .map(|a| a.email.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("MAILER-DAEMON");
        out.push_str(&format!(
            "From {envelope_sender} Thu Jan  1 00:00:00 1970\r\n"
        ));
        let eml = format_message_as_eml(&msg, body.as_ref());
        for line in eml.split_inclusive('\n') {
            if line.starts_with("From ") {
                out.push('>');
            }
            out.push_str(line);
        }
        if !out.ends_with('\n') {
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        exported += 1;
    }

    let path = PathBuf::from(target_path.trim());
    std::fs::write(&path, out.as_bytes()).map_err(|e| format!("写入 MBOX 文件失败：{e}"))?;

    Ok(ExportMailResultDto {
        exported,
        incomplete_count,
        output_path: path.to_string_lossy().to_string(),
    })
}

pub fn format_message_as_eml(message: &Message, body: Option<&MessageBody>) -> String {
    let format_addrs = |addrs: &[Address]| -> String {
        addrs
            .iter()
            .map(
                |a| match a.name.as_deref().filter(|n| !n.trim().is_empty()) {
                    Some(name) => format!("{name} <{}>", a.email),
                    None => a.email.clone(),
                },
            )
            .collect::<Vec<_>>()
            .join(", ")
    };

    let mut eml = String::new();
    eml.push_str(&format!("From: {}\r\n", format_addrs(&message.from)));
    if !message.to.is_empty() {
        eml.push_str(&format!("To: {}\r\n", format_addrs(&message.to)));
    }
    if !message.cc.is_empty() {
        eml.push_str(&format!("Cc: {}\r\n", format_addrs(&message.cc)));
    }
    eml.push_str(&format!(
        "Subject: {}\r\n",
        message.subject.as_deref().unwrap_or("")
    ));
    if let Some(mid) = message.message_id.as_deref() {
        eml.push_str(&format!(
            "Message-ID: <{}>\r\n",
            mid.trim_matches(['<', '>'])
        ));
    }
    eml.push_str("MIME-Version: 1.0\r\n");

    let plain = body.and_then(|b| b.text_plain.as_deref());
    let html = body.and_then(|b| b.html_raw.as_deref());
    match (plain, html) {
        (Some(p), Some(h)) => {
            let boundary = "----=_SmailExportBoundary_9f3a2c";
            eml.push_str(&format!(
                "Content-Type: multipart/alternative; boundary=\"{boundary}\"\r\n\r\n"
            ));
            eml.push_str(&format!(
                "--{boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{p}\r\n"
            ));
            eml.push_str(&format!(
                "--{boundary}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{h}\r\n--{boundary}--\r\n"
            ));
        }
        (None, Some(h)) => {
            eml.push_str("Content-Type: text/html; charset=utf-8\r\n\r\n");
            eml.push_str(h);
        }
        (Some(p), None) => {
            eml.push_str("Content-Type: text/plain; charset=utf-8\r\n\r\n");
            eml.push_str(p);
        }
        (None, None) => {
            eml.push_str("Content-Type: text/plain; charset=utf-8\r\n\r\n");
            if let Some(snippet) = message.snippet.as_deref() {
                eml.push_str(snippet);
            }
        }
    }
    eml
}

#[cfg(test)]
mod tests {
    use super::*;
    use smail_core::model::{Account, AuthKind, ProviderKind, ServerConfig, SyncMode};
    use smail_store::dao::account as account_dao;

    fn sample_account(id: &str) -> Account {
        Account {
            id: id.to_string(),
            email: "user@example.com".to_string(),
            provider: ProviderKind::Netease163,
            display_name: Some("测试账号".to_string()),
            color: None,
            auth_kind: AuthKind::Password,
            server: ServerConfig::new("imap.example.com", 993, "smtp.example.com", 465),
            username: "user@example.com".to_string(),
            secret_ref: None,
            oauth_client_id: None,
            sync_mode: SyncMode::Poll,
            poll_interval_secs: 300,
            signature_html: None,
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn splits_mbox_and_unescapes_from_lines() {
        let raw = b"From a@example.com Mon Jan 01 00:00:00 2026\r\nFrom: a@example.com\r\nSubject: First\r\n\r\nHello\r\n>From body line\r\n\r\nFrom b@example.com Tue Jan 02 00:00:00 2026\r\nFrom: b@example.com\r\nSubject: Second\r\n\r\nWorld\r\n";
        let msgs = split_raw_messages(raw);
        assert_eq!(msgs.len(), 2);
        let first = String::from_utf8_lossy(&msgs[0]);
        assert!(first.contains("\nFrom body line"));
        let second = String::from_utf8_lossy(&msgs[1]);
        assert!(second.contains("Subject: Second"));
    }

    #[tokio::test]
    async fn import_deduplicates_exact_copies_keeps_same_subject_different_body_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let pool = smail_store::open_pool_path(&db_path, &smail_store::PoolConfig::default())
            .await
            .unwrap();
        smail_store::migrate(&pool).await.unwrap();
        account_dao::upsert_account(&pool, &sample_account("acc-1"))
            .await
            .unwrap();

        let eml1 = dir.path().join("m1.eml");
        let eml2 = dir.path().join("m2.eml");
        let broken = dir.path().join("broken.eml");

        std::fs::write(
            &eml1,
            "From: Alice <alice@example.com>\r\nTo: user@example.com\r\nSubject: =?UTF-8?B?5ZCI5ZCM56Gu6K6k?=\r\nMessage-ID: <id-1@example.com>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n第一份正文内容",
        )
        .unwrap();
        // 同主题不同内容（不能被误合并）
        std::fs::write(
            &eml2,
            "From: Alice <alice@example.com>\r\nTo: user@example.com\r\nSubject: =?UTF-8?B?5ZCI5ZCM56Gu6K6k?=\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n第二份完全不同的正文",
        )
        .unwrap();
        std::fs::write(&broken, "not a valid email at all").unwrap();

        let paths = vec![
            eml1.to_string_lossy().to_string(),
            eml2.to_string_lossy().to_string(),
            broken.to_string_lossy().to_string(),
        ];

        let preview = preview_import_files(&paths);
        assert_eq!(preview.message_count, 2);
        assert_eq!(preview.corrupted_files.len(), 1);

        let r1 = import_mail_files(&pool, "acc-1", None, &paths)
            .await
            .unwrap();
        assert_eq!(r1.imported, 2);
        assert_eq!(r1.skipped_duplicates, 0);
        assert_eq!(r1.failed_count, 1);

        // 重复导入：两封合法邮件均应跳过，不产生重复副本
        let r2 = import_mail_files(&pool, "acc-1", None, &paths[..2])
            .await
            .unwrap();
        assert_eq!(r2.imported, 0);
        assert_eq!(r2.skipped_duplicates, 2);

        // 导出为 MBOX 后再校验
        let out_mbox = dir.path().join("export.mbox");
        let exp = export_folder_mbox(
            &pool,
            "acc-1",
            &r1.target_folder_id,
            &out_mbox.to_string_lossy(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(exp.exported, 2);
        assert_eq!(exp.incomplete_count, 0);
        let raw_mbox = std::fs::read(&out_mbox).unwrap();
        assert_eq!(split_raw_messages(&raw_mbox).len(), 2);
    }
}
