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
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(connect_secs)))
        .timeout_global(Some(Duration::from_secs(global_secs)))
        .max_redirects(5)
        .http_status_as_error(false)
        .build();
    ureq::Agent::new_with_config(config)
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
}
