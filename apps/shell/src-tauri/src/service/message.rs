//! 邮件应用服务。
//!
//! 把「库里的邮件」变成「前端要的 DTO」，并按需拉取正文。
//! 中间不出现 Tauri 类型。
//!
//! ## 标记变更：快照 + 意图
//!
//! 服务器的标记**快照**与本地「用户还没提交的操作」是**两份不同的数据**
//! （见 [ARCHITECTURE §6](../../../../../docs/ARCHITECTURE.md)）：
//!
//! * 快照：服务器现在认为这封信是什么状态（存在 `message.flags` 里）；
//! * 意图：用户在本机做了什么、还没被服务器确认（存在 `mail_operation` 里）。
//!
//! UI 显示的是**两者叠加**的结果，所以用户点一下星标，界面立刻变；
//! 但这**不代表**服务器已经接受——叠加只是显示层的事。

use serde::{Deserialize, Deserializer, Serialize};
use smail_core::AppResult;
use smail_core::model::{
    FlagIntentPayload, Folder, MailOperation, Message, MessageBody, MessageFlags, OperationKind,
    OperationState,
};
use smail_store::dao::account as account_dao;
use smail_store::dao::folder as folder_dao;
use smail_store::dao::message as message_dao;
use smail_store::dao::operation as operation_dao;
use smail_store::dao::search as search_dao;
use smail_sync::intent::{FlagIntent, apply_intents};
use sqlx::SqlitePool;

use super::{current_time_ms, new_operation_id};

/// 一个文件夹（给前端看的形状）。
///
/// **不要**直接返回领域模型 [`Folder`]：它的 `remote_name` 是
/// **线路上的原样**（modified UTF-7，如 `&XfJT0ZAB-`），
/// 那是发命令时要用的，不是给人看的。
/// 一条搜索命中（给前端结果列表用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    /// 邮件的本地 id。
    pub message_id: String,
    pub account_id: String,
    pub folder_id: String,
    /// IMAP UID —— 打开邮件时用它（与 `open_message` 的参数一致）。
    pub uid: i64,
    pub subject: String,
    /// 发件人显示串（多个人用「, 」隔开）。
    pub from: String,
    /// 发信时间（epoch 毫秒）。
    pub date_sent: Option<i64>,
    /// 命中片段（命中词用 `**` 包住）。
    pub snippet: String,
}

/// 单个文件夹的总邮件数与未读数。
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCountDto {
    pub total: i64,
    pub unread: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDto {
    /// 本地 ID。
    pub id: String,
    /// 显示名（已解码的 modified UTF-7，如「草稿箱」）。
    pub name: String,
    /// 线路上的原样（发命令时用）。
    pub raw_name: String,
    /// 层级分隔符。
    pub delimiter: Option<String>,
    /// 服务器当前的 epoch（`None` = 还没同步过）。
    pub uidvalidity: Option<i64>,
    /// 已同步到的最大 UID。
    pub last_uid: Option<i64>,
    /// 上次同步时间（epoch 毫秒）。
    pub last_sync_at: Option<i64>,
}

impl FolderDto {
    /// 把领域模型变成 DTO：显示名解码，`local_name` 优先。
    pub fn from_domain(folder: &Folder) -> Self {
        let decoded = smail_protocol_imap::decode_utf7(&folder.remote_name)
            .unwrap_or_else(|_| folder.remote_name.clone());
        Self {
            id: folder.id.clone(),
            name: folder.local_name.clone().unwrap_or(decoded),
            raw_name: folder.remote_name.clone(),
            delimiter: folder.delimiter.clone(),
            uidvalidity: folder.uidvalidity,
            last_uid: folder.last_uid,
            last_sync_at: folder.last_sync_at,
        }
    }
}

/// 用户可以操作的标记位。
///
/// **只**开放「已读」与「星标」两个：它们是 IMAP 的标准系统标记
/// （`\Seen` / `\Flagged`），语义在所有服务商上都是一样的。
/// 别的位（`\Deleted`、`\Draft`、`\Answered`）要么不该由用户随手点，
/// 要么本客户端还没实现对应的工作流——放进来只会做出「点了但没有后果」的按钮。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MessageFlag {
    /// 已读 / 未读（IMAP `\Seen`）。
    Seen,
    /// 星标 / 取消星标（IMAP `\Flagged`）。
    Flagged,
}

impl MessageFlag {
    /// 该标记对应的 IMAP 系统标记位。
    pub fn bit(self) -> u32 {
        match self {
            MessageFlag::Seen => MessageFlags::SEEN,
            MessageFlag::Flagged => MessageFlags::FLAGGED,
        }
    }

    /// 解析前端传来的标记名。
    ///
    /// 只认 `seen` 与 `flagged`（大小写不敏感）；别的名字一律报错，
    /// 并把可选值**列出来**——用户看到的错误要能告诉他"能填什么"。
    pub fn parse(raw: &str) -> AppResult<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "seen" => Ok(MessageFlag::Seen),
            "flagged" => Ok(MessageFlag::Flagged),
            other => Err(smail_core::AppError::Invalid(format!(
                "不支持的标记 {other:?}：只支持 \"seen\"（已读）和 \"flagged\"（星标）"
            ))),
        }
    }
}

/// 手写的反序列化：把 serde 自己的英文报错换成中文说明。
///
/// serde 派生出来的版本会报
/// `unknown variant 'xxx', expected 'seen' or 'flagged'`——
/// 用户看不懂。派生版本会丢掉「能填什么」这条最有用的信息。
impl<'de> Deserialize<'de> for MessageFlag {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let raw = String::deserialize(deserializer)?;
        MessageFlag::parse(&raw).map_err(serde::de::Error::custom)
    }
}

/// 邮件服务。
/// 给渲染层的正文。
///
/// **只有消毒过的 HTML**。
///
/// 原始 HTML（`html_raw`）留在数据库里，**不出后端**：
/// 前端拿到的是 `html_safe`——它过了 [`smail_core::html::sanitize_html`]，
/// 标签与属性都在白名单里，脚本、事件处理器、远程图片、样式都没了。
///
/// ## 为什么不让前端自己消毒
///
/// 前端那份消毒（编辑器的 DOM 版）只对**编辑器里的内容**有效；
/// 渲染邮件正文必须用后端这一份：后端消毒器是手写扫描器，
/// 不依赖浏览器的解析行为，绕不过去。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageBodyView {
    /// 邮件 id。
    pub message_id: String,
    /// 纯文本正文（HTML-only 的邮件是从 HTML 派生的）。
    pub text_plain: Option<String>,
    /// **已消毒**的 HTML。可以安全地交给 `dangerouslySetInnerHTML`。
    pub html_safe: Option<String>,
    /// 正文字符集。
    pub charset: Option<String>,
    /// 本次消毒时默认拦截的远程图片数量（用户点击「显示远程图片」后重新拉取即归零）。
    #[serde(default)]
    pub blocked_remote_images: usize,
}

impl MessageBodyView {
    /// 从领域对象构造（顺带消毒 HTML，默认拦截远程图片）。
    pub fn from_domain(body: MessageBody) -> Self {
        Self::from_domain_with_options(body, &[], false)
    }

    /// 从领域对象构造，并把 `cid:` 内联图片换成 `data:`（默认拦截远程图片）。
    pub fn from_domain_with_images(
        body: MessageBody,
        images: &[smail_core::inline_image::InlineImage],
    ) -> Self {
        Self::from_domain_with_options(body, images, false)
    }

    /// 从领域对象构造，可控制是否放行 `http(s)` 远程图片。
    pub fn from_domain_with_options(
        body: MessageBody,
        images: &[smail_core::inline_image::InlineImage],
        allow_remote_images: bool,
    ) -> Self {
        let mut blocked_remote_images = 0;
        let html_safe = body
            .html_raw
            .as_deref()
            .map(|html| {
                let res = sanitize_with_inline_images_opts(html, images, allow_remote_images);
                blocked_remote_images = res.blocked_remote_images;
                res.html
            })
            .filter(|html| !html.is_empty());
        MessageBodyView {
            message_id: body.message_id,
            text_plain: body.text_plain,
            html_safe,
            charset: body.charset,
            blocked_remote_images,
        }
    }
}

/// 消毒 HTML，但保留**本机已下载**的内联图片（默认拦截远程图片）。
pub fn sanitize_with_inline_images(
    html: &str,
    images: &[smail_core::inline_image::InlineImage],
) -> String {
    sanitize_with_inline_images_opts(html, images, false).html
}

/// 消毒 HTML（保留安全排版样式与本机内联图片，按 `allow_remote_images` 控制远程图片）。
pub fn sanitize_with_inline_images_opts(
    html: &str,
    images: &[smail_core::inline_image::InlineImage],
    allow_remote_images: bool,
) -> smail_core::html::SanitizedDisplayHtml {
    use smail_core::html::sanitize_html_for_display;
    use smail_core::inline_image::{SAFE_IMAGE_CLOSE, SAFE_IMAGE_OPEN, rewrite_inline_images};

    if images.is_empty() {
        return sanitize_html_for_display(html, allow_remote_images);
    }

    // 整篇替换 `cid:` 为安全 `data:image/*` 后一次性送入展示消毒器：
    // 1. 绝不按哨兵切分 HTML，避免把包裹 `cid:` 图片的 `<table>/<tr>/<td>` 拦腰截断；
    // 2. 仍由展示消毒器统一校验 `data:image/*`（封杀 SVG/超长载荷）与全局样式安全边界。
    let rewritten = rewrite_inline_images(html, images);
    if rewritten.replaced == 0 {
        return sanitize_html_for_display(&rewritten.html, allow_remote_images);
    }
    let unwrapped = rewritten
        .html
        .replace(SAFE_IMAGE_OPEN, "")
        .replace(SAFE_IMAGE_CLOSE, "");
    sanitize_html_for_display(&unwrapped, allow_remote_images)
}

/// 跨邮箱附件中心条目（#26：不返回附件字节，只给元数据与原信定位信息）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalAttachmentDto {
    pub attachment_id: String,
    pub message_id: String,
    pub account_id: String,
    pub account_email: String,
    pub folder_id: String,
    pub uid: i64,
    pub filename: String,
    pub content_type: String,
    pub size: i64,
    pub downloaded: bool,
    pub local_path: Option<String>,
    pub subject: String,
    pub sender: String,
    pub date_ms: Option<i64>,
}

/// 跨邮箱日期范围简报查询参数（只读，不改动任何 `\Seen` 或邮件标记）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingQueryRequest {
    /// 请求覆盖的账号列表；为空时表示所有符合授权条件的本机账号。
    #[serde(default)]
    pub account_ids: Vec<String>,
    /// 起始时间戳（epoch 毫秒，含边界）。
    pub since_ms: Option<i64>,
    /// 截止时间戳（epoch 毫秒，含边界）。
    pub until_ms: Option<i64>,
    /// 每个账号最多返回的消息条数（默认 120，限制在 1..=300）。
    pub limit_per_account: Option<u32>,
}

/// 跨邮箱简报查询结果（含覆盖与权限诚实元数据）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingMessagesResponse {
    pub messages: Vec<Message>,
    pub covered_account_ids: Vec<String>,
    pub unsynced_account_ids: Vec<String>,
    pub excluded_unauthorized_count: usize,
    pub total_scanned: usize,
    /// `allowed_account_ids` 未显式限制时为 `true`，供界面诚实展示当前为本地全账号规则汇总。
    pub using_all_local_accounts: bool,
}

/// 本机存储用量统计（#39）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsageDto {
    pub database_bytes: u64,
    pub attachments_bytes: u64,
    pub avatars_bytes: u64,
    pub total_bytes: u64,
    pub account_count: usize,
    pub attachment_file_count: usize,
    pub avatar_file_count: usize,
}

#[derive(Debug, Clone)]
pub struct MessageService {
    pool: SqlitePool,
}

impl MessageService {
    /// 用连接池构造。
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// 列出某封邮件的附件（只含元数据，**不含字节**）。
    pub async fn list_attachments(
        &self,
        message_id: &str,
    ) -> AppResult<Vec<smail_core::model::Attachment>> {
        smail_store::dao::attachment::list_attachments(&self.pool, message_id).await
    }

    /// 列出某账户的全部文件夹（**显示名已解码**）。
    pub async fn list_folders(&self, account_id: &str) -> AppResult<Vec<FolderDto>> {
        let folders = folder_dao::list_folders(&self.pool, account_id).await?;
        Ok(folders.iter().map(FolderDto::from_domain).collect())
    }

    /// 一次性按 `folder_id` 聚合统计某账号下全部文件夹的总邮件数与未读数（单条索引 SQL）。
    pub async fn list_folder_counts(
        &self,
        account_id: &str,
    ) -> AppResult<std::collections::HashMap<String, FolderCountDto>> {
        use sqlx::Row;
        let rows = sqlx::query(
            r#"
            SELECT
                folder_id,
                COUNT(*) AS total_cnt,
                COALESCE(SUM(CASE WHEN (flags & 1) = 0 THEN 1 ELSE 0 END), 0) AS unread_cnt
            FROM message
            WHERE account_id = ?
            GROUP BY folder_id
            "#,
        )
        .bind(account_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| smail_core::AppError::Storage(format!("list_folder_counts: {e}")))?;

        let mut counts = std::collections::HashMap::with_capacity(rows.len());
        for row in rows {
            let folder_id: String = row.try_get("folder_id").unwrap_or_default();
            let total: i64 = row.try_get("total_cnt").unwrap_or(0);
            let unread: i64 = row.try_get("unread_cnt").unwrap_or(0);
            if !folder_id.is_empty() {
                counts.insert(folder_id, FolderCountDto { total, unread });
            }
        }
        Ok(counts)
    }

    /// 取某文件夹的**领域模型**（含 epoch 与线路上的原样名）。
    ///
    /// 回写标记要用它：`push_flags` 需要的是 [`Folder`]（有 `remote_name`
    /// 与 `uidvalidity`），不是给人看的 DTO。
    pub async fn get_folder(&self, account_id: &str, folder_id: &str) -> AppResult<Option<Folder>> {
        let folder = folder_dao::get_folder(&self.pool, folder_id).await?;
        Ok(folder.filter(|folder| folder.account_id == account_id))
    }

    /// 列出某文件夹里的邮件（按 UID 升序）。
    ///
    /// 返回前会把该文件夹**未完结**的标记意图叠到服务器快照上：
    /// 用户点完星标，界面立刻就变，不用等服务器回话。
    ///
    /// 但这**只是显示层**——服务器还没确认过这些改动。
    pub async fn list_messages(
        &self,
        account_id: &str,
        folder_id: &str,
    ) -> AppResult<Vec<Message>> {
        let mut messages = message_dao::list_messages(&self.pool, account_id, folder_id).await?;

        // 未完结的操作 = 用户改了、服务器还没确认的那些。
        let pending =
            operation_dao::list_pending_operations(&self.pool, account_id, folder_id).await?;
        let epoch = self
            .get_folder(account_id, folder_id)
            .await?
            .and_then(|f| f.uidvalidity);
        overlay_pending_intents(&mut messages, &pending, epoch)?;

        Ok(messages)
    }

    /// 多账号聚合收件箱（#17）：收集全部账号的收件箱邮件并按时间倒序混排，
    /// 每条消息保留真实的 `account_id` 与 `folder_id`（确保回复与批量操作沿用原邮箱）。
    pub async fn list_unified_inbox(&self) -> AppResult<Vec<Message>> {
        let accounts = account_dao::list_accounts(&self.pool).await?;
        let mut combined = Vec::new();
        for account in &accounts {
            let folders = folder_dao::list_folders(&self.pool, &account.id).await?;
            let Some(inbox) = folders.iter().find(|f| {
                f.remote_name.eq_ignore_ascii_case("INBOX")
                    || f.local_name
                        .as_deref()
                        .is_some_and(|n| n.eq_ignore_ascii_case("INBOX") || n.trim() == "收件箱")
            }) else {
                continue;
            };
            let msgs = self.list_messages(&account.id, &inbox.id).await?;
            combined.extend(msgs);
        }
        combined.sort_by(|a, b| {
            let ta = a.date_sent.or(a.internal_date).unwrap_or(0);
            let tb = b.date_sent.or(b.internal_date).unwrap_or(0);
            tb.cmp(&ta).then_with(|| b.uid.cmp(&a.uid))
        });
        Ok(combined)
    }

    /// 跨账号日期范围只读简报查询（Issue #89）：
    /// - 严格只读：仅读取收件箱邮件（含已读与未读），绝不改动 `\Seen` 或任何邮件标记；
    /// - 严格遵循 `allowed_account_ids` 授权范围；未配置限制时仅用于本地规则汇总并返回 `using_all_local_accounts = true`；
    /// - 对无收件箱或 `last_sync_at` 为空的账号诚实记录到 `unsynced_account_ids`。
    pub async fn list_briefing_messages(
        &self,
        req: BriefingQueryRequest,
        allowed_account_ids: &[String],
    ) -> AppResult<BriefingMessagesResponse> {
        let accounts = account_dao::list_accounts(&self.pool).await?;
        let has_auth_filter = !allowed_account_ids.is_empty();
        let using_all_local_accounts = !has_auth_filter;
        let limit = req.limit_per_account.unwrap_or(120).clamp(1, 300) as usize;

        let mut requested_seen = std::collections::HashSet::new();
        let candidate_accounts: Vec<_> = if req.account_ids.is_empty() {
            accounts.into_iter().collect()
        } else {
            let wanted: std::collections::HashSet<&str> = req
                .account_ids
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            accounts
                .into_iter()
                .filter(|acc| {
                    wanted.contains(acc.id.as_str()) && requested_seen.insert(acc.id.clone())
                })
                .collect()
        };

        let mut messages = Vec::new();
        let mut covered_account_ids = Vec::new();
        let mut unsynced_account_ids = Vec::new();
        let mut excluded_unauthorized_count = 0usize;
        let mut total_scanned = 0usize;

        for account in &candidate_accounts {
            if has_auth_filter && !allowed_account_ids.iter().any(|id| id == &account.id) {
                excluded_unauthorized_count += 1;
                continue;
            }

            let folders = folder_dao::list_folders(&self.pool, &account.id).await?;
            let Some(inbox) = folders.iter().find(|f| {
                f.remote_name.eq_ignore_ascii_case("INBOX")
                    || f.local_name
                        .as_deref()
                        .is_some_and(|n| n.eq_ignore_ascii_case("INBOX") || n.trim() == "收件箱")
            }) else {
                unsynced_account_ids.push(account.id.clone());
                continue;
            };

            if inbox.last_sync_at.is_none() {
                unsynced_account_ids.push(account.id.clone());
                continue;
            }

            let account_msgs = self.list_messages(&account.id, &inbox.id).await?;
            total_scanned += account_msgs.len();

            let mut matched: Vec<Message> = account_msgs
                .into_iter()
                .filter(|msg| {
                    let ts = msg.date_sent.or(msg.internal_date);
                    if let Some(since) = req.since_ms {
                        let Some(t) = ts else {
                            return false;
                        };
                        if t < since {
                            return false;
                        }
                    }
                    if let Some(until) = req.until_ms {
                        let Some(t) = ts else {
                            return false;
                        };
                        if t > until {
                            return false;
                        }
                    }
                    true
                })
                .collect();

            matched.sort_by(|a, b| {
                let ta = a.date_sent.or(a.internal_date).unwrap_or(0);
                let tb = b.date_sent.or(b.internal_date).unwrap_or(0);
                tb.cmp(&ta).then_with(|| b.uid.cmp(&a.uid))
            });
            matched.truncate(limit);

            covered_account_ids.push(account.id.clone());
            messages.extend(matched);
        }

        messages.sort_by(|a, b| {
            let ta = a.date_sent.or(a.internal_date).unwrap_or(0);
            let tb = b.date_sent.or(b.internal_date).unwrap_or(0);
            tb.cmp(&ta).then_with(|| b.uid.cmp(&a.uid))
        });

        Ok(BriefingMessagesResponse {
            messages,
            covered_account_ids,
            unsynced_account_ids,
            excluded_unauthorized_count,
            total_scanned,
            using_all_local_accounts,
        })
    }

    /// 跨邮箱列出所有普通附件（#26：自动过滤内联签名图，支持按账号与关键字筛选，单 SQL JOIN 避免三重 N+1）。
    pub async fn list_all_attachments(
        &self,
        query: Option<&str>,
        account_filter: Option<&str>,
    ) -> AppResult<Vec<GlobalAttachmentDto>> {
        use sqlx::Row;

        let q = query.unwrap_or("").trim().to_ascii_lowercase();
        let acc_filter = account_filter.map(str::trim).filter(|s| !s.is_empty());

        let rows = sqlx::query(
            r#"
            SELECT
                a.id AS attachment_id,
                a.message_id AS message_id,
                m.account_id AS account_id,
                acc.email AS account_email,
                m.folder_id AS folder_id,
                m.uid AS uid,
                a.filename AS filename,
                a.mime AS mime,
                a.size AS size,
                a.fetched AS fetched,
                a.local_path AS local_path,
                m.subject AS subject,
                m.from_addr AS from_addr,
                m.date_sent AS date_sent,
                m.internal_date AS internal_date
            FROM attachment a
            JOIN message m ON m.id = a.message_id
            JOIN account acc ON acc.id = m.account_id
            WHERE a."inline" = 0
              AND (? IS NULL OR m.account_id = ?)
            ORDER BY COALESCE(m.date_sent, m.internal_date, 0) DESC
            LIMIT 500
            "#,
        )
        .bind(acc_filter)
        .bind(acc_filter)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| smail_core::AppError::Storage(format!("list_all_attachments: {e}")))?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let filename: String = row
                .try_get::<Option<String>, _>("filename")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "未命名附件".to_string());
            let content_type: String = row
                .try_get::<Option<String>, _>("mime")
                .ok()
                .flatten()
                .unwrap_or_else(|| "application/octet-stream".to_string());
            let subject: String = row
                .try_get::<Option<String>, _>("subject")
                .ok()
                .flatten()
                .unwrap_or_else(|| "（无主题）".to_string());
            let from_raw: String = row.try_get("from_addr").unwrap_or_default();
            let sender = serde_json::from_str::<Vec<smail_core::model::Address>>(&from_raw)
                .ok()
                .and_then(|list| list.into_iter().next())
                .map(|a| a.name.unwrap_or(a.email))
                .unwrap_or_else(|| "未知发件人".to_string());
            let account_email: String = row.try_get("account_email").unwrap_or_default();

            if !q.is_empty() {
                let hit = filename.to_ascii_lowercase().contains(&q)
                    || subject.to_ascii_lowercase().contains(&q)
                    || sender.to_ascii_lowercase().contains(&q);
                if !hit {
                    continue;
                }
            }

            let date_sent: Option<i64> = row.try_get("date_sent").ok().flatten();
            let internal_date: Option<i64> = row.try_get("internal_date").ok().flatten();
            out.push(GlobalAttachmentDto {
                attachment_id: row.try_get("attachment_id").unwrap_or_default(),
                message_id: row.try_get("message_id").unwrap_or_default(),
                account_id: row.try_get("account_id").unwrap_or_default(),
                account_email,
                folder_id: row.try_get("folder_id").unwrap_or_default(),
                uid: row.try_get("uid").unwrap_or_default(),
                filename,
                content_type,
                size: row
                    .try_get::<Option<i64>, _>("size")
                    .ok()
                    .flatten()
                    .unwrap_or(0),
                downloaded: row.try_get("fetched").unwrap_or(false),
                local_path: row.try_get("local_path").ok().flatten(),
                subject,
                sender,
                date_ms: date_sent.or(internal_date),
            });
        }
        Ok(out)
    }

    /// 跨文件夹列出某账户全部已加星标的邮件（含本地尚未同步到服务器的星标意图），按时间倒序排列。
    pub async fn list_starred_messages(&self, account_id: &str) -> AppResult<Vec<Message>> {
        let folders = folder_dao::list_folders(&self.pool, account_id).await?;
        let mut starred = Vec::new();
        for folder in &folders {
            let messages = self.list_messages(account_id, &folder.id).await?;
            for msg in messages {
                if msg.flags.contains(MessageFlags::FLAGGED) {
                    starred.push(msg);
                }
            }
        }
        starred.sort_by(|a, b| {
            let ta = a.date_sent.or(a.internal_date).unwrap_or(0);
            let tb = b.date_sent.or(b.internal_date).unwrap_or(0);
            tb.cmp(&ta).then_with(|| b.uid.cmp(&a.uid))
        });
        Ok(starred)
    }

    /// 搜索本地缓存里的邮件。
    ///
    /// 搜索只落在**本地缓存**上（不查服务器）：远端 IMAP 的搜索能力不可靠
    /// ——163 的 `UID SEARCH` 只认 `ALL`，其它关键字静默失效（已知风险 R23）。
    /// 代价是搜不到还没同步下来的邮件。
    pub async fn search(&self, query: &str, limit: usize) -> AppResult<Vec<SearchHitDto>> {
        let hits = search_dao::search(&self.pool, query, limit).await?;

        let mut results = Vec::with_capacity(hits.len());
        for hit in hits {
            // 命中行只带邮件 id；列表要显示主题/发件人/日期，
            // 所以再取一次消息本身（本地 SQLite，逐条查很便宜）。
            let Some(message) = message_dao::get_message(&self.pool, &hit.message_id).await? else {
                // 索引里有、消息表里没有 = 数据不一致（不该发生）。
                // 跳过而不是报错——一条坏命中不该让整个搜索报错。
                continue;
            };

            results.push(SearchHitDto {
                message_id: message.id.clone(),
                account_id: message.account_id.clone(),
                folder_id: message.folder_id.clone(),
                uid: message.uid,
                subject: message.subject.clone().unwrap_or_default(),
                from: message
                    .from
                    .iter()
                    .map(|address| match &address.name {
                        Some(name) if !name.trim().is_empty() => {
                            format!("{name} <{}>", address.email)
                        }
                        _ => address.email.clone(),
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
                date_sent: message.date_sent,
                snippet: hit.snippet,
            });
        }

        Ok(results)
    }

    /// 读一封邮件的正文（**已缓存**的）。
    ///
    /// 返回 `None` 表示本地还没有正文——需要按需去服务器拉。
    pub async fn get_body(
        &self,
        account_id: &str,
        folder_id: &str,
        uid: i64,
    ) -> AppResult<Option<MessageBody>> {
        let Some(message) =
            message_dao::get_message_by_uid(&self.pool, account_id, folder_id, uid).await?
        else {
            return Ok(None);
        };
        message_dao::get_message_body(&self.pool, &message.id).await
    }

    /// 读一封邮件的正文，**给渲染层用**（HTML 已消毒）。
    ///
    /// 返回 `None` 表示本地还没有正文——需要按需去服务器拉。
    pub async fn get_body_view(
        &self,
        account_id: &str,
        folder_id: &str,
        uid: i64,
    ) -> AppResult<Option<MessageBodyView>> {
        Ok(self
            .get_body(account_id, folder_id, uid)
            .await?
            .map(MessageBodyView::from_domain))
    }

    /// 按远端身份取一封邮件（索引点查，避免整文件夹全表扫描）。
    pub async fn get_message(
        &self,
        account_id: &str,
        folder_id: &str,
        uid: i64,
    ) -> AppResult<Option<Message>> {
        message_dao::get_message_by_uid(&self.pool, account_id, folder_id, uid).await
    }

    /// 记录一次标记变更意图（落库排队，等回写）。
    ///
    /// ## 为什么只写意图、不直接改快照
    ///
    /// 本地快照代表**服务器确认过的状态**。如果用户点一下星标就把它改掉，
    /// 服务器拒绝时就没人知道该退回到哪个状态了。所以这里只**追加一条意图**，
    /// 由同步层读服务器快照、重放意图、算出净变化、发命令、回读确认
    /// （见 [ARCHITECTURE §6](../../../../../docs/ARCHITECTURE.md)）。
    ///
    /// ## 只动自己那一个位
    ///
    /// 置位用 `add`、清位用 `remove`，**只**包含被点的那个位。
    /// 整组替换 `FLAGS` 会把别的位（服务器刚打的 `\Recent` 之类）也抹掉。
    ///
    /// 失败行为：
    /// * 文件夹不存在 → [`smail_core::AppError::NotFound`]；
    /// * 文件夹**没同步过**（没有 epoch）→ [`smail_core::AppError::Invalid`]，
    ///   因为不知道该把意图绑到哪个 epoch 上；
    /// * 本地没有这封邮件 → [`smail_core::AppError::NotFound`]。
    pub async fn set_flag_intent(
        &self,
        account_id: &str,
        folder_id: &str,
        uid: i64,
        flag: MessageFlag,
        value: bool,
    ) -> AppResult<MailOperation> {
        let folder = self
            .get_folder(account_id, folder_id)
            .await?
            .ok_or_else(|| smail_core::AppError::NotFound(format!("文件夹 {folder_id} 不存在")))?;

        // epoch 必须已知：UID 只在 (文件夹, epoch) 内有意义。
        let epoch = folder.uidvalidity.ok_or_else(|| {
            smail_core::AppError::Invalid(
                "该文件夹还没同步过，不知道 epoch，无法安全地标记邮件".into(),
            )
        })?;

        let message = message_dao::get_message_by_uid(&self.pool, account_id, folder_id, uid)
            .await?
            .ok_or_else(|| {
                smail_core::AppError::NotFound(format!(
                    "本地没有 UID {uid} 这封邮件，可能还没同步下来"
                ))
            })?;

        // 邮件行与文件夹的 epoch 不一致 → 这行是旧 epoch 的残留，
        // 拿它当目标就是把意图套到另一封信上。
        if message.uidvalidity != epoch {
            return Err(smail_core::AppError::Invalid(format!(
                "这封邮件的 epoch（{}）与文件夹当前 epoch（{epoch}）不一致，请先重新同步一次",
                message.uidvalidity
            )));
        }

        let bit = flag.bit();
        let (add, remove) = if value {
            (MessageFlags::empty().with(bit), MessageFlags::empty())
        } else {
            (MessageFlags::empty(), MessageFlags::empty().with(bit))
        };

        let now = current_time_ms();
        let operation = MailOperation {
            id: new_operation_id(),
            account_id: account_id.to_string(),
            folder_id: folder_id.to_string(),
            uid,
            uidvalidity: epoch,
            kind: OperationKind::Flags,
            intent: FlagIntentPayload::new(add, remove),
            destination_folder_id: None,
            state: OperationState::Queued,
            // `seq` 由存储层分配（同一账户 + 文件夹内严格递增），这里先占位。
            seq: 0,
            base_version: None,
            attempts: 0,
            error_kind: None,
            error_message: None,
            created_at: now,
            updated_at: now,
        };

        operation_dao::enqueue_operation(&self.pool, &operation).await?;

        // 回读一次：把存储层分配的 `seq` 拿回来（提交时按它定序）。
        //
        // 不能按自己构造的 id 去读：入队是幂等的（R34），同一条通道已有未完结
        // 意图时不会插入新行，于是这个 id 根本不在库里。也**不能**按「这封邮件
        // 有没有在途的移动」去读（`find_pending_transfer`）：同一封邮件完全可以
        // 同时挂着一条在途的移动，那会被误当成刚落库的旗标。
        //
        // 取**这一位**上 `seq` 最大的未完结意图——`apply_intents` 就是按 `seq`
        // 定序、后发覆盖先发的。只取「最早那条」会把刚点的取消读成「还要置位」。
        let pending =
            operation_dao::list_pending_operations(&self.pool, account_id, folder_id).await?;
        let stored = pending
            .into_iter()
            .filter(|candidate| {
                candidate.uid == uid
                    && candidate.uidvalidity == epoch
                    && candidate.kind == smail_core::model::OperationKind::Flags
                    && (candidate.intent.add.contains(bit) || candidate.intent.remove.contains(bit))
            })
            .max_by_key(|candidate| candidate.seq)
            .ok_or_else(|| smail_core::AppError::Storage("操作已落库，但读不回来".into()))?;
        Ok(stored)
    }

    /// 把一批邮件摄进另一个文件夹（**只入队**，提交由同步轮次做）。
    ///
    /// 为什么不在命令里直接发 `MOVE`：用户可能离线、可能刚断网，
    /// 队列的意义就是「意图先被记住」。排空队列的地方在
    /// [`smail_sync::sync_account`]（每轮拉取之后）——同步器在后台跑，
    /// 不需要界面一直开着。
    pub async fn move_intent(
        &self,
        account_id: &str,
        folder_id: &str,
        uids: &[i64],
        destination_folder_id: &str,
    ) -> AppResult<Vec<MailOperation>> {
        // `get_folder` 本身就是按账户查的：别的账户的文件夹在这里查不到，
        // 所以「跨账户移动」根本不可能走到下去（不需要再比 `account_id`，
        // 比了反而是永远不会被执行的分支）。
        let destination = self
            .get_folder(account_id, destination_folder_id)
            .await?
            .ok_or_else(|| {
                smail_core::AppError::NotFound(format!(
                    "目标文件夹 {destination_folder_id} 在这个账户里不存在"
                ))
            })?;

        if destination.id == folder_id {
            return Err(smail_core::AppError::Invalid(
                "目标文件夹就是源文件夹，没必要移动".into(),
            ));
        }

        self.enqueue_transfer(
            account_id,
            folder_id,
            uids,
            OperationKind::Move,
            Some(destination.id),
        )
        .await
    }

    /// 删除一批邮件（**只入队**）。
    ///
    /// 目标文件夹这里不写：有垃圾箱就往里摄、没有就就地标删，
    /// 由同步层按服务器能力与本地文件夹名判断
    /// （见 `smail_sync::push_transfers`）。
    pub async fn delete_intent(
        &self,
        account_id: &str,
        folder_id: &str,
        uids: &[i64],
    ) -> AppResult<Vec<MailOperation>> {
        self.enqueue_transfer(account_id, folder_id, uids, OperationKind::Delete, None)
            .await
    }

    /// 一批邮件的共性校验 + 入队。
    ///
    /// 校验与 [`Self::set_flag_intent`] 一模一样（epoch 必须已知、
    /// 邮件必须在本地且属于当前 epoch）——原因也一样：
    /// UID 只在（文件夹, epoch）内有意义，套错 epoch 就是动错了信。
    async fn enqueue_transfer(
        &self,
        account_id: &str,
        folder_id: &str,
        uids: &[i64],
        kind: OperationKind,
        destination_folder_id: Option<String>,
    ) -> AppResult<Vec<MailOperation>> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }

        let folder = self
            .get_folder(account_id, folder_id)
            .await?
            .ok_or_else(|| smail_core::AppError::NotFound(format!("文件夹 {folder_id} 不存在")))?;

        let epoch = folder.uidvalidity.ok_or_else(|| {
            smail_core::AppError::Invalid(
                "该文件夹还没同步过，不知道 epoch，无法安全地移动或删除邮件".into(),
            )
        })?;

        let known: std::collections::HashSet<i64> =
            message_dao::list_message_uids(&self.pool, account_id, folder_id, epoch)
                .await?
                .into_iter()
                .collect();

        let mut enqueued = Vec::with_capacity(uids.len());
        for &uid in uids {
            if !known.contains(&uid) {
                return Err(smail_core::AppError::NotFound(format!(
                    "本地没有 UID {uid} 这封邮件（可能还没同步下来，或 epoch 已变），请重新同步后再试"
                )));
            }

            let now = current_time_ms();
            let operation = MailOperation {
                id: new_operation_id(),
                account_id: account_id.to_string(),
                folder_id: folder_id.to_string(),
                uid,
                uidvalidity: epoch,
                kind,
                // 移动/删除不看 flag 意图，留空载荷（空集不是矛盾意图）。
                intent: FlagIntentPayload::default(),
                destination_folder_id: destination_folder_id.clone(),
                state: OperationState::Queued,
                // `seq` 由存储层分配，这里先占位。
                seq: 0,
                base_version: None,
                attempts: 0,
                error_kind: None,
                error_message: None,
                created_at: now,
                updated_at: now,
            };

            operation_dao::enqueue_operation(&self.pool, &operation).await?;

            // 入队是**幂等**的（R34）：这封邮件上已经有一条未完结的移动 / 删除
            // 时，上面那句什么都没插。所以这里**不能**拿自己构造的 id 去读回
            // （那种情况下它在库里根本不存在），而要按「这封邮件」查——
            // 查到的可能是刚插的那条，也可能是已有的那条。
            //
            // 对界面来说是好事：用户点了两次「移动」，看到的是**同一条**操作，
            // 而不是两条各发一次 `MOVE`、目标文件夹里出两份。
            let stored =
                operation_dao::find_pending_transfer(&self.pool, account_id, folder_id, uid, epoch)
                    .await?
                    .ok_or_else(|| {
                        smail_core::AppError::Storage(format!(
                            "UID {uid} 的操作入队后既查不到新插入的那条、也查不到已有的在途操作"
                        ))
                    })?;
            enqueued.push(stored);
        }

        Ok(enqueued)
    }
}

/// 把未完结的标记意图叠到服务器快照上，得到**本地视图**。
///
/// 这是**显示层**的事（见 [ARCHITECTURE §6](../../../../../docs/ARCHITECTURE.md)）：
/// 快照与意图分开存，这里只是把它们合起来给 UI 看。
/// 服务器**还没**确认这些改动——所以不能因此说"已生效"。
///
/// 绑定**旧 epoch** 的意图会被跳过：旧 UID 在新 epoch 下指向另一封信。
fn overlay_pending_intents(
    messages: &mut [Message],
    pending: &[MailOperation],
    epoch: Option<i64>,
) -> AppResult<()> {
    let Some(epoch) = epoch else {
        // 还没同步过的文件夹没有 epoch，也就没有可叠加的意图。
        return Ok(());
    };

    let intents: Vec<FlagIntent> = pending
        .iter()
        .filter(|operation| {
            operation.uidvalidity == epoch && operation.kind == OperationKind::Flags
        })
        .map(|operation| {
            FlagIntent::new(
                operation.uid,
                operation.uidvalidity,
                operation.intent.add,
                operation.intent.remove,
                operation.seq as u64,
                operation.base_version,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;

    if intents.is_empty() {
        return Ok(());
    }

    let mut by_uid: std::collections::HashMap<i64, Vec<FlagIntent>> =
        std::collections::HashMap::new();
    for intent in intents {
        by_uid.entry(intent.uid).or_default().push(intent);
    }

    for message in messages.iter_mut() {
        let Some(own) = by_uid.get(&message.uid) else {
            continue;
        };
        message.flags = apply_intents(message.flags, own);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use smail_core::model::{Account, ProviderKind, SmtpAuth, SyncMode, TlsMode};

    fn make_account(id: &str, email: &str) -> Account {
        Account {
            id: id.to_string(),
            email: email.to_string(),
            provider: ProviderKind::Netease163,
            display_name: None,
            color: None,
            auth_kind: smail_core::model::AuthKind::Password,
            server: smail_core::model::ServerConfig {
                imap_host: "imap.163.com".to_string(),
                imap_port: 993,
                imap_tls: TlsMode::Implicit,
                smtp_host: "smtp.163.com".to_string(),
                smtp_port: 465,
                smtp_tls: TlsMode::Implicit,
                smtp_auth: SmtpAuth::Login,
            },
            username: email.to_string(),
            secret_ref: None,
            oauth_client_id: None,
            sync_mode: SyncMode::Poll,
            poll_interval_secs: 300,
            signature_html: None,
            created_at: 1_000,
            updated_at: 1_000,
        }
    }

    fn make_folder(
        id: &str,
        account_id: &str,
        remote_name: &str,
        last_sync_at: Option<i64>,
    ) -> Folder {
        Folder {
            id: id.to_string(),
            account_id: account_id.to_string(),
            remote_name: remote_name.to_string(),
            remote_id: None,
            local_name: if remote_name == "INBOX" {
                Some("收件箱".to_string())
            } else {
                Some(remote_name.to_string())
            },
            delimiter: Some("/".to_string()),
            subscribed: true,
            selectable: true,
            last_sync_at,
            last_uid: Some(100),
            highest_modseq: None,
            uidvalidity: Some(1),
            role: None,
        }
    }

    fn make_message(
        id: &str,
        account_id: &str,
        folder_id: &str,
        uid: i64,
        date_sent: Option<i64>,
        internal_date: Option<i64>,
        flags: MessageFlags,
    ) -> Message {
        Message {
            id: id.to_string(),
            account_id: account_id.to_string(),
            folder_id: folder_id.to_string(),
            uid,
            uidvalidity: 1,
            message_id: Some(format!("<{id}@example.com>")),
            subject: Some(format!("Subject {id}")),
            snippet: Some("Please confirm?".to_string()),
            from: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            bcc: Vec::new(),
            date_sent,
            internal_date,
            flags,
            size: Some(64),
            has_attachment: false,
        }
    }

    #[tokio::test]
    async fn list_briefing_messages_respects_dates_read_unread_auth_and_readonly() {
        let pool = smail_store::open_pool_in_memory(&smail_store::PoolConfig::default())
            .await
            .expect("open in-memory db");
        smail_store::migrate(&pool).await.expect("migrate");

        let a1 = make_account("acc-1", "a1@example.com");
        let a2 = make_account("acc-2", "a2@example.com");
        let a3 = make_account("acc-3", "a3@example.com");
        account_dao::upsert_account(&pool, &a1).await.unwrap();
        account_dao::upsert_account(&pool, &a2).await.unwrap();
        account_dao::upsert_account(&pool, &a3).await.unwrap();

        folder_dao::upsert_folder(
            &pool,
            &make_folder("f1-inbox", "acc-1", "INBOX", Some(2_000)),
        )
        .await
        .unwrap();
        folder_dao::upsert_folder(&pool, &make_folder("f1-sent", "acc-1", "Sent", Some(2_000)))
            .await
            .unwrap();
        // acc-2 inbox is unsynced (last_sync_at = None)
        folder_dao::upsert_folder(&pool, &make_folder("f2-inbox", "acc-2", "INBOX", None))
            .await
            .unwrap();
        // acc-3 is synced, but unauthorized when allowed_account_ids is non-empty
        folder_dao::upsert_folder(
            &pool,
            &make_folder("f3-inbox", "acc-3", "INBOX", Some(2_000)),
        )
        .await
        .unwrap();

        let unread = make_message(
            "m-unread",
            "acc-1",
            "f1-inbox",
            1,
            Some(10_500),
            None,
            MessageFlags::empty(),
        );
        let read_in_range = make_message(
            "m-read",
            "acc-1",
            "f1-inbox",
            2,
            None,
            Some(10_800),
            MessageFlags::empty().with(MessageFlags::SEEN),
        );
        let out_of_range = make_message(
            "m-old",
            "acc-1",
            "f1-inbox",
            3,
            Some(5_000),
            None,
            MessageFlags::empty(),
        );
        let sent_msg = make_message(
            "m-sent",
            "acc-1",
            "f1-sent",
            4,
            Some(10_600),
            None,
            MessageFlags::empty(),
        );
        let acc3_msg = make_message(
            "m-acc3",
            "acc-3",
            "f3-inbox",
            5,
            Some(10_700),
            None,
            MessageFlags::empty(),
        );

        for m in [&unread, &read_in_range, &out_of_range, &sent_msg, &acc3_msg] {
            message_dao::upsert_message(&pool, m).await.unwrap();
        }

        let svc = MessageService::new(pool.clone());

        // 1. With explicit allowed_account_ids = [acc-1, acc-2]
        let resp = svc
            .list_briefing_messages(
                BriefingQueryRequest {
                    account_ids: Vec::new(),
                    since_ms: Some(10_000),
                    until_ms: Some(11_000),
                    limit_per_account: Some(50),
                },
                &["acc-1".to_string(), "acc-2".to_string()],
            )
            .await
            .unwrap();

        assert!(!resp.using_all_local_accounts);
        assert_eq!(resp.covered_account_ids, vec!["acc-1"]);
        assert_eq!(resp.unsynced_account_ids, vec!["acc-2"]);
        assert_eq!(resp.excluded_unauthorized_count, 1);
        assert_eq!(resp.total_scanned, 3);
        let ids: Vec<_> = resp.messages.iter().map(|m| m.id.as_str()).collect();
        // Both read (internal_date fallback) and unread included, sorted newest first; Sent and old excluded.
        assert_eq!(ids, vec!["m-read", "m-unread"]);

        // 2. Strictly read-only: unread flag unchanged in DB
        let reread = message_dao::get_message(&pool, "m-unread")
            .await
            .unwrap()
            .unwrap();
        assert!(!reread.flags.contains(MessageFlags::SEEN));
        let reread_seen = message_dao::get_message(&pool, "m-read")
            .await
            .unwrap()
            .unwrap();
        assert!(reread_seen.flags.contains(MessageFlags::SEEN));

        // 3. When allowed_account_ids is empty, all local synced accounts are covered and flagged transparently
        let resp_all = svc
            .list_briefing_messages(
                BriefingQueryRequest {
                    account_ids: Vec::new(),
                    since_ms: Some(10_000),
                    until_ms: Some(11_000),
                    limit_per_account: Some(1),
                },
                &[],
            )
            .await
            .unwrap();
        assert!(resp_all.using_all_local_accounts);
        assert_eq!(resp_all.excluded_unauthorized_count, 0);
        assert_eq!(resp_all.covered_account_ids, vec!["acc-1", "acc-3"]);
        assert_eq!(resp_all.unsynced_account_ids, vec!["acc-2"]);
        // limit_per_account = 1 keeps only the newest message per account
        let ids_all: Vec<_> = resp_all.messages.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids_all, vec!["m-read", "m-acc3"]);
    }
}
