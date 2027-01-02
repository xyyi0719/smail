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

use std::collections::{HashMap, HashSet};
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
    /// 本次上传（或合并后云端总计）的账户数。
    pub account_count: usize,
    /// 本次勾选上传的本机账户数。
    pub uploaded_count: usize,
    /// 密文字节数。
    pub ciphertext_bytes: usize,
}

/// 选择性分组上传参数。
#[derive(Debug, Clone, Default)]
pub struct UploadOptions {
    /// 勾选要上传的邮箱（为空或 `None` 时默认上传本机全部带授权码账户）。
    pub selected_emails: Option<Vec<String>>,
    /// 邮箱（大小写不敏感）→ 分组名（`None` 或空串表示不分组）。
    pub account_groups: HashMap<String, Option<String>>,
    /// 用户显式维护的分组名列表。
    pub groups: Vec<String>,
    /// 为 `true` 时保留云端已有且不在本次上传列表中的其他账号（多设备增量同步互不覆盖）。
    pub merge_remote: bool,
    /// 可选的跨端应用设置快照（外观、阅读、通知、发信等非敏感偏好）。
    pub app_settings: Option<serde_json::Value>,
}

/// 远端云端备份里单个账号的**脱敏预览**（绝不含授权码）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRemoteAccountPreview {
    pub email: String,
    pub provider: String,
    pub display_name: Option<String>,
    pub group: Option<String>,
    pub exists_locally: bool,
}

/// 远端云端备份的分组与账号清单预览（绝不含授权码）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRemotePreview {
    pub exists: bool,
    pub updated_at_ms: Option<i64>,
    pub groups: Vec<String>,
    pub accounts: Vec<VaultRemoteAccountPreview>,
    pub has_app_settings: bool,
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
    /// 云端备份中的分组目录（便于本机同步分组结构）。
    pub groups: Vec<String>,
    /// 云端备份中各邮箱对应的分组名（小写邮箱 → 分组名）。
    pub account_groups: HashMap<String, String>,
    /// 云端备份中的跨端应用设置快照（旧版备份为 `None`）。
    pub app_settings: Option<serde_json::Value>,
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
        self.upload_with_options(dav, passphrase, device_id, now_ms, UploadOptions::default())
            .await
    }

    /// 预览远端 WebDAV 加密备份中的分组与具体邮箱列表（绝不向前端暴露授权码明文）。
    pub async fn preview_remote(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
    ) -> AppResult<VaultRemotePreview> {
        if passphrase.trim().is_empty() {
            return Err(AppError::Invalid("主密码不能为空".into()));
        }
        let Some(payload) = self.fetch_remote_payload(dav, passphrase).await? else {
            return Ok(VaultRemotePreview {
                exists: false,
                updated_at_ms: None,
                groups: Vec::new(),
                accounts: Vec::new(),
                has_app_settings: false,
            });
        };

        let existing = self.accounts.list().await?;
        let local_emails: HashSet<String> =
            existing.iter().map(|a| a.email.to_lowercase()).collect();

        let mut groups = payload.groups.clone();
        let mut accounts = Vec::with_capacity(payload.accounts.len());
        for acc in &payload.accounts {
            let group = normalize_group(acc.group.as_deref());
            if let Some(ref g) = group
                && !groups.iter().any(|x| x == g)
            {
                groups.push(g.clone());
            }
            accounts.push(VaultRemoteAccountPreview {
                email: acc.email.clone(),
                provider: acc.provider.clone(),
                display_name: acc.display_name.clone(),
                group,
                exists_locally: local_emails.contains(&acc.email.to_lowercase()),
            });
        }

        Ok(VaultRemotePreview {
            exists: true,
            updated_at_ms: Some(payload.updated_at_ms),
            groups,
            accounts,
            has_app_settings: payload.app_settings.is_some(),
        })
    }

    /// 支持分组、选择性勾选账号与远端合并的端到端加密上传。
    pub async fn upload_with_options(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
        device_id: &str,
        now_ms: i64,
        options: UploadOptions,
    ) -> AppResult<UploadSummary> {
        if passphrase.trim().is_empty() {
            return Err(AppError::Invalid("主密码不能为空".into()));
        }

        let accounts = self.accounts.list().await?;
        let selected_set: Option<HashSet<String>> = options
            .selected_emails
            .as_ref()
            .map(|list| list.iter().map(|e| e.trim().to_lowercase()).collect());

        let normalized_group_map: HashMap<String, Option<String>> = options
            .account_groups
            .iter()
            .map(|(k, v)| (k.trim().to_lowercase(), normalize_group(v.as_deref())))
            .collect();

        // 逐个从钥匙串取授权码。取不到的账户**跳过**——没有授权码的账户
        // 同步过去也没用（新设备上照样要重填），不如不污染载荷。
        let mut selected_vault_accounts = Vec::with_capacity(accounts.len());
        for account in &accounts {
            let lower = account.email.to_lowercase();
            if let Some(ref wanted) = selected_set
                && !wanted.contains(&lower)
            {
                continue;
            }
            let credential = match self.credentials.resolve_credential(account).await? {
                Some(secret) => secret.as_str().map(str::to_string).ok_or_else(|| {
                    AppError::Invalid(format!("账户 {} 的授权码不是合法文本", account.email))
                })?,
                None => {
                    tracing::debug!(account = %account.email, "无授权码，跳过同步该账户");
                    continue;
                }
            };
            let group = normalized_group_map.get(&lower).cloned().flatten();
            selected_vault_accounts.push(to_vault_account(account, credential, group));
        }

        let settings_only_allowed = options.merge_remote && options.app_settings.is_some();
        if selected_vault_accounts.is_empty() && !settings_only_allowed {
            return Err(AppError::Invalid(
                if selected_set.is_some() {
                    "所选账户均未保存授权码，请至少选择一个已配置授权码的账户"
                } else {
                    "没有任何带授权码的账户可同步"
                }
                .into(),
            ));
        }

        let uploaded_count = selected_vault_accounts.len();
        let mut merged_groups = options.groups.clone();
        let mut final_accounts: Vec<VaultAccount> = Vec::new();
        let mut final_app_settings = options.app_settings.clone();

        // 合并云端已有账号与未勾选的设置分区：保留另一台设备上传过的内容，防止互相冲掉。
        if options.merge_remote
            && let Ok(Some(remote_payload)) = self.fetch_remote_payload(dav, passphrase).await
        {
            final_app_settings =
                merge_app_settings(remote_payload.app_settings, final_app_settings);
            for g in remote_payload.groups {
                let trimmed = g.trim();
                if !trimmed.is_empty() && !merged_groups.iter().any(|x| x == trimmed) {
                    merged_groups.push(trimmed.to_string());
                }
            }
            let uploaded_lower: HashSet<String> = selected_vault_accounts
                .iter()
                .map(|a| a.email.to_lowercase())
                .collect();
            for mut remote_acc in remote_payload.accounts {
                let lower = remote_acc.email.to_lowercase();
                if uploaded_lower.contains(&lower) {
                    continue;
                }
                if let Some(updated_group) = normalized_group_map.get(&lower) {
                    remote_acc.group = updated_group.clone();
                }
                final_accounts.push(remote_acc);
            }
        }
        final_accounts.extend(selected_vault_accounts);
        if final_accounts.is_empty() && final_app_settings.is_none() {
            return Err(AppError::Invalid("没有可上传的账户或应用设置".into()));
        }

        let payload =
            VaultPayload::with_groups(final_accounts.clone(), merged_groups, now_ms, device_id)
                .with_app_settings(final_app_settings);
        let ciphertext = smail_vault::seal_payload(
            &payload,
            passphrase.as_bytes(),
            smail_vault::KdfParams::DEFAULT,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        let dav_owned = dav.clone();
        let bytes = ciphertext.clone();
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
            account_count: final_accounts.len(),
            uploaded_count,
            ciphertext_bytes: ciphertext.len(),
        })
    }

    async fn fetch_remote_payload(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
    ) -> AppResult<Option<VaultPayload>> {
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
            return Ok(None);
        };

        let payload =
            smail_vault::open_payload(&ciphertext, passphrase.as_bytes()).map_err(|e| match e {
                smail_vault::VaultError::Open => {
                    AppError::Invalid("主密码不对，或同步数据已损坏".into())
                }
                other => AppError::Invalid(other.to_string()),
            })?;
        Ok(Some(payload))
    }

    /// 从 WebDAV 下载并导入全部账户。
    pub async fn import(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
        now_ms: i64,
    ) -> AppResult<ImportSummary> {
        self.import_selected(dav, passphrase, now_ms, None).await
    }

    /// 从 WebDAV 下载并按需导入选中的云端账户（`selected_emails` 为 `None` 或空时导入全部）。
    pub async fn import_selected(
        &self,
        dav: &WebDavConfig,
        passphrase: &str,
        now_ms: i64,
        selected_emails: Option<Vec<String>>,
    ) -> AppResult<ImportSummary> {
        if passphrase.trim().is_empty() {
            return Err(AppError::Invalid("主密码不能为空".into()));
        }

        let Some(payload) = self.fetch_remote_payload(dav, passphrase).await? else {
            return Err(AppError::Invalid(
                "远端没有找到同步数据（可能还没上传过）".into(),
            ));
        };

        let wanted_set: Option<HashSet<String>> = selected_emails
            .as_ref()
            .map(|list| list.iter().map(|e| e.trim().to_lowercase()).collect());

        let existing = self.accounts.list().await?;
        let mut seen_emails: HashSet<String> =
            existing.iter().map(|a| a.email.to_lowercase()).collect();

        let mut imported = 0usize;
        let mut skipped_existing = Vec::new();
        let mut without_credential = Vec::new();
        let mut failed: Vec<String> = Vec::new();
        let mut account_groups: HashMap<String, String> = HashMap::new();
        let mut groups = payload.groups.clone();

        for vault_account in &payload.accounts {
            let lower = vault_account.email.to_lowercase();
            if let Some(g) = normalize_group(vault_account.group.as_deref()) {
                account_groups.insert(lower.clone(), g.clone());
                if !groups.iter().any(|x| x == &g) {
                    groups.push(g);
                }
            }
            if let Some(ref wanted) = wanted_set
                && !wanted.contains(&lower)
            {
                continue;
            }
            // 本机已有 / 本批已导入过同邮箱 → 跳过（不覆盖、不重复）。
            if !seen_emails.insert(lower) {
                skipped_existing.push(vault_account.email.clone());
                continue;
            }

            let request = match vault_to_new_account_request(vault_account) {
                Ok(r) => r,
                Err(error) => {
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
            groups,
            account_groups,
            app_settings: payload.app_settings,
        })
    }
}

fn normalize_group(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(32).collect())
}

/// 合并云端已有与本次新上传的 `app_settings` JSON：
/// 未勾选的分区保留云端原值，只覆盖本次新上传的字段。
fn merge_app_settings(
    remote: Option<serde_json::Value>,
    incoming: Option<serde_json::Value>,
) -> Option<serde_json::Value> {
    match (remote, incoming) {
        (r, None) => r,
        (None, i) => i,
        (Some(serde_json::Value::Object(mut base)), Some(serde_json::Value::Object(patch))) => {
            for (k, v) in patch {
                base.insert(k, v);
            }
            Some(serde_json::Value::Object(base))
        }
        (_, i) => i,
    }
}

/// 本地 `Account` → 载荷条目（带上明文授权码与可选分组名）。
fn to_vault_account(account: &Account, credential: String, group: Option<String>) -> VaultAccount {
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
        poll_interval_secs: if account.poll_interval_secs > 0 {
            account.poll_interval_secs
        } else {
            300
        },
        signature_html: account.signature_html.clone(),
        group,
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
            group: None,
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
        let exported = to_vault_account(&account, "secret".into(), None);
        assert_eq!(exported.poll_interval_secs, 300);
    }
}
