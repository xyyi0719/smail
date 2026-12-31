//! GitHub Releases 检查更新与静默/自动安装服务（零新依赖，复用 `ureq` 与 `ring`）。
//!
//! 安全边界：
//! * 只访问固定仓库 `xyyi0719/smail` 的 GitHub Releases API；
//! * 下载仅允许 `https://github.com/xyyi0719/smail/releases/download/...`
//!   与 `https://objects.githubusercontent.com/...`；
//! * 若 GitHub API 返回 `digest: "sha256:..."`，落盘时**强制核对 SHA-256**，
//!   校验失败立即删除临时文件并报错；
//! * Windows 端下载 `-setup.exe` 后支持以 `/S /UPDATE /R`（完全静默）或
//!   `/P /UPDATE /R`（极简自动进度条）启动安装器并自动重启，沿用原安装目录。

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};

const GITHUB_LATEST_API: &str = "https://api.github.com/repos/xyyi0719/smail/releases/latest";
const ALLOWED_DOWNLOAD_PREFIX: &str = "https://github.com/xyyi0719/smail/releases/download/";
const ALLOWED_CDN_PREFIX: &str = "https://objects.githubusercontent.com/";
const MAX_DOWNLOAD_BYTES: u64 = 300 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;

/// 缺少限流响应头时的默认冷却秒数（5 分钟）。
pub const DEFAULT_RATE_LIMIT_COOLDOWN_SECS: u64 = 300;
const MIN_RATE_LIMIT_COOLDOWN_SECS: u64 = 60;
const MAX_RATE_LIMIT_COOLDOWN_SECS: u64 = 3600;

/// 进程内 GitHub 更新接口限流冷却截止时间（冷却期内直接拒绝重复请求）。
static RATE_LIMIT_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

/// 前端实时进度事件名（`update://progress`）。
pub const UPDATE_PROGRESS_EVENT: &str = "update://progress";

/// 下载与安装过程中的实时进度事件负载。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    /// `downloading` | `verifying` | `installing`
    pub stage: String,
}

/// 检查更新返回给前端的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub asset_sha256: Option<String>,
    /// 当前平台是否支持一键下载并静默/自动覆盖重启。
    pub supports_silent_update: bool,
    /// 是否命中 Tauri 官方 Ed25519 签名更新清单（`latest.json`）。
    pub signed_updater: bool,
}

/// 下载/触发更新后的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    /// `launched` 表示已校验并拉起静默更新器（前端提示即将重启）；
    /// `downloaded` 表示已校验并保存到本地路径供用户手动安装。
    pub status: String,
    pub path: String,
    pub sha256: String,
    pub verified: bool,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

/// 解析 `v1.2.3` / `1.2.3-beta.1` 的核心数字版本号 `(major, minor, patch)`。
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// 判断 `latest` 是否严格新于 `current`。
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

/// 校验下载 URL 必须来自固定仓库 Release 或 GitHub CDN。
pub fn is_allowed_download_url(url: &str) -> bool {
    let u = url.trim();
    u.starts_with(ALLOWED_DOWNLOAD_PREFIX) || u.starts_with(ALLOWED_CDN_PREFIX)
}

/// 校验文件名安全（不允许路径分隔符或 `..`）。
pub fn sanitize_asset_filename(name: &str) -> Result<String, String> {
    let clean = name.trim();
    if clean.is_empty()
        || clean.len() > 160
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains("..")
        || clean.bytes().any(|b| b.is_ascii_control())
    {
        return Err("安装包文件名不安全".to_string());
    }
    Ok(clean.to_string())
}

/// 从 `digest: "sha256:abcdef..."` 提取纯小写 64 位 hex。
pub fn parse_sha256_digest(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    let hex = text
        .strip_prefix("sha256:")
        .or_else(|| text.strip_prefix("SHA256:"))
        .unwrap_or(text)
        .trim();
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

fn select_platform_asset<'a>(assets: &'a [GithubAsset], os: &str) -> Option<&'a GithubAsset> {
    match os {
        "windows" => assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".msi"))
            }),
        "linux" => assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(".deb"))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".appimage"))
            }),
        "android" => assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(".apk")),
        "macos" => assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(".dmg")),
        _ => None,
    }
}

fn http_agent(connect_secs: u64, global_secs: u64) -> ureq::Agent {
    let mut builder = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(connect_secs)))
        .timeout_global(Some(Duration::from_secs(global_secs)))
        .max_redirects(5)
        .http_status_as_error(false);

    if let Some(proxy_url) = resolve_system_proxy_url() {
        match ureq::Proxy::new(&proxy_url) {
            Ok(proxy) => {
                builder = builder.proxy(Some(proxy));
            }
            Err(err) => {
                tracing::warn!(%err, "系统代理地址解析失败，更新请求回退为直连");
                builder = builder.proxy(None);
            }
        }
    } else {
        builder = builder.proxy(None);
    }

    ureq::Agent::new_with_config(builder.build())
}

/// 判断给定绕过列表（`NO_PROXY` / Windows `ProxyOverride` / GNOME `ignore-hosts` 等）是否对 GitHub 生效。
fn is_github_bypassed(raw_list: &str) -> bool {
    const TARGET_HOSTS: &[&str] = &[
        "api.github.com",
        "github.com",
        "objects.githubusercontent.com",
    ];

    for token in raw_list.split([',', ';', '\n']) {
        let entry = token
            .trim()
            .trim_matches(['\'', '"', '[', ']'])
            .trim()
            .to_ascii_lowercase();
        if entry.is_empty() {
            continue;
        }
        if entry == "*" {
            return true;
        }
        let pattern = entry
            .split(':')
            .next()
            .unwrap_or(&entry)
            .trim_start_matches("*.")
            .trim_start_matches('.');
        if pattern.is_empty() {
            continue;
        }
        for host in TARGET_HOSTS {
            if *host == pattern || host.ends_with(&format!(".{pattern}")) {
                return true;
            }
        }
    }
    false
}

/// 归一化代理 URL：缺省协议时自动补齐 `http://`，拒绝空白或含控制字符的值。
fn normalize_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches(['\'', '"']).trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control()) {
        return None;
    }
    let normalized = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let lower = normalized.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        Some(normalized)
    } else {
        None
    }
}

/// 从环境变量读取系统代理（遵循 `NO_PROXY` / `no_proxy`）。
pub fn resolve_env_proxy_url() -> Option<String> {
    let no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    if is_github_bypassed(&no_proxy) {
        return None;
    }
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(val) = std::env::var(key)
            && let Some(url) = normalize_proxy_url(&val)
        {
            return Some(url);
        }
    }
    None
}

/// 解析 Windows 注册表 `ProxyServer` 值（支持 `127.0.0.1:7890` 与 `http=...;https=...` 分协议格式）。
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn parse_windows_proxy_server(raw: &str, proxy_override: Option<&str>) -> Option<String> {
    if proxy_override.is_some_and(is_github_bypassed) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return normalize_proxy_url(trimmed);
    }

    let mut https_val = None;
    let mut http_val = None;
    for part in trimmed.split(';') {
        let Some((scheme, addr)) = part.split_once('=') else {
            continue;
        };
        let key = scheme.trim().to_ascii_lowercase();
        let val = addr.trim();
        if val.is_empty() {
            continue;
        }
        if key == "https" {
            https_val = normalize_proxy_url(val);
        } else if key == "http" {
            http_val = normalize_proxy_url(val);
        }
    }
    https_val.or(http_val)
}

/// 解析 macOS `scutil --proxy` 输出，优先使用 HTTPS 代理，其次 HTTP 代理，并尊重例外列表。
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn parse_macos_scutil_proxy(output: &str) -> Option<String> {
    let mut https_enabled = false;
    let mut https_host = String::new();
    let mut https_port = String::new();
    let mut http_enabled = false;
    let mut http_host = String::new();
    let mut http_port = String::new();
    let mut in_exceptions = false;
    let mut exceptions = Vec::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("ExceptionsList") && trimmed.contains('{') {
            in_exceptions = true;
            continue;
        }
        if in_exceptions {
            if trimmed == "}" {
                in_exceptions = false;
                continue;
            }
            if let Some((_, val)) = trimmed.split_once(':') {
                exceptions.push(val.trim().to_string());
            }
            continue;
        }
        let Some((key, val)) = trimmed.split_once(':') else {
            continue;
        };
        let k = key.trim();
        let v = val.trim();
        match k {
            "HTTPSEnable" => https_enabled = v == "1",
            "HTTPSProxy" => https_host = v.to_string(),
            "HTTPSPort" => https_port = v.to_string(),
            "HTTPEnable" => http_enabled = v == "1",
            "HTTPProxy" => http_host = v.to_string(),
            "HTTPPort" => http_port = v.to_string(),
            _ => {}
        }
    }

    if !exceptions.is_empty() && is_github_bypassed(&exceptions.join(",")) {
        return None;
    }
    if https_enabled && !https_host.is_empty() && !https_port.is_empty() && https_port != "0" {
        return normalize_proxy_url(&format!("http://{https_host}:{https_port}"));
    }
    if http_enabled && !http_host.is_empty() && !http_port.is_empty() && http_port != "0" {
        return normalize_proxy_url(&format!("http://{http_host}:{http_port}"));
    }
    None
}

/// 解析 GNOME `gsettings org.gnome.system.proxy` 配置。
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn parse_gnome_proxy(
    mode: &str,
    https_host: &str,
    https_port: &str,
    http_host: &str,
    http_port: &str,
    ignore_hosts: &str,
) -> Option<String> {
    if mode.trim().trim_matches('\'') != "manual" {
        return None;
    }
    if is_github_bypassed(ignore_hosts) {
        return None;
    }
    let clean = |s: &str| s.trim().trim_matches(['\'', '"']).trim().to_string();
    let hs_host = clean(https_host);
    let hs_port = clean(https_port);
    if !hs_host.is_empty() && !hs_port.is_empty() && hs_port != "0" {
        return normalize_proxy_url(&format!("http://{hs_host}:{hs_port}"));
    }
    let h_host = clean(http_host);
    let h_port = clean(http_port);
    if !h_host.is_empty() && !h_port.is_empty() && h_port != "0" {
        return normalize_proxy_url(&format!("http://{h_host}:{h_port}"));
    }
    None
}

/// 解析 KDE `~/.config/kioslaverc` 的 `[Proxy Settings]` 段落。
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn parse_kde_kioslaverc(content: &str) -> Option<String> {
    let mut in_section = false;
    let mut proxy_type = None;
    let mut https_proxy = None;
    let mut http_proxy = None;
    let mut no_proxy = String::new();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_section = trimmed.eq_ignore_ascii_case("[Proxy Settings]");
            continue;
        }
        if !in_section {
            continue;
        }
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        let k = key.trim();
        let v = val.trim();
        match k {
            "ProxyType" => proxy_type = Some(v.to_string()),
            "httpsProxy" => {
                // KDE 格式常为 `http://127.0.0.1 7890` 或 `http://127.0.0.1:7890`
                let fixed = v.replace(' ', ":");
                https_proxy = normalize_proxy_url(&fixed);
            }
            "httpProxy" => {
                let fixed = v.replace(' ', ":");
                http_proxy = normalize_proxy_url(&fixed);
            }
            "NoProxyFor" => no_proxy = v.to_string(),
            _ => {}
        }
    }

    if proxy_type.as_deref() != Some("1") || is_github_bypassed(&no_proxy) {
        return None;
    }
    https_proxy.or(http_proxy)
}

#[cfg(windows)]
fn resolve_os_system_proxy_url() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut enabled = false;
    let mut server = None;
    let mut override_list = None;
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        match parts[0] {
            "ProxyEnable" => {
                enabled = parts[2] == "0x1" || parts[2] == "1";
            }
            "ProxyServer" => {
                server = Some(parts[2..].join(" "));
            }
            "ProxyOverride" => {
                override_list = Some(parts[2..].join(" "));
            }
            _ => {}
        }
    }
    if !enabled {
        return None;
    }
    parse_windows_proxy_server(server.as_deref()?, override_list.as_deref())
}

#[cfg(target_os = "macos")]
fn resolve_os_system_proxy_url() -> Option<String> {
    let out = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_macos_scutil_proxy(&text)
}

#[cfg(target_os = "linux")]
fn resolve_os_system_proxy_url() -> Option<String> {
    let gsettings = |schema: &str, key: &str| -> String {
        std::process::Command::new("gsettings")
            .args(["get", schema, key])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    };

    let mode = gsettings("org.gnome.system.proxy", "mode");
    if !mode.is_empty() {
        let ignore = gsettings("org.gnome.system.proxy", "ignore-hosts");
        let https_host = gsettings("org.gnome.system.proxy.https", "host");
        let https_port = gsettings("org.gnome.system.proxy.https", "port");
        let http_host = gsettings("org.gnome.system.proxy.http", "host");
        let http_port = gsettings("org.gnome.system.proxy.http", "port");
        if let Some(url) = parse_gnome_proxy(
            &mode,
            &https_host,
            &https_port,
            &http_host,
            &http_port,
            &ignore,
        ) {
            return Some(url);
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let kde_path = PathBuf::from(home).join(".config").join("kioslaverc");
        if let Ok(content) = fs::read_to_string(kde_path)
            && let Some(url) = parse_kde_kioslaverc(&content)
        {
            return Some(url);
        }
    }
    None
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn resolve_os_system_proxy_url() -> Option<String> {
    None
}

/// 解析当前操作系统的默认代理（优先环境变量，缺失时读取系统代理设置；无系统代理时返回 `None` 直连）。
pub fn resolve_system_proxy_url() -> Option<String> {
    resolve_env_proxy_url().or_else(resolve_os_system_proxy_url)
}

fn format_wait_duration(secs: u64) -> String {
    if secs >= 60 {
        let mins = secs.div_ceil(60);
        format!("约 {mins} 分钟")
    } else {
        format!("约 {secs} 秒")
    }
}

/// 构造带结构化前缀 `[rate_limited:<secs>]` 的限流错误文案。
pub fn format_rate_limited_error(secs: u64) -> String {
    let clamped = secs.max(1);
    format!(
        "[rate_limited:{clamped}] GitHub 接口请求过于频繁，请{}后重试",
        format_wait_duration(clamped)
    )
}

/// 构造带结构化前缀 `[network]` 的网络错误文案。
pub fn format_network_error(err: &str) -> String {
    format!("[network] 无法连接 GitHub 检查更新：{err}")
}

fn parse_rate_limit_cooldown_secs(
    retry_after_header: Option<&str>,
    ratelimit_reset: Option<&str>,
    now_epoch_secs: u64,
) -> u64 {
    if let Some(raw) = retry_after_header
        && let Ok(secs) = raw.trim().parse::<u64>()
        && secs > 0
    {
        return secs.min(MAX_RATE_LIMIT_COOLDOWN_SECS);
    }

    if let Some(raw) = ratelimit_reset
        && let Ok(reset_epoch) = raw.trim().parse::<u64>()
    {
        return reset_epoch
            .saturating_sub(now_epoch_secs)
            .clamp(MIN_RATE_LIMIT_COOLDOWN_SECS, MAX_RATE_LIMIT_COOLDOWN_SECS);
    }

    DEFAULT_RATE_LIMIT_COOLDOWN_SECS
}

fn classify_github_api_error_with_cooldown(
    status: u16,
    retry_after_header: Option<&str>,
    ratelimit_remaining: Option<&str>,
    ratelimit_reset: Option<&str>,
    body: &str,
    now_epoch_secs: u64,
) -> (String, Option<u64>) {
    let is_rate_limited = status == 429
        || (status == 403
            && (ratelimit_remaining.is_some_and(|v| v.trim() == "0")
                || retry_after_header.is_some_and(|v| !v.trim().is_empty())
                || (ratelimit_remaining.is_none()
                    && ratelimit_reset.is_some_and(|v| !v.trim().is_empty()))
                || body.to_ascii_lowercase().contains("rate limit")));

    if is_rate_limited {
        let cooldown =
            parse_rate_limit_cooldown_secs(retry_after_header, ratelimit_reset, now_epoch_secs);
        return (format_rate_limited_error(cooldown), Some(cooldown));
    }

    if status == 403 {
        return (
            "[forbidden] GitHub 拒绝访问更新接口（HTTP 403），请稍后再试或前往发布页查看"
                .to_string(),
            None,
        );
    }

    (
        format!("[http:{status}] 检查更新失败：GitHub 返回 HTTP {status}"),
        None,
    )
}

/// 根据 HTTP 状态码与限流响应头生成带结构化前缀的错误描述（纯函数，便于单测）。
pub fn classify_github_api_error(
    status: u16,
    retry_after_header: Option<&str>,
    ratelimit_remaining: Option<&str>,
    ratelimit_reset: Option<&str>,
    now_epoch_secs: u64,
) -> String {
    classify_github_api_error_with_cooldown(
        status,
        retry_after_header,
        ratelimit_remaining,
        ratelimit_reset,
        "",
        now_epoch_secs,
    )
    .0
}

fn lock_cooldown(state: &Mutex<Option<Instant>>) -> std::sync::MutexGuard<'_, Option<Instant>> {
    match state.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn check_cooldown_at(state: &Mutex<Option<Instant>>, now: Instant) -> Option<u64> {
    let mut guard = lock_cooldown(state);
    if let Some(until) = *guard {
        if until > now {
            let remaining = until.duration_since(now);
            let secs = remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0);
            return Some(secs.max(1));
        }
        *guard = None;
    }
    None
}

fn set_cooldown_at(state: &Mutex<Option<Instant>>, now: Instant, secs: u64) {
    let mut guard = lock_cooldown(state);
    *guard = Some(now + Duration::from_secs(secs.max(1)));
}

fn clear_cooldown(state: &Mutex<Option<Instant>>) {
    let mut guard = lock_cooldown(state);
    *guard = None;
}

/// 若当前进程仍处于限流冷却期内，返回对应的 `[rate_limited:<remaining>]` 错误文案。
pub fn current_rate_limit_error() -> Option<String> {
    check_cooldown_at(&RATE_LIMIT_UNTIL, Instant::now()).map(format_rate_limited_error)
}

/// 记录进程内限流冷却时长。
pub fn record_rate_limit_cooldown(secs: u64) {
    set_cooldown_at(&RATE_LIMIT_UNTIL, Instant::now(), secs);
}

fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 查询 GitHub 最新正式 Release 并对比当前版本。
pub fn check_latest_release(current_version: &str) -> Result<UpdateCheckResult, String> {
    if let Some(err) = current_rate_limit_error() {
        return Err(err);
    }

    let agent = http_agent(6, 15);
    let ua = format!("Smail/{current_version}");
    let resp = agent
        .get(GITHUB_LATEST_API)
        .header("User-Agent", &ua)
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format_network_error(&e.to_string()))?;

    let status = resp.status().as_u16();
    if status != 200 {
        let retry_after = resp
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let remaining = resp
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let reset = resp
            .headers()
            .get("x-ratelimit-reset")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body = resp.into_body().read_to_string().unwrap_or_default();
        let (err_msg, cooldown_secs) = classify_github_api_error_with_cooldown(
            status,
            retry_after.as_deref(),
            remaining.as_deref(),
            reset.as_deref(),
            &body,
            current_epoch_secs(),
        );
        if let Some(secs) = cooldown_secs {
            record_rate_limit_cooldown(secs);
        }
        return Err(err_msg);
    }

    clear_cooldown(&RATE_LIMIT_UNTIL);

    let text = resp
        .into_body()
        .read_to_string()
        .map_err(|e| format!("读取 GitHub Release 响应失败：{e}"))?;
    let release: GithubRelease =
        serde_json::from_str(&text).map_err(|e| format!("解析 GitHub Release 响应失败：{e}"))?;

    let latest_version = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let has_update = is_newer_version(current_version, &latest_version);
    let asset = select_platform_asset(&release.assets, std::env::consts::OS);
    let supports_silent_update =
        cfg!(windows) && asset.is_some_and(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"));

    Ok(UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        release_url: release.html_url,
        notes: release.body.unwrap_or_default().trim().to_string(),
        published_at: release.published_at,
        asset_name: asset.map(|a| a.name.clone()),
        asset_url: asset.map(|a| a.browser_download_url.clone()),
        asset_size: asset.map(|a| a.size),
        asset_sha256: asset.and_then(|a| parse_sha256_digest(a.digest.as_deref())),
        supports_silent_update,
        signed_updater: false,
    })
}

/// 下载安装包到临时目录并做 SHA-256 校验，同时通过回调汇报实时进度。
pub fn download_and_verify_with_progress<F>(
    asset_url: &str,
    asset_name: &str,
    expected_sha256: Option<&str>,
    current_version: &str,
    mut on_progress: F,
) -> Result<(PathBuf, String, bool), String>
where
    F: FnMut(UpdateProgressEvent),
{
    if !is_allowed_download_url(asset_url) {
        return Err("拒绝从非官方 GitHub Release 地址下载更新".to_string());
    }
    let safe_name = sanitize_asset_filename(asset_name)?;
    let expected = match expected_sha256 {
        Some(raw) if !raw.trim().is_empty() => Some(
            parse_sha256_digest(Some(raw))
                .ok_or_else(|| "更新包的 SHA-256 摘要格式无效".to_string())?,
        ),
        _ => None,
    };

    let dir = std::env::temp_dir().join("smail-update");
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时更新目录失败：{e}"))?;
    let temp_path = dir.join(format!("{safe_name}.part"));
    let final_path = dir.join(&safe_name);

    let agent = http_agent(10, 180);
    let ua = format!("Smail/{current_version}");
    let resp = agent
        .get(asset_url)
        .header("User-Agent", &ua)
        .call()
        .map_err(|e| format!("下载更新包失败：{e}"))?;

    let status = resp.status().as_u16();
    if status != 200 {
        return Err(format!("下载更新包失败：服务器返回 HTTP {status}"));
    }

    let content_length = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&n| n > 0);

    on_progress(UpdateProgressEvent {
        downloaded: 0,
        total: content_length,
        percent: Some(0),
        stage: "downloading".to_string(),
    });

    let mut file = File::create(&temp_path).map_err(|e| format!("创建更新临时文件失败：{e}"))?;
    let mut reader = resp.into_body().into_reader();
    let mut ctx = Context::new(&SHA256);
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut total = 0u64;
    let mut last_emit_bytes = 0u64;

    loop {
        let n = reader.read(&mut buf).map_err(|e| {
            let _ = fs::remove_file(&temp_path);
            format!("读取更新包数据失败：{e}")
        })?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n as u64);
        if total > MAX_DOWNLOAD_BYTES {
            let _ = fs::remove_file(&temp_path);
            return Err("更新包超出大小上限，已取消下载".to_string());
        }
        ctx.update(&buf[..n]);
        if let Err(e) = file.write_all(&buf[..n]) {
            let _ = fs::remove_file(&temp_path);
            return Err(format!("写入更新包失败：{e}"));
        }
        if total.saturating_sub(last_emit_bytes) >= 64 * 1024 || content_length == Some(total) {
            last_emit_bytes = total;
            let percent =
                content_length.map(|len| ((total.saturating_mul(100)) / len).min(100) as u8);
            on_progress(UpdateProgressEvent {
                downloaded: total,
                total: content_length,
                percent,
                stage: "downloading".to_string(),
            });
        }
    }
    let _ = file.flush();
    drop(file);

    on_progress(UpdateProgressEvent {
        downloaded: total,
        total: content_length.or(Some(total)),
        percent: Some(100),
        stage: "verifying".to_string(),
    });

    let actual_sha256: String = ctx
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let verified = if let Some(exp) = expected.as_deref() {
        if !actual_sha256.eq_ignore_ascii_case(exp) {
            let _ = fs::remove_file(&temp_path);
            return Err("更新包 SHA-256 校验不通过，已删除文件".to_string());
        }
        true
    } else {
        false
    };

    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&temp_path, &final_path).map_err(|e| {
        let _ = fs::remove_file(&temp_path);
        format!("保存更新包失败：{e}")
    })?;

    Ok((final_path, actual_sha256, verified))
}

/// 下载安装包到临时目录并做 SHA-256 校验（无进度回调便捷封装）。
pub fn download_and_verify(
    asset_url: &str,
    asset_name: &str,
    expected_sha256: Option<&str>,
    current_version: &str,
) -> Result<(PathBuf, String, bool), String> {
    download_and_verify_with_progress(
        asset_url,
        asset_name,
        expected_sha256,
        current_version,
        |_| {},
    )
}

/// 在 Windows 上拉起 NSIS 更新器（`/P /UPDATE /R` 显示极简自动进度条并自动重启，`/S /UPDATE /R` 完全静默）。
#[cfg(windows)]
pub fn launch_windows_updater(installer: &Path, silent: bool) -> Result<(), String> {
    let mode_flag = if silent { "/S" } else { "/P" };
    std::process::Command::new(installer)
        .args([mode_flag, "/UPDATE", "/R"])
        .spawn()
        .map_err(|e| format!("启动静默更新安装器失败：{e}"))?;
    Ok(())
}

/// 非 Windows 平台占位（由前端提示已下载路径供用户安装）。
#[cfg(not(windows))]
pub fn launch_windows_updater(_installer: &Path, _silent: bool) -> Result<(), String> {
    Err("当前平台暂不支持自动静默覆盖安装".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_correctly() {
        assert!(is_newer_version("0.4.0", "0.4.1"));
        assert!(is_newer_version("0.4.0", "v0.5.0"));
        assert!(is_newer_version("0.9.9", "1.0.0"));
        assert!(!is_newer_version("0.4.0", "0.4.0"));
        assert!(!is_newer_version("0.4.1", "0.4.0"));
        assert!(!is_newer_version("0.4.0", "invalid"));
    }

    #[test]
    fn validates_github_download_urls_and_filenames() {
        assert!(is_allowed_download_url(
            "https://github.com/xyyi0719/smail/releases/download/v0.4.1/Smail_0.4.1_x64-setup.exe"
        ));
        assert!(is_allowed_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset/123/file"
        ));
        assert!(!is_allowed_download_url("https://evil.example/setup.exe"));
        assert!(!is_allowed_download_url(
            "https://github.com/other/repo/releases/download/v1/a.exe"
        ));
        assert!(sanitize_asset_filename("Smail_0.4.1_x64-setup.exe").is_ok());
        assert!(sanitize_asset_filename("../evil.exe").is_err());
        assert!(sanitize_asset_filename("sub/evil.exe").is_err());
    }

    #[test]
    fn parses_sha256_digest_strictly() {
        let hex = "2abb0f7ae6a396187bd7ec7cf0f6b3fb2e03fe62dd9d36db9574def53489f697";
        assert_eq!(
            parse_sha256_digest(Some(&format!("sha256:{hex}"))).as_deref(),
            Some(hex)
        );
        assert_eq!(parse_sha256_digest(Some("sha256:short")), None);
        assert_eq!(parse_sha256_digest(None), None);
    }

    #[test]
    fn picks_best_asset_per_platform() {
        let assets = vec![
            GithubAsset {
                name: "Smail_0.4.1_x64_zh-CN.msi".into(),
                browser_download_url: "u1".into(),
                size: 1,
                digest: None,
            },
            GithubAsset {
                name: "Smail_0.4.1_x64-setup.exe".into(),
                browser_download_url: "u2".into(),
                size: 2,
                digest: None,
            },
            GithubAsset {
                name: "Smail_0.4.1_amd64.deb".into(),
                browser_download_url: "u3".into(),
                size: 3,
                digest: None,
            },
            GithubAsset {
                name: "app-universal-release.apk".into(),
                browser_download_url: "u4".into(),
                size: 4,
                digest: None,
            },
        ];
        assert_eq!(
            select_platform_asset(&assets, "windows").map(|a| a.name.as_str()),
            Some("Smail_0.4.1_x64-setup.exe")
        );
        assert_eq!(
            select_platform_asset(&assets, "linux").map(|a| a.name.as_str()),
            Some("Smail_0.4.1_amd64.deb")
        );
        assert_eq!(
            select_platform_asset(&assets, "android").map(|a| a.name.as_str()),
            Some("app-universal-release.apk")
        );
    }

    #[test]
    fn classifies_429_with_retry_after_header() {
        let msg = classify_github_api_error(429, Some("120"), None, None, 1_000);
        assert!(msg.starts_with("[rate_limited:120]"), "unexpected: {msg}");
        assert!(msg.contains("约 2 分钟"), "unexpected: {msg}");
        assert!(!msg.contains("代理"), "unexpected: {msg}");

        let short_msg = classify_github_api_error(429, Some("45"), None, None, 1_000);
        assert!(
            short_msg.starts_with("[rate_limited:45]"),
            "unexpected: {short_msg}"
        );
        assert!(short_msg.contains("约 45 秒"), "unexpected: {short_msg}");
    }

    #[test]
    fn classifies_403_rate_limit_using_remaining_and_reset_headers() {
        let msg = classify_github_api_error(403, None, Some("0"), Some("1180"), 1_000);
        assert!(msg.starts_with("[rate_limited:180]"), "unexpected: {msg}");
        assert!(msg.contains("约 3 分钟"), "unexpected: {msg}");

        let min_clamped = classify_github_api_error(403, None, Some("0"), Some("1010"), 1_000);
        assert!(
            min_clamped.starts_with("[rate_limited:60]"),
            "unexpected: {min_clamped}"
        );

        let max_clamped = classify_github_api_error(403, None, Some("0"), Some("9999"), 1_000);
        assert!(
            max_clamped.starts_with("[rate_limited:3600]"),
            "unexpected: {max_clamped}"
        );
    }

    #[test]
    fn classifies_403_without_rate_limit_headers_as_forbidden() {
        let msg = classify_github_api_error(403, None, None, None, 1_000);
        assert!(msg.starts_with("[forbidden]"), "unexpected: {msg}");
        assert!(!msg.contains("请求过于频繁"), "unexpected: {msg}");
        assert!(!msg.contains("代理"), "unexpected: {msg}");

        // 普通 403 若携带非零 X-RateLimit-Remaining + X-RateLimit-Reset，不应误判为限流。
        let non_zero_remaining =
            classify_github_api_error(403, None, Some("59"), Some("1500"), 1_000);
        assert!(
            non_zero_remaining.starts_with("[forbidden]"),
            "unexpected: {non_zero_remaining}"
        );

        // 无响应头但响应体明确包含 rate limit 文案时，仍识别为限流。
        let (body_limited, cooldown) = classify_github_api_error_with_cooldown(
            403,
            None,
            None,
            None,
            "API rate limit exceeded",
            1_000,
        );
        assert_eq!(cooldown, Some(DEFAULT_RATE_LIMIT_COOLDOWN_SECS));
        assert!(
            body_limited.starts_with("[rate_limited:300]"),
            "unexpected: {body_limited}"
        );
    }

    #[test]
    fn classifies_429_without_headers_uses_default_cooldown() {
        let msg = classify_github_api_error(429, None, None, None, 1_000);
        assert!(msg.starts_with("[rate_limited:300]"), "unexpected: {msg}");
        assert!(msg.contains("约 5 分钟"), "unexpected: {msg}");
    }

    #[test]
    fn classifies_other_http_and_network_errors() {
        let http_502 = classify_github_api_error(502, None, None, None, 1_000);
        assert!(http_502.starts_with("[http:502]"), "unexpected: {http_502}");
        let http_500 = classify_github_api_error(500, None, None, None, 1_000);
        assert!(http_500.starts_with("[http:500]"), "unexpected: {http_500}");

        let net_err = format_network_error("dns resolve failed");
        assert!(net_err.starts_with("[network]"), "unexpected: {net_err}");
        assert!(
            net_err.contains("dns resolve failed"),
            "unexpected: {net_err}"
        );
    }

    #[test]
    fn rate_limit_cooldown_blocks_during_window_and_recovers_after_expiry() {
        let state = Mutex::new(None);
        let t0 = Instant::now();
        assert_eq!(check_cooldown_at(&state, t0), None);

        set_cooldown_at(&state, t0, 120);
        assert_eq!(check_cooldown_at(&state, t0), Some(120));
        assert_eq!(
            check_cooldown_at(&state, t0 + Duration::from_secs(30)),
            Some(90)
        );
        assert_eq!(
            check_cooldown_at(
                &state,
                t0 + Duration::from_secs(119) + Duration::from_millis(500)
            ),
            Some(1)
        );

        let expired = t0 + Duration::from_secs(120);
        assert_eq!(check_cooldown_at(&state, expired), None);
        assert_eq!(
            check_cooldown_at(&state, expired + Duration::from_secs(1)),
            None
        );
        assert_eq!(*lock_cooldown(&state), None);
    }

    #[test]
    fn parses_windows_proxy_server_and_override() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890", None).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891", None).as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890", Some("localhost;*.github.com")),
            None
        );
    }

    #[test]
    fn parses_macos_scutil_proxy_and_exceptions() {
        let sample = r#"
<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
}
"#;
        assert_eq!(
            parse_macos_scutil_proxy(sample).as_deref(),
            Some("http://127.0.0.1:7891")
        );

        let bypassed = sample.replace("*.local", "*.github.com");
        assert_eq!(parse_macos_scutil_proxy(&bypassed), None);
    }

    #[test]
    fn parses_gnome_and_kde_system_proxies() {
        assert_eq!(
            parse_gnome_proxy(
                "'manual'",
                "'127.0.0.1'",
                "7891",
                "'127.0.0.1'",
                "7890",
                "['localhost', '127.0.0.0/8']"
            )
            .as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            parse_gnome_proxy("'none'", "'127.0.0.1'", "7891", "", "0", "[]"),
            None
        );
        assert_eq!(
            parse_gnome_proxy("'manual'", "'127.0.0.1'", "7891", "", "0", "['github.com']"),
            None
        );

        let kde = "[Proxy Settings]\nProxyType=1\nhttpsProxy=http://127.0.0.1 7890\nNoProxyFor=localhost\n";
        assert_eq!(
            parse_kde_kioslaverc(kde).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        let kde_bypass = kde.replace("localhost", "localhost,github.com");
        assert_eq!(parse_kde_kioslaverc(&kde_bypass), None);
    }
}
