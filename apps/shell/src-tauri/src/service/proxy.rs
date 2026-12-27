//! 网络代理配置持久化与连通性测试服务。
//!
//! * 配置文件存放在 `<data_dir>/proxy.json`（Unix 下权限 `0600`，原子写入）；
//! * 进程内用 `Arc<RwLock<ProxySettings>>` 共享，保存后立即对所有新建的 IMAP / SMTP
//!   连接生效，无需重启应用；
//! * 测试连接会实际走一次代理握手并建立到目标邮件服务器端口的隧道，测出延迟与错误原因。

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use smail_core::model::ProviderKind;
use smail_core::proxy::{ProxyEndpoint, ProxyScheme, ProxySettings};
use smail_core::{AppError, AppResult};

/// 代理配置文件名（位于应用数据目录下）。
pub const PROXY_FILE_NAME: &str = "proxy.json";

/// 默认连通性探测目标（Gmail IMAPS 端口）。
const DEFAULT_TEST_HOST: &str = "imap.gmail.com";
const DEFAULT_TEST_PORT: u16 = 993;
const TEST_TIMEOUT: Duration = Duration::from_secs(10);

/// 代理连通性测试结果（给前端展示）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub target: String,
    pub message: String,
}

/// 线程安全的代理配置仓库。
#[derive(Debug, Clone)]
pub struct ProxyStore {
    path: Option<PathBuf>,
    state: Arc<RwLock<ProxySettings>>,
}

impl Default for ProxyStore {
    fn default() -> Self {
        Self::in_memory()
    }
}

impl ProxyStore {
    /// 纯内存实例（用于单元测试或未传数据目录的场景）。
    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Arc::new(RwLock::new(ProxySettings::default())),
        }
    }

    /// 从 `<data_dir>/proxy.json` 加载；文件不存在或损坏时回退到默认关闭状态并记录告警。
    pub fn load(data_dir: PathBuf) -> Self {
        let path = data_dir.join(PROXY_FILE_NAME);
        let initial = match std::fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<ProxySettings>(&raw) {
                Ok(parsed) => parsed.normalized(),
                Err(error) => {
                    tracing::warn!(%error, path = %path.display(), "读取代理配置失败，回退为直连");
                    ProxySettings::default()
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => ProxySettings::default(),
            Err(error) => {
                tracing::warn!(%error, path = %path.display(), "无法打开代理配置文件，回退为直连");
                ProxySettings::default()
            }
        };

        Self {
            path: Some(path),
            state: Arc::new(RwLock::new(initial)),
        }
    }

    /// 获取当前代理设置快照。
    pub fn get(&self) -> ProxySettings {
        self.state
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// 校验、落盘并刷新内存中的代理设置。
    pub fn save(&self, settings: ProxySettings) -> AppResult<ProxySettings> {
        let normalized = settings.normalized();
        normalized.validate().map_err(AppError::Invalid)?;

        if let Some(path) = &self.path {
            write_json_atomic(path, &normalized)?;
        }

        if let Ok(mut guard) = self.state.write() {
            *guard = normalized.clone();
        }
        Ok(normalized)
    }

    /// 为指定邮箱服务商解析应使用的代理端点。
    pub fn resolve_for(&self, provider: ProviderKind) -> Option<ProxyEndpoint> {
        self.get().resolve_for(provider)
    }
}

/// 实测代理能否打通到目标邮件服务器端口。
pub async fn test_proxy_connection(
    settings: &ProxySettings,
    target_host: Option<&str>,
    target_port: Option<u16>,
) -> AppResult<ProxyTestResult> {
    let endpoint = settings.to_endpoint().map_err(AppError::Invalid)?;
    let (host, port) = resolve_test_target(settings, target_host, target_port);
    let target = format!("{host}:{port}");
    let scheme_label = match endpoint.scheme {
        ProxyScheme::Socks5 => "SOCKS5",
        ProxyScheme::Http => "HTTP",
        ProxyScheme::Https => "HTTPS",
    };

    let started = Instant::now();
    smail_protocol_imap::connect_via_proxy(&endpoint, &host, port, TEST_TIMEOUT)
        .await
        .map_err(AppError::Network)?;
    let latency_ms = started.elapsed().as_millis() as u64;

    Ok(ProxyTestResult {
        ok: true,
        latency_ms,
        target: target.clone(),
        message: format!(
            "代理可用：经 {scheme_label} {}:{} 成功连通 {target}（耗时 {latency_ms} ms）",
            endpoint.host, endpoint.port
        ),
    })
}

fn resolve_test_target(
    settings: &ProxySettings,
    target_host: Option<&str>,
    target_port: Option<u16>,
) -> (String, u16) {
    if let Some(host) = target_host.map(str::trim).filter(|h| !h.is_empty()) {
        return (host.to_string(), target_port.unwrap_or(DEFAULT_TEST_PORT));
    }
    if let Some(preset) = settings
        .providers
        .iter()
        .find_map(|provider| provider.presets())
    {
        return (preset.imap_host.to_string(), preset.imap_port);
    }
    (DEFAULT_TEST_HOST.to_string(), DEFAULT_TEST_PORT)
}

fn write_json_atomic(path: &Path, settings: &ProxySettings) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Io(format!("创建配置目录失败：{e}")))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| AppError::Storage(format!("序列化代理配置失败：{e}")))?;
    let tmp = path.with_extension("json.tmp");

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;

        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| AppError::Io(format!("写入代理配置失败：{e}")))?;
        file.write_all(json.as_bytes())
            .map_err(|e| AppError::Io(format!("写入代理配置失败：{e}")))?;
        file.sync_all()
            .map_err(|e| AppError::Io(format!("刷盘代理配置失败：{e}")))?;
    }

    #[cfg(not(unix))]
    {
        std::fs::write(&tmp, json.as_bytes())
            .map_err(|e| AppError::Io(format!("写入代理配置失败：{e}")))?;
    }

    std::fs::rename(&tmp, path).map_err(|e| AppError::Io(format!("保存代理配置失败：{e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use smail_core::proxy::ProxyRouteMode;

    #[test]
    fn saves_and_reloads_proxy_settings_from_disk() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProxyStore::load(dir.path().to_path_buf());
        assert_eq!(store.get().mode, ProxyRouteMode::Off);

        let saved = store
            .save(ProxySettings {
                mode: ProxyRouteMode::SelectedProviders,
                scheme: ProxyScheme::Socks5,
                host: " 127.0.0.1 ".into(),
                port: 7890,
                username: Some(" ".into()),
                password: None,
                providers: vec![ProviderKind::Google, ProviderKind::Google],
            })
            .unwrap();
        assert_eq!(saved.host, "127.0.0.1");
        assert_eq!(saved.username, None);
        assert_eq!(saved.providers, vec![ProviderKind::Google]);

        let reloaded = ProxyStore::load(dir.path().to_path_buf());
        assert_eq!(reloaded.get(), saved);
        assert!(reloaded.resolve_for(ProviderKind::Google).is_some());
        assert!(reloaded.resolve_for(ProviderKind::Netease163).is_none());
    }

    #[test]
    fn rejects_selected_providers_mode_with_empty_provider_list() {
        let store = ProxyStore::in_memory();
        let err = store
            .save(ProxySettings {
                mode: ProxyRouteMode::SelectedProviders,
                scheme: ProxyScheme::Http,
                host: "127.0.0.1".into(),
                port: 7890,
                username: None,
                password: None,
                providers: vec![],
            })
            .unwrap_err();
        assert!(err.to_string().contains("至少勾选一种邮箱类型"));
    }
}
