//! 平台钥匙串的进程内安全缓存、并发单飞合并与取消熔断包装层。
//!
//! ## 解决的问题（Issue #93）
//!
//! macOS 登录钥匙串（以及部分桌面 Secret Service）在每次调用底层读取时，
//! 若二进制签名变化或尚未授权，系统会弹出密码确认框。如果应用没有：
//!
//! 1. **进程内内存缓存**：每次轮询 / 发信 / 列表刷新都会重复敲系统钥匙串；
//! 2. **同 key 单飞合并（Singleflight）**：启动同步、手动刷新等多个异步任务并发读
//!    同一条凭据时，会同时弹出多个重叠的系统密码框；
//! 3. **跨 key 串行队列**：3 个邮箱启动时并行读各自钥匙串条目，会叠出 3 个弹窗；
//! 4. **取消 / 拒绝熔断（Anti-storm）**：用户在系统弹窗里点击「取消」后，
//!    后台下一轮定时同步仍会反复弹窗骚扰。
//!
//! ## 安全边界
//!
//! * 内存缓存只存 [`SecretValue`]（底层基于 `zeroize::Zeroizing<Vec<u8>>`），
//!   覆盖、删除或进程退出时自动清零，**绝不落盘**；
//! * 绝不放宽系统钥匙串 ACL，绝不在日志或错误消息中打印任何凭据明文；
//! * 结构化 `tracing` 日志只记录阶段（`cache_hit` / `keychain_read` /
//!   `coalesced` / `denied_circuit_open` / `backoff_reset`）、脱敏后的 key 前缀
//!   及不含机密的错误状态描述。

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use async_trait::async_trait;
use smail_api::{
    SecretStoreError,
    secret::{SecretStore, SecretValue},
};
use tokio::sync::watch;

/// 可跨并发等待方安全克隆的错误快照（`SecretStoreError` 本身未实现 `Clone`）。
#[derive(Debug, Clone, PartialEq, Eq)]
enum CachedError {
    Unavailable(String),
    Denied(String),
    Invalid(String),
}

impl CachedError {
    fn from_error(err: &SecretStoreError) -> Self {
        match err {
            SecretStoreError::Unavailable(msg) => Self::Unavailable(msg.clone()),
            SecretStoreError::Denied(msg) => Self::Denied(msg.clone()),
            SecretStoreError::Invalid(msg) => Self::Invalid(msg.clone()),
            other => Self::Unavailable(other.to_string()),
        }
    }

    fn into_error(self) -> SecretStoreError {
        match self {
            Self::Unavailable(msg) => SecretStoreError::Unavailable(msg),
            Self::Denied(msg) => SecretStoreError::Denied(msg),
            Self::Invalid(msg) => SecretStoreError::Invalid(msg),
        }
    }
}

type InflightResult = Result<Option<SecretValue>, CachedError>;
type InflightTx = watch::Sender<Option<InflightResult>>;
type InflightRx = watch::Receiver<Option<InflightResult>>;

#[derive(Default)]
struct InnerState {
    /// 进程内 `Zeroizing` 缓存；`Some(None)` 表示已确认底层不存在该条目。
    cache: HashMap<String, Option<SecretValue>>,
    /// 因用户取消或系统拒绝访问而处于熔断状态的 key（值为脱敏错误说明）。
    denied: HashMap<String, String>,
    /// 正在飞行的底层 `get` 请求（同 key 单飞合并）。
    inflight: HashMap<String, InflightRx>,
}

/// 生成用于日志的脱敏 key 标识。
///
/// 保留命名空间前缀（如 `smail:account:`），只截取尾部前 6 个字符，
/// 避免在日志中暴露完整标识符；绝不接收或记录凭据值本身。
pub fn redacted_key_hint(key: &str) -> String {
    if let Some((prefix, tail)) = key.rsplit_once(':') {
        let short_tail: String = tail.chars().take(6).collect();
        if tail.chars().count() > 6 {
            format!("{prefix}:{short_tail}…")
        } else {
            format!("{prefix}:{short_tail}")
        }
    } else {
        let short: String = key.chars().take(8).collect();
        if key.chars().count() > 8 {
            format!("{short}…")
        } else {
            short
        }
    }
}

/// 领导任务被取消 / 中途 drop 时清理 `inflight` 槽位，避免等待方永久挂起。
struct InflightGuard<'a> {
    state: &'a Mutex<InnerState>,
    key: String,
    tx: Option<InflightTx>,
    completed: bool,
}

impl<'a> InflightGuard<'a> {
    fn finish(mut self, result: InflightResult) {
        self.completed = true;
        {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            guard.inflight.remove(&self.key);
        }
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(result));
        }
    }
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        if !self.completed {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            guard.inflight.remove(&self.key);
            // `tx` 随 Drop 关闭通道，等待方会收到 `Err` 并安全退出而不是死等。
        }
    }
}

enum LookupPlan {
    CacheHit(Option<SecretValue>),
    CircuitOpen(String),
    Wait(InflightRx),
    Lead(InflightTx),
}

/// 为任意 [`SecretStore`] 提供进程内安全缓存、并发单飞、跨 key 串行访问与取消熔断。
pub struct CachedSecretStore<S> {
    inner: S,
    state: Mutex<InnerState>,
    /// 跨 key 串行互斥闸：避免启动时多个账户同时拉起多个重叠的系统钥匙串弹窗。
    backend_gate: tokio::sync::Mutex<()>,
}

impl<S> CachedSecretStore<S> {
    /// 用底层凭据存储构造包装器。
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            state: Mutex::new(InnerState::default()),
            backend_gate: tokio::sync::Mutex::new(()),
        }
    }

    /// 获取底层凭据存储引用（供上层联动重置下层金库熔断状态或诊断）。
    pub fn inner(&self) -> &S {
        &self.inner
    }

    /// 显式解除取消 / 拒绝访问熔断，并清理负缓存（`None`）以便用户主动重试。
    ///
    /// * `Some(key)`：仅重置指定 key；
    /// * `None`：重置全部处于熔断或负缓存状态的 key。
    ///
    /// 已缓存的有效 `Some(SecretValue)` 会**保留**，避免对已解锁账户触发多余系统弹窗。
    /// 返回本次解除的熔断条目数。
    pub fn reset_backoff(&self, key: Option<&str>) -> usize {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let cleared = match key {
            Some(target) => {
                let removed = usize::from(guard.denied.remove(target).is_some());
                if matches!(guard.cache.get(target), Some(None)) {
                    guard.cache.remove(target);
                }
                tracing::info!(
                    stage = "backoff_reset",
                    key = %redacted_key_hint(target),
                    cleared = removed,
                    "已重置指定钥匙串条目的访问熔断"
                );
                removed
            }
            None => {
                let removed = guard.denied.len();
                guard.denied.clear();
                guard.cache.retain(|_, v| v.is_some());
                tracing::info!(
                    stage = "backoff_reset",
                    scope = "all",
                    cleared = removed,
                    "已重置全部钥匙串条目的访问熔断"
                );
                removed
            }
        };
        cleared
    }

    /// 查询某条 key 当前是否处于熔断状态（供诊断或测试使用）。
    #[cfg(test)]
    pub fn is_circuit_open(&self, key: &str) -> bool {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        guard.denied.contains_key(key)
    }

    fn plan_get(&self, key: &str) -> LookupPlan {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(cached) = guard.cache.get(key) {
            return LookupPlan::CacheHit(cached.clone());
        }
        if let Some(msg) = guard.denied.get(key) {
            return LookupPlan::CircuitOpen(msg.clone());
        }
        if let Some(rx) = guard.inflight.get(key) {
            return LookupPlan::Wait(rx.clone());
        }
        let (tx, rx) = watch::channel(None);
        guard.inflight.insert(key.to_string(), rx);
        LookupPlan::Lead(tx)
    }
}

#[async_trait]
impl<S: SecretStore + Send + Sync> SecretStore for CachedSecretStore<S> {
    async fn get(&self, key: &str) -> Result<Option<SecretValue>, SecretStoreError> {
        let hint = redacted_key_hint(key);

        let tx = match self.plan_get(key) {
            LookupPlan::CacheHit(value) => {
                tracing::debug!(stage = "cache_hit", key = %hint, found = value.is_some(), "命中进程内钥匙串缓存");
                return Ok(value);
            }
            LookupPlan::CircuitOpen(msg) => {
                tracing::debug!(stage = "denied_circuit_open", key = %hint, "钥匙串条目处于取消熔断状态，跳过自动读取");
                return Err(SecretStoreError::Denied(msg));
            }
            LookupPlan::Wait(mut rx) => {
                tracing::debug!(stage = "coalesced", key = %hint, "并发读取已合并到进行中的钥匙串请求");
                match rx.wait_for(|slot| slot.is_some()).await {
                    Ok(guard) => {
                        return match guard.as_ref() {
                            Some(Ok(val)) => Ok(val.clone()),
                            Some(Err(err)) => Err(err.clone().into_error()),
                            None => Err(SecretStoreError::Unavailable(
                                "并发钥匙串读取结果为空，请稍后重试".to_string(),
                            )),
                        };
                    }
                    Err(_) => {
                        return Err(SecretStoreError::Unavailable(
                            "进行中的钥匙串读取已取消，请稍后重试".to_string(),
                        ));
                    }
                }
            }
            LookupPlan::Lead(tx) => tx,
        };

        let guard = InflightGuard {
            state: &self.state,
            key: key.to_string(),
            tx: Some(tx),
            completed: false,
        };

        // 跨 key 串行访问底层钥匙串，避免多个账户同时弹出多个重叠的密码框。
        let _backend_lock = self.backend_gate.lock().await;

        // 拿到串行闸后二次检查：等待期间可能已有 `set` / `delete` 或熔断生效。
        let recheck = {
            let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(cached) = state.cache.get(key) {
                Some(Ok(cached.clone()))
            } else {
                state
                    .denied
                    .get(key)
                    .map(|msg| Err(CachedError::Denied(msg.clone())))
            }
        };
        if let Some(resolved) = recheck {
            tracing::debug!(stage = "cache_hit", key = %hint, "排队后二次检查命中状态缓存");
            guard.finish(resolved.clone());
            return resolved.map_err(CachedError::into_error);
        }

        tracing::info!(stage = "keychain_read", key = %hint, "向系统钥匙串发起读取");
        let raw_result = self.inner.get(key).await;

        let snapshot: InflightResult = match &raw_result {
            Ok(Some(value)) => {
                let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                state.denied.remove(key);
                state.cache.insert(key.to_string(), Some(value.clone()));
                Ok(Some(value.clone()))
            }
            Ok(None) => {
                let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                state.cache.insert(key.to_string(), None);
                Ok(None)
            }
            Err(SecretStoreError::Denied(msg)) => {
                let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                state.denied.insert(key.to_string(), msg.clone());
                tracing::warn!(
                    stage = "denied_circuit_open",
                    key = %hint,
                    "钥匙串访问被取消或拒绝，已开启该条目熔断以停止重复弹窗"
                );
                Err(CachedError::Denied(msg.clone()))
            }
            Err(err) => Err(CachedError::from_error(err)),
        };

        guard.finish(snapshot);
        raw_result
    }

    async fn set(&self, key: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
        let hint = redacted_key_hint(key);
        let _backend_lock = self.backend_gate.lock().await;
        self.inner.set(key, value).await?;

        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let had_denied = state.denied.remove(key).is_some();
        state.cache.insert(key.to_string(), Some(value.clone()));
        if had_denied {
            tracing::info!(
                stage = "backoff_reset",
                key = %hint,
                "保存新凭据成功，已同步更新缓存并解除熔断"
            );
        }
        Ok(())
    }

    async fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        let _backend_lock = self.backend_gate.lock().await;
        let deleted = self.inner.delete(key).await?;

        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.cache.remove(key);
        state.denied.remove(key);
        Ok(deleted)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::*;

    struct MockBackend {
        data: Mutex<HashMap<String, SecretValue>>,
        fail_get: Mutex<Option<CachedError>>,
        get_calls: AtomicUsize,
        set_calls: AtomicUsize,
        delete_calls: AtomicUsize,
        active_gets: AtomicUsize,
        max_concurrent_gets: AtomicUsize,
        get_delay: Duration,
    }

    impl MockBackend {
        fn new() -> Self {
            Self {
                data: Mutex::new(HashMap::new()),
                fail_get: Mutex::new(None),
                get_calls: AtomicUsize::new(0),
                set_calls: AtomicUsize::new(0),
                delete_calls: AtomicUsize::new(0),
                active_gets: AtomicUsize::new(0),
                max_concurrent_gets: AtomicUsize::new(0),
                get_delay: Duration::ZERO,
            }
        }

        fn with_delay(mut self, delay: Duration) -> Self {
            self.get_delay = delay;
            self
        }

        fn insert_raw(&self, key: &str, value: &str) {
            self.data
                .lock()
                .unwrap()
                .insert(key.to_string(), SecretValue::from_str_lossless(value));
        }

        fn set_get_error(&self, err: Option<CachedError>) {
            *self.fail_get.lock().unwrap() = err;
        }
    }

    #[derive(Clone)]
    struct MockStore(Arc<MockBackend>);

    #[async_trait]
    impl SecretStore for MockStore {
        async fn get(&self, key: &str) -> Result<Option<SecretValue>, SecretStoreError> {
            self.0.get_calls.fetch_add(1, Ordering::SeqCst);
            let now_active = self.0.active_gets.fetch_add(1, Ordering::SeqCst) + 1;
            self.0
                .max_concurrent_gets
                .fetch_max(now_active, Ordering::SeqCst);

            if !self.0.get_delay.is_zero() {
                tokio::time::sleep(self.0.get_delay).await;
            }

            let err = self.0.fail_get.lock().unwrap().clone();
            let result = if let Some(err) = err {
                Err(err.into_error())
            } else {
                Ok(self.0.data.lock().unwrap().get(key).cloned())
            };

            self.0.active_gets.fetch_sub(1, Ordering::SeqCst);
            result
        }

        async fn set(&self, key: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
            self.0.set_calls.fetch_add(1, Ordering::SeqCst);
            self.0
                .data
                .lock()
                .unwrap()
                .insert(key.to_string(), value.clone());
            Ok(())
        }

        async fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
            self.0.delete_calls.fetch_add(1, Ordering::SeqCst);
            Ok(self.0.data.lock().unwrap().remove(key).is_some())
        }
    }

    #[tokio::test]
    async fn first_read_hits_backend_and_subsequent_reads_hit_memory_cache() {
        let backend = Arc::new(MockBackend::new());
        backend.insert_raw("smail:account:acc-1", "super-secret-code");
        let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

        let first = store.get("smail:account:acc-1").await.unwrap().unwrap();
        let second = store.get("smail:account:acc-1").await.unwrap().unwrap();
        let third = store.get("smail:account:acc-1").await.unwrap().unwrap();

        assert_eq!(first.as_str(), Some("super-secret-code"));
        assert_eq!(second.as_str(), Some("super-secret-code"));
        assert_eq!(third.as_str(), Some("super-secret-code"));
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn five_concurrent_reads_for_same_key_coalesce_to_single_backend_call() {
        let backend = Arc::new(MockBackend::new().with_delay(Duration::from_millis(60)));
        backend.insert_raw("smail:account:shared", "token-xyz");
        let store = Arc::new(CachedSecretStore::new(MockStore(Arc::clone(&backend))));

        let mut handles = Vec::new();
        for _ in 0..5 {
            let s = Arc::clone(&store);
            handles.push(tokio::spawn(
                async move { s.get("smail:account:shared").await },
            ));
        }

        for h in handles {
            let val = h.await.unwrap().unwrap().unwrap();
            assert_eq!(val.as_str(), Some("token-xyz"));
        }

        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn concurrent_reads_for_different_keys_are_serialized() {
        let backend = Arc::new(MockBackend::new().with_delay(Duration::from_millis(30)));
        backend.insert_raw("smail:account:a1", "p1");
        backend.insert_raw("smail:account:a2", "p2");
        backend.insert_raw("smail:account:a3", "p3");
        let store = Arc::new(CachedSecretStore::new(MockStore(Arc::clone(&backend))));

        let mut handles = Vec::new();
        for (key, expected) in [
            ("smail:account:a1", "p1"),
            ("smail:account:a2", "p2"),
            ("smail:account:a3", "p3"),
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

        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 3);
        assert_eq!(backend.max_concurrent_gets.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn denied_error_trips_circuit_breaker_and_stops_repeated_backend_calls() {
        let backend = Arc::new(MockBackend::new());
        backend.set_get_error(Some(CachedError::Denied(
            "macOS Keychain OSStatus -128：已取消访问".to_string(),
        )));
        let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

        let err1 = store.get("smail:account:locked").await.unwrap_err();
        let err2 = store.get("smail:account:locked").await.unwrap_err();
        let err3 = store.get("smail:account:locked").await.unwrap_err();

        assert!(matches!(err1, SecretStoreError::Denied(_)));
        assert!(matches!(err2, SecretStoreError::Denied(_)));
        assert!(matches!(err3, SecretStoreError::Denied(_)));
        assert!(store.is_circuit_open("smail:account:locked"));
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn reset_backoff_reopens_circuit_while_preserving_cached_secrets() {
        let backend = Arc::new(MockBackend::new());
        backend.insert_raw("smail:account:ok", "cached-ok");
        let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

        // 先缓存一个成功项
        assert_eq!(
            store
                .get("smail:account:ok")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("cached-ok")
        );
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);

        // 再让另一个账号触发取消熔断
        backend.set_get_error(Some(CachedError::Denied(
            "macOS Keychain OSStatus -128".to_string(),
        )));
        assert!(matches!(
            store.get("smail:account:retry").await,
            Err(SecretStoreError::Denied(_))
        ));
        assert!(store.is_circuit_open("smail:account:retry"));
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 2);

        // 恢复底层可读并解除熔断
        backend.set_get_error(None);
        backend.insert_raw("smail:account:retry", "recovered");
        assert_eq!(store.reset_backoff(Some("smail:account:retry")), 1);
        assert!(!store.is_circuit_open("smail:account:retry"));

        assert_eq!(
            store
                .get("smail:account:retry")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("recovered")
        );
        // 已缓存的账号仍命中内存缓存，不重复访问底层
        assert_eq!(
            store
                .get("smail:account:ok")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("cached-ok")
        );
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn set_refreshes_cached_none_without_deadlock_and_clears_backoff() {
        let backend = Arc::new(MockBackend::new());
        let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

        // 首次不存在 → 缓存 None
        assert!(store.get("smail:account:new").await.unwrap().is_none());
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);

        // 写入后立刻刷新缓存，不会死锁，也不会继续返回 None
        store
            .set(
                "smail:account:new",
                &SecretValue::from_str_lossless("fresh-auth-code"),
            )
            .await
            .unwrap();
        let got = store.get("smail:account:new").await.unwrap().unwrap();
        assert_eq!(got.as_str(), Some("fresh-auth-code"));
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 1);
        assert_eq!(backend.set_calls.load(Ordering::SeqCst), 1);

        // 若另一个 key 被熔断，set 后自动解除熔断
        backend.set_get_error(Some(CachedError::Denied(
            "macOS Keychain OSStatus -25293".to_string(),
        )));
        assert!(matches!(
            store.get("smail:account:denied").await,
            Err(SecretStoreError::Denied(_))
        ));
        assert!(store.is_circuit_open("smail:account:denied"));
        store
            .set(
                "smail:account:denied",
                &SecretValue::from_str_lossless("new-secret"),
            )
            .await
            .unwrap();
        assert!(!store.is_circuit_open("smail:account:denied"));
        assert_eq!(
            store
                .get("smail:account:denied")
                .await
                .unwrap()
                .unwrap()
                .as_str(),
            Some("new-secret")
        );
    }

    #[tokio::test]
    async fn delete_clears_cache_and_backoff_state() {
        let backend = Arc::new(MockBackend::new());
        backend.insert_raw("smail:account:del", "to-remove");
        let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

        assert!(store.get("smail:account:del").await.unwrap().is_some());
        assert!(store.delete("smail:account:del").await.unwrap());
        assert_eq!(backend.delete_calls.load(Ordering::SeqCst), 1);

        // 缓存已清除，下次读取会重新查底层并得到 None
        assert!(store.get("smail:account:del").await.unwrap().is_none());
        assert_eq!(backend.get_calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn redacted_key_hint_truncates_tail_safely() {
        assert_eq!(
            redacted_key_hint("smail:account:12345678-abcd-ef01"),
            "smail:account:123456…"
        );
        assert_eq!(redacted_key_hint("smail:account:abc"), "smail:account:abc");
        assert_eq!(redacted_key_hint("0123456789abcdef"), "01234567…");
    }

    #[test]
    fn reset_backoff_all_clears_negative_cache_entries_only() {
        let backend = Arc::new(MockBackend::new());
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        rt.block_on(async {
            backend.insert_raw("smail:account:present", "keep-me");
            let store = CachedSecretStore::new(MockStore(Arc::clone(&backend)));

            assert!(store.get("smail:account:present").await.unwrap().is_some());
            assert!(store.get("smail:account:missing").await.unwrap().is_none());
            assert_eq!(backend.get_calls.load(Ordering::SeqCst), 2);

            backend.insert_raw("smail:account:missing", "restored-externally");
            store.reset_backoff(None);

            // 正缓存保留
            assert_eq!(
                store
                    .get("smail:account:present")
                    .await
                    .unwrap()
                    .unwrap()
                    .as_str(),
                Some("keep-me")
            );
            // 负缓存已清除，能看到外部恢复的新条目
            assert_eq!(
                store
                    .get("smail:account:missing")
                    .await
                    .unwrap()
                    .unwrap()
                    .as_str(),
                Some("restored-externally")
            );
            assert_eq!(backend.get_calls.load(Ordering::SeqCst), 3);
        });
    }
}
