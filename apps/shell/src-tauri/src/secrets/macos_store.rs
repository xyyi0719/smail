//! macOS 登录钥匙串。只把找不到条目视为缺失，权限和系统错误均向上传递。
use async_trait::async_trait;
use security_framework::{base::Error, passwords};
use security_framework_sys::base::{errSecAuthFailed, errSecItemNotFound};
use smail_api::{
    SecretStoreError,
    secret::{SecretStore, SecretValue},
};

const SERVICE: &str = "com.smail.app";

/// macOS 系统登录钥匙串凭据存储。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MacSecretStore;

fn map_error(error: Error) -> SecretStoreError {
    let message = format!("macOS Keychain OSStatus {}", error.code());
    if error.code() == errSecAuthFailed {
        SecretStoreError::Denied(message)
    } else {
        SecretStoreError::Unavailable(message)
    }
}

#[async_trait]
impl SecretStore for MacSecretStore {
    async fn get(&self, key: &str) -> Result<Option<SecretValue>, SecretStoreError> {
        match passwords::get_generic_password(SERVICE, key) {
            Ok(bytes) => Ok(Some(SecretValue::new(bytes))),
            Err(e) if e.code() == errSecItemNotFound => Ok(None),
            Err(e) => Err(map_error(e)),
        }
    }

    async fn set(&self, key: &str, value: &SecretValue) -> Result<(), SecretStoreError> {
        passwords::set_generic_password(SERVICE, key, value.as_bytes()).map_err(map_error)
    }

    async fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        match passwords::delete_generic_password(SERVICE, key) {
            Ok(()) => Ok(true),
            Err(e) if e.code() == errSecItemNotFound => Ok(false),
            Err(e) => Err(map_error(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
