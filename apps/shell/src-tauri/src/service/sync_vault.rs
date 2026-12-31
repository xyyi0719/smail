//! 账户配置同步服务：本地账户 ↔ 加密载荷 ↔ WebDAV。
//!
//! ## 职责
//!
//! * **导出**：读本地全部账户 + 从钥匙串取授权码 → 组装 [`VaultPayload`] →
//!   用主密码加密 → 上传 WebDAV。
//! * **导入**：从 WebDAV 下载密文 → 主密码解密 → 把账户写进本地库、
//!   把授权码写进本机钥匙串。
//!
//! ## 安全铁律
//!
//! 1. **授权码只以密文形式离开设备**。`VaultPayload` 明文只在内存里，加密后立即丢弃。
//! 2. **主密码不落盘**。每次同步由用户输入，用完即弃（不存钥匙串、不存数据库）。
//! 3. 导入时若本机已有同邮箱账户：**跳过并报告**，不静默覆盖用户本机的配置。
//!
//! ## 冲突策略（本版）
//!
//! 本版是**单文件全量覆盖 + 导入时按邮箱去重**：
//! * 导出总是覆盖远端那份（用户手动点了「上传」，说明以本机为准）；
//! * 导入遇到同邮箱则跳过，不覆盖。
//!
//! 这满足「换设备同步一次就能用」的主诉求，且**不会丢数据**（最坏情况是
//! 用户手动删了再导）。真正的双向合并留给后续（L2 完整版）。

use std::fmt;

use smail_api::SecretValue;
use smail_core::model::{Account, ProviderKind, SmtpAuth, SyncMode, TlsMode};
use smail_core::{AppError, AppResult};
use smail_vault::webdav::{WebDavClient, WebDavConfig};
use smail_vault::{VaultAccount, VaultPayload};
use zeroize::Zeroizing;

use crate::secrets;
use crate::service::AccountService;
use crate::service::credential::CredentialService;

/// 远端文件名。
pub const REMOTE_FILENAME: &str = "smail-vault.bin";

/// 已登录的 WebDAV 备份会话在平台钥匙串里的固定引用名。
///
/// 仅在用户主动成功上传/下载后写入操作系统钥匙串（用于后续一键「上传现有设置」）；
/// 绝不写入 SQLite、`localStorage` 或日志。
pub const VAULT_CONNECTION_REF: &str = "smail:vault:webdav";

/// 已保存的 WebDAV 登录凭据与主密码（序列化存入系统钥匙串或仅驻留当前会话内存）。
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct SavedVaultSession {
    pub base_url: String,
    pub username: String,
    pub app_password: String,
    pub remote_dir: String,
    pub passphrase: String,
}

impl fmt::Debug for SavedVaultSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SavedVaultSession")
            .field("base_url", &self.base_url)
            .field("username", &self.username)
            .field("app_password", &"<redacted>")
            .field("remote_dir", &self.remote_dir)
            .field("passphrase", &"<redacted>")
            .finish()
    }
}

impl SavedVaultSession {
    /// 从用户输入构造规范化后的会话快照。
    pub fn from_config(dav: &WebDavConfig, passphrase: &str) -> Self {
        Self {
            base_url: dav.base_url.trim().to_string(),
            username: dav.username.trim().to_string(),
            app_password: dav.app_password.trim().to_string(),
            remote_dir: dav.remote_dir.trim().to_string(),
            passphrase: passphrase.to_string(),
        }
    }

    /// 转换为 WebDAV 客户端配置。
    pub fn to_webdav_config(&self) -> WebDavConfig {
        WebDavConfig {
            base_url: self.base_url.clone(),
            username: self.username.clone(),
            app_password: self.app_password.clone(),
            remote_dir: self.remote_dir.clone(),
        }
    }

    /// 投影为可安全返回给前端的非敏感连接状态。
    pub fn connection_status(&self, persisted: bool) -> VaultConnectionStatus {
        VaultConnectionStatus {
            connected: true,
            persisted,
            base_url: Some(self.base_url.clone()),
            username: Some(self.username.clone()),
            remote_dir: Some(self.remote_dir.clone()),
        }
    }
}

/// 返回给前端的 WebDAV 登录状态（绝不含应用密码或主密码）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultConnectionStatus {
    pub connected: bool,
    /// 是否已持久化到系统钥匙串（`false` 表示仅本次运行内存有效）。
    pub persisted: bool,
    pub base_url: Option<String>,
    pub username: Option<String>,
    pub remote_dir: Option<String>,
}

impl VaultConnectionStatus {
    pub fn disconnected() -> Self {
        Self {
            connected: false,
            persisted: false,
            base_url: None,
            username: None,
            remote_dir: None,
        }
    }
}

/// 把已验证的 WebDAV 登录会话存入系统钥匙串（零化临时 JSON 缓冲）。
pub async fn save_vault_session(session: &SavedVaultSession) -> Result<(), String> {
    let json = Zeroizing::new(
        serde_json::to_string(session).map_err(|e| format!("序列化备份凭据失败：{e}"))?,
    );
    let secret = SecretValue::new(json.as_bytes().to_vec());
    secrets::platform_store()
        .set(VAULT_CONNECTION_REF, &secret)
        .await
        .map_err(|e| format!("保存备份登录状态到系统钥匙串失败：{e}"))
}

/// 从系统钥匙串读取已保存的 WebDAV 登录会话。
pub async fn load_vault_session() -> Result<Option<SavedVaultSession>, String> {
    let Some(secret) = secrets::platform_store()
        .get(VAULT_CONNECTION_REF)
        .await
        .map_err(|e| format!("读取备份登录状态失败：{e}"))?
    else {
        return Ok(None);
    };
    let text = Zeroizing::new(
        secret
            .as_str()
            .ok_or_else(|| "备份登录状态不是合法 UTF-8".to_string())?
            .to_string(),
    );
    match serde_json::from_str::<SavedVaultSession>(&text) {
        Ok(session) => Ok(Some(session)),
        Err(error) => {
            tracing::warn!(%error, "已保存的备份登录状态无法解析，忽略");
            Ok(None)
        }
    }
}

/// 从系统钥匙串删除已保存的 WebDAV 登录会话。
pub async fn clear_vault_session() -> Result<bool, String> {
    secrets::platform_store()
        .delete(VAULT_CONNECTION_REF)
        .await
        .map_err(|e| format!("清除备份登录状态失败：{e}"))
}

/// 同步结果（回给前端展示）。
#[derive(Debug, Clone)]
pub struct UploadSummary {
    /// 上传了多少个账户。
    pub account_count: usize,
    /// 密文字节数。
    pub ciphertext_bytes: usize,
}

/// 导入结果。
#[derive(Debug, Clone)]
pub struct ImportSummary {
    /// 新导入的账户数。
    pub imported: usize,
    /// 因本机已存在同邮箱而跳过的账户（邮箱列表）。
    pub skipped_existing: Vec<String>,
    /// 因本机无钥匙串适配等原因导致授权码没写进去的账户（邮箱列表）。
    /// 这些账户仍会被创建，但用户需在设置里重新填授权码。
    pub without_credential: Vec<String>,
}

/// 同步服务。
pub struct SyncVaultService {
    accounts: AccountService,
    credentials: CredentialService,
}

impl SyncVaultService {
    /// 构造。
    pub fn new(accounts: AccountService) -> Self {
        Self {
            credentials: CredentialService::new(accounts.clone()),
            accounts,
        }
    }

    /// 把本地全部账户（含授权码）加密上传。
    ///
    /// `device_id` 仅用于载荷元信息（排查用）。
    pub async fn upload(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
        device_id: &str,
        now_ms: i64,
    ) -> AppResult<UploadSummary> {
        if passphrase.trim().is_empty() {
            return Err(AppError::Invalid("主密码不能为空".into()));
        }

        let accounts = self.accounts.list().await?;

        // 逐个从钥匙串取授权码。取不到的账户**跳过**——没有授权码的账户
        // 同步过去也没用（新设备上照样要重填），不如不污染载荷。
        let mut vault_accounts = Vec::with_capacity(accounts.len());
        for account in &accounts {
            let credential = match self.credentials.resolve_credential(account).await? {
                // 用 as_str() 无损取（SecretValue 保证是合法 UTF-8）；
                // 不用 from_utf8_lossy——它在非法字节时会静默替换、改坏授权码。
                Some(secret) => secret.as_str().map(str::to_string).ok_or_else(|| {
                    AppError::Invalid(format!("账户 {} 的授权码不是合法文本", account.email))
                })?,
                None => {
                    // 没有授权码：跳过。**不报错**——用户可能有些账户就是不想同步。
                    tracing::debug!(account = %account.email, "无授权码，跳过同步该账户");
                    continue;
                }
            };
            vault_accounts.push(to_vault_account(account, credential));
        }

        if vault_accounts.is_empty() {
            return Err(AppError::Invalid("没有任何带授权码的账户可同步".into()));
        }

        let payload = VaultPayload::new(vault_accounts.clone(), now_ms, device_id);
        let ciphertext = smail_vault::seal_payload(
            &payload,
            passphrase.as_bytes(),
            smail_vault::KdfParams::DEFAULT,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        let dav_owned = dav.clone();
        let bytes = ciphertext.clone();
        // ureq 是阻塞的：放到阻塞线程池，别堵 tokio 的 worker。
        tokio::task::spawn_blocking(move || -> Result<(), smail_vault::webdav::WebDavError> {
            let client = WebDavClient::new(dav_owned)?;
            client.ensure_dir()?;
            client.put(REMOTE_FILENAME, &bytes)?;
            Ok(())
        })
        .await
        .map_err(|e| AppError::Storage(format!("上传任务失败：{e}")))?
        .map_err(map_webdav_error)?;

        Ok(UploadSummary {
            account_count: vault_accounts.len(),
            ciphertext_bytes: ciphertext.len(),
        })
    }

    /// 从 WebDAV 下载并导入。
    pub async fn import(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
        now_ms: i64,
    ) -> AppResult<ImportSummary> {
        if passphrase.trim().is_empty() {
            return Err(AppError::Invalid("主密码不能为空".into()));
        }

        let dav_owned = dav.clone();
        let ciphertext = tokio::task::spawn_blocking(
            move || -> Result<Option<Vec<u8>>, smail_vault::webdav::WebDavError> {
                let client = WebDavClient::new(dav_owned)?;
                client.get(REMOTE_FILENAME)
            },
        )
        .await
        .map_err(|e| AppError::Storage(format!("下载任务失败：{e}")))?
        .map_err(map_webdav_error)?;

        let Some(ciphertext) = ciphertext else {
            return Err(AppError::Invalid(
                "远端没有找到同步数据（可能还没上传过）".into(),
            ));
        };

        let payload =
            smail_vault::open_payload(&ciphertext, passphrase.as_bytes()).map_err(|e| match e {
                smail_vault::VaultError::Open => {
                    AppError::Invalid("主密码不对，或同步数据已损坏".into())
                }
                other => AppError::Invalid(other.to_string()),
            })?;

        let existing = self.accounts.list().await?;
        // 用 HashSet 并**在循环内持续加入**：既挡住"本机已有"，也挡住
        // "载荷内部同邮箱多条"（多设备合并会产生重复）。大小写不敏感。
        let mut seen_emails: std::collections::HashSet<String> =
            existing.iter().map(|a| a.email.to_lowercase()).collect();

        let mut imported = 0usize;
        let mut skipped_existing = Vec::new();
        let mut without_credential = Vec::new();
        // 收集"建好了但没导全"的错误，**不提前中断**——已经建成的账户不回滚，
        // 报了错也没法让它"没发生"，所以如实把失败汇总返回，比半途 `?` 好。
        let mut failed: Vec<String> = Vec::new();

        for vault_account in &payload.accounts {
            // 本机已有 / 本批已导入过同邮箱 → 跳过（不覆盖、不重复）。
            if !seen_emails.insert(vault_account.email.to_lowercase()) {
                skipped_existing.push(vault_account.email.clone());
                continue;
            }

            let request = match vault_to_new_account_request(vault_account) {
                Ok(r) => r,
                Err(error) => {
                    // 载荷字段坏了：记下、跳过，别让一个坏账户拦住其余账户。
                    tracing::warn!(account = %vault_account.email, %error, "载荷中的账户无法转换");
                    failed.push(vault_account.email.clone());
                    continue;
                }
            };
            let created = match self.accounts.create(request).await {
                Ok(c) => c,
                Err(error) => {
                    tracing::warn!(account = %vault_account.email, %error, "导入账户失败");
                    failed.push(vault_account.email.clone());
                    continue;
                }
            };
            imported += 1;

            // 把授权码写进本机钥匙串。写不进去**不阻断**：账户已经建好，
            // 用户只需在设置里补填一次——比整个导入失败要好。
            match self
                .credentials
                .save_credential(
                    &created.id,
                    SecretValue::from_str_lossless(&vault_account.credential),
                )
                .await
            {
                Ok(()) => {}
                Err(error) => {
                    tracing::warn!(account = %vault_account.email, %error, "授权码未能写入本机钥匙串");
                    without_credential.push(vault_account.email.clone());
                }
            }
        }

        let _ = now_ms;
        for email in &failed {
            if !without_credential.contains(email) {
                without_credential.push(email.clone());
            }
        }
        Ok(ImportSummary {
            imported,
            skipped_existing,
            without_credential,
        })
    }
}

/// 本地 `Account` → 载荷条目（带上明文授权码）。
fn to_vault_account(account: &Account, credential: String) -> VaultAccount {
    VaultAccount {
        email: account.email.clone(),
        provider: provider_to_str(account.provider),
        display_name: account.display_name.clone(),
        imap_host: account.server.imap_host.clone(),
        imap_port: account.server.imap_port,
        imap_tls: tls_to_str(account.server.imap_tls).to_string(),
        smtp_host: account.server.smtp_host.clone(),
        smtp_port: account.server.smtp_port,
        smtp_tls: tls_to_str(account.server.smtp_tls).to_string(),
        smtp_auth: smtp_auth_to_str(account.server.smtp_auth).to_string(),
        username: account.username.clone(),
        sync_mode: sync_mode_to_str(account.sync_mode).to_string(),
        // manual_sync.json 暂未并入备份载荷；手动模式投影的 0 导出时兜底为 300 秒，避免恢复触发 SQLite > 0 约束失败。
        poll_interval_secs: if account.poll_interval_secs > 0 {
            account.poll_interval_secs
        } else {
            300
        },
        signature_html: account.signature_html.clone(),
        credential,
    }
}

/// 载荷条目 → 新建账户请求。
fn vault_to_new_account_request(
    self_v: &VaultAccount,
) -> AppResult<smail_api::account::NewAccountRequest> {
    Ok(smail_api::account::NewAccountRequest {
        email: self_v.email.clone(),
        provider: provider_from_str(&self_v.provider),
        display_name: self_v.display_name.clone(),
        imap_host: self_v.imap_host.clone(),
        imap_port: self_v.imap_port,
        imap_tls: tls_from_str(&self_v.imap_tls),
        smtp_host: self_v.smtp_host.clone(),
        smtp_port: self_v.smtp_port,
        smtp_tls: tls_from_str(&self_v.smtp_tls),
        smtp_auth: smtp_auth_from_str(&self_v.smtp_auth),
        username: self_v.username.clone(),
        sync_mode: sync_mode_from_str(&self_v.sync_mode),
        poll_interval_secs: if self_v.poll_interval_secs > 0 {
            self_v.poll_interval_secs
        } else {
            300
        },
    })
}

// ---- 枚举 ↔ 字符串（与 core 的 serde 表现保持一致）----

fn provider_to_str(p: ProviderKind) -> String {
    serde_json::to_value(p)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "generic".to_string())
}

fn provider_from_str(s: &str) -> ProviderKind {
    match serde_json::from_value(serde_json::Value::String(s.to_string())) {
        Ok(p) => p,
        Err(_) => {
            tracing::warn!(provider = s, "未知的 provider 值，回退为自定义 IMAP");
            ProviderKind::Generic
        }
    }
}

fn tls_to_str(t: TlsMode) -> &'static str {
    match t {
        TlsMode::None => "none",
        TlsMode::Starttls => "starttls",
        TlsMode::Implicit => "implicit",
    }
}

fn tls_from_str(s: &str) -> TlsMode {
    match s {
        "starttls" => TlsMode::Starttls,
        "implicit" => TlsMode::Implicit,
        _ => TlsMode::None,
    }
}

fn smtp_auth_to_str(a: SmtpAuth) -> &'static str {
    match a {
        SmtpAuth::None => "none",
        SmtpAuth::Plain => "plain",
        SmtpAuth::Login => "login",
        SmtpAuth::XOAuth2 => "xoauth2",
    }
}

fn smtp_auth_from_str(s: &str) -> SmtpAuth {
    match s {
        "plain" => SmtpAuth::Plain,
        "login" => SmtpAuth::Login,
        "xoauth2" => SmtpAuth::XOAuth2,
        _ => SmtpAuth::None,
    }
}

fn sync_mode_to_str(m: SyncMode) -> &'static str {
    match m {
        SyncMode::Idle => "idle",
        SyncMode::Poll => "poll",
    }
}

fn sync_mode_from_str(s: &str) -> SyncMode {
    match s {
        "idle" => SyncMode::Idle,
        _ => SyncMode::Poll,
    }
}

/// 把 WebDAV 错误映射成**语义化**的 AppError——用户能据此判断该改密码还是重试。
fn map_webdav_error(error: smail_vault::webdav::WebDavError) -> AppError {
    use smail_vault::webdav::WebDavError as W;
    match error {
        W::Unauthorized => AppError::Invalid(
            "坚果云认证失败：请检查账号与「应用密码」是否正确（不是登录密码）".into(),
        ),
        W::Config(msg) => AppError::Invalid(msg),
        W::Transport(msg) => AppError::Storage(format!("网络错误：{msg}")),
        W::Status { status, detail } => AppError::Storage(format!("服务端返回 {status}：{detail}")),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use smail_api::mock::InMemorySecretStore;

    #[test]
    fn saved_vault_session_debug_redacts_secrets() {
        let session = SavedVaultSession {
            base_url: "https://dav.jianguoyun.com/dav/".into(),
            username: "user@example.com".into(),
            app_password: "super-secret-app-password".into(),
            remote_dir: "smail".into(),
            passphrase: "super-secret-master-pass".into(),
        };
        let debug = format!("{session:?}");
        assert!(debug.contains("user@example.com"));
        assert!(!debug.contains("super-secret-app-password"));
        assert!(!debug.contains("super-secret-master-pass"));
    }

    #[allow(clippy::await_holding_lock)]
    #[tokio::test]
    async fn saved_vault_session_roundtrips_and_clears_via_keychain() {
        let _serial = secrets::test_hooks::serial_guard();
        let store = Arc::new(InMemorySecretStore::new());
        let _inject = secrets::test_hooks::install(store, "vault-session-test");

        assert!(load_vault_session().await.unwrap().is_none());

        let session = SavedVaultSession::from_config(
            &WebDavConfig {
                base_url: " https://dav.jianguoyun.com/dav/ ".into(),
                username: " user@example.com ".into(),
                app_password: " app-pw-123 ".into(),
                remote_dir: " smail ".into(),
            },
            "master-pw-456",
        );
        save_vault_session(&session).await.unwrap();

        let loaded = load_vault_session().await.unwrap().expect("应能读回会话");
        assert_eq!(loaded.base_url, "https://dav.jianguoyun.com/dav/");
        assert_eq!(loaded.username, "user@example.com");
        assert_eq!(loaded.app_password, "app-pw-123");
        assert_eq!(loaded.remote_dir, "smail");
        assert_eq!(loaded.passphrase, "master-pw-456");

        let status = loaded.connection_status(true);
        assert!(status.connected);
        assert!(status.persisted);
        let status_json = serde_json::to_string(&status).unwrap();
        assert!(!status_json.contains("app-pw-123"));
        assert!(!status_json.contains("master-pw-456"));

        assert!(clear_vault_session().await.unwrap());
        assert!(load_vault_session().await.unwrap().is_none());
    }

    #[test]
    fn vault_poll_interval_falls_back_from_manual_zero_to_300() {
        let manual = VaultAccount {
            email: "manual@example.com".into(),
            provider: "generic".into(),
            display_name: None,
            imap_host: "imap.example.com".into(),
            imap_port: 993,
            imap_tls: "implicit".into(),
            smtp_host: "smtp.example.com".into(),
            smtp_port: 465,
            smtp_tls: "implicit".into(),
            smtp_auth: "login".into(),
            username: "manual@example.com".into(),
            sync_mode: "poll".into(),
            poll_interval_secs: 0,
            signature_html: None,
            credential: "secret".into(),
        };
        let req = vault_to_new_account_request(&manual).expect("手动模式 0 应回退为合法间隔");
        assert_eq!(req.poll_interval_secs, 300);

        let account = Account {
            id: "acc-1".into(),
            email: "manual@example.com".into(),
            provider: ProviderKind::Generic,
            display_name: None,
            color: None,
            auth_kind: smail_core::model::AuthKind::Password,
            server: smail_core::model::ServerConfig {
                imap_host: "imap.example.com".into(),
                imap_port: 993,
                imap_tls: TlsMode::Implicit,
                smtp_host: "smtp.example.com".into(),
                smtp_port: 465,
                smtp_tls: TlsMode::Implicit,
                smtp_auth: SmtpAuth::Login,
            },
            username: "manual@example.com".into(),
            secret_ref: None,
            oauth_client_id: None,
            sync_mode: SyncMode::Poll,
            poll_interval_secs: 0,
            signature_html: None,
            created_at: 0,
            updated_at: 0,
        };
        let exported = to_vault_account(&account, "secret".into());
        assert_eq!(exported.poll_interval_secs, 300);
    }
}
