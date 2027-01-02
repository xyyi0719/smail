//! Tauri Command 层。
//!
//! 约定：
//! * 只做 **参数校验 → 调用领域服务 → 返回 DTO**；
//! * 不写业务逻辑（业务逻辑属于 `src/service/`）；
//! * **状态提交后才发事件**（见 [ARCHITECTURE §1.6](../../../../docs/ARCHITECTURE.md)。

use serde::Serialize;
use smail_api::NewAccountRequest;
use smail_api::SecretValue;
use smail_core::AppError;
use smail_core::AppEvent;
use smail_core::model::{Account, MailOperation, Message, OperationState, SyncState};
use smail_store::dao::operation as operation_dao;
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::service::AttachmentDownload;
use crate::service::compose::{DraftDetail, DraftDto, DraftInput, SendResult};
use crate::service::credential::CredentialService;
use crate::service::current_time_ms;
use crate::service::dkim::{DkimConfigDto, DkimConfigInput, DkimService};
use crate::service::message::SearchHitDto;
use crate::service::message::{FolderDto, MessageBodyView, MessageFlag};
use crate::state::AppState;

/// 应用基本信息，供前端做环境探测与"关于"页。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// 产品名。
    pub name: &'static str,
    /// 版本号。
    pub version: &'static str,
    /// 运行平台。
    pub platform: &'static str,
    /// 数据目录（前端只用于展示，不允许写入）。
    pub data_dir: Option<String>,
}

/// 返回应用基本信息。
#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        name: "Smail",
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        data_dir: Some(state.data_dir.display().to_string()),
    }
}

/// 写信侧的附件上限，供前端校验时**直接取用**而不是自己抄一遍。
///
/// 三个数字都从 `smail_core::attachment` 读：那份常量是唯一事实来源
/// （发信校验在 `service::compose`，收信侧的落盘上限也在用它）。
/// 前端如果把数字写死，就会出现「前端放行 20 MiB、后端只收 18 MiB、
/// 用户点发送才被拒」这类事故——所以这里**不重写数字，只转发**。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentLimits {
    /// 单个附件的字节上限。
    pub max_attachment_bytes: u64,
    /// 一封信的附件个数上限。
    pub max_attachments_per_message: usize,
    /// 一封信的附件总字节上限（18 MiB——不是直觉上的 20 MiB，见常量注释）。
    pub max_total_attachment_bytes: u64,
}

/// 返回附件上限（发明细用，不需要任何状态）。
#[tauri::command]
pub fn attachment_limits() -> AttachmentLimits {
    use smail_core::attachment::{
        MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, MAX_TOTAL_ATTACHMENT_BYTES,
    };
    AttachmentLimits {
        max_attachment_bytes: MAX_ATTACHMENT_BYTES,
        max_attachments_per_message: MAX_ATTACHMENTS_PER_MESSAGE,
        max_total_attachment_bytes: MAX_TOTAL_ATTACHMENT_BYTES,
    }
}

/// 列出已配置的账户。
///
/// 数据来自 SQLite，不是硬编码的空列表。
#[tauri::command]
pub async fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, String> {
    state.accounts.list().await.map_err(|e| user_error(&e))
}

/// 新增一个账户。
///
/// 凭据（P0 尚无平台钥匙串）不在这条链路上，详见
/// [`smail_api::NewAccountRequest`]。
#[tauri::command]
pub async fn create_account<R: Runtime>(
    state: State<'_, AppState>,
    app: AppHandle<R>,
    request: NewAccountRequest,
) -> Result<Account, String> {
    // 服务层先校验再落库：校验失败时库里不会留下半条记录。
    let account = state
        .accounts
        .create(request)
        .await
        .map_err(|e| user_error(&e))?;

    // 提交成功后才发事件。
    let event = AppEvent::AccountAdded {
        account: account.clone(),
    };
    app.emit(event.name(), &event).map_err(|e| e.to_string())?;

    Ok(account)
}

/// 删除一个账户。返回是否真的删掉了。
#[tauri::command]
pub async fn delete_account<R: Runtime>(
    state: State<'_, AppState>,
    app: AppHandle<R>,
    id: String,
) -> Result<bool, String> {
    let deleted = state
        .accounts
        .delete(&id)
        .await
        .map_err(|e| user_error(&e))?;

    if deleted {
        // 先停后台同步：账户行都没了，actor 再跑一轮只会报「账户不存在」。
        // `stop` 对一个没被调度的账户是幂等的（直接返回），不用先查。
        let _ = state.scheduler.stop(&id);
        state.forget_credential(&id);
        // DKIM 私钥在另一条钥匙串条目里（`smail:dkim:<id>`），
        // 账户行删掉之后它就是孤儿了，一并清掉。
        let _ = DkimService::new(state.accounts.clone())
            .clear(state.pool(), &id)
            .await;

        let event = AppEvent::AccountRemoved { account_id: id };
        app.emit(event.name(), &event).map_err(|e| e.to_string())?;
    }

    Ok(deleted)
}

/// 更新已添加账户的自动收信间隔（秒）。
///
/// * `0` 表示手动模式（仅点击收件箱或快捷键触发同步，停止后台定时轮询）；
/// * `60..=86_400` 表示后台轮询间隔（秒），立即重启调度器使其生效。
#[tauri::command]
pub async fn update_account_sync_interval<R: Runtime>(
    state: State<'_, AppState>,
    app: AppHandle<R>,
    id: String,
    poll_interval_secs: i32,
) -> Result<Account, String> {
    let updated = state
        .accounts
        .update_poll_interval(&id, poll_interval_secs)
        .await
        .map_err(|e| user_error(&e))?;

    let _ = state.scheduler.stop(&id);
    if crate::service::account::should_auto_schedule(&updated)
        && (state.credential(&id).is_some() || updated.secret_ref.is_some())
        && let Err(error) = state.scheduler.start(updated.clone())
    {
        tracing::warn!(
            account = %updated.email,
            %error,
            "更新收信间隔后重启后台同步失败"
        );
    }

    let event = AppEvent::AccountUpdated {
        account: updated.clone(),
    };
    app.emit(event.name(), &event).map_err(|e| e.to_string())?;

    Ok(updated)
}

/// 同步结果（给前端看的）。
///
/// Command 层定义自己的响应形状，不让 `smail-sync` 依赖 serde。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    /// 同步了几个文件夹。
    pub folders: usize,
    /// 新拉到多少封（全部文件夹汇总）。
    pub added: usize,
    /// 服务器已删、清掉多少封。
    pub removed: usize,
    /// 收件箱（INBOX）真实新增封数（排除首次同步与 epoch 切换）。
    pub inbox_added: usize,
}

/// 同步一个账户的全部文件夹。
///
/// `credential` 是 IMAP 授权码：
///
/// * **传了** → 记进**内存**（本次会话用），并继续同步；
/// * **没传** → 去**平台钥匙串**里取这个账户保存过的授权码；
/// * 两处都没有 → 报错，提示用户先同步一次。
///
/// 授权码在任何情况下都**不落盘进数据库**、**不进日志**、**不回显**。
#[tauri::command]
pub async fn sync_account<R: Runtime>(
    state: State<'_, AppState>,
    app: AppHandle<R>,
    account_id: String,
    credential: Option<String>,
) -> Result<SyncResult, String> {
    let account = state
        .accounts
        .get(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;

    // 传了凭据就记进内存，供后续的「按需拉正文」「回写标记」用。
    if let Some(raw) = credential {
        state.remember_credential(&account_id, SecretValue::new(raw.into_bytes()));
    } else {
        // 用户主动点击「立即同步 / 重试」时，解除该账户此前因取消钥匙串弹窗触发的熔断。
        crate::secrets::reset_keychain_access_backoff(Some(&account_id));
    }

    // 内存里没有就去平台钥匙串取。两处都没有 → 这个账户还没保存授权码。
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Err("这个账户还没保存授权码，请先同步一次".to_string());
    };

    // 拿到授权码之后，把这个账户交给后台调度器（幂等：已在跑就只叫醒一次）。
    //
    // 为什么放在这里：这是「用户第一次给出可用凭据」的时点。
    // 没有授权码的账户在后台只能一直失败，不如等这一刻。
    ensure_scheduled(&state, &account);

    // 先报「连接中」。
    let event = AppEvent::SyncStateChanged {
        account_id: account_id.clone(),
        folder_id: None,
        state: SyncState::Connecting,
    };
    let _ = app.emit(event.name(), &event);

    let result = state
        .sync
        .sync_account(&account, &credential, current_time_ms())
        .await;

    let event = AppEvent::SyncStateChanged {
        account_id: account_id.clone(),
        folder_id: None,
        state: match &result {
            Ok(_) => SyncState::Idle,
            Err(_) => SyncState::Failed,
        },
    };
    let _ = app.emit(event.name(), &event);

    result
        .map(|summary| {
            let inbox_added = crate::notify::inbox_added(&summary.reports).unwrap_or(0);
            if inbox_added > 0 {
                crate::notify::notify_new_mail(
                    &app,
                    &account.id,
                    &account.email,
                    &summary.reports,
                    crate::notify::NewMailSource::Manual,
                );
            } else {
                #[cfg(desktop)]
                crate::tray::reset_status_if_new_mail(&app);
            }
            SyncResult {
                folders: summary.folders,
                added: summary.added,
                removed: summary.removed,
                inbox_added,
            }
        })
        .map_err(|e| user_error(&e))
}

/// 列出某账户的全部文件夹。
#[tauri::command]
pub async fn list_folders(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<FolderDto>, String> {
    state
        .messages
        .list_folders(&account_id)
        .await
        .map_err(|e| user_error(&e))
}

#[tauri::command]
pub async fn list_folder_counts(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<std::collections::HashMap<String, crate::service::FolderCountDto>, String> {
    state
        .messages
        .list_folder_counts(&account_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 列出某账户跨全部文件夹的星标邮件（含本地尚未推上服务器的星标意图）。
#[tauri::command]
pub async fn list_starred_messages(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<Message>, String> {
    state
        .messages
        .list_starred_messages(&account_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 列出某文件夹里的邮件。
///
/// 返回前会把该文件夹**未完结**的标记意图叠到服务器快照上：
/// 用户点完星标，界面立刻就变。**这只是显示层**——
/// 服务器还没确认，界面应当把它显示成「待提交」。
#[tauri::command]
pub async fn list_messages(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
) -> Result<Vec<Message>, String> {
    state
        .messages
        .list_messages(&account_id, &folder_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 打开一封邮件：本地有正文就直接返回，没有就**按需**去服务器拉。
///
/// 拉正文用 `BODY.PEEK[]`——**不置** `\Seen`
/// （「看正文」不等于「标记已读」）。
#[tauri::command]
pub async fn open_message(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uid: i64,
    allow_remote_images: Option<bool>,
) -> Result<Option<MessageBodyView>, String> {
    let allow_remote = allow_remote_images.unwrap_or(false);
    // 先在本地找这封邮件。
    //
    // 本地**根本没有**它 → 返回 None（「没这封邮件」与「拉失败」是两回事）。
    let Some(_message) = state
        .messages
        .get_message(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?
    else {
        return Ok(None);
    };

    // 本地有正文 → 直接返回（**HTML 已消毒**）。
    //
    // 已下载的内联图片在这里换成 `data:`；默认拦截远程图片，仅在用户显式放行时输出 `<img>`。
    // 若是旧版本落库的邮件且仍含有未解析的 `cid:` 内联图片，则本会话尝试静默重拉一次
    // （`BODY.PEEK[]` 不改已读状态），失败时平滑回退到现有缓存正文。
    if let Some(body) = state
        .messages
        .get_body(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?
    {
        let images = state.attachments.inline_images(&body.message_id).await;
        let needs_cid_refresh = body
            .html_raw
            .as_deref()
            .is_some_and(|raw| contains_unresolved_cid_image(raw, &images));
        if needs_cid_refresh
            && state.mark_cid_refresh_attempted(&body.message_id)
            && let Ok(Some(refreshed)) =
                try_refetch_body(&state, &account_id, &folder_id, uid).await
        {
            let refreshed_images = state.attachments.inline_images(&refreshed.message_id).await;
            return Ok(Some(MessageBodyView::from_domain_with_options(
                refreshed,
                &refreshed_images,
                allow_remote,
            )));
        }
        return Ok(Some(MessageBodyView::from_domain_with_options(
            body,
            &images,
            allow_remote,
        )));
    }

    // 有邮件但没正文 → **按需**去服务器拉。需要凭据与连接。
    let account = state
        .accounts
        .get(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;

    // 内存里没有就去平台钥匙串取。
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Err("这个账户还没保存授权码，请先同步一次".to_string());
    };

    let mut session = state
        .sync
        .connect(&account, &credential)
        .await
        .map_err(|e| format!("连接或登录失败: {}", user_error(&e)))?;

    // 需要 epoch 才能定位邮件。
    let folder = state
        .messages
        .list_folders(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .into_iter()
        .find(|folder| folder.id == folder_id)
        .ok_or_else(|| "文件夹不存在".to_string())?;
    let uidvalidity = folder
        .uidvalidity
        .ok_or_else(|| "该文件夹还没同步过，不知道 epoch".to_string())?;

    smail_sync::fetch_body(
        state.pool(),
        &mut session,
        &account_id,
        &folder_id,
        &folder.raw_name,
        uid,
        uidvalidity,
    )
    .await
    .map_err(|e| user_error(&e))?;

    if let Some(body) = state
        .messages
        .get_body(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?
    {
        let images = state.attachments.inline_images(&body.message_id).await;
        return Ok(Some(MessageBodyView::from_domain_with_options(
            body,
            &images,
            allow_remote,
        )));
    }
    Ok(None)
}

/// 检查原始 HTML 中是否仍残留未匹配本地 `inline_images` 的 `cid:` 图片引用。
fn contains_unresolved_cid_image(
    html_raw: &str,
    images: &[smail_core::inline_image::InlineImage],
) -> bool {
    let lower = html_raw.to_ascii_lowercase();
    if !lower.contains("cid:") || !lower.contains("<img") {
        return false;
    }
    let rewritten = smail_core::inline_image::rewrite_inline_images(html_raw, images);
    let check = if rewritten.replaced > 0 {
        rewritten.html.to_ascii_lowercase()
    } else {
        lower
    };
    check.contains("src=\"cid:") || check.contains("src='cid:") || check.contains("src=cid:")
}

/// 静默重拉一次正文（`BODY.PEEK[]`），用于补齐旧版本缓存中缺失的内联 `cid:` 图片。
async fn try_refetch_body(
    state: &State<'_, AppState>,
    account_id: &str,
    folder_id: &str,
    uid: i64,
) -> Result<Option<smail_core::model::MessageBody>, String> {
    let Some(account) = state
        .accounts
        .get(account_id)
        .await
        .map_err(|e| user_error(&e))?
    else {
        return Ok(None);
    };
    let Some(credential) = resolve_credential(state, &account).await? else {
        return Ok(None);
    };
    let Some(folder) = state
        .messages
        .list_folders(account_id)
        .await
        .map_err(|e| user_error(&e))?
        .into_iter()
        .find(|f| f.id == folder_id)
    else {
        return Ok(None);
    };
    let Some(uidvalidity) = folder.uidvalidity else {
        return Ok(None);
    };
    let mut session = state
        .sync
        .connect(&account, &credential)
        .await
        .map_err(|e| user_error(&e))?;
    smail_sync::fetch_body(
        state.pool(),
        &mut session,
        account_id,
        folder_id,
        &folder.raw_name,
        uid,
        uidvalidity,
    )
    .await
    .map_err(|e| user_error(&e))?;
    state
        .messages
        .get_body(account_id, folder_id, uid)
        .await
        .map_err(|e| user_error(&e))
}

// ---------------------------------------------------------------------------
// 附件（B2）
//
// 三个命令都在**本文件末尾**：附件是后加的一块，独立成段便于与其它改动合并。
// 共同约定：
// * **字节不走 IPC**——下载返回的是本地路径，打开/另存交由系统；
// * 参数里的 `messageId` 由前端从列表里拿，服务器定位仍用 `(accountId, folderId, uid)`；
// * 所有路径都由后端算（库里记的 + 附件目录），前端传不进来任何路径。
// ---------------------------------------------------------------------------

/// 列出某封邮件的附件（只含元数据，不含字节）。
#[tauri::command]
pub async fn list_attachments(
    state: State<'_, AppState>,
    message_id: String,
) -> Result<Vec<AttachmentDto>, String> {
    let attachments = state
        .attachments
        .list(&message_id)
        .await
        .map_err(|e| user_error(&e))?;
    Ok(attachments.iter().map(AttachmentDto::from_domain).collect())
}

/// 附件下载目录配置（桌面端默认系统「下载/Smail」，支持用户在设置页自定义）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDownloadDirDto {
    pub dir: String,
    pub default_dir: String,
    pub is_custom: bool,
}

const ATTACHMENT_DOWNLOAD_DIR_FILE: &str = "attachment_download_dir.txt";

fn default_attachment_download_dir(
    app: &tauri::AppHandle,
    data_dir: &std::path::Path,
) -> std::path::PathBuf {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri::Manager as _;
        if let Ok(downloads) = app.path().download_dir() {
            return downloads.join("Smail");
        }
    }
    let _ = app;
    data_dir.join("attachments")
}

fn resolve_attachment_download_dir(
    app: &tauri::AppHandle,
    data_dir: &std::path::Path,
) -> (std::path::PathBuf, std::path::PathBuf, bool) {
    let default_dir = default_attachment_download_dir(app, data_dir);
    let cfg_path = data_dir.join(ATTACHMENT_DOWNLOAD_DIR_FILE);
    if let Ok(raw) = std::fs::read_to_string(&cfg_path) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let custom = std::path::PathBuf::from(trimmed);
            if custom.is_absolute() && ensure_outside_data_dir(data_dir, &custom).is_ok() {
                return (custom, default_dir, true);
            }
        }
    }
    (default_dir.clone(), default_dir, false)
}

/// 将已通过 SHA-256 校验的缓存附件以可读文件名复制到用户下载目录（存在同名不同内容时自动加序号）。
fn export_attachment_to_download_dir(
    cached_path: &std::path::Path,
    download_dir: &std::path::Path,
    suggested_name: &str,
) -> Result<std::path::PathBuf, String> {
    std::fs::create_dir_all(download_dir)
        .map_err(|e| format!("无法创建附件下载目录（{}）：{e}", download_dir.display()))?;

    let clean_name = std::path::Path::new(suggested_name)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .unwrap_or("attachment.bin");

    let src_len = std::fs::metadata(cached_path).map(|m| m.len()).unwrap_or(0);
    let stem = std::path::Path::new(clean_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(clean_name);
    let ext = std::path::Path::new(clean_name)
        .extension()
        .and_then(|s| s.to_str());

    let mut target = download_dir.join(clean_name);
    for idx in 1u32..=999 {
        if !target.exists() {
            break;
        }
        // 已存在同大小同字节文件时直接复用，避免反复点「打开」产生一堆副本。
        if std::fs::metadata(&target).is_ok_and(|m| m.is_file() && m.len() == src_len)
            && std::fs::read(&target).ok() == std::fs::read(cached_path).ok()
        {
            return Ok(target);
        }
        let numbered = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({idx}).{e}"),
            _ => format!("{stem} ({idx})"),
        };
        target = download_dir.join(numbered);
    }

    std::fs::copy(cached_path, &target)
        .map_err(|e| format!("保存附件到下载目录失败（{}）：{e}", target.display()))?;
    Ok(target)
}

/// 读取当前附件默认下载目录。
#[tauri::command]
pub fn get_attachment_download_dir(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AttachmentDownloadDirDto {
    let (dir, default_dir, is_custom) = resolve_attachment_download_dir(&app, &state.data_dir);
    AttachmentDownloadDirDto {
        dir: dir.to_string_lossy().to_string(),
        default_dir: default_dir.to_string_lossy().to_string(),
        is_custom,
    }
}

/// 修改或重置附件默认下载目录（传入 `None` 或空串恢复默认）。
#[tauri::command]
pub fn set_attachment_download_dir(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    dir: Option<String>,
) -> Result<AttachmentDownloadDirDto, String> {
    let cfg_path = state.data_dir.join(ATTACHMENT_DOWNLOAD_DIR_FILE);
    let trimmed = dir.as_deref().map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        let _ = std::fs::remove_file(&cfg_path);
        return Ok(get_attachment_download_dir(app, state));
    }
    let path = std::path::PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("请选择绝对路径目录".to_string());
    }
    ensure_outside_data_dir(&state.data_dir, &path)?;
    if path.exists() && !path.is_dir() {
        return Err("所选路径不是文件夹".to_string());
    }
    std::fs::create_dir_all(&path).map_err(|e| format!("无法创建目标目录：{e}"))?;
    std::fs::write(&cfg_path, path.to_string_lossy().as_bytes())
        .map_err(|e| format!("保存下载目录配置失败：{e}"))?;
    Ok(get_attachment_download_dir(app, state))
}

/// 下载一个附件到本地文件。
///
/// 已经把文件下到本地时**直接返回**（`cached = true`），不重连服务器。
#[tauri::command]
pub async fn download_attachment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uid: i64,
    attachment_id: String,
) -> Result<AttachmentDownload, String> {
    let message = state
        .messages
        .get_message(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| "本地没有这封邮件，请先同步".to_string())?;

    let folder = state
        .messages
        .list_folders(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .into_iter()
        .find(|folder| folder.id == folder_id)
        .ok_or_else(|| "文件夹不存在".to_string())?;

    let (download_dir, _, _) = resolve_attachment_download_dir(&app, &state.data_dir);
    let mirror_to_user_dir = download_dir != state.attachments.root();

    // 已有文件 → 不需要连网，也不需要凭据。
    let attachment = state
        .attachments
        .get_meta(&message.id, &attachment_id)
        .await
        .map_err(|e| user_error(&e))?;
    if let Some(mut done) = state.attachments.existing(&attachment) {
        if mirror_to_user_dir
            && let Ok(exported) = export_attachment_to_download_dir(
                std::path::Path::new(&done.path),
                &download_dir,
                &done.name,
            )
        {
            done.path = exported.to_string_lossy().to_string();
        }
        return Ok(done);
    }

    let account = state
        .accounts
        .get(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Err("这个账户还没保存授权码，请先同步一次".to_string());
    };
    let mut session = state
        .sync
        .connect(&account, &credential)
        .await
        .map_err(|e| user_error(&e))?;

    let remote_name = folder.raw_name.clone();
    // 1) 主路径：按库里记录的部件号定向 `BODY.PEEK[<part>]` 流式拉取。
    let primary = state
        .attachments
        .download_with(
            &message,
            &attachment_id,
            &remote_name,
            |_, remote, uid, part| {
                let remote = remote.clone();
                let session = &mut session;
                async move { smail_sync::fetch_attachment_part(session, &remote, uid, &part).await }
            },
        )
        .await;

    let mut download = match primary {
        Ok(done) => done,
        Err(primary_err)
            if matches!(
                primary_err,
                AppError::NotFound(_) | AppError::Invalid(_) | AppError::Storage(_)
            ) =>
        {
            // 2) 兼容旧库部件号错位（旧版把顶层 multipart 错记为 `1.x`，或 `TEXT` / `.0.`）：
            //    尝试按 RFC 3501 归一后的部件号定向重拉。
            let mut recovered: Option<AttachmentDownload> = None;
            if let Some(alt_part) = attachment
                .part_key
                .as_deref()
                .and_then(smail_message::normalize_legacy_part_number)
                && let Ok(Some(raw_part)) =
                    smail_sync::fetch_attachment_part(&mut session, &remote_name, uid, &alt_part)
                        .await
                && let Ok(done) = state.attachments.store(&message.id, &attachment, &raw_part)
            {
                let _ = state.attachments.mark(&message.id, &done).await;
                recovered = Some(done);
            }

            if let Some(done) = recovered {
                done
            } else {
                // 3) 通用兜底：服务端对非标 MIME 的部件编号仍不一致时，拉取整封原文
                //    并在本地 MIME 树按部件号/Content-ID/文件名提取真实附件字节。
                let raw_mail = smail_sync::fetch_raw_message(&mut session, &remote_name, uid)
                    .await
                    .map_err(|e| user_error(&e))?
                    .ok_or_else(|| user_error(&primary_err))?;
                let decoded = smail_message::extract_attachment_bytes(
                    &raw_mail,
                    attachment.part_key.as_deref(),
                    attachment.content_id.as_deref(),
                    attachment.filename.as_deref(),
                    attachment.mime.as_deref(),
                    attachment.size,
                )
                .ok_or_else(|| user_error(&primary_err))?;
                let done = state
                    .attachments
                    .store_decoded(&message.id, &attachment, &decoded)
                    .map_err(|e| user_error(&e))?;
                state
                    .attachments
                    .mark(&message.id, &done)
                    .await
                    .map_err(|e| user_error(&e))?;
                done
            }
        }
        Err(other) => return Err(user_error(&other)),
    };

    if mirror_to_user_dir
        && let Ok(exported) = export_attachment_to_download_dir(
            std::path::Path::new(&download.path),
            &download_dir,
            &download.name,
        )
    {
        download.path = exported.to_string_lossy().to_string();
    }

    Ok(download)
}

/// 判断附件路径是否为高危可执行/脚本/富活跃文档，拒绝直接用系统默认程序执行。
fn is_dangerous_open_extension(path: &std::path::Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    smail_core::attachment::BLOCKED_ATTACHMENT_EXTENSIONS.contains(&lower.as_str())
        || matches!(lower.as_str(), "html" | "htm" | "svg" | "mhtml" | "xhtml")
}

/// 阻止 IPC 读写/覆盖应用内部数据目录（`smail.db`、`proxy.json`、`app_lock_hash.json` 等）。
fn ensure_outside_data_dir(
    data_dir: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), String> {
    let canon_data = std::fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let canon_target = if target.exists() {
        std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf())
    } else if let Some(parent) = target.parent() {
        let canon_parent = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
        match target.file_name() {
            Some(name) => canon_parent.join(name),
            None => canon_parent,
        }
    } else {
        target.to_path_buf()
    };
    if canon_target.starts_with(&canon_data) {
        return Err("安全限制：禁止写入或覆盖应用内部数据目录".to_string());
    }
    Ok(())
}

/// 用系统默认程序打开一个**已经下载好**的附件。
///
/// 没下载过就报错——不在「打开」里偷偷触发一次网络下载。
#[tauri::command]
pub async fn open_attachment(
    state: State<'_, AppState>,
    message_id: String,
    attachment_id: String,
) -> Result<(), String> {
    let path = state
        .attachments
        .local_path(&message_id, &attachment_id)
        .await
        .map_err(|e| user_error(&e))?;
    if is_dangerous_open_extension(&path) {
        return Err(
            "安全限制：该附件属于可执行程序或脚本/网页类型，禁止直接打开。如确认来源可信，请先「另存为」后再手动处理。"
                .to_string(),
        );
    }
    // 交路径给系统；字节不经过前端。
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| format!("打不开文件: {e}"))
}

/// 把已下载的附件**另存为**（系统「保存」对话框由前端弹，路径作为**入参之外的返回值**）。
#[tauri::command]
pub async fn save_attachment_as(
    state: State<'_, AppState>,
    message_id: String,
    attachment_id: String,
    target_path: String,
) -> Result<String, String> {
    let source = state
        .attachments
        .local_path(&message_id, &attachment_id)
        .await
        .map_err(|e| user_error(&e))?;
    let target = std::path::PathBuf::from(&target_path);
    if target.is_dir() {
        return Err("目标是一个目录".to_string());
    }
    ensure_outside_data_dir(&state.data_dir, &target)?;
    std::fs::copy(&source, &target).map_err(|e| format!("另存为失败: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 前端看到的附件（camelCase，**没有字节**）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    /// 附件 id（本封邮件内唯一）。
    pub id: String,
    /// 文件名（已解开 RFC 2231 / RFC 2047）。
    pub filename: Option<String>,
    pub content_type: Option<String>,
    /// 解码后字节数（下载后是落盘字节数）。
    pub size: Option<i64>,
    /// 内联部件的内容地址（去尖括号），非内联为 `null`。
    pub content_id: Option<String>,
    /// 正文里的内联图（可能已经在正文里渲染出来了）。
    pub is_inline: bool,
    /// 是否已经落到本地。
    pub downloaded: bool,
    /// 落盘时刻（epoch 毫秒）。
    pub downloaded_at_ms: Option<i64>,
    /// 本地路径（仅已下载时有；前端只用来显示「在哪里」）。
    pub local_path: Option<String>,
}

impl AttachmentDto {
    fn from_domain(attachment: &smail_core::model::Attachment) -> Self {
        Self {
            id: attachment.id.clone(),
            filename: attachment.filename.clone(),
            content_type: attachment.mime.clone(),
            size: attachment.size,
            content_id: attachment.content_id.clone(),
            is_inline: attachment.inline,
            downloaded: attachment.fetched,
            downloaded_at_ms: attachment.downloaded_at_ms,
            local_path: attachment.local_path.clone(),
        }
    }
}

/// 把某个账户的授权码保存到**平台钥匙串**。
///
/// 保存成功时，账户记录上的 `secretRef` 会指向那条钥匙串条目
/// （数据库里**不存**授权码本身）。
///
/// 失败行为：平台没有适配钥匙串、或钥匙串不可用时**如实报错**——
/// 不降级成「存到内存里」或「存到文件里」，那样用户会以为已经保存了。
#[tauri::command]
pub async fn save_credential(
    state: State<'_, AppState>,
    account_id: String,
    credential: String,
) -> Result<(), String> {
    // 账户必须存在：否则会写进一条谁也用不了的钥匙串条目。
    state
        .accounts
        .get(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;

    let trimmed = credential.trim();
    if trimmed.is_empty() {
        return Err("授权码不能为空".to_string());
    }

    CredentialService::new(state.accounts.clone())
        .save_credential(&account_id, SecretValue::from_str_lossless(trimmed))
        .await
        .map_err(|e| user_error(&e))
}

/// 忘掉某个账户的授权码。
///
/// 从平台钥匙串删掉那条，并把账户记录上的 `secretRef` 清空。
/// 返回是否**真的**删掉了钥匙串里的条目。
#[tauri::command]
pub async fn forget_credential(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<bool, String> {
    let deleted = CredentialService::new(state.accounts.clone())
        .forget_credential(&account_id)
        .await
        .map_err(|e| user_error(&e))?;

    // 内存里那份也要清掉：本次会话的凭据表属于应用状态，
    // 凭据服务只管钥匙串与账户记录这两样。
    state.forget_credential(&account_id);

    Ok(deleted)
}

/// 显式解除 macOS 钥匙串访问取消 / 拒绝熔断（Issue #93）。
///
/// 传 `account_id` 时仅重置该账号对应条目；传 `None` 时重置全部熔断条目。
/// 返回实际清除的熔断条目数。
#[tauri::command]
pub fn reset_keychain_backoff(account_id: Option<String>) -> Result<usize, String> {
    Ok(crate::secrets::reset_keychain_access_backoff(
        account_id.as_deref(),
    ))
}

/// 保存某个账户的 DKIM 配置（选择器 / 签名域 / 私钥）。
///
/// * 私钥只写进平台钥匙串（引用名 `smail:dkim:<accountId>`），
///   数据库 `account_dkim` 表只存选择器、签名域、算法与引用名；
/// * 返回的是**可以给用户看的那一份**：选择器、签名域、DNS 记录，
///   **不含私钥**；
/// * 保存前会拿这把钥真签一段再验回来——抄错的钥当场报错，而不是发信时才发现。
///
/// 传空私钥表示「保留已有的钥，只改选择器 / 域名」。
#[tauri::command]
pub async fn set_dkim_config(
    state: State<'_, AppState>,
    account_id: String,
    selector: String,
    domain: String,
    private_key_pem: String,
) -> Result<DkimConfigDto, String> {
    let service = DkimService::new(state.accounts.clone());
    let input = DkimConfigInput {
        account_id: &account_id,
        selector: &selector,
        domain: &domain,
        private_key_pem: &private_key_pem,
    };
    service
        .set(state.pool(), &input, current_time_ms())
        .await
        .map_err(|e| user_error(&e))
}

/// 读某个账户的 DKIM 配置（没配就是 `None`）。
///
/// **不含私钥**：只回选择器、签名域、从私钥算出来的公钥（`p=` 的值）与
/// 建议发布的 DNS 记录。
#[tauri::command]
pub async fn get_dkim_config(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Option<DkimConfigDto>, String> {
    DkimService::new(state.accounts.clone())
        .get(state.pool(), &account_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 清掉某个账户的 DKIM 配置：删钥匙串里的私钥 + 删表里那一行。
///
/// 返回是否真的删掉了表里的配置。清完之后这个账户发信**不再签名**。
#[tauri::command]
pub async fn clear_dkim_config(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<bool, String> {
    DkimService::new(state.accounts.clone())
        .clear(state.pool(), &account_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 标记变更的结果（给前端看的）。
///
/// 三个字段回答三个不同的问题：
/// * `queued`：意图**记下来了吗**（已落进本地操作队列）；
/// * `applied`：服务器**回读确认**过改动生效了吗；
/// * `state`：这条意图现在到哪一步了。
///
/// `state` 取值与 `mail_operation.state` 列一致：
/// `queued` / `succeeded` / `retryable` / `failed` / `uncertain`。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlagIntentResult {
    /// 意图已落库进本地操作队列。
    pub queued: bool,
    /// 服务器已回读确认改动生效。
    pub applied: bool,
    /// 状态：`queued` / `succeeded` / `retryable` / `failed` / `uncertain`。
    pub state: String,
    /// 给用户看的中文说明。
    pub message: Option<String>,
}

/// 标记一封邮件（已读 / 未读、星标 / 取消星标）。
///
/// ## 链路
///
/// 1. **意图落库**：先记一条 `mail_operation`（`queued`）。
///    这一步**必须**先成功——否则用户的点击就丢了。
/// 2. **立刻回写**：能拿到凭据（内存里的或平台钥匙串里的）就连服务器，
///    提交这条意图并**回读确认**。
/// 3. **读回状态**：把**这一条**操作的状态读出来告诉前端。
///
/// 拿不到凭据 → 只落库不提交，返回 `state = "queued"`，
/// 提示用户保存授权码后会自动提交。
///
/// ## 失败行为
///
/// * 找不到文件夹 / 邮件 → 报错；
/// * 文件夹**没同步过**（没有 epoch）→ 报错（不知道该把意图绑到哪个 epoch）；
/// * 连不上服务器 → 记成 `retryable`（命令肯定没发出去，重试安全）；
/// * 服务器明确拒绝 → `retryable`（服务器告诉我们**没执行**）；
/// * 回读确认不通过 → `retryable`（服务器那边与意图不一致）；
/// * 连接中途断了 → `uncertain`（**不知道**服务器执行了没，不会重复执行）。
#[tauri::command]
pub async fn set_message_flag(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uid: i64,
    flag: MessageFlag,
    value: bool,
) -> Result<FlagIntentResult, String> {
    // 1. 意图落库：这一步必须先成功。
    let operation = state
        .messages
        .set_flag_intent(&account_id, &folder_id, uid, flag, value)
        .await
        .map_err(|e| user_error(&e))?;

    let account = state
        .accounts
        .get(&account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;

    // 2. 凭据：内存里的优先，没有再去平台钥匙串取。
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Ok(FlagIntentResult {
            queued: true,
            applied: false,
            state: "queued".to_string(),
            message: Some("已排队：保存授权码后会自动提交给服务器".to_string()),
        });
    };

    let now = current_time_ms();

    // 3. 立刻回写并回读确认。
    let mut session = match state.sync.connect(&account, &credential).await {
        Ok(session) => session,
        Err(error) => {
            // 连都没连上 → 命令**肯定没发出去** → 记成可重试是安全的。
            let detail = user_error(&error);
            let _ = operation_dao::mark_operation_retryable(
                state.pool(),
                &operation.id,
                smail_sync::boot_id(),
                "connect_failed",
                &detail,
                now,
            )
            .await;
            return Ok(FlagIntentResult {
                queued: true,
                applied: false,
                state: "retryable".to_string(),
                message: Some(format!("连不上服务器，已排队稍后重试：{detail}")),
            });
        }
    };

    let folder = state
        .messages
        .get_folder(&account_id, &folder_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("文件夹 {folder_id} 不存在"))?;

    // `push_flags` 内部会把**每一封**邮件的失败分好类；
    // 走到这里的错误都是「文件夹都没打开」这类**前置**失败——
    // 没有任何 STORE 命令被发出去，所以记成可重试是安全的。
    let submit_error = state
        .sync
        .push_flags(&mut session, &folder, now)
        .await
        .err()
        .map(|error| user_error(&error));

    // 4. 读回**这一条**操作的状态（`push_flags` 只给汇总报告）。
    let stored = operation_dao::get_operation(state.pool(), &operation.id)
        .await
        .map_err(|e| user_error(&e))?;

    let Some(stored) = stored else {
        return Ok(FlagIntentResult {
            queued: true,
            applied: false,
            state: "queued".to_string(),
            message: Some("已排队，等待提交给服务器".to_string()),
        });
    };

    // 还停在 `queued` 说明它压根没被处理过（提交阶段整体失败）→ 可重试。
    if stored.state == OperationState::Queued {
        let detail = submit_error
            .clone()
            .unwrap_or_else(|| "提交没有完成".to_string());
        let _ = operation_dao::mark_operation_retryable(
            state.pool(),
            &operation.id,
            smail_sync::boot_id(),
            "submit_failed",
            &detail,
            now,
        )
        .await;
        if let Some(updated) = operation_dao::get_operation(state.pool(), &operation.id)
            .await
            .map_err(|e| user_error(&e))?
        {
            return Ok(flag_result(&updated));
        }
    }

    Ok(flag_result(&stored))
}

/// 找一个账户的授权码：先看内存，再看平台钥匙串。
///
/// 两处都没有 → `None`（"这个账户还没保存授权码"是**状态**，不是错误）。
/// 移动/删除意图的回写结果。
#[derive(Debug, Clone, Serialize)]
pub struct TransferIntentResult {
    /// 意图已落库进本地操作队列。
    pub queued: bool,
    /// 服务器已回读确认生效的封数（移动 + 删除）。
    pub applied: usize,
    /// 失败但可重试几封。
    pub retryable: usize,
    /// 失败且不该重试几封。
    pub failed: usize,
    /// 不知道服务器执行了没几封。
    pub uncertain: usize,
    /// 给用户看的中文说明。
    pub message: Option<String>,
}

/// 把一批邮件移进另一个文件夹。
///
/// ## 链路
///
/// 1. 意图落库（`mail_operation`，`kind = move`，带目标文件夹）；
/// 2. 能连上就立刻回写并**回读确认**；连不上就留在队列里，
///    由同步轮次（[`smail_sync::sync_account`]）自动排空。
///
/// 目标文件夹传**本地 `folder_id`**，不是邮箱名：邮箱名会被服务器改写。
#[tauri::command]
pub async fn move_messages(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uids: Vec<i64>,
    destination_folder_id: String,
) -> Result<TransferIntentResult, String> {
    state
        .messages
        .move_intent(&account_id, &folder_id, &uids, &destination_folder_id)
        .await
        .map_err(|e| user_error(&e))?;

    flush_transfer_intents(&state, &account_id, &folder_id).await
}

/// 删除一批邮件。
///
/// 有垃圾箱就挪进去（等于移动，能撤销），没有就就地标删——
/// 具体走哪条路由由同步层按服务器能力决定（见 `smail_sync::push_transfers`）。
#[tauri::command]
pub async fn delete_messages(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uids: Vec<i64>,
) -> Result<TransferIntentResult, String> {
    state
        .messages
        .delete_intent(&account_id, &folder_id, &uids)
        .await
        .map_err(|e| user_error(&e))?;

    flush_transfer_intents(&state, &account_id, &folder_id).await
}

/// 立刻排空一个文件夹的移动/删除队列，并把结果翻成人话。
///
/// 连不上不算错：意图已经在队列里，同步轮次会接着试。
async fn flush_transfer_intents(
    app: &AppState,
    account_id: &str,
    folder_id: &str,
) -> Result<TransferIntentResult, String> {
    let queued = |message: &str| TransferIntentResult {
        queued: true,
        applied: 0,
        retryable: 0,
        failed: 0,
        uncertain: 0,
        message: Some(message.to_string()),
    };

    let account = app
        .accounts
        .get(account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {account_id} 不存在"))?;

    // 没凭据就静静排队——不是错误，用户可能还没填授权码。
    let Some(credential) = resolve_credential(app, &account).await? else {
        return Ok(queued("已排队：保存授权码后会自动提交给服务器"));
    };

    let folder = app
        .messages
        .get_folder(account_id, folder_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("文件夹 {folder_id} 不存在"))?;

    let mut session = match app.sync.connect(&account, &credential).await {
        Ok(session) => session,
        Err(error) => {
            return Ok(queued(&format!(
                "连不上服务器，已排队稍后重试：{}",
                user_error(&error)
            )));
        }
    };

    let now = current_time_ms();
    let report = app
        .sync
        .push_transfers(&mut session, &folder, now)
        .await
        .map_err(|e| user_error(&e))?;

    let applied = report.moved + report.deleted;
    let mut parts = vec![format!("{applied} 封已提交")];
    if report.noop > 0 {
        parts.push(format!("其中 {} 封服务器上本来就不在了", report.noop));
    }
    if report.retryable > 0 {
        parts.push(format!("{} 封可重试", report.retryable));
    }
    if report.uncertain > 0 {
        parts.push(format!("{} 封结果未确认", report.uncertain));
    }
    if report.failed > 0 {
        parts.push(format!("{} 封失败", report.failed));
    }

    Ok(TransferIntentResult {
        queued: false,
        applied,
        retryable: report.retryable,
        failed: report.failed,
        uncertain: report.uncertain,
        message: Some(parts.join("，")),
    })
}

/// 把这个账户交给后台调度器，**幂等**。
///
/// 已经在跑就什么也不做：
/// `start` 在已启动时会顺手叫醒一轮，而调用方（手动同步命令）
/// **正在自己跑一轮**，再叫醒就是同一个账户并发跑两次。
///
/// 失败只记日志：**后台同步起不来不该让「本次手动同步」失败**——
/// 用户点的是「现在同步一下」，那件事已经做完了。
fn ensure_scheduled(state: &AppState, account: &Account) {
    if !crate::service::account::should_auto_schedule(account) {
        return;
    }
    if state.scheduler.is_running(&account.id) {
        return;
    }

    if let Err(error) = state.scheduler.start(account.clone()) {
        tracing::warn!(
            account = %account.email,
            %error,
            "启动后台同步失败（本次手动同步不受影响）"
        );
    }
}

async fn resolve_credential(
    state: &AppState,
    account: &Account,
) -> Result<Option<SecretValue>, String> {
    if let Some(credential) = state.credential(&account.id) {
        return Ok(Some(credential));
    }

    CredentialService::new(state.accounts.clone())
        .resolve_credential(account)
        .await
        .map_err(|e| user_error(&e))
}

/// 存草稿（新建或更新）。
///
/// 前端每 800ms 防抖存一次，所以这条命令**必须幂等**：
/// 同一个 id 反复存，只会把内容覆盖成最新的一份。
///
/// 已经发出去或结果未确认的信**不能**再当草稿改——那时用户看到的
/// 和实际发出去的就不是同一封了（见 [ARCHITECTURE §5](../../../../docs/ARCHITECTURE.md)）。
#[tauri::command]
pub async fn save_draft(state: State<'_, AppState>, draft: DraftInput) -> Result<DraftDto, String> {
    state
        .compose
        .save_draft(&draft)
        .await
        .map_err(|e| user_error(&e))
}

/// 搜索本地缓存里的邮件。
///
/// 搜索只落在**本地缓存**上（不查服务器）：163 的 `UID SEARCH` 只认 `ALL`，
/// 其它关键字静默失效（已知风险 R23）。
///
/// `limit` 有上限（默认 50，最多 200）——避免一个宽泛的查询把整库拖出来。
#[tauri::command]
pub async fn search_messages(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHitDto>, String> {
    let limit = limit.unwrap_or(50).clamp(1, 200);
    state
        .messages
        .search(&query, limit)
        .await
        .map_err(|e| user_error(&e))
}

/// 列出某账户的草稿（给「接着上次那封改」用）。
///
/// 只列 `draft` 状态的——排队中 / 结果未确认的信内容已冻结，
/// 不能当草稿改。
#[tauri::command]
pub async fn list_drafts(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<DraftDto>, String> {
    state
        .compose
        .list_drafts(&account_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 取一份草稿的全文（正文与附件）。
#[tauri::command]
pub async fn get_draft(state: State<'_, AppState>, id: String) -> Result<DraftDetail, String> {
    state
        .compose
        .get_draft(&id)
        .await
        .map_err(|e| user_error(&e))
}

/// 把「结果未确认」的信撤回来继续改。
///
/// **必须由用户确认**（前端弹二次确认）：
/// 万一服务器其实已经收下了这封信，改完再发就变成两封。
#[tauri::command]
pub async fn withdraw_draft(state: State<'_, AppState>, entry_id: String) -> Result<bool, String> {
    state
        .compose
        .withdraw_draft(&entry_id)
        .await
        .map_err(|e| user_error(&e))
}

/// 删除一条尚未发送的草稿（仅 `draft` 状态可删）。
///
/// 供写信编辑器「丢弃草稿」使用：只清理指定草稿，不动原邮件、其他草稿或本地附件源文件。
#[tauri::command]
pub async fn delete_draft(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state
        .compose
        .delete_draft(&id)
        .await
        .map_err(|e| user_error(&e))
}

/// 把一封「结果未确认」的信**原样再提交一次**（「再发一次」）。
///
/// 和 [`send_message`] 的区别是**发的是什么**：
/// 这条重提交的是库里**冻结的那份字节**（`Message-ID` 不变），
/// 而 `send_message` 会重新构建一封新信（新 `Message-ID`）——
/// 后者在「对方其实已经收到第一封」时会变成两封对端认不出来的重信。
///
/// **必须由用户确认**（前端弹二次确认）。返回形状与 [`send_message`] 一致，
/// 所以前端可以用同一套 `describeSendResult` 翻译三种结局：
/// 再提交之后依然可能是 `uncertain`（服务器这次又没给应答）。
#[tauri::command]
pub async fn resend_uncertain(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<SendResult, String> {
    // 账户 id 由**库里那条记录**决定，不信前端传的：
    // 前端手里只有条目 id，账户是这条发信记录的属性。
    let entry = smail_store::dao::send_queue::get_entry(state.pool(), &entry_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("发信记录 {entry_id} 不存在"))?;

    let account = state
        .accounts
        .get(&entry.account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {} 不存在", entry.account_id))?;

    // 凭据：内存里的优先，没有再去平台钥匙串取（和发信同一条口径）。
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Err("还没有这个账户的授权码，请先保存后再发送".to_string());
    };

    state
        .compose
        .resend_uncertain(&entry.account_id, &entry_id, &credential)
        .await
        .map_err(|e| user_error(&e))
}

/// 发送一封信。
///
/// 返回值把三种结局分开说（`sent` / `uncertain` / `failed`），
/// 不要在 Command 层把它们揉成一句「发送失败」——
/// 前端要靠这个区分来决定能不能重发（见 `types.ts` 的 `SendResult`）。
#[tauri::command]
pub async fn send_message(
    state: State<'_, AppState>,
    draft: DraftInput,
) -> Result<SendResult, String> {
    let account = state
        .accounts
        .get(&draft.account_id)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| format!("账户 {} 不存在", draft.account_id))?;

    // 凭据：内存里的优先，没有再去平台钥匙串取。
    let Some(credential) = resolve_credential(&state, &account).await? else {
        return Err("还没有这个账户的授权码，请先保存后再发送".to_string());
    };

    state
        .compose
        .send(&draft, &credential)
        .await
        .map_err(|e| user_error(&e))
}

/// 把一条操作的状态翻译成给用户看的结果。
///
/// `applied` 只在**服务器回读确认过**之后才为真：
/// 服务器回了 `OK` 不等于改动生效了，得再读一次确认（见 ARCHITECTURE §6）。
fn flag_result(operation: &MailOperation) -> FlagIntentResult {
    let detail = operation
        .error_message
        .as_deref()
        .filter(|message| !message.is_empty());

    let message = match operation.state {
        OperationState::Succeeded => "服务器已确认生效".to_string(),
        OperationState::Queued => "已排队，等待提交给服务器".to_string(),
        OperationState::Running => "正在提交给服务器".to_string(),
        OperationState::Retryable => {
            format!("这次修改没能提交，已排队稍后重试{}", with_detail(detail))
        }
        OperationState::Failed => format!("这次修改没能生效{}", with_detail(detail)),
        OperationState::Uncertain => format!(
            "连接中断，不知道服务器执行了没；已记账，不会重复执行{}",
            with_detail(detail)
        ),
    };

    FlagIntentResult {
        queued: true,
        applied: matches!(operation.state, OperationState::Succeeded),
        state: operation_state_text(operation.state),
        message: Some(message),
    }
}

/// 状态的线格式：与 `mail_operation.state` 列的取值一致。
fn operation_state_text(state: OperationState) -> String {
    serde_json::to_value(state)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_else(|| "queued".to_string())
}

/// 把失败详情拼到说明后面。
fn with_detail(detail: Option<&str>) -> String {
    match detail {
        Some(detail) => format!("：{detail}"),
        None => String::new(),
    }
}

/// 把领域错误翻译成给用户看的中文说明。
///
/// [`AppError`] 的 `Display` 带一段英文前缀（`storage error: …`），
/// 那是内部术语；用户要看到的是「哪里错了、怎么办」。
/// 这里按类别取出里面的说明，去掉前缀。
fn user_error(error: &AppError) -> String {
    match error {
        AppError::Invalid(detail) => detail.clone(),
        AppError::NotFound(detail) => detail.clone(),
        AppError::Storage(detail) => detail.clone(),
        AppError::Auth(detail) => format!("认证失败：{detail}"),
        AppError::Protocol(detail) => format!("服务器通信失败：{detail}"),
        AppError::Network(detail) => format!("网络错误：{detail}"),
        AppError::Io(detail) => format!("读写失败：{detail}"),
        AppError::Crypto(detail) => format!("加密失败：{detail}"),
        AppError::Unsupported(detail) => format!("当前版本不支持这项能力：{detail}"),
        other => other.to_string(),
    }
}

// ===========================================================================
// 账户配置同步（WebDAV + 端到端加密）—— L2/P6 的最小可用子集
// ===========================================================================

/// WebDAV 连接参数（由前端传入，**主密码不在此结构里**）。
// **不要 derive Debug**：它含明文 `app_password`，一旦有人 `tracing::debug!(?params)`
// 就会把应用密码写进日志。下面手写一个把敏感字段抹掉的 Debug。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavParams {
    /// 服务端地址，必须 https。坚果云是 `https://dav.jianguoyun.com/dav/`。
    pub base_url: String,
    pub username: String,
    /// **应用密码**，不是登录密码。
    pub app_password: String,
    /// 远端目录，默认 `smail`。
    #[serde(default = "default_remote_dir")]
    pub remote_dir: String,
}

fn default_remote_dir() -> String {
    "smail".to_string()
}

impl std::fmt::Debug for WebDavParams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // 应用密码与主密码以外的字段都安全；密码一律打码。
        f.debug_struct("WebDavParams")
            .field("base_url", &self.base_url)
            .field("username", &self.username)
            .field("app_password", &"<redacted>")
            .field("remote_dir", &self.remote_dir)
            .finish()
    }
}

impl WebDavParams {
    fn into_config(self) -> smail_vault::webdav::WebDavConfig {
        smail_vault::webdav::WebDavConfig {
            base_url: self.base_url,
            username: self.username,
            app_password: self.app_password,
            remote_dir: self.remote_dir,
        }
    }
}

/// 上传结果（前端展示用）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultUploadResult {
    pub account_count: usize,
    pub ciphertext_bytes: usize,
    /// 登录凭据是否已持久化到系统钥匙串（供下次启动免密一键上传）。
    pub persisted: bool,
}

/// 一键「上传现有设置」结果（附带非敏感连接位置供前端更新状态卡）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultQuickUploadResult {
    pub account_count: usize,
    pub ciphertext_bytes: usize,
    pub base_url: String,
    pub username: String,
    pub remote_dir: String,
}

/// 把已验证的 WebDAV 登录状态写入内存缓存，并尽力持久化到系统钥匙串。
async fn store_verified_vault_session(
    state: &State<'_, AppState>,
    dav: &smail_vault::webdav::WebDavConfig,
    passphrase: &str,
) -> bool {
    let session = crate::service::sync_vault::SavedVaultSession::from_config(dav, passphrase);
    let persisted = match crate::service::sync_vault::save_vault_session(&session).await {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, "WebDAV 登录状态未能写入系统钥匙串，仅本次会话有效");
            false
        }
    };
    state.remember_vault_session(session, persisted);
    persisted
}

/// 把本机全部账户（含授权码）加密后上传到 WebDAV。
///
/// * `passphrase`：主密码。仅在验证通过后写入本机系统钥匙串（用于一键上传），不进数据库、不进日志。
/// * 没有授权码的账户会被跳过（同步过去也用不了）。
#[tauri::command]
pub async fn vault_upload(
    state: State<'_, AppState>,
    params: WebDavParams,
    passphrase: String,
    app_settings: Option<serde_json::Value>,
) -> Result<VaultUploadResult, String> {
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    let device_id = device_id_for(&state);
    let dav = params.into_config();
    let options = crate::service::sync_vault::UploadOptions {
        app_settings,
        ..Default::default()
    };
    let summary = service
        .upload_with_options(&dav, &passphrase, &device_id, current_time_ms(), options)
        .await
        .map_err(|e| user_error(&e))?;
    let persisted = store_verified_vault_session(&state, &dav, &passphrase).await;
    Ok(VaultUploadResult {
        account_count: summary.account_count,
        ciphertext_bytes: summary.ciphertext_bytes,
        persisted,
    })
}

/// 导入结果。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultImportResult {
    pub imported: usize,
    pub skipped_existing: Vec<String>,
    pub without_credential: Vec<String>,
    /// 登录凭据是否已持久化到系统钥匙串。
    pub persisted: bool,
    /// 云端备份中的分组目录。
    pub groups: Vec<String>,
    /// 云端备份中各邮箱对应的分组名（小写邮箱 → 分组名）。
    pub account_groups: std::collections::HashMap<String, String>,
    /// 云端备份中的跨端应用设置快照。
    pub app_settings: Option<serde_json::Value>,
}

/// 分组与选择性上传结果。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSyncUploadResult {
    pub account_count: usize,
    pub uploaded_count: usize,
    pub ciphertext_bytes: usize,
    pub persisted: bool,
    pub base_url: String,
    pub username: String,
    pub remote_dir: String,
}

/// 一键拉取结果（复用已保存会话）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultQuickImportResult {
    pub imported: usize,
    pub skipped_existing: Vec<String>,
    pub without_credential: Vec<String>,
    pub base_url: String,
    pub username: String,
    pub remote_dir: String,
    pub groups: Vec<String>,
    pub account_groups: std::collections::HashMap<String, String>,
    pub app_settings: Option<serde_json::Value>,
}

/// 加载已保存的 WebDAV 会话（先读内存缓存，未命中再查系统钥匙串）。
async fn resolve_saved_vault_session(
    state: &State<'_, AppState>,
) -> Result<crate::service::sync_vault::SavedVaultSession, String> {
    if let Some((session, _)) = state.cached_vault_session() {
        return Ok(session);
    }
    match crate::service::sync_vault::load_vault_session().await {
        Ok(Some(session)) => {
            state.remember_vault_session(session.clone(), true);
            Ok(session)
        }
        Ok(None) => Err("尚未保存 WebDAV 登录状态，请先在下方填写并上传或下载一次".into()),
        Err(error) => Err(error),
    }
}

/// 从 WebDAV 下载并用主密码解密，把账户与授权码导入本机（可选只导入勾选的邮箱）。
///
/// 已存在同邮箱的账户会被**跳过**（不覆盖本机配置）。
#[tauri::command]
pub async fn vault_import(
    state: State<'_, AppState>,
    params: WebDavParams,
    passphrase: String,
    selected_emails: Option<Vec<String>>,
) -> Result<VaultImportResult, String> {
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    let dav = params.into_config();
    let summary = service
        .import_selected(&dav, &passphrase, current_time_ms(), selected_emails)
        .await
        .map_err(|e| user_error(&e))?;
    let persisted = store_verified_vault_session(&state, &dav, &passphrase).await;
    Ok(VaultImportResult {
        imported: summary.imported,
        skipped_existing: summary.skipped_existing,
        without_credential: summary.without_credential,
        persisted,
        groups: summary.groups,
        account_groups: summary.account_groups,
        app_settings: summary.app_settings,
    })
}

/// 预览远端 WebDAV 加密备份中的分组与具体邮箱列表（绝不返回授权码明文）。
///
/// 已登录时可省略 `params` 与 `passphrase` 直接免密预览；未登录时传入凭据验证并保存会话。
#[tauri::command]
pub async fn vault_preview_remote(
    state: State<'_, AppState>,
    params: Option<WebDavParams>,
    passphrase: Option<String>,
) -> Result<crate::service::sync_vault::VaultRemotePreview, String> {
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    match (params, passphrase) {
        (Some(p), Some(pw)) => {
            let dav = p.into_config();
            let preview = service
                .preview_remote(&dav, &pw)
                .await
                .map_err(|e| user_error(&e))?;
            let _ = store_verified_vault_session(&state, &dav, &pw).await;
            Ok(preview)
        }
        _ => {
            let session = resolve_saved_vault_session(&state).await?;
            service
                .preview_remote(&session.to_webdav_config(), &session.passphrase)
                .await
                .map_err(|e| user_error(&e))
        }
    }
}

/// 使用已保存的 WebDAV 登录凭据一键从云端拉取设置（支持勾选部分账号，免重新输入密码）。
#[tauri::command]
pub async fn vault_quick_import(
    state: State<'_, AppState>,
    selected_emails: Option<Vec<String>>,
) -> Result<VaultQuickImportResult, String> {
    let session = resolve_saved_vault_session(&state).await?;
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    let summary = service
        .import_selected(
            &session.to_webdav_config(),
            &session.passphrase,
            current_time_ms(),
            selected_emails,
        )
        .await
        .map_err(|e| user_error(&e))?;
    Ok(VaultQuickImportResult {
        imported: summary.imported,
        skipped_existing: summary.skipped_existing,
        without_credential: summary.without_credential,
        base_url: session.base_url,
        username: session.username,
        remote_dir: session.remote_dir,
        groups: summary.groups,
        account_groups: summary.account_groups,
        app_settings: summary.app_settings,
    })
}

/// 支持分组、选择性勾选本机账号并与云端已有账号合并的加密上传。
///
/// 已登录时可省略 `params` 与 `passphrase` 直接免密上传。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn vault_sync_upload(
    state: State<'_, AppState>,
    params: Option<WebDavParams>,
    passphrase: Option<String>,
    selected_emails: Option<Vec<String>>,
    account_groups: Option<std::collections::HashMap<String, Option<String>>>,
    groups: Option<Vec<String>>,
    merge_remote: Option<bool>,
    app_settings: Option<serde_json::Value>,
) -> Result<VaultSyncUploadResult, String> {
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    let device_id = device_id_for(&state);
    let options = crate::service::sync_vault::UploadOptions {
        selected_emails,
        account_groups: account_groups.unwrap_or_default(),
        groups: groups.unwrap_or_default(),
        merge_remote: merge_remote.unwrap_or(true),
        app_settings,
    };

    match (params, passphrase) {
        (Some(p), Some(pw)) => {
            let dav = p.into_config();
            let summary = service
                .upload_with_options(&dav, &pw, &device_id, current_time_ms(), options)
                .await
                .map_err(|e| user_error(&e))?;
            let persisted = store_verified_vault_session(&state, &dav, &pw).await;
            Ok(VaultSyncUploadResult {
                account_count: summary.account_count,
                uploaded_count: summary.uploaded_count,
                ciphertext_bytes: summary.ciphertext_bytes,
                persisted,
                base_url: dav.base_url,
                username: dav.username,
                remote_dir: dav.remote_dir,
            })
        }
        _ => {
            let session = resolve_saved_vault_session(&state).await?;
            let summary = service
                .upload_with_options(
                    &session.to_webdav_config(),
                    &session.passphrase,
                    &device_id,
                    current_time_ms(),
                    options,
                )
                .await
                .map_err(|e| user_error(&e))?;
            Ok(VaultSyncUploadResult {
                account_count: summary.account_count,
                uploaded_count: summary.uploaded_count,
                ciphertext_bytes: summary.ciphertext_bytes,
                persisted: true,
                base_url: session.base_url,
                username: session.username,
                remote_dir: session.remote_dir,
            })
        }
    }
}

/// 读取当前 WebDAV 登录状态（绝不返回密码）。
#[tauri::command]
pub async fn vault_connection_status(
    state: State<'_, AppState>,
) -> Result<crate::service::sync_vault::VaultConnectionStatus, String> {
    if let Some((session, persisted)) = state.cached_vault_session() {
        return Ok(session.connection_status(persisted));
    }
    match crate::service::sync_vault::load_vault_session().await {
        Ok(Some(session)) => {
            let status = session.connection_status(true);
            state.remember_vault_session(session, true);
            Ok(status)
        }
        Ok(None) => Ok(crate::service::sync_vault::VaultConnectionStatus::disconnected()),
        Err(error) => {
            tracing::warn!(%error, "检查已保存的 WebDAV 登录状态失败");
            Ok(crate::service::sync_vault::VaultConnectionStatus::disconnected())
        }
    }
}

/// 使用已保存的 WebDAV 登录凭据与主密码一键上传当前账户设置（免重新输入密码）。
#[tauri::command]
pub async fn vault_quick_upload(
    state: State<'_, AppState>,
    app_settings: Option<serde_json::Value>,
) -> Result<VaultQuickUploadResult, String> {
    let session = resolve_saved_vault_session(&state).await?;
    let service = crate::service::sync_vault::SyncVaultService::new(state.accounts.clone());
    let device_id = device_id_for(&state);
    let options = crate::service::sync_vault::UploadOptions {
        app_settings,
        ..Default::default()
    };
    let summary = service
        .upload_with_options(
            &session.to_webdav_config(),
            &session.passphrase,
            &device_id,
            current_time_ms(),
            options,
        )
        .await
        .map_err(|e| user_error(&e))?;
    Ok(VaultQuickUploadResult {
        account_count: summary.account_count,
        ciphertext_bytes: summary.ciphertext_bytes,
        base_url: session.base_url,
        username: session.username,
        remote_dir: session.remote_dir,
    })
}

/// 清除已保存的 WebDAV 登录凭据（内存 + 系统钥匙串）。
#[tauri::command]
pub async fn vault_clear_connection(state: State<'_, AppState>) -> Result<(), String> {
    state.forget_vault_session();
    if let Err(error) = crate::service::sync_vault::clear_vault_session().await {
        tracing::warn!(%error, "清除系统钥匙串里的 WebDAV 登录状态失败");
    }
    Ok(())
}

/// 设备标识：用数据目录路径的 hash（稳定、不含主机名等敏感信息）。
fn device_id_for(state: &State<'_, AppState>) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    state.data_dir.hash(&mut h);
    format!("dev-{:016x}", h.finish())
}

// ===========================================================================
// 网络与代理设置（SOCKS5 / HTTP CONNECT + 按邮箱类型分流）
// ===========================================================================

/// 读取当前代理设置。
#[tauri::command]
pub async fn get_proxy_settings(
    state: State<'_, AppState>,
) -> Result<smail_core::proxy::ProxySettings, String> {
    Ok(state.proxy.get())
}

/// 保存代理设置（立即对所有后续 IMAP / SMTP 连接生效）。
#[tauri::command]
pub async fn save_proxy_settings(
    state: State<'_, AppState>,
    settings: smail_core::proxy::ProxySettings,
) -> Result<smail_core::proxy::ProxySettings, String> {
    state.proxy.save(settings).map_err(|e| user_error(&e))
}

/// 测试代理服务器到目标邮件服务器端口的连通性（无需先保存即可验证）。
#[tauri::command]
pub async fn test_proxy_connection(
    settings: smail_core::proxy::ProxySettings,
    target_host: Option<String>,
    target_port: Option<u16>,
) -> Result<crate::service::ProxyTestResult, String> {
    crate::service::proxy::test_proxy_connection(&settings, target_host.as_deref(), target_port)
        .await
        .map_err(|e| user_error(&e))
}

// ===========================================================================
// 发件人品牌域名 Logo 本地缓存
// ===========================================================================

/// 按发件域名获取品牌 Logo 的 `data:` URI（优先命中内存与磁盘缓存；失败返回 `null`）。
#[tauri::command]
pub async fn get_domain_avatar(
    state: State<'_, AppState>,
    domain: String,
) -> Result<Option<String>, String> {
    Ok(state.avatars.get_or_fetch(&domain).await)
}

/// 清除本机缓存的品牌域名 Logo 文件，返回清理的数量。
#[tauri::command]
pub async fn clear_avatar_cache(state: State<'_, AppState>) -> Result<usize, String> {
    state.avatars.clear_cache().map_err(|e| user_error(&e))
}

// ===========================================================================
// GitHub Releases 检查更新与 Tauri 官方签名在线更新（含实时进度事件）
// ===========================================================================

/// 构建桌面端官方签名更新器，默认跟随系统代理：
/// Windows / macOS 由 `tauri-plugin-updater` 内置 `system-proxy` 原生读取系统代理；
/// Linux 下环境变量缺失时主动读取 GNOME / KDE 系统代理并注入更新器。
#[cfg(desktop)]
fn build_desktop_updater(
    app: &tauri::AppHandle,
    timeout: Option<std::time::Duration>,
) -> Result<tauri_plugin_updater::Updater, String> {
    use tauri_plugin_updater::UpdaterExt;

    let mut builder = app.updater_builder();
    if let Some(t) = timeout {
        builder = builder.timeout(t);
    }

    #[cfg(target_os = "linux")]
    if crate::service::updater::resolve_env_proxy_url().is_none()
        && let Some(proxy_url) = crate::service::updater::resolve_system_proxy_url()
        && let Ok(parsed) = tauri::Url::parse(&proxy_url)
    {
        builder = builder.proxy(parsed);
    }

    builder
        .build()
        .map_err(|e| format!("初始化官方更新器失败：{e}"))
}

/// 检查更新：桌面端优先走 Tauri 官方 Ed25519 签名更新器（`latest.json`），
/// 旧版 Release 尚无 `latest.json` 时平滑回退到 GitHub Releases API；两条链路默认跟随系统代理。
#[tauri::command]
pub async fn check_for_update(
    app: tauri::AppHandle,
) -> Result<crate::service::updater::UpdateCheckResult, String> {
    if let Some(err) = crate::service::updater::current_rate_limit_error() {
        return Err(err);
    }

    let current = env!("CARGO_PKG_VERSION").to_string();

    #[cfg(desktop)]
    {
        use std::time::Duration;
        if let Ok(updater) = build_desktop_updater(&app, Some(Duration::from_secs(15))) {
            match updater.check().await {
                Ok(Some(update)) => {
                    let tag = format!("v{}", update.version.trim_start_matches(['v', 'V']));
                    return Ok(crate::service::updater::UpdateCheckResult {
                        current_version: current,
                        latest_version: update.version.clone(),
                        has_update: true,
                        release_url: format!(
                            "https://github.com/xyyi0719/smail/releases/tag/{tag}"
                        ),
                        notes: update.body.clone().unwrap_or_default().trim().to_string(),
                        published_at: update.date.map(|d| d.to_string()),
                        asset_name: Some(format!("Smail {tag}（官方签名更新包）")),
                        asset_url: Some(update.download_url.to_string()),
                        asset_size: None,
                        asset_sha256: None,
                        supports_silent_update: true,
                        signed_updater: true,
                    });
                }
                // latest.json 校验通过且无新版本时直接返回，避免再调 api.github.com 消耗限流额度。
                Ok(None) => {
                    return Ok(crate::service::updater::UpdateCheckResult {
                        current_version: current.clone(),
                        latest_version: current,
                        has_update: false,
                        release_url: "https://github.com/xyyi0719/smail/releases/latest"
                            .to_string(),
                        notes: String::new(),
                        published_at: None,
                        asset_name: None,
                        asset_url: None,
                        asset_size: None,
                        asset_sha256: None,
                        supports_silent_update: false,
                        signed_updater: true,
                    });
                }
                Err(err) => {
                    let lower = err.to_string().to_ascii_lowercase();
                    if lower.contains("429")
                        || lower.contains("too many requests")
                        || lower.contains("rate limit")
                    {
                        let secs = crate::service::updater::DEFAULT_RATE_LIMIT_COOLDOWN_SECS;
                        crate::service::updater::record_rate_limit_cooldown(secs);
                        return Err(crate::service::updater::format_rate_limited_error(secs));
                    }
                }
            }
        }
    }

    let _ = app;
    tokio::task::spawn_blocking(move || crate::service::updater::check_latest_release(&current))
        .await
        .map_err(|e| format!("检查更新任务异常：{e}"))?
}

/// 下载并安装更新：命中官方签名更新器时走 `tauri-plugin-updater` 验签并重启，
/// 否则走 SHA-256 校验直连下载，两条链路均通过 `update://progress` 实时汇报进度。
#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    asset_url: String,
    asset_name: String,
    expected_sha256: Option<String>,
    silent: Option<bool>,
    use_signed_updater: Option<bool>,
) -> Result<crate::service::updater::UpdateInstallResult, String> {
    use crate::service::updater::{UPDATE_PROGRESS_EVENT, UpdateProgressEvent};
    use tauri::Emitter;

    #[cfg(desktop)]
    if use_signed_updater.unwrap_or(false) {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicU64, Ordering};

        let updater = build_desktop_updater(&app, None)?;
        let Some(update) = updater
            .check()
            .await
            .map_err(|e| format!("获取签名更新信息失败：{e}"))?
        else {
            return Err("当前已是最新版本".to_string());
        };

        let _ = app.emit(
            UPDATE_PROGRESS_EVENT,
            UpdateProgressEvent {
                downloaded: 0,
                total: None,
                percent: Some(0),
                stage: "downloading".to_string(),
            },
        );

        let downloaded_acc = Arc::new(AtomicU64::new(0));
        let emit_handle = app.clone();
        let finish_handle = app.clone();
        let acc_clone = Arc::clone(&downloaded_acc);

        update
            .download_and_install(
                move |chunk_len, content_length| {
                    let prev = acc_clone.fetch_add(chunk_len as u64, Ordering::Relaxed);
                    let total_down = prev.saturating_add(chunk_len as u64);
                    let percent = content_length
                        .filter(|&len| len > 0)
                        .map(|len| ((total_down.saturating_mul(100)) / len).min(100) as u8);
                    let _ = emit_handle.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateProgressEvent {
                            downloaded: total_down,
                            total: content_length,
                            percent,
                            stage: "downloading".to_string(),
                        },
                    );
                },
                move || {
                    let total_down = downloaded_acc.load(Ordering::Relaxed);
                    let _ = finish_handle.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateProgressEvent {
                            downloaded: total_down,
                            total: Some(total_down),
                            percent: Some(100),
                            stage: "installing".to_string(),
                        },
                    );
                },
            )
            .await
            .map_err(|e| format!("签名校验或安装更新失败：{e}"))?;

        let restart_handle = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            restart_handle.restart();
        });

        return Ok(crate::service::updater::UpdateInstallResult {
            status: "launched".to_string(),
            path: "tauri-updater".to_string(),
            sha256: "ed25519-verified".to_string(),
            verified: true,
        });
    }

    let _ = use_signed_updater;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let progress_app = app.clone();
    let (path, sha256, verified) = tokio::task::spawn_blocking(move || {
        crate::service::updater::download_and_verify_with_progress(
            &asset_url,
            &asset_name,
            expected_sha256.as_deref(),
            &current,
            |ev| {
                let _ = progress_app.emit(UPDATE_PROGRESS_EVENT, ev);
            },
        )
    })
    .await
    .map_err(|e| format!("下载更新任务异常：{e}"))??;

    let path_str = path.to_string_lossy().to_string();
    let can_launch = cfg!(windows) && path_str.to_ascii_lowercase().ends_with("-setup.exe");

    if can_launch {
        let _ = app.emit(
            UPDATE_PROGRESS_EVENT,
            UpdateProgressEvent {
                downloaded: 0,
                total: None,
                percent: Some(100),
                stage: "installing".to_string(),
            },
        );
        crate::service::updater::launch_windows_updater(&path, silent.unwrap_or(false))?;
        let handle = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            handle.exit(0);
        });
        return Ok(crate::service::updater::UpdateInstallResult {
            status: "launched".to_string(),
            path: path_str,
            sha256,
            verified,
        });
    }

    Ok(crate::service::updater::UpdateInstallResult {
        status: "downloaded".to_string(),
        path: path_str,
        sha256,
        verified,
    })
}

// ===========================================================================
// 聚合收件箱（#17）、跨邮箱附件中心（#26）、EML 导出（#36）与本机存储用量（#39）
// ===========================================================================

/// 列出全部账号收件箱的聚合邮件列表。
#[tauri::command]
pub async fn list_unified_inbox(state: State<'_, AppState>) -> Result<Vec<Message>, String> {
    state
        .messages
        .list_unified_inbox()
        .await
        .map_err(|e| user_error(&e))
}

/// 跨账号日期范围只读简报查询（Issue #89：严格只读，遵循 `allowed_account_ids`）。
#[tauri::command]
pub async fn list_briefing_messages(
    state: State<'_, AppState>,
    request: crate::service::message::BriefingQueryRequest,
) -> Result<crate::service::message::BriefingMessagesResponse, String> {
    let allowed = state.ai.current_settings().allowed_account_ids;
    state
        .messages
        .list_briefing_messages(request, &allowed)
        .await
        .map_err(|e| user_error(&e))
}

/// 跨邮箱列出所有普通附件（自动过滤内联签名图）。
#[tauri::command]
pub async fn list_all_attachments(
    state: State<'_, AppState>,
    query: Option<String>,
    account_id: Option<String>,
) -> Result<Vec<crate::service::message::GlobalAttachmentDto>, String> {
    state
        .messages
        .list_all_attachments(query.as_deref(), account_id.as_deref())
        .await
        .map_err(|e| user_error(&e))
}

/// 统计本机数据库、附件与头像缓存占用的磁盘空间（#39）。
#[tauri::command]
pub async fn storage_usage(
    state: State<'_, AppState>,
) -> Result<crate::service::message::StorageUsageDto, String> {
    let data_dir = state.data_dir.clone();
    let accounts = state.accounts.list().await.map_err(|e| user_error(&e))?;
    let account_count = accounts.len();

    tokio::task::spawn_blocking(move || {
        fn file_len(path: &std::path::Path) -> u64 {
            std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
        }
        fn dir_stats(dir: &std::path::Path) -> (u64, usize) {
            let mut bytes = 0u64;
            let mut count = 0usize;
            let Ok(entries) = std::fs::read_dir(dir) else {
                return (0, 0);
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let (b, c) = dir_stats(&p);
                    bytes = bytes.saturating_add(b);
                    count += c;
                } else if p.is_file() {
                    bytes = bytes.saturating_add(file_len(&p));
                    count += 1;
                }
            }
            (bytes, count)
        }

        let db_path = data_dir.join(crate::DB_FILE_NAME);
        let database_bytes = file_len(&db_path)
            + file_len(&data_dir.join(format!("{}-wal", crate::DB_FILE_NAME)))
            + file_len(&data_dir.join(format!("{}-shm", crate::DB_FILE_NAME)));
        let (attachments_bytes, attachment_file_count) = dir_stats(&data_dir.join("attachments"));
        let (avatars_bytes, avatar_file_count) = dir_stats(&data_dir.join("avatars"));
        Ok(crate::service::message::StorageUsageDto {
            database_bytes,
            attachments_bytes,
            avatars_bytes,
            total_bytes: database_bytes
                .saturating_add(attachments_bytes)
                .saturating_add(avatars_bytes),
            account_count,
            attachment_file_count,
            avatar_file_count,
        })
    })
    .await
    .map_err(|e| format!("统计存储空间失败：{e}"))?
}

/// 将本机已缓存的单封邮件导出为标准 `.eml` 文件（#36）。
#[tauri::command]
pub async fn export_message_eml(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    uid: i64,
    target_path: String,
) -> Result<String, String> {
    let message = state
        .messages
        .get_message(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?
        .ok_or_else(|| "找不到该邮件".to_string())?;
    let body = state
        .messages
        .get_body(&account_id, &folder_id, uid)
        .await
        .map_err(|e| user_error(&e))?;

    let eml = crate::service::migration::format_message_as_eml(&message, body.as_ref());
    let out = std::path::PathBuf::from(target_path.trim());
    std::fs::write(&out, eml.as_bytes()).map_err(|e| format!("写入 .eml 文件失败：{e}"))?;
    Ok(out.to_string_lossy().to_string())
}

/// 切换主窗口原生液态玻璃 / 毛玻璃材质：
/// * macOS：优先 `LiquidGlassRegular`（macOS 26+ Tahoe），自动回退 `Sidebar` / `UnderWindowBackground`；
/// * Windows：按主题选用 `Mica` / `MicaDark` / `MicaLight`，不支持 Mica 的系统自动回退 `Acrylic`；
/// * Linux / 移动端：保持常规窗口，由前端 CSS 液态玻璃材质兜底（避免 X11 无合成器黑屏）。
#[tauri::command]
pub fn set_window_glass_effect(
    app: tauri::AppHandle,
    enabled: bool,
    theme: Option<String>,
) -> Result<bool, String> {
    #[cfg(any(target_os = "macos", windows))]
    {
        use tauri::Manager;
        use tauri::window::{Color, Effect, EffectsBuilder};

        let Some(window) = app.get_webview_window("main") else {
            return Ok(false);
        };

        if !enabled {
            let _ = window.set_effects(None);
            let solid = match theme.as_deref() {
                Some("dark") => Color(20, 22, 26, 255),
                _ => Color(247, 248, 250, 255),
            };
            let _ = window.set_background_color(Some(solid));
            return Ok(false);
        }

        let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));

        #[cfg(target_os = "macos")]
        {
            use tauri::window::EffectState;
            let _ = &theme;
            let config = EffectsBuilder::new()
                .effects([
                    Effect::LiquidGlassRegular,
                    Effect::HudWindow,
                    Effect::Sidebar,
                    Effect::UnderWindowBackground,
                ])
                .state(EffectState::FollowsWindowActiveState)
                .radius(14.0)
                .build();
            window
                .set_effects(config)
                .map_err(|e| format!("设置 macOS 液态玻璃材质失败：{e}"))?;
            Ok(true)
        }

        #[cfg(windows)]
        {
            // Windows 10/11 优先启用真正的 DWM Acrylic 实时半透明毛玻璃（可透出桌面壁纸与底层窗口），
            // 并附带清透的浅/深色玻璃染色，再降级到 Mica，避免单纯 Mica 在浅色壁纸下几乎无感。
            let (tint, mica) = match theme.as_deref() {
                Some("dark") => (Color(18, 22, 32, 128), Effect::MicaDark),
                Some("light") => (Color(246, 249, 255, 96), Effect::MicaLight),
                _ => (Color(246, 249, 255, 96), Effect::Mica),
            };
            let config = EffectsBuilder::new()
                .effects([Effect::Acrylic, mica])
                .color(tint)
                .build();
            window
                .set_effects(config)
                .map_err(|e| format!("设置 Windows 液态玻璃材质失败：{e}"))?;
            Ok(true)
        }
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    {
        // Linux / Android 无系统级透明窗口毛玻璃桥接，返回 false 让前端自动启用大气折射渐变玻璃层。
        let _ = (app, enabled, theme);
        Ok(false)
    }
}

/// 切换桌面端原生顶部菜单与托盘菜单语言（#67）。
#[tauri::command]
pub fn set_app_locale(app: tauri::AppHandle, locale: String) -> Result<String, String> {
    #[cfg(desktop)]
    {
        let resolved = crate::app_menu::AppLocale::from_tag(&locale);
        crate::app_menu::apply_locale(&app, resolved)
            .map_err(|e| format!("更新应用菜单语言失败：{e}"))?;
        Ok(resolved.code().to_string())
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(locale)
    }
}

/// 读取当前 AI 配置与本地 MCP 运行状态（#10 / #14）。
#[tauri::command]
pub async fn get_ai_settings(
    state: State<'_, AppState>,
) -> Result<crate::service::ai::AiSettingsView, String> {
    Ok(state.ai.view().await)
}

/// 保存 AI 配置（密钥只存系统钥匙串，切换 Base URL 不复用旧密钥 #14）。
#[tauri::command]
pub async fn save_ai_settings(
    state: State<'_, AppState>,
    settings: crate::service::ai::AiSettings,
    new_api_key: Option<String>,
    clear_api_key: Option<bool>,
) -> Result<crate::service::ai::AiSettingsView, String> {
    state
        .ai
        .save_settings(settings, new_api_key, clear_api_key.unwrap_or(false))
        .await
}

/// 检测本机已安装的 AI CLI（#11 / #14）。
#[tauri::command]
pub fn detect_local_ai_clis() -> Vec<crate::service::ai::DetectedAiCli> {
    crate::service::ai::AiManager::detect_local_clis()
}

/// 拉取自定义 OpenAI 兼容接口可用模型列表（#14）。
#[tauri::command]
pub async fn fetch_ai_models(
    state: State<'_, AppState>,
    base_url: String,
    api_key: Option<String>,
) -> Result<Vec<String>, String> {
    state.ai.fetch_api_models(base_url, api_key).await
}

/// 使用示例文本测试当前 AI 来源连通性（#14）。
#[tauri::command]
pub async fn test_ai_connection(
    state: State<'_, AppState>,
) -> Result<crate::service::ai::AiTaskResult, String> {
    state.ai.test_connection().await
}

/// 运行 AI 侧栏 / 简报 / 分类辅助任务（#11 / #15 / #16）。
#[tauri::command]
pub async fn run_ai_task(
    state: State<'_, AppState>,
    request: crate::service::ai::AiTaskRequest,
) -> Result<crate::service::ai::AiTaskResult, String> {
    state.ai.run_task(request).await
}

/// 运行内置 S Agent 单轮跨邮箱查信与动作规划（#88）。
#[tauri::command]
pub async fn run_s_agent_turn(
    state: State<'_, AppState>,
    request: crate::service::ai::SAgentTurnRequest,
) -> Result<crate::service::ai::SAgentTurnResult, String> {
    let session_cred = |acc_id: &str| state.credential(acc_id);
    let services = crate::service::ai::SAgentServices {
        accounts: &state.accounts,
        messages: &state.messages,
        compose: &state.compose,
        sync: &state.sync,
        session_credential: &session_cred,
    };
    state.ai.run_s_agent_turn(request, services).await
}

/// 执行或撤销一项经权限校验 / 用户确认的 S Agent 邮件动作（#88）。
#[tauri::command]
pub async fn execute_s_agent_action(
    state: State<'_, AppState>,
    request: crate::service::ai::SAgentExecuteActionRequest,
) -> Result<crate::service::ai::SAgentExecuteActionResult, String> {
    let session_cred = |acc_id: &str| state.credential(acc_id);
    let services = crate::service::ai::SAgentServices {
        accounts: &state.accounts,
        messages: &state.messages,
        compose: &state.compose,
        sync: &state.sync,
        session_credential: &session_cred,
    };
    state.ai.execute_s_agent_action(request, &services).await
}

/// 启动本地 MCP 服务（仅绑定 127.0.0.1 #10）。
#[tauri::command]
pub async fn start_mcp_server(state: State<'_, AppState>) -> Result<String, String> {
    state
        .ai
        .start_mcp(state.messages.clone(), state.compose.clone())
        .await
}

/// 停止本地 MCP 服务（#10）。
#[tauri::command]
pub fn stop_mcp_server(state: State<'_, AppState>) -> Result<(), String> {
    state.ai.stop_mcp()
}

/// 创建新的 MCP 客户端授权与一次性明文 Token（#10）。
#[tauri::command]
pub fn create_mcp_client(
    state: State<'_, AppState>,
    name: String,
    readonly: bool,
    allowed_account_ids: Vec<String>,
) -> Result<crate::service::ai::McpClientGrantResult, String> {
    state
        .ai
        .create_mcp_client(name, readonly, allowed_account_ids)
}

/// 撤销指定 MCP 客户端授权（#10）。
#[tauri::command]
pub fn revoke_mcp_client(state: State<'_, AppState>, client_id: String) -> Result<bool, String> {
    state.ai.revoke_mcp_client(&client_id)
}

/// 设置关闭主窗口后的行为：`tray`（退到托盘继续后台收信）或 `quit`（直接退出 #20）。
#[tauri::command]
pub fn set_close_behavior(behavior: String) -> Result<String, String> {
    let quit = behavior.trim().eq_ignore_ascii_case("quit");
    #[cfg(desktop)]
    crate::tray::set_close_behavior(quit);
    Ok(if quit {
        "quit".to_string()
    } else {
        "tray".to_string()
    })
}

/// 读取当前开机自启状态（#20；移动端固定返回 false）。
#[tauri::command]
pub fn get_autostart_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt as _;
        Ok(app.autolaunch().is_enabled().unwrap_or(false))
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(false)
    }
}

/// 设置开机自启（#20）。
#[tauri::command]
pub fn set_autostart_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt as _;
        let manager = app.autolaunch();
        let res = if enabled {
            manager.enable()
        } else {
            manager.disable()
        };
        res.map_err(|e| format!("更新开机自启失败：{e}"))?;
        Ok(manager.is_enabled().unwrap_or(enabled))
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, enabled);
        Ok(false)
    }
}

/// 读取 AI 本机调用与估算用量统计（#39；不含任何邮件正文、提示词或密钥）。
#[tauri::command]
pub fn get_ai_usage_stats(
    state: State<'_, AppState>,
) -> Result<crate::service::ai::AiUsageStatsDto, String> {
    Ok(state.ai.usage_stats())
}

/// 清空本机 AI 用量统计记录（#39）。
#[tauri::command]
pub fn clear_ai_usage_stats(state: State<'_, AppState>) -> Result<(), String> {
    state.ai.clear_usage_stats()
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearCacheResultDto {
    pub removed_files: usize,
    pub freed_bytes: u64,
}

/// 清理本机已下载附件缓存（#39）：仅清理 `<data_dir>/attachments` 中可重新下载的缓存文件，
/// 绝不删除草稿、待发附件、本地归档数据库或用户另存文件。
#[tauri::command]
pub async fn clear_attachment_cache(
    state: State<'_, AppState>,
) -> Result<ClearCacheResultDto, String> {
    let attach_dir = state.data_dir.join("attachments");
    tokio::task::spawn_blocking(move || {
        fn remove_dir_files(dir: &std::path::Path) -> (usize, u64) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return (0, 0);
            };
            let mut removed = 0usize;
            let mut freed = 0u64;
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let (r, f) = remove_dir_files(&p);
                    removed += r;
                    freed = freed.saturating_add(f);
                    let _ = std::fs::remove_dir(&p);
                } else if p.is_file() {
                    let len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    if std::fs::remove_file(&p).is_ok() {
                        removed += 1;
                        freed = freed.saturating_add(len);
                    }
                }
            }
            (removed, freed)
        }
        let (removed_files, freed_bytes) = remove_dir_files(&attach_dir);
        ClearCacheResultDto {
            removed_files,
            freed_bytes,
        }
    })
    .await
    .map_err(|e| format!("清理附件缓存失败：{e}"))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountQuotaDto {
    pub account_id: String,
    pub email: String,
    pub supported: bool,
    pub used_bytes: Option<u64>,
    pub limit_bytes: Option<u64>,
    pub checked_at_ms: i64,
    pub note: String,
}

/// 查询各账号邮箱服务器配额（#39）：未提供 IMAP QUOTA 扩展时诚实标注「服务商未提供」，不拿本机缓存冒充。
#[tauri::command]
pub async fn get_account_quotas(
    state: State<'_, AppState>,
) -> Result<Vec<AccountQuotaDto>, String> {
    let accounts = state.accounts.list().await.map_err(|e| user_error(&e))?;
    let now = crate::service::current_time_ms();
    Ok(accounts
        .into_iter()
        .map(|acc| AccountQuotaDto {
            account_id: acc.id,
            email: acc.email,
            supported: false,
            used_bytes: None,
            limit_bytes: None,
            checked_at_ms: now,
            note: "服务商未提供（不以本机缓存代替）".to_string(),
        })
        .collect())
}

/// 预览待导入的 EML / MBOX 文件列表（#36）。
#[tauri::command]
pub async fn preview_mail_import(
    paths: Vec<String>,
) -> Result<crate::service::migration::ImportPreviewDto, String> {
    tokio::task::spawn_blocking(move || crate::service::migration::preview_import_files(&paths))
        .await
        .map_err(|e| format!("预览导入文件失败：{e}"))
}

/// 导入 EML / MBOX 历史邮件至本机归档文件夹（#36；不自动上传至任何邮箱服务器）。
#[tauri::command]
pub async fn import_mail_files(
    state: State<'_, AppState>,
    account_id: String,
    folder_name: Option<String>,
    paths: Vec<String>,
) -> Result<crate::service::migration::ImportMailResultDto, String> {
    crate::service::migration::import_mail_files(
        state.pool(),
        &account_id,
        folder_name.as_deref(),
        &paths,
    )
    .await
}

/// 将指定文件夹内的邮件导出为标准 `.mbox` 文件（#36）。
#[tauri::command]
pub async fn export_folder_mbox(
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    target_path: String,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Result<crate::service::migration::ExportMailResultDto, String> {
    crate::service::migration::export_folder_mbox(
        state.pool(),
        &account_id,
        &folder_id,
        &target_path,
        since_ms,
        until_ms,
    )
    .await
}

/// 在桌面端打开独立阅读或独立写信窗口（#38）；若同 label 窗口已存在则直接聚焦。
#[tauri::command]
pub fn open_detached_window(
    app: tauri::AppHandle,
    label: String,
    title: String,
    url_path: String,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<String, String> {
    #[cfg(desktop)]
    {
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
        let safe_label: String = label
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(48)
            .collect();
        if safe_label.is_empty() || safe_label == "main" {
            return Err("无效的独立窗口标识".to_string());
        }
        if let Some(existing) = app.get_webview_window(&safe_label) {
            let _ = existing.show();
            let _ = existing.unminimize();
            let _ = existing.set_focus();
            return Ok(safe_label);
        }
        let clean_path = url_path.trim_start_matches('/').to_string();
        let w = width.unwrap_or(880.0).clamp(480.0, 1600.0);
        let h = height.unwrap_or(680.0).clamp(420.0, 1200.0);
        WebviewWindowBuilder::new(&app, &safe_label, WebviewUrl::App(clean_path.into()))
            .title(if title.trim().is_empty() {
                "Smail"
            } else {
                title.trim()
            })
            .inner_size(w, h)
            .min_inner_size(460.0, 400.0)
            .center()
            .build()
            .map_err(|e| format!("打开独立窗口失败：{e}"))?;
        Ok(safe_label)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, label, title, url_path, width, height);
        Err("当前平台不支持独立多窗口".to_string())
    }
}

/// 将主窗口置前（用于独立写信窗口「放回右栏」接管草稿时）。
#[tauri::command]
pub fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
    }
    Ok(())
}

/// 独立写信窗口「放回右栏」Rust 侧双保险跨窗投递：
/// 先将主窗口 show/unminimize/set_focus，再用 `emit_to("main", ...)` 精准投递，
/// 避免仅靠前端跨窗事件受 ACL/WebView 时序影响而静默失败。
#[tauri::command]
pub fn redock_compose_to_main(
    app: tauri::AppHandle,
    payload: serde_json::Value,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri::{Emitter, Manager};
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        } else {
            return Err("找不到主窗口".to_string());
        }
        app.emit_to("main", "app://redock-compose", payload)
            .map_err(|e| format!("投递放回事件至主窗口失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, payload);
        Err("当前平台不支持独立多窗口".to_string())
    }
}

/// 同步应用锁定状态至后端与全部窗口（#37）：锁定时默认暂停外部 MCP 读写，但不撤销授权。
///
/// 安全边界：若已设置本机口令，禁止直接经由 `set_app_lock_state(false)` 绕过验证解锁，
/// 必须先通过 `verify_app_lock_passcode` 或 `authenticate_system_user`。
#[tauri::command]
pub fn set_app_lock_state(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    locked: bool,
) -> Result<bool, String> {
    use tauri::Emitter;
    if locked {
        invalidate_system_auth_context();
    } else if state.ai.is_app_locked() && lock_hash_path(&state).exists() {
        let recently_authed = system_auth_cache()
            .lock()
            .ok()
            .and_then(|g| {
                reusable_auth_method(
                    g.last_success.as_ref(),
                    std::time::Instant::now(),
                    SYSTEM_AUTH_REUSE_WINDOW,
                )
            })
            .is_some();
        if !recently_authed {
            return Err("应用当前已锁定，请先通过本机口令或系统验证解锁。".to_string());
        }
    }
    state.ai.set_app_locked(locked);
    let _ = app.emit("app://lock-state", serde_json::json!({ "locked": locked }));
    Ok(locked)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct StoredLockHash {
    salt: String,
    hash: String,
    #[serde(default)]
    kdf: Option<String>,
}

fn lock_hash_path(state: &AppState) -> std::path::PathBuf {
    state.data_dir.join("app_lock_hash.json")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn compute_legacy_lock_hash(salt: &str, passcode: &str) -> String {
    use ring::digest;
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"smail-lock-v1:");
    ctx.update(salt.as_bytes());
    ctx.update(b":");
    ctx.update(passcode.as_bytes());
    ctx.finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn compute_argon2_lock_hash(salt: &str, passcode: &str) -> Result<String, String> {
    let key = smail_crypto::kdf::derive_key(
        passcode.as_bytes(),
        salt.as_bytes(),
        smail_crypto::kdf::KdfParams::DEFAULT,
    )
    .map_err(|e| format!("口令哈希派生失败：{e}"))?;
    Ok(key.iter().map(|b| format!("{b:02x}")).collect())
}

struct PasscodeThrottle {
    failures: u32,
    blocked_until: Option<std::time::Instant>,
}

fn passcode_throttle() -> &'static std::sync::Mutex<PasscodeThrottle> {
    static THROTTLE: std::sync::OnceLock<std::sync::Mutex<PasscodeThrottle>> =
        std::sync::OnceLock::new();
    THROTTLE.get_or_init(|| {
        std::sync::Mutex::new(PasscodeThrottle {
            failures: 0,
            blocked_until: None,
        })
    })
}

/// 设置或清除应用锁本机解锁口令（#37；使用 Argon2id 加盐哈希，不存明文，锁定状态下禁止修改）。
#[tauri::command]
pub fn set_app_lock_passcode(state: State<'_, AppState>, passcode: String) -> Result<bool, String> {
    if state.ai.is_app_locked() {
        return Err("应用处于锁定状态，解锁后才能修改或清除解锁口令。".to_string());
    }
    let trimmed = passcode.trim();
    let path = lock_hash_path(&state);
    if trimmed.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(false);
    }
    if trimmed.chars().count() < 4 {
        return Err("解锁口令至少需要 4 位字符".to_string());
    }
    let salt = crate::service::new_operation_id();
    let stored = StoredLockHash {
        hash: compute_argon2_lock_hash(&salt, trimmed)?,
        salt,
        kdf: Some("argon2id".to_string()),
    };
    let json = serde_json::to_string_pretty(&stored).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("保存应用锁口令失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(true)
}

/// 检查是否已设置应用锁口令（#37）。
#[tauri::command]
pub fn has_app_lock_passcode(state: State<'_, AppState>) -> Result<bool, String> {
    Ok(lock_hash_path(&state).exists())
}

/// 校验应用锁口令（#37；兼容 Argon2id 与旧版加盐 SHA-256，恒定时间比对 + 连续错误退避）。
#[tauri::command]
pub fn verify_app_lock_passcode(
    state: State<'_, AppState>,
    passcode: String,
) -> Result<bool, String> {
    if let Ok(guard) = passcode_throttle().lock()
        && let Some(until) = guard.blocked_until
        && std::time::Instant::now() < until
    {
        let left = until
            .saturating_duration_since(std::time::Instant::now())
            .as_secs()
            .max(1);
        return Err(format!("口令错误次数过多，请 {left} 秒后再试。"));
    }

    let path = lock_hash_path(&state);
    let raw = match std::fs::read_to_string(&path) {
        Ok(r) => r,
        Err(_) => return Ok(false),
    };
    let stored: StoredLockHash =
        serde_json::from_str(&raw).map_err(|e| format!("读取锁屏口令失败：{e}"))?;
    let candidate = match stored.kdf.as_deref() {
        Some("argon2id") => compute_argon2_lock_hash(&stored.salt, passcode.trim())?,
        _ => compute_legacy_lock_hash(&stored.salt, passcode.trim()),
    };
    let ok = constant_time_eq(candidate.as_bytes(), stored.hash.as_bytes());

    if let Ok(mut guard) = passcode_throttle().lock() {
        if ok {
            guard.failures = 0;
            guard.blocked_until = None;
        } else {
            guard.failures = guard.failures.saturating_add(1);
            if guard.failures >= 5 {
                guard.blocked_until =
                    Some(std::time::Instant::now() + std::time::Duration::from_secs(30));
            }
        }
    }

    if ok {
        if let Ok(mut guard) = system_auth_cache().lock() {
            guard.last_success = Some((std::time::Instant::now(), "passcode".to_string()));
        }
        state.ai.set_app_locked(false);
    }
    Ok(ok)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemAuthResultDto {
    pub supported: bool,
    pub authenticated: bool,
    pub method: String,
    pub status: String,
    pub message: String,
}

const SYSTEM_AUTH_REUSE_WINDOW: std::time::Duration = std::time::Duration::from_secs(5);

struct SystemAuthContextCache {
    last_success: Option<(std::time::Instant, String)>,
}

fn system_auth_cache() -> &'static std::sync::Mutex<SystemAuthContextCache> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<SystemAuthContextCache>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(SystemAuthContextCache { last_success: None }))
}

#[cfg(target_os = "macos")]
fn system_auth_gate() -> &'static tokio::sync::Mutex<()> {
    static GATE: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// 显式重新上锁时立即作废短时间窗内的系统认证复用状态。
fn invalidate_system_auth_context() {
    if let Ok(mut guard) = system_auth_cache().lock() {
        guard.last_success = None;
    }
}

fn reusable_auth_method(
    last_success: Option<&(std::time::Instant, String)>,
    now: std::time::Instant,
    window: std::time::Duration,
) -> Option<String> {
    let (at, method) = last_success?;
    if now.saturating_duration_since(*at) <= window {
        Some(method.clone())
    } else {
        None
    }
}

#[cfg(any(target_os = "macos", test))]
fn map_swift_auth_outcome(exit_code: Option<i32>, stdout: &str) -> SystemAuthResultDto {
    let tag = stdout.trim();
    match (exit_code, tag) {
        (Some(0), _) | (_, "biometric_used") => SystemAuthResultDto {
            supported: true,
            authenticated: true,
            method: "touch_id".to_string(),
            status: "biometric_used".to_string(),
            message: "已通过 Touch ID 验证解锁".to_string(),
        },
        (Some(10), _) | (_, "fallback_password") => SystemAuthResultDto {
            supported: true,
            authenticated: true,
            method: "macos_password".to_string(),
            status: "fallback_password".to_string(),
            message: "已通过 macOS 系统密码验证解锁".to_string(),
        },
        (Some(1), _) | (_, "cancelled") => SystemAuthResultDto {
            supported: true,
            authenticated: false,
            method: "macos_local_auth".to_string(),
            status: "cancelled".to_string(),
            message: "已取消 Touch ID 验证，可再次使用指纹或输入本机解锁口令解锁。".to_string(),
        },
        (Some(2), _) | (_, "unavailable") => SystemAuthResultDto {
            supported: false,
            authenticated: false,
            method: "passcode".to_string(),
            status: "unavailable".to_string(),
            message: "当前系统环境不可用 Touch ID 或系统密码验证，请使用本机解锁口令。".to_string(),
        },
        _ => SystemAuthResultDto {
            supported: true,
            authenticated: false,
            method: "macos_local_auth".to_string(),
            status: "failed".to_string(),
            message: "系统身份验证未通过，可再次使用 Touch ID 或输入本机解锁口令解锁。".to_string(),
        },
    }
}

#[cfg(target_os = "macos")]
const MACOS_LOCAL_AUTH_SWIFT: &str = r#"
import LocalAuthentication
import Foundation

let reason = ProcessInfo.processInfo.environment["SMAIL_AUTH_REASON"] ?? "验证身份以解锁 Smail"
let ctx = LAContext()
ctx.touchIDAuthenticationAllowableReuseDuration = 5
let sem = DispatchSemaphore(value: 0)

var bioErr: NSError?
if ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioErr) {
    var shouldFallback = false
    var exitCode: Int32 = 3
    var status = "failed"
    ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, err in
        defer { sem.signal() }
        if ok {
            status = "biometric_used"
            exitCode = 0
            return
        }
        let code = (err as NSError?)?.code ?? -1
        if code == LAError.userCancel.rawValue
            || code == LAError.systemCancel.rawValue
            || code == LAError.appCancel.rawValue {
            status = "cancelled"
            exitCode = 1
            return
        }
        if code == LAError.userFallback.rawValue
            || code == LAError.biometryNotAvailable.rawValue
            || code == LAError.biometryNotEnrolled.rawValue
            || code == LAError.biometryLockout.rawValue {
            shouldFallback = true
            return
        }
        status = "failed"
        exitCode = 3
    }
    sem.wait()
    if !shouldFallback {
        print(status)
        exit(exitCode)
    }
}

let fbCtx = LAContext()
var fbErr: NSError?
if fbCtx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &fbErr) {
    var fbCode: Int32 = 3
    var fbStatus = "failed"
    fbCtx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, err in
        defer { sem.signal() }
        if ok {
            fbStatus = "fallback_password"
            fbCode = 10
            return
        }
        let code = (err as NSError?)?.code ?? -1
        if code == LAError.userCancel.rawValue
            || code == LAError.systemCancel.rawValue
            || code == LAError.appCancel.rawValue {
            fbStatus = "cancelled"
            fbCode = 1
            return
        }
        fbStatus = "failed"
        fbCode = 3
    }
    sem.wait()
    print(fbStatus)
    exit(fbCode)
} else {
    print("unavailable")
    exit(2)
}
"#;

/// 调用系统原生身份验证（#37 / #93）：
/// - macOS 优先唤起 Touch ID，无硬件/未录入/选择回退时平滑切换至系统密码；
/// - 同一解锁动作串行合并，且短时间窗内复用有效认证上下文（显式重新上锁会立即作废）；
/// - 脱敏记录验证状态结果（`biometric_used` / `fallback_password` / `cancelled` / `unavailable`）。
#[tauri::command]
pub async fn authenticate_system_user(
    state: State<'_, AppState>,
    reason: String,
) -> Result<SystemAuthResultDto, String> {
    #[cfg(target_os = "macos")]
    {
        let _gate = system_auth_gate().lock().await;
        if let Ok(guard) = system_auth_cache().lock()
            && let Some(method) = reusable_auth_method(
                guard.last_success.as_ref(),
                std::time::Instant::now(),
                SYSTEM_AUTH_REUSE_WINDOW,
            )
        {
            state.ai.set_app_locked(false);
            tracing::info!(
                stage = "local_auth",
                status = "reused_context",
                method = %method,
                "复用短时间窗内有效的系统身份验证上下文"
            );
            return Ok(SystemAuthResultDto {
                supported: true,
                authenticated: true,
                method,
                status: "reused_context".to_string(),
                message: "已复用有效系统身份验证状态".to_string(),
            });
        }

        let prompt = if reason.trim().is_empty() {
            "验证身份以解锁 Smail".to_string()
        } else {
            reason.trim().to_string()
        };
        let output = tokio::task::spawn_blocking(move || {
            // 固定系统绝对路径 `/usr/bin/swift`，防止 PATH 劫持伪造认证结果。
            std::process::Command::new("/usr/bin/swift")
                .args(["-e", MACOS_LOCAL_AUTH_SWIFT])
                .env("SMAIL_AUTH_REASON", prompt)
                .output()
        })
        .await
        .map_err(|e| format!("调用系统验证失败：{e}"))?;

        let result = match output {
            Ok(out) => {
                map_swift_auth_outcome(out.status.code(), &String::from_utf8_lossy(&out.stdout))
            }
            Err(_) => SystemAuthResultDto {
                supported: false,
                authenticated: false,
                method: "passcode".to_string(),
                status: "unavailable".to_string(),
                message: "当前系统环境无法调用 Touch ID 或系统密码验证，请使用本机解锁口令。"
                    .to_string(),
            },
        };

        if result.authenticated {
            if let Ok(mut guard) = system_auth_cache().lock() {
                guard.last_success = Some((std::time::Instant::now(), result.method.clone()));
            }
            state.ai.set_app_locked(false);
        }

        tracing::info!(
            stage = "local_auth",
            status = %result.status,
            method = %result.method,
            authenticated = result.authenticated,
            "完成 macOS 应用锁系统身份验证"
        );
        return Ok(result);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (state, reason);
        let _ = SYSTEM_AUTH_REUSE_WINDOW;
        let _ = reusable_auth_method;
        Ok(SystemAuthResultDto {
            supported: false,
            authenticated: false,
            method: "passcode".to_string(),
            status: "unavailable".to_string(),
            message: "当前桌面环境不支持原生生物识别，请使用本机解锁口令。".to_string(),
        })
    }
}

#[cfg(test)]
mod system_auth_tests {
    use super::*;

    #[test]
    fn maps_swift_auth_exit_codes_and_tags_accurately() {
        let bio = map_swift_auth_outcome(Some(0), "biometric_used\n");
        assert!(bio.supported && bio.authenticated);
        assert_eq!(bio.status, "biometric_used");
        assert_eq!(bio.method, "touch_id");

        let fb = map_swift_auth_outcome(Some(10), "fallback_password\n");
        assert!(fb.supported && fb.authenticated);
        assert_eq!(fb.status, "fallback_password");
        assert_eq!(fb.method, "macos_password");

        let cancel = map_swift_auth_outcome(Some(1), "cancelled\n");
        assert!(cancel.supported && !cancel.authenticated);
        assert_eq!(cancel.status, "cancelled");
        assert!(cancel.message.contains("已取消 Touch ID"));

        let unavail = map_swift_auth_outcome(Some(2), "unavailable\n");
        assert!(!unavail.supported && !unavail.authenticated);
        assert_eq!(unavail.status, "unavailable");

        let failed = map_swift_auth_outcome(Some(3), "failed\n");
        assert!(failed.supported && !failed.authenticated);
        assert_eq!(failed.status, "failed");
    }

    #[test]
    fn reuse_window_respects_expiration_and_manual_invalidation() {
        let now = std::time::Instant::now();
        let fresh = (now, "touch_id".to_string());
        assert_eq!(
            reusable_auth_method(
                Some(&fresh),
                now + std::time::Duration::from_secs(2),
                std::time::Duration::from_secs(5),
            ),
            Some("touch_id".to_string())
        );
        assert_eq!(
            reusable_auth_method(
                Some(&fresh),
                now + std::time::Duration::from_secs(6),
                std::time::Duration::from_secs(5),
            ),
            None
        );

        if let Ok(mut guard) = system_auth_cache().lock() {
            guard.last_success = Some((std::time::Instant::now(), "touch_id".to_string()));
        }
        invalidate_system_auth_context();
        if let Ok(guard) = system_auth_cache().lock() {
            assert!(guard.last_success.is_none());
        }
    }
}

/// 更新菜单栏 / 托盘的实时收发活动状态（#8；默认不泄露邮箱、收件人、主题或正文）。
#[tauri::command]
pub fn update_live_activity_status(
    app: tauri::AppHandle,
    phase: String,
    text: String,
    tooltip: Option<String>,
) -> Result<(), String> {
    use tauri::Emitter;
    #[cfg(desktop)]
    crate::tray::update_live_status(&app, &text, tooltip.as_deref());
    let _ = app.emit(
        "app://live-activity",
        serde_json::json!({
            "phase": phase,
            "text": text,
            "tooltip": tooltip,
        }),
    );
    Ok(())
}

/// 查询当前系统通知权限状态（`granted` / `denied` / `prompt` / `unsupported`）。
#[tauri::command]
pub fn get_notification_permission_status<R: Runtime>(app: AppHandle<R>) -> String {
    crate::notify::query_permission_status(&app)
}

/// 切换应用前后台省电模式（后台暂停常驻 IDLE 长连接并拉长轮询间隔，显著降低移动与笔记本耗电）。
#[tauri::command]
pub fn set_app_background(background: bool) {
    smail_sync::set_background_mode(background);
}

/// 主动申请系统通知权限（用于开启通知总开关时立即触发系统授权弹窗）。
#[tauri::command]
pub fn request_notification_permission<R: Runtime>(app: AppHandle<R>) -> String {
    crate::notify::request_permission_status(&app)
}

/// 主动申请通知权限（如尚未授权）并发送一条测试系统通知横幅。
#[tauri::command]
pub fn send_test_notification<R: Runtime>(
    app: AppHandle<R>,
) -> crate::notify::TestNotificationResult {
    crate::notify::send_test_notification(&app)
}
