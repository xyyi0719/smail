//! 单一钥匙串金库条目包装层（Single-Item Keychain Vault）。
//!
//! ## 解决的问题
//!
//! macOS 登录钥匙串的「始终允许」是**逐条目授权**的。如果 N 个邮箱、AI API Key、
//! WebDAV 凭据各自占用独立的钥匙串条目，应用首次启动、升级或开发版重编译时，
//! 系统会依次弹出 N 次密码确认框。
//!
//! 本模块将所有本机凭据收拢到**唯一**的系统钥匙串条目
//! [`VAULT_ENTRY_KEY`]（`smail:keychain:vault:v1`）中：
//!
//! * 进程内只需向系统钥匙串读取 **1 次** `smail:keychain:vault:v1`，即可把全部凭据
//!   载入受 [`SecretValue`]（`Zeroizing<Vec<u8>>`）保护的内存快照；
//! * 后续读取任意其他账号直接命中金库快照，**0 次**额外钥匙串系统调用；
//! * 对升级前遗留的旧单账号独立条目执行**透明一次性迁移**：写入金库成功后再尝试清理旧条目
//!   （清理失败只记脱敏警告日志，绝不丢失凭据）；
//! * 金库读取返回 [`SecretStoreError::Denied`]（如 `-128` 取消）时立即熔断，
//!   后续账号不再触发重复弹窗，直至用户显式重置熔断或保存新凭据；
//! * 金库数据损坏时拒绝覆盖或删除，保留现场并向上返回脱敏 [`SecretStoreError::Invalid`]。
//!
//! ## 安全边界
//!
//! * 绝不明文落盘，绝不放宽系统钥匙串 ACL；
//! * 绝不在日志、错误消息或 Debug 输出中打印任何凭据、base64 载荷或金库 JSON 内容；
//! * 序列化/反序列化过程中的临时 base64 字符串与字节缓冲使用 `zeroize` 自动清零。

use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, PoisonError};

use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use smail_api::{
    SecretStoreError,
    secret::{SecretStore, SecretValue},
};
use zeroize::{Zeroize, Zeroizing};

use super::cached_store::redacted_key_hint;

/// 唯一系统钥匙串金库条目名。
pub const VAULT_ENTRY_KEY: &str = "smail:keychain:vault:v1";

/// 当前金库 JSON 格式版本。
const VAULT_VERSION: u32 = 1;

/// 底层钥匙串原始 KV 操作抽象（便于跨平台单元测试，无需真实 macOS Keychain）。
#[async_trait]
pub trait RawKeychainBackend: Send + Sync {
    /// 读取指定条目名对应的原始字节；不存在返回 `Ok(None)`。
    async fn read_raw(&self, account: &str) -> Result<Option<SecretValue>, SecretStoreError>;

    /// 写入或覆盖指定条目名对应的原始字节。
    async fn write_raw(&self, account: &str, value: &SecretValue) -> Result<(), SecretStoreError>;

    /// 删除指定条目名；返回是否实际删除了条目。
    async fn delete_raw(&self, account: &str) -> Result<bool, SecretStoreError>;
}

/// 金库 JSON 线格式；`Drop` 时自动清零所有 base64 字符串。
#[derive(Serialize, Deserialize)]
struct VaultWire {
    v: u32,
    entries: BTreeMap<String, String>,
}

impl Drop for VaultWire {
    fn drop(&mut self) {
        for value in self.entries.values_mut() {
            value.zeroize();
        }
    }
}

enum VaultState {
    /// 尚未从底层钥匙串加载。
    Unloaded,
    /// 已加载到受 `Zeroizing` 保护的内存快照。
    Loaded {
        entries: BTreeMap<String, SecretValue>,
        /// 本进程内已探测过旧单账号条目的 key，避免反复扫描不存在的旧条目。
        legacy_checked: HashSet<String>,
    },
    /// 读取唯一金库条目时被用户取消或系统拒绝（熔断中，值为脱敏说明）。
    Denied(String),
    /// 金库内容损坏或版本不受支持（禁止覆盖以保护现场，值为脱敏说明）。
    Corrupted(String),
}

fn encode_vault(entries: &BTreeMap<String, SecretValue>) -> Result<SecretValue, SecretStoreError> {
    let mut encoded_entries = BTreeMap::new();
    for (key, value) in entries {
        encoded_entries.insert(key.clone(), BASE64_STANDARD.encode(value.as_bytes()));
    }
    let wire = VaultWire {
        v: VAULT_VERSION,
        entries: encoded_entries,
    };
    let raw = serde_json::to_vec(&wire)
        .map_err(|_| SecretStoreError::Invalid("序列化钥匙串金库失败".to_string()))?;
    // `wire` 在退出时 Drop 并清零全部 base64 字符串；`raw` 零拷贝移入 `Zeroizing`。
    Ok(SecretValue::new(raw))
}

fn decode_vault(raw: &SecretValue) -> Result<BTreeMap<String, SecretValue>, SecretStoreError> {
    let wire: VaultWire = serde_json::from_slice(raw.as_bytes()).map_err(|_| {
        SecretStoreError::Invalid(format!(
            "钥匙串金库 {VAULT_ENTRY_KEY} 格式损坏，已拒绝覆盖以防丢失凭据"
        ))
    })?;
    if wire.v != VAULT_VERSION {
        return Err(SecretStoreError::Invalid(format!(
            "不支持的钥匙串金库版本（v={}），已拒绝覆盖以防丢失凭据",
            wire.v
        )));
    }

    let mut decoded = BTreeMap::new();
    for (key, b64) in &wire.entries {
        let bytes = Zeroizing::new(BASE64_STANDARD.decode(b64.as_bytes()).map_err(|_| {
            SecretStoreError::Invalid(format!(
                "钥匙串金库 {VAULT_ENTRY_KEY} 中条目 {} 编码损坏，已拒绝覆盖以防丢失凭据",
                redacted_key_hint(key)
            ))
        })?);
        decoded.insert(key.clone(), SecretValue::new(bytes.as_slice()));
    }
    Ok(decoded)
}

fn reject_reserved_key(key: &str) -> Result<(), SecretStoreError> {
    if key == VAULT_ENTRY_KEY {
        return Err(SecretStoreError::Invalid(
            "禁止直接读写或删除内部钥匙串金库保留条目".to_string(),
        ));
    }
    Ok(())
}

/// 将所有凭据聚合到单一钥匙串条目 [`VAULT_ENTRY_KEY`] 的存储包装器。
pub struct BundledSecretStore<B> {
    backend: B,
    /// 串行化金库加载、迁移、写入与删除，杜绝并发写覆盖丢账号。
    gate: tokio::sync::Mutex<()>,
    /// 仅在同步临界区内访问（不跨 `.await`），以便同步重置熔断。
    state: Mutex<VaultState>,
}

impl<B> BundledSecretStore<B> {
    /// 用底层钥匙串后端构造单一金库包装器。
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            gate: tokio::sync::Mutex::new(()),
            state: Mutex::new(VaultState::Unloaded),
        }
    }

    /// 显式解除金库级熔断 / 损坏锁定状态，并清理旧条目探测记录。
    ///
    /// * 若金库已正常加载，则**保留**内存快照（避免对已解锁金库触发多余系统弹窗）；
    /// * 返回本次是否解除了金库级 `Denied` 熔断（`1` 表示是，`0` 表示否）。
    pub fn reset_backoff(&self, key: Option<&str>) -> usize {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match &mut *guard {
            VaultState::Denied(_) => {
                *guard = VaultState::Unloaded;
                tracing::info!(
                    stage = "vault_backoff_reset",
                    key = %key.map(redacted_key_hint).unwrap_or_else(|| "all".to_string()),
                    "已重置单一钥匙串金库的访问熔断"
                );
                1
            }
            VaultState::Corrupted(_) => {
                *guard = VaultState::Unloaded;
                tracing::info!(
                    stage = "vault_corruption_retry",
                    key = %key.map(redacted_key_hint).unwrap_or_else(|| "all".to_string()),
                    "已重置损坏金库锁定状态，将在下次访问时重新尝试读取"
                );
                0
            }
            VaultState::Loaded { legacy_checked, .. } => {
                match key {
                    Some(target) => {
                        legacy_checked.remove(target);
                    }
                    None => {
                        legacy_checked.clear();
                    }
                }
                0
            }
            VaultState::Unloaded => 0,
        }
    }

    /// 查询当前是否处于金库级拒绝熔断状态（供测试与诊断使用）。
    #[cfg(test)]
    pub fn is_vault_denied(&self) -> bool {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        matches!(*guard, VaultState::Denied(_))
    }

    /// 查询当前是否处于损坏锁定状态（供测试与诊断使用）。
    #[cfg(test)]
    pub fn is_vault_corrupted(&self) -> bool {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        matches!(*guard, VaultState::Corrupted(_))
    }
}

impl<B: RawKeychainBackend> BundledSecretStore<B> {
    /// 确保金库快照已加载（调用方必须已持有 `self.gate`）。
    ///
    /// 若 `allow_retry_denied` 为 `true`（用户主动保存新凭据），允许在金库曾被取消时重新尝试读取。
    async fn ensure_loaded(&self, allow_retry_denied: bool) -> Result<(), SecretStoreError> {
        {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            match &*guard {
                VaultState::Loaded { .. } => return Ok(()),
                VaultState::Denied(msg) => {
                    if allow_retry_denied {
                        *guard = VaultState::Unloaded;
                    } else {
                        return Err(SecretStoreError::Denied(msg.clone()));
                    }
                }
                VaultState::Corrupted(msg) => {
                    return Err(SecretStoreError::Invalid(msg.clone()));
                }
                VaultState::Unloaded => {}
            }
        }

        tracing::info!(
            stage = "vault_load",
            key = %VAULT_ENTRY_KEY,
            "向系统钥匙串读取单一金库条目"
        );

        match self.backend.read_raw(VAULT_ENTRY_KEY).await {
            Ok(Some(raw)) => match decode_vault(&raw) {
                Ok(entries) => {
                    let count = entries.len();
                    let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                    *guard = VaultState::Loaded {
                        entries,
                        legacy_checked: HashSet::new(),
                    };
                    tracing::info!(
                        stage = "vault_loaded",
                        entries = count,
                        "单一钥匙串金库已加载到内存快照"
                    );
                    Ok(())
                }
                Err(err) => {
                    let msg = err.to_string();
                    tracing::error!(
                        stage = "vault_corrupted",
                        key = %VAULT_ENTRY_KEY,
                        "单一钥匙串金库解析失败，已锁定写入以防丢失凭据"
                    );
                    let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                    *guard = VaultState::Corrupted(msg);
                    Err(err)
                }
            },
            Ok(None) => {
                let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                *guard = VaultState::Loaded {
                    entries: BTreeMap::new(),
                    legacy_checked: HashSet::new(),
                };
                tracing::info!(
                    stage = "vault_initialized_empty",
                    key = %VAULT_ENTRY_KEY,
                    "未发现单一钥匙串金库条目，已初始化为空快照"
                );
                Ok(())
            }
            Err(SecretStoreError::Denied(msg)) => {
                tracing::warn!(
                    stage = "vault_denied_circuit_open",
                    key = %VAULT_ENTRY_KEY,
                    "读取单一钥匙串金库被取消或拒绝，已开启金库级熔断以停止重复弹窗"
                );
                let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                *guard = VaultState::Denied(msg.clone());
                Err(SecretStoreError::Denied(msg))
            }
            Err(err) => Err(err),
        }
    }

    /// 构造基于当前快照的副本（调用方必须已持有 `self.gate` 且已 `ensure_loaded`）。
    fn snapshot_entries(&self) -> Result<BTreeMap<String, SecretValue>, SecretStoreError> {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match &*guard {
            VaultState::Loaded { entries, .. } => Ok(entries.clone()),
            VaultState::Denied(msg) => Err(SecretStoreError::Denied(msg.clone())),
            VaultState::Corrupted(msg) => Err(SecretStoreError::Invalid(msg.clone())),
            VaultState::Unloaded => Err(SecretStoreError::Unavailable(
                "钥匙串金库状态未初始化".to_string(),
            )),
        }
    }

    /// 将更新后的金库持久化到底层；仅在写回成功后才提交内存快照。
    async fn persist_entries(
        &self,
        next_entries: BTreeMap<String, SecretValue>,
        mark_checked: Option<&str>,
    ) -> Result<(), SecretStoreError> {
        let encoded = encode_vault(&next_entries)?;
        self.backend.write_raw(VAULT_ENTRY_KEY, &encoded).await?;

        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match &mut *guard {
            VaultState::Loaded {
                entries,
                legacy_checked,
            } => {
                *entries = next_entries;
                if let Some(key) = mark_checked {
                    legacy_checked.insert(key.to_string());
                }
            }
            _ => {
                let mut checked = HashSet::new();
                if let Some(key) = mark_checked {
                    checked.insert(key.to_string());
                }
                *guard = VaultState::Loaded {
                    entries: next_entries,
                    legacy_checked: checked,
                };
            }
        }
        Ok(())
    }

    /// 尝试删除旧单账号独立条目；失败只记脱敏警告日志，绝不丢失已入金库的凭据。
    async fn cleanup_legacy_best_effort(&self, key: &str) -> bool {
        match self.backend.delete_raw(key).await {
            Ok(deleted) => {
                if deleted {
                    tracing::info!(
                        stage = "legacy_entry_deleted",
                        key = %redacted_key_hint(key),
                        "已清理旧版独立钥匙串条目"
                    );
                }
                deleted
            }
            Err(err) => {
                tracing::warn!(
                    stage = "legacy_entry_delete_failed",
                    key = %redacted_key_hint(key),
                    error = %err,
                    "清理旧版独立钥匙串条目失败（凭据已安全保存在单一金库中）"
                );
                false
            }
        }
    }
}

#[async_trait]
impl<B: RawKeychainBackend> SecretStore for BundledSecretStore<B> {
    async fn get(&self, key: &str) -> Result<Option<SecretValue>, SecretStoreError> {
        reject_reserved_key(key)?;
        let _gate = self.gate.lock().await;
        self.ensure_loaded(false).await?;

        let already_checked = {
            let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            match &*guard {
                VaultState::Loaded {
                    entries,
                    legacy_checked,
                } => {
                    if let Some(value) = entries.get(key) {
                        tracing::debug!(
                            stage = "vault_hit",
                            key = %redacted_key_hint(key),
                            "命中单一钥匙串金库内存快照"
                        );
                        return Ok(Some(value.clone()));
                    }
                    legacy_checked.contains(key)
                }
                VaultState::Denied(msg) => return Err(SecretStoreError::Denied(msg.clone())),
                VaultState::Corrupted(msg) => return Err(SecretStoreError::Invalid(msg.clone())),
                VaultState::Unloaded => false,
            }
        };

        if already_checked {
            return Ok(None);
        }

        // 旧版本独立条目一次性透明迁移。
        tracing::info!(
            stage = "legacy_entry_probe",
            key = %redacted_key_hint(key),
            "金库中暂未找到条目，检查旧版独立钥匙串条目以执行一次性迁移"
        );
        match self.backend.read_raw(key).await? {
            Some(legacy_value) => {
                let mut next_entries = self.snapshot_entries()?;
                next_entries.insert(key.to_string(), legacy_value.clone());
                // 先确保金库持久化成功，再尝试清理旧条目，绝不丢凭据。
                self.persist_entries(next_entries, Some(key)).await?;
                tracing::info!(
                    stage = "legacy_entry_migrated",
                    key = %redacted_key_hint(key),
                    "旧版独立钥匙串条目已无感迁入单一金库"
                );
                self.cleanup_legacy_best_effort(key).await;
                Ok(Some(legacy_value))
            }
            None => {
                let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                if let VaultState::Loaded { legacy_checked, .. } = &mut *guard {
                    legacy_checked.insert(key.to_string());
                }
                Ok(None)
            }
        }
    }

    async fn set(&self, key: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
        reject_reserved_key(key)?;
        let _gate = self.gate.lock().await;
        // 用户主动保存新凭据属于显式交互，允许重新尝试解锁此前被取消的金库。
        self.ensure_loaded(true).await?;

        let mut next_entries = self.snapshot_entries()?;
        next_entries.insert(key.to_string(), value.clone());
        self.persist_entries(next_entries, Some(key)).await?;
        // 顺手清理可能存在的旧版独立条目，避免双份残留。
        self.cleanup_legacy_best_effort(key).await;
        Ok(())
    }

    async fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        reject_reserved_key(key)?;
        let _gate = self.gate.lock().await;
        self.ensure_loaded(false).await?;

        let mut next_entries = self.snapshot_entries()?;
        let removed_from_vault = next_entries.remove(key).is_some();
        if removed_from_vault {
            self.persist_entries(next_entries, Some(key)).await?;
            let removed_legacy = self.cleanup_legacy_best_effort(key).await;
            Ok(removed_from_vault || removed_legacy)
        } else {
            let removed_legacy = self.backend.delete_raw(key).await?;
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            if let VaultState::Loaded { legacy_checked, .. } = &mut *guard {
                legacy_checked.insert(key.to_string());
            }
            Ok(removed_legacy)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::*;
    use crate::secrets::cached_store::CachedSecretStore;

    enum Fault {
        Denied(String),
        Unavailable(String),
    }

    struct FakeRawKeychain {
        items: Mutex<HashMap<String, SecretValue>>,
        read_faults: Mutex<HashMap<String, Fault>>,
        delete_faults: Mutex<HashMap<String, String>>,
        read_calls: AtomicUsize,
        write_calls: AtomicUsize,
        delete_calls: AtomicUsize,
        vault_read_calls: AtomicUsize,
        read_delay: Duration,
    }

    impl FakeRawKeychain {
        fn new() -> Self {
            Self {
                items: Mutex::new(HashMap::new()),
                read_faults: Mutex::new(HashMap::new()),
                delete_faults: Mutex::new(HashMap::new()),
                read_calls: AtomicUsize::new(0),
                write_calls: AtomicUsize::new(0),
                delete_calls: AtomicUsize::new(0),
                vault_read_calls: AtomicUsize::new(0),
                read_delay: Duration::ZERO,
            }
        }

        fn with_delay(mut self, delay: Duration) -> Self {
            self.read_delay = delay;
            self
        }

        fn reset_counters(&self) {
            self.read_calls.store(0, Ordering::SeqCst);
            self.write_calls.store(0, Ordering::SeqCst);
            self.delete_calls.store(0, Ordering::SeqCst);
            self.vault_read_calls.store(0, Ordering::SeqCst);
        }

        fn insert_raw(&self, key: &str, bytes: &[u8]) {
            self.items
                .lock()
                .unwrap()
                .insert(key.to_string(), SecretValue::new(bytes));
        }

        fn get_raw(&self, key: &str) -> Option<SecretValue> {
            self.items.lock().unwrap().get(key).cloned()
        }

        fn seed_vault(&self, pairs: &[(&str, &str)]) {
            let mut map = BTreeMap::new();
            for (k, v) in pairs {
                map.insert((*k).to_string(), SecretValue::from_str_lossless(v));
            }
            let encoded = encode_vault(&map).unwrap();
            self.insert_raw(VAULT_ENTRY_KEY, encoded.as_bytes());
        }

        fn set_read_fault(&self, key: &str, fault: Option<Fault>) {
            let mut faults = self.read_faults.lock().unwrap();
            match fault {
                Some(f) => {
                    faults.insert(key.to_string(), f);
                }
                None => {
                    faults.remove(key);
                }
            }
        }

        fn set_delete_fault(&self, key: &str, msg: Option<&str>) {
            let mut faults = self.delete_faults.lock().unwrap();
            match msg {
                Some(m) => {
                    faults.insert(key.to_string(), m.to_string());
                }
                None => {
                    faults.remove(key);
                }
            }
        }
    }

    #[derive(Clone)]
    struct FakeBackend(Arc<FakeRawKeychain>);

    #[async_trait]
    impl RawKeychainBackend for FakeBackend {
        async fn read_raw(&self, account: &str) -> Result<Option<SecretValue>, SecretStoreError> {
            self.0.read_calls.fetch_add(1, Ordering::SeqCst);
            if account == VAULT_ENTRY_KEY {
                self.0.vault_read_calls.fetch_add(1, Ordering::SeqCst);
            }
            if !self.0.read_delay.is_zero() {
                tokio::time::sleep(self.0.read_delay).await;
            }
            if let Some(fault) = self.0.read_faults.lock().unwrap().get(account) {
                return Err(match fault {
                    Fault::Denied(msg) => SecretStoreError::Denied(msg.clone()),
                    Fault::Unavailable(msg) => SecretStoreError::Unavailable(msg.clone()),
                });
            }
            Ok(self.0.items.lock().unwrap().get(account).cloned())
        }

        async fn write_raw(
            &self,
            account: &str,
            value: &SecretValue,
        ) -> Result<(), SecretStoreError> {
            self.0.write_calls.fetch_add(1, Ordering::SeqCst);
            self.0
                .items
                .lock()
                .unwrap()
                .insert(account.to_string(), value.clone());
            Ok(())
        }

        async fn delete_raw(&self, account: &str) -> Result<bool, SecretStoreError> {
            self.0.delete_calls.fetch_add(1, Ordering::SeqCst);
            if let Some(msg) = self.0.delete_faults.lock().unwrap().get(account) {
                return Err(SecretStoreError::Unavailable(msg.clone()));
            }
            Ok(self.0.items.lock().unwrap().remove(account).is_some())
        }
    }

    #[tokio::test]
    async fn reading_three_accounts_concurrently_triggers_only_one_raw_read() {
        let raw = Arc::new(FakeRawKeychain::new().with_delay(Duration::from_millis(25)));
        raw.seed_vault(&[
            ("smail:account:acc-1", "pass-1"),
            ("smail:account:acc-2", "pass-2"),
            ("smail:account:acc-3", "pass-3"),
        ]);
        let store = Arc::new(CachedSecretStore::new(BundledSecretStore::new(
            FakeBackend(Arc::clone(&raw)),
        )));

        let mut handles = Vec::new();
        for (key, expected) in [
            ("smail:account:acc-1", "pass-1"),
            ("smail:account:acc-2", "pass-2"),
            ("smail:account:acc-3", "pass-3"),
        ] {
            let s = Arc::clone(&store);
            handles.push(tokio::spawn(async move {
                let got = s.get(key).await.unwrap().unwrap();
                assert_eq!(got.as_str(), Some(expected));
            }));
        }
        for h in handles {
            h.await.unwrap();
        }

        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 1);
        assert_eq!(raw.vault_read_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn migrates_three_legacy_entries_into_single_vault_and_restarts_with_one_read() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.insert_raw("smail:account:acc-1", b"legacy-1");
        raw.insert_raw("smail:account:acc-2", b"legacy-2");
        raw.insert_raw("smail:account:acc-3", b"legacy-3");

        let first_run =
            CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));

        assert_eq!(
            first_run
                .get("smail:account:acc-1")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("legacy-1")
        );
        assert_eq!(
            first_run
                .get("smail:account:acc-2")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("legacy-2")
        );
        assert_eq!(
            first_run
                .get("smail:account:acc-3")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("legacy-3")
        );

        // 旧条目均已清理，只剩单一金库条目。
        assert!(raw.get_raw("smail:account:acc-1").is_none());
        assert!(raw.get_raw("smail:account:acc-2").is_none());
        assert!(raw.get_raw("smail:account:acc-3").is_none());
        assert!(raw.get_raw(VAULT_ENTRY_KEY).is_some());

        // 模拟进程重启：新建实例，清零计数器。
        raw.reset_counters();
        let restarted = Arc::new(CachedSecretStore::new(BundledSecretStore::new(
            FakeBackend(Arc::clone(&raw)),
        )));

        let mut handles = Vec::new();
        for (key, expected) in [
            ("smail:account:acc-1", "legacy-1"),
            ("smail:account:acc-2", "legacy-2"),
            ("smail:account:acc-3", "legacy-3"),
        ] {
            let s = Arc::clone(&restarted);
            handles.push(tokio::spawn(async move {
                let got = s.get(key).await.unwrap().unwrap();
                assert_eq!(got.as_str(), Some(expected));
            }));
        }
        for h in handles {
            h.await.unwrap();
        }

        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 1);
        assert_eq!(raw.vault_read_calls.load(Ordering::SeqCst), 1);
        assert_eq!(raw.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(raw.delete_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn writing_fourth_account_preserves_existing_three_accounts() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.seed_vault(&[
            ("smail:account:acc-1", "p1"),
            ("smail:account:acc-2", "p2"),
            ("smail:account:acc-3", "p3"),
        ]);
        let store = CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));

        store
            .set("smail:account:acc-4", &SecretValue::from_str_lossless("p4"))
            .await
            .unwrap();

        // 模拟重启验证持久化内容完整且无覆盖。
        raw.reset_counters();
        let restarted =
            CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));
        for (key, expected) in [
            ("smail:account:acc-1", "p1"),
            ("smail:account:acc-2", "p2"),
            ("smail:account:acc-3", "p3"),
            ("smail:account:acc-4", "p4"),
        ] {
            let got = restarted.get(key).await.unwrap().unwrap();
            assert_eq!(got.as_str(), Some(expected));
        }
        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn deleting_second_account_preserves_first_and_third_accounts() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.seed_vault(&[
            ("smail:account:acc-1", "p1"),
            ("smail:account:acc-2", "p2"),
            ("smail:account:acc-3", "p3"),
        ]);
        let store = CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));

        assert!(store.delete("smail:account:acc-2").await.unwrap());
        assert!(!store.delete("smail:account:acc-2").await.unwrap());

        // 重启验证第 1、3 条仍在，第 2 条已删除。
        raw.reset_counters();
        let restarted =
            CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));
        assert_eq!(
            restarted
                .get("smail:account:acc-1")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("p1")
        );
        assert!(
            restarted
                .get("smail:account:acc-2")
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            restarted
                .get("smail:account:acc-3")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("p3")
        );
        assert_eq!(raw.vault_read_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn denied_vault_read_trips_circuit_breaker_and_recovers_after_reset() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.seed_vault(&[
            ("smail:account:acc-1", "p1"),
            ("smail:account:acc-2", "p2"),
            ("smail:account:acc-3", "p3"),
        ]);
        raw.set_read_fault(
            VAULT_ENTRY_KEY,
            Some(Fault::Denied(
                "macOS Keychain 访问已取消（OSStatus -128）".to_string(),
            )),
        );

        let store = CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));

        for key in [
            "smail:account:acc-1",
            "smail:account:acc-2",
            "smail:account:acc-3",
        ] {
            let err = store.get(key).await.unwrap_err();
            assert!(matches!(err, SecretStoreError::Denied(_)));
        }

        // 仅对单一金库条目发起 1 次尝试，后续第 2、3 个账号零重复弹窗。
        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 1);
        assert!(store.inner().is_vault_denied());

        // 用户点击「立即同步」解除熔断后可恢复读取全部 3 个账号。
        raw.set_read_fault(VAULT_ENTRY_KEY, None);
        assert_eq!(store.inner().reset_backoff(Some("smail:account:acc-1")), 1);
        store.reset_backoff(None);
        assert!(!store.inner().is_vault_denied());

        for (key, expected) in [
            ("smail:account:acc-1", "p1"),
            ("smail:account:acc-2", "p2"),
            ("smail:account:acc-3", "p3"),
        ] {
            let got = store.get(key).await.unwrap().unwrap();
            assert_eq!(got.as_str(), Some(expected));
        }
        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn corrupted_vault_fails_safely_without_overwriting_or_losing_secrets() {
        let raw = Arc::new(FakeRawKeychain::new());
        let corrupt_bytes =
            br#"{"v":1,"entries":{"smail:account:acc-1":"!!!not-base64-secret!!!"}}"#;
        raw.insert_raw(VAULT_ENTRY_KEY, corrupt_bytes);
        raw.insert_raw("smail:account:legacy", b"keep-me-safe");

        let store = CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));

        let get_err = store.get("smail:account:acc-1").await.unwrap_err();
        assert!(matches!(get_err, SecretStoreError::Invalid(_)));
        assert!(!get_err.to_string().contains("not-base64-secret"));
        assert!(store.inner().is_vault_corrupted());

        let set_err = store
            .set(
                "smail:account:acc-2",
                &SecretValue::from_str_lossless("new-val"),
            )
            .await
            .unwrap_err();
        assert!(matches!(set_err, SecretStoreError::Invalid(_)));

        let del_err = store.delete("smail:account:acc-1").await.unwrap_err();
        assert!(matches!(del_err, SecretStoreError::Invalid(_)));

        // 原金库字节与遗留旧条目均完好无损。
        assert_eq!(
            raw.get_raw(VAULT_ENTRY_KEY).unwrap().as_bytes(),
            corrupt_bytes.as_slice()
        );
        assert_eq!(
            raw.get_raw("smail:account:legacy").unwrap().as_bytes(),
            b"keep-me-safe"
        );
        assert_eq!(raw.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(raw.delete_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn legacy_delete_failure_still_succeeds_migration_and_preserves_secret() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.insert_raw("smail:account:acc-1", b"precious-token");
        raw.set_delete_fault("smail:account:acc-1", Some("simulated delete error"));

        let first_run =
            CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));
        let got = first_run.get("smail:account:acc-1").await.unwrap().unwrap();
        assert_eq!(got.as_str(), Some("precious-token"));

        // 虽然旧条目删除失败，但金库已成功写入且旧条目未丢失。
        assert!(raw.get_raw(VAULT_ENTRY_KEY).is_some());
        assert_eq!(
            raw.get_raw("smail:account:acc-1").unwrap().as_bytes(),
            b"precious-token"
        );

        // 重启后直接命中金库，不再访问旧条目。
        raw.reset_counters();
        let restarted =
            CachedSecretStore::new(BundledSecretStore::new(FakeBackend(Arc::clone(&raw))));
        let got_after_restart = restarted.get("smail:account:acc-1").await.unwrap().unwrap();
        assert_eq!(got_after_restart.as_str(), Some("precious-token"));
        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 1);
        assert_eq!(raw.vault_read_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn rejects_direct_access_to_reserved_vault_entry_key() {
        let raw = Arc::new(FakeRawKeychain::new());
        let store = BundledSecretStore::new(FakeBackend(Arc::clone(&raw)));

        assert!(matches!(
            store.get(VAULT_ENTRY_KEY).await,
            Err(SecretStoreError::Invalid(_))
        ));
        assert!(matches!(
            store
                .set(VAULT_ENTRY_KEY, &SecretValue::from_str_lossless("x"))
                .await,
            Err(SecretStoreError::Invalid(_))
        ));
        assert!(matches!(
            store.delete(VAULT_ENTRY_KEY).await,
            Err(SecretStoreError::Invalid(_))
        ));
        assert_eq!(raw.read_calls.load(Ordering::SeqCst), 0);
        assert_eq!(raw.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(raw.delete_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn transient_unavailable_error_does_not_trip_permanent_denied_circuit() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.seed_vault(&[("smail:account:acc-1", "recover-me")]);
        raw.set_read_fault(
            VAULT_ENTRY_KEY,
            Some(Fault::Unavailable("temporary ipc error".to_string())),
        );
        let store = BundledSecretStore::new(FakeBackend(Arc::clone(&raw)));

        assert!(matches!(
            store.get("smail:account:acc-1").await,
            Err(SecretStoreError::Unavailable(_))
        ));
        assert!(!store.is_vault_denied());

        raw.set_read_fault(VAULT_ENTRY_KEY, None);
        assert_eq!(
            store
                .get("smail:account:acc-1")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("recover-me")
        );
    }

    #[tokio::test]
    async fn set_after_vault_denied_retries_and_unlocks_vault() {
        let raw = Arc::new(FakeRawKeychain::new());
        raw.seed_vault(&[("smail:account:acc-1", "existing")]);
        raw.set_read_fault(
            VAULT_ENTRY_KEY,
            Some(Fault::Denied("OSStatus -128".to_string())),
        );
        let store = BundledSecretStore::new(FakeBackend(Arc::clone(&raw)));

        assert!(matches!(
            store.get("smail:account:acc-1").await,
            Err(SecretStoreError::Denied(_))
        ));
        assert!(store.is_vault_denied());

        // 用户授权后保存新凭据，应自动加载已有金库并保留原账号。
        raw.set_read_fault(VAULT_ENTRY_KEY, None);
        store
            .set(
                "smail:account:acc-2",
                &SecretValue::from_str_lossless("added"),
            )
            .await
            .unwrap();
        assert!(!store.is_vault_denied());
        assert_eq!(
            store
                .get("smail:account:acc-1")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("existing")
        );
        assert_eq!(
            store
                .get("smail:account:acc-2")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("added")
        );
    }
}
