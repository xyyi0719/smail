//! 账户应用服务。
//!
//! 把「前端来的请求」变成「落库的账户」，并把「库里的账户」变成「前端要的 DTO」。
//! 中间不出现 Tauri 类型。
//!
//! ## 零迁移支持「手动收信模式（`poll_interval_secs == 0`）」
//!
//! 现有 SQLite schema（`0001_init.sql`）对 `account.poll_interval_secs` 设有
//! `CHECK (poll_interval_secs > 0)` 约束。在不修改迁移、不破坏既有 DAO 约束测试的
//! 前提下，手动模式标记持久化在 `<data_dir>/manual_sync.json` 中（无任何敏感信息），
//! 读取返回给前端与调度器时投影为 `poll_interval_secs = 0`，写回 SQLite 时保留库内
//! 正数间隔兜底，保证 `save_credential` / `forget_credential` 等 `get → update` 链路安全。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use smail_api::NewAccountRequest;
use smail_core::model::{Account, SyncMode};
use smail_core::{AppError, AppResult};
use smail_store::dao::account as account_dao;
use sqlx::SqlitePool;

use super::current_time_ms;

/// 手动收信标记文件名（位于数据目录下，仅存账户 ID 列表）。
pub const MANUAL_SYNC_FILE_NAME: &str = "manual_sync.json";
/// 自动收信间隔最小值（1 分钟）。
pub const MIN_POLL_INTERVAL_SECS: i32 = 60;
/// 自动收信间隔最大值（24 小时）。
pub const MAX_POLL_INTERVAL_SECS: i32 = 86_400;
/// 当库内旧值为空或需要占位时的正数默认间隔（5 分钟）。
const FALLBACK_DB_POLL_INTERVAL_SECS: i64 = 300;

/// 手动收信模式持久化仓库（线程安全、可克隆共享）。
#[derive(Debug, Clone)]
pub struct ManualSyncStore {
    path: Option<PathBuf>,
    ids: Arc<Mutex<BTreeSet<String>>>,
}

impl ManualSyncStore {
    /// 从数据目录加载 `<data_dir>/manual_sync.json`（文件不存在视为空集合）。
    pub fn load(data_dir: PathBuf) -> Self {
        let path = data_dir.join(MANUAL_SYNC_FILE_NAME);
        let ids = read_manual_ids(&path).unwrap_or_default();
        Self {
            path: Some(path),
            ids: Arc::new(Mutex::new(ids)),
        }
    }

    /// 构造仅内存态仓库（适用于无数据目录的单元测试）。
    pub fn in_memory() -> Self {
        Self {
            path: None,
            ids: Arc::new(Mutex::new(BTreeSet::new())),
        }
    }

    /// 判断某账户是否处于手动收信模式。
    pub fn is_manual(&self, account_id: &str) -> bool {
        self.ids
            .lock()
            .map(|guard| guard.contains(account_id))
            .unwrap_or(false)
    }

    /// 设置某账户的手动收信标记并落盘（仅在配置了路径时写文件）。
    ///
    /// 持锁完成落盘后再替换内存集合，避免并发写入乱序、临时文件冲突，
    /// 以及磁盘写入失败时造成内存与落盘状态不一致。
    pub fn set_manual(&self, account_id: &str, manual: bool) -> AppResult<()> {
        let mut guard = self
            .ids
            .lock()
            .map_err(|_| AppError::Other("手动收信配置锁已损坏".to_string()))?;
        let mut next = guard.clone();
        if manual {
            next.insert(account_id.to_string());
        } else {
            next.remove(account_id);
        }
        if let Some(path) = &self.path {
            write_manual_ids(path, &next)?;
        }
        *guard = next;
        Ok(())
    }
}

fn read_manual_ids(path: &Path) -> Option<BTreeSet<String>> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<BTreeSet<String>>(&raw).ok()
}

fn write_manual_ids(path: &Path, ids: &BTreeSet<String>) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Io(format!("创建手动收信配置目录失败：{e}")))?;
    }
    let json = serde_json::to_string_pretty(ids)
        .map_err(|e| AppError::Other(format!("序列化手动收信配置失败：{e}")))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes())
        .map_err(|e| AppError::Io(format!("写入手动收信配置失败：{e}")))?;
    std::fs::rename(&tmp, path)
        .map_err(|e| AppError::Io(format!("替换手动收信配置文件失败：{e}")))?;
    Ok(())
}

/// 校验自动收信间隔：`0` 表示手动收信，其余仅允许 `60..=86_400` 秒。
pub fn validate_poll_interval_secs(poll_interval_secs: i32) -> AppResult<i64> {
    if poll_interval_secs == 0
        || (MIN_POLL_INTERVAL_SECS..=MAX_POLL_INTERVAL_SECS).contains(&poll_interval_secs)
    {
        Ok(i64::from(poll_interval_secs))
    } else {
        Err(AppError::Invalid(
            "自动收信间隔仅支持手动（0）或 1 分钟至 24 小时（60–86400 秒）".to_string(),
        ))
    }
}

/// 判断账户是否应启动后台自动调度。
///
/// 手动轮询模式（`SyncMode::Poll` 且 `poll_interval_secs == 0`）不启动后台定时轮询，
/// 仍允许用户在界面点击收件箱手动触发 `sync_account`。
pub fn should_auto_schedule(account: &Account) -> bool {
    !(account.sync_mode == SyncMode::Poll && account.poll_interval_secs == 0)
}

/// 账户服务。
#[derive(Debug, Clone)]
pub struct AccountService {
    pool: SqlitePool,
    manual: ManualSyncStore,
}

impl AccountService {
    /// 用连接池构造（默认使用内存态手动模式仓库）。
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            manual: ManualSyncStore::in_memory(),
        }
    }

    /// 挂载持久化的手动收信模式仓库。
    pub fn with_manual_store(mut self, manual: ManualSyncStore) -> Self {
        self.manual = manual;
        self
    }

    fn apply_manual_projection(&self, mut account: Account) -> Account {
        if self.manual.is_manual(&account.id) {
            account.poll_interval_secs = 0;
        }
        account
    }

    /// 列出全部账户。
    pub async fn list(&self) -> AppResult<Vec<Account>> {
        let accounts = account_dao::list_accounts(&self.pool).await?;
        Ok(accounts
            .into_iter()
            .map(|account| self.apply_manual_projection(account))
            .collect())
    }

    /// 按 id 取账户。
    pub async fn get(&self, id: &str) -> AppResult<Option<Account>> {
        let account = account_dao::get_account(&self.pool, id).await?;
        Ok(account.map(|one| self.apply_manual_projection(one)))
    }

    /// 新增账户。
    ///
    /// 顺序很重要：**先校验，再落库**。校验失败时库里不会留下半条记录。
    pub async fn create(&self, request: NewAccountRequest) -> AppResult<Account> {
        let account = request.into_account(current_time_ms())?;
        account_dao::upsert_account(&self.pool, &account).await?;
        Ok(account)
    }

    /// 更新账户。
    ///
    /// 若传入账户的 `poll_interval_secs == 0`（来自手动模式投影），写入 SQLite 前保留
    /// 库内原有正数间隔，避免触发 `CHECK (poll_interval_secs > 0)` 约束。
    pub async fn update(&self, account: Account) -> AppResult<Account> {
        let mut to_store = account;
        let requested_manual = to_store.poll_interval_secs == 0;
        if requested_manual {
            let db_interval = account_dao::get_account(&self.pool, &to_store.id)
                .await?
                .map(|existing| existing.poll_interval_secs)
                .filter(|&secs| secs > 0)
                .unwrap_or(FALLBACK_DB_POLL_INTERVAL_SECS);
            to_store.poll_interval_secs = db_interval;
        }
        to_store.updated_at = current_time_ms();
        account_dao::upsert_account(&self.pool, &to_store).await?;
        Ok(self.apply_manual_projection(to_store))
    }

    /// 更新账户自动收信间隔（秒）。校验通过后持久化并返回更新后的账户。
    pub async fn update_poll_interval(
        &self,
        id: &str,
        poll_interval_secs: i32,
    ) -> AppResult<Account> {
        let validated = validate_poll_interval_secs(poll_interval_secs)?;
        let mut account = account_dao::get_account(&self.pool, id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("账户 {id} 不存在")))?;

        if validated == 0 {
            self.manual.set_manual(id, true)?;
            account.poll_interval_secs = 0;
            return Ok(account);
        }

        account.poll_interval_secs = validated;
        account.updated_at = current_time_ms();
        account_dao::upsert_account(&self.pool, &account).await?;
        self.manual.set_manual(id, false)?;
        Ok(account)
    }

    /// 删除账户。返回是否真的删掉了。
    pub async fn delete(&self, id: &str) -> AppResult<bool> {
        let deleted = account_dao::delete_account(&self.pool, id).await?;
        if deleted {
            let _ = self.manual.set_manual(id, false);
        }
        Ok(deleted)
    }
}
