//! macOS 登录钥匙串。
//!
//! * 只把 `errSecItemNotFound` 视为条目缺失，取消、拒绝与系统错误均向上传递；
//! * 单一金库条目聚合与旧条目无感迁移由 [`super::bundled_store::BundledSecretStore`] 承担；
//! * 进程内安全缓存、单飞合并与取消熔断由上层
//!   [`super::cached_store::CachedSecretStore`] 统一承担；
//! * 绝不放宽系统 ACL，绝不落盘明文，绝不在日志或错误文本中打印凭据内容；
//! * 开发版 ad-hoc 重编译 CDHash 变化与正式签名差异见
//!   [ENVIRONMENT §2.4.1](../../../../../docs/ENVIRONMENT.md)。

use async_trait::async_trait;
use security_framework::{base::Error, passwords};
use security_framework_sys::base::{errSecAuthFailed, errSecItemNotFound};
use smail_api::{
    SecretStoreError,
    secret::{SecretStore, SecretValue},
};

use super::bundled_store::RawKeychainBackend;

const SERVICE: &str = "com.smail.app";

/// `errSecUserCanceled`（用户取消系统钥匙串授权弹窗）。
pub const ERR_SEC_USER_CANCELED: i32 = -128;
/// `errSecAuthFailed`（授权校验失败或拒绝）。
pub const ERR_SEC_AUTH_FAILED: i32 = errSecAuthFailed;
/// `errSecInteractionNotAllowed`（当前环境不允许弹出交互确认框 / 钥匙串锁定）。
pub const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

/// macOS 系统登录钥匙串凭据存储。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MacSecretStore;

/// 把 macOS Keychain `OSStatus` 映射为脱敏的 [`SecretStoreError`]。
pub(crate) fn map_os_status(code: i32) -> SecretStoreError {
    match code {
        ERR_SEC_USER_CANCELED => SecretStoreError::Denied(format!(
            "macOS Keychain 访问已取消（OSStatus {code}），后台自动重试已暂停，可点击「立即同步」重新授权"
        )),
        ERR_SEC_AUTH_FAILED => SecretStoreError::Denied(format!(
            "macOS Keychain 授权校验失败（OSStatus {code}），后台自动重试已暂停，请重新授权或检查钥匙串访问权限"
        )),
        ERR_SEC_INTERACTION_NOT_ALLOWED => SecretStoreError::Denied(format!(
            "macOS Keychain 当前不允许交互授权（OSStatus {code}），请先解锁系统「登录」钥匙串后手动重试"
        )),
        _ => SecretStoreError::Unavailable(format!("macOS Keychain OSStatus {code}")),
    }
}

fn map_error(error: Error) -> SecretStoreError {
    map_os_status(error.code())
}

#[async_trait]
impl RawKeychainBackend for MacSecretStore {
    async fn read_raw(&self, account: &str) -> Result<Option<SecretValue>, SecretStoreError> {
        let key = account.to_string();
        tokio::task::spawn_blocking(
            move || match passwords::get_generic_password(SERVICE, &key) {
                Ok(bytes) => Ok(Some(SecretValue::new(bytes))),
                Err(e) if e.code() == errSecItemNotFound => Ok(None),
                Err(e) => Err(map_error(e)),
            },
        )
        .await
        .map_err(|_| SecretStoreError::Unavailable("macOS Keychain 读取任务被中断".to_string()))?
    }

    async fn write_raw(&self, account: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
        let key = account.to_string();
        let value = value.clone();
        tokio::task::spawn_blocking(move || {
            passwords::set_generic_password(SERVICE, &key, value.as_bytes()).map_err(map_error)
        })
        .await
        .map_err(|_| SecretStoreError::Unavailable("macOS Keychain 写入任务被中断".to_string()))?
    }

    async fn delete_raw(&self, account: &str) -> Result<bool, SecretStoreError> {
        let key = account.to_string();
        tokio::task::spawn_blocking(move || {
            match passwords::delete_generic_password(SERVICE, &key) {
                Ok(()) => Ok(true),
                Err(e) if e.code() == errSecItemNotFound => Ok(false),
                Err(e) => Err(map_error(e)),
            }
        })
        .await
        .map_err(|_| SecretStoreError::Unavailable("macOS Keychain 删除任务被中断".to_string()))?
    }
}

#[async_trait]
impl SecretStore for MacSecretStore {
    async fn get(&self, key: &str) -> Result<Option<SecretValue>, SecretStoreError> {
        self.read_raw(key).await
    }

    async fn set(&self, key: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
        self.write_raw(key, value).await
    }

    async fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        self.delete_raw(key).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_cancel_and_permission_statuses_to_denied_without_sensitive_text() {
        for code in [
            ERR_SEC_USER_CANCELED,
            ERR_SEC_AUTH_FAILED,
            ERR_SEC_INTERACTION_NOT_ALLOWED,
        ] {
            let err = map_os_status(code);
            assert!(
                matches!(err, SecretStoreError::Denied(_)),
                "OSStatus {code} 应映射为 Denied，实际为 {err:?}"
            );
            let msg = err.to_string();
            assert!(msg.contains(&code.to_string()));
        }

        let other = map_os_status(-25291);
        assert!(matches!(other, SecretStoreError::Unavailable(_)));
        assert!(other.to_string().contains("-25291"));
    }

    #[tokio::test]
    #[ignore = "需要已解锁的 macOS 登录钥匙串"]
    async fn keychain_roundtrip() {
        let store = super::super::platform_default_store();
        let key = format!("smail:test:{}", std::process::id());
        assert!(store.get(&key).await.unwrap().is_none());
        for bytes in [b"first".as_slice(), &[0, 255, 42]] {
            store.set(&key, &SecretValue::new(bytes)).await.unwrap();
            assert_eq!(store.get(&key).await.unwrap().unwrap().as_bytes(), bytes);
        }
        assert!(store.delete(&key).await.unwrap());
        assert!(!store.delete(&key).await.unwrap());
        assert!(store.get(&key).await.unwrap().is_none());
    }
}
