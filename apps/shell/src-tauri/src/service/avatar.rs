//! 发件人品牌域名 Logo 获取与本地磁盘缓存。
//!
//! ## 隐私与安全边界
//! * 仅向发件人所属品牌主域（如 `163.com`、`github.com`、`samsung.com`）请求公开站点图标，
//!   **绝不发送**用户邮箱地址或发件人用户名部分；
//! * 只接受通过魔数校验的位图格式（PNG / JPEG / GIF / WebP / ICO），**拒绝 SVG 与 HTML**，
//!   避免任何脚本注入风险；
//! * 限制单文件大小 `32 B ..= 256 KiB`、短超时（连接 3s / 总计 5s），失败静默回退为首字母头像；
//! * 命中后落盘缓存于 `<data_dir>/avatars/<domain>.dat`（14 天有效），未命中在内存负缓存 12 小时，
//!   列表滚动时零重复网络请求。

use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use smail_core::{AppError, AppResult};

/// 图标磁盘缓存有效期（14 天）。
const DISK_TTL: Duration = Duration::from_secs(14 * 24 * 3600);
/// 内存负缓存有效期（12 小时，避免缺失图标的域名反复请求）。
const NEGATIVE_TTL: Duration = Duration::from_secs(12 * 3600);
/// 允许的图标大小上下限。
const MIN_ICON_BYTES: usize = 32;
const MAX_ICON_BYTES: usize = 256 * 1024;

/// 常见仅用于发信的子域前缀（提取品牌主域时剥离）。
const MAIL_SUBDOMAINS: &[&str] = &[
    "mail",
    "email",
    "em",
    "e",
    "m",
    "edm",
    "notify",
    "notifications",
    "noreply",
    "no-reply",
    "news",
    "newsletter",
    "notice",
    "account",
    "accounts",
    "service",
    "services",
    "support",
    "info",
    "alerts",
    "alert",
    "security",
    "passport",
    "reg",
    "bounce",
    "bounces",
    "mg",
    "mailer",
    "smtp",
    "imap",
    "post",
    "msg",
    "message",
    "id",
    "auth",
    "login",
    "verify",
    "marketing",
    "promo",
    "updates",
    "update",
    "billing",
    "cloud",
    "member",
    "vip",
    "corp",
    "exmail",
    "qiye",
];

/// 常见两段式公共后缀（避免把 `foo.com.cn` 误剥成 `com.cn`）。
const TWO_PART_SUFFIXES: &[&str] = &[
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "co.uk", "co.jp", "co.kr", "com.hk",
    "com.tw", "com.sg", "com.au",
];

/// 后端内存头像缓存上限（超过时淘汰最旧条目，防止 Base64 图标无限占用内存）。
const MAX_AVATAR_MEM_ENTRIES: usize = 500;

fn avatar_fetch_semaphore() -> &'static tokio::sync::Semaphore {
    static SEM: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SEM.get_or_init(|| tokio::sync::Semaphore::new(4))
}

fn shared_avatar_agent() -> &'static ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT.get_or_init(|| {
        let config = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(3)))
            .timeout_global(Some(Duration::from_secs(5)))
            // 禁用自动重定向，防止恶意站点 302 到内网/云元数据 IP 或降级到 http://
            .max_redirects(0)
            .http_status_as_error(false)
            .build();
        ureq::Agent::new_with_config(config)
    })
}

#[derive(Debug, Clone)]
struct CacheEntry {
    data_uri: Option<String>,
    cached_at: SystemTime,
}

/// 线程安全的品牌域名 Logo 缓存与拉取仓库。
#[derive(Debug, Clone)]
pub struct AvatarStore {
    dir: Option<PathBuf>,
    mem: Arc<Mutex<HashMap<String, CacheEntry>>>,
}

impl Default for AvatarStore {
    fn default() -> Self {
        Self::in_memory()
    }
}

impl AvatarStore {
    /// 纯内存实例（用于测试或未指定数据目录的场景）。
    pub fn in_memory() -> Self {
        Self {
            dir: None,
            mem: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 绑定 `<data_dir>/avatars` 磁盘缓存目录。
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            dir: Some(data_dir.join("avatars")),
            mem: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 获取品牌域名的 Logo `data:` URI；拉取失败或域名无效时返回 `Ok(None)`（前端回退首字母）。
    pub async fn get_or_fetch(&self, raw: &str) -> Option<String> {
        let domain = normalize_brand_domain(raw)?;

        // 1. 内存缓存命中（含负缓存）
        if let Some(entry) = self.read_mem(&domain) {
            let ttl = if entry.data_uri.is_some() {
                DISK_TTL
            } else {
                NEGATIVE_TTL
            };
            if entry.cached_at.elapsed().map(|e| e < ttl).unwrap_or(false) {
                return entry.data_uri;
            }
        }

        // 2. 磁盘缓存命中
        if let Some(uri) = self.read_disk(&domain) {
            self.write_mem(&domain, Some(uri.clone()));
            return Some(uri);
        }

        // 3. 后台阻塞线程拉取公开站点图标（带全局 4 并发限流，避免快速滚列表打满阻塞线程池）
        let _permit = avatar_fetch_semaphore().acquire().await.ok();
        let domain_owned = domain.clone();
        let fetched = tokio::task::spawn_blocking(move || fetch_domain_icon(&domain_owned))
            .await
            .ok()
            .flatten();

        if let Some(ref uri) = fetched {
            let _ = self.write_disk(&domain, uri);
        }
        self.write_mem(&domain, fetched.clone());
        fetched
    }

    /// 清除本机图标缓存（内存 + 磁盘），返回清理的磁盘文件数。
    pub fn clear_cache(&self) -> AppResult<usize> {
        if let Ok(mut map) = self.mem.lock() {
            map.clear();
        }
        let Some(dir) = &self.dir else {
            return Ok(0);
        };
        let entries = match std::fs::read_dir(dir) {
            Ok(e) => e,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(err) => return Err(AppError::Io(format!("读取图标缓存目录失败：{err}"))),
        };
        let mut removed = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("dat")
                && std::fs::remove_file(&path).is_ok()
            {
                removed += 1;
            }
        }
        Ok(removed)
    }

    fn read_mem(&self, domain: &str) -> Option<CacheEntry> {
        self.mem.lock().ok()?.get(domain).cloned()
    }

    fn write_mem(&self, domain: &str, data_uri: Option<String>) {
        if let Ok(mut map) = self.mem.lock() {
            if map.len() >= MAX_AVATAR_MEM_ENTRIES
                && !map.contains_key(domain)
                && let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, v)| v.cached_at)
                    .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
            map.insert(
                domain.to_string(),
                CacheEntry {
                    data_uri,
                    cached_at: SystemTime::now(),
                },
            );
        }
    }

    fn disk_path(&self, domain: &str) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join(format!("{domain}.dat")))
    }

    fn read_disk(&self, domain: &str) -> Option<String> {
        let path = self.disk_path(domain)?;
        let meta = std::fs::metadata(&path).ok()?;
        let modified = meta.modified().ok()?;
        if modified.elapsed().map(|e| e >= DISK_TTL).unwrap_or(true) {
            return None;
        }
        let content = std::fs::read_to_string(&path).ok()?;
        if content.starts_with("data:image/") {
            Some(content)
        } else {
            None
        }
    }

    fn write_disk(&self, domain: &str, data_uri: &str) -> AppResult<()> {
        let Some(dir) = &self.dir else {
            return Ok(());
        };
        std::fs::create_dir_all(dir)
            .map_err(|e| AppError::Io(format!("创建图标缓存目录失败：{e}")))?;
        let path = dir.join(format!("{domain}.dat"));
        let tmp = dir.join(format!("{domain}.dat.tmp"));
        std::fs::write(&tmp, data_uri.as_bytes())
            .map_err(|e| AppError::Io(format!("写入图标缓存失败：{e}")))?;
        std::fs::rename(&tmp, &path).map_err(|e| AppError::Io(format!("保存图标缓存失败：{e}")))?;
        Ok(())
    }
}

/// 从邮箱地址或域名中提取规范化后的品牌域名；无效/本地/保留域名返回 `None`。
pub fn normalize_brand_domain(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c| matches!(c, '<' | '>' | '"' | '\''));
    let host = match trimmed.rsplit_once('@') {
        Some((_, domain)) => domain,
        None => trimmed,
    };
    let lower = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower.is_empty() || lower.len() > 128 || !lower.contains('.') {
        return None;
    }
    if !lower
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        return None;
    }
    // 拒绝纯数字 IPv4 或保留/测试域名。
    if lower.parse::<std::net::IpAddr>().is_ok() {
        return None;
    }
    if lower == "localhost"
        || lower.ends_with(".local")
        || lower.ends_with(".invalid")
        || lower.ends_with(".internal")
        || lower.ends_with(".test")
        || lower == "example.com"
        || lower.ends_with(".example.com")
        || lower == "example.org"
        || lower.ends_with(".example.org")
        || lower == "example.net"
        || lower.ends_with(".example.net")
    {
        return None;
    }

    let mut labels: Vec<&str> = lower.split('.').collect();
    if labels.iter().any(|l| l.is_empty()) {
        return None;
    }
    let min_labels = if TWO_PART_SUFFIXES.iter().any(|suf| lower.ends_with(suf)) {
        3
    } else {
        2
    };
    while labels.len() > min_labels && MAIL_SUBDOMAINS.contains(&labels[0]) {
        labels.remove(0);
    }
    Some(labels.join("."))
}

/// 按文件魔数识别安全位图格式（严禁 SVG 与 HTML）。
pub fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < MIN_ICON_BYTES || bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon");
    }
    None
}

/// 校验 IP 是否属于可公开路由的公网地址（防 SSRF 访问环回/内网/云元数据地址）。
fn is_public_routable_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                // 100.64.0.0/10 (CGNAT)
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64))
        }
        std::net::IpAddr::V6(v6) => {
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local())
        }
    }
}

/// 解析目标域名并确保全部解析结果均为公网 IP，防止内网探测与 DNS 指向内网。
fn domain_resolves_to_public_ips(host: &str) -> bool {
    use std::net::ToSocketAddrs;
    let Ok(addrs) = (host, 443u16).to_socket_addrs() else {
        return false;
    };
    let mut count = 0usize;
    for addr in addrs {
        count += 1;
        if !is_public_routable_ip(addr.ip()) {
            return false;
        }
    }
    count > 0
}

/// 依次尝试抓取品牌域名的公开图标，成功返回 `data:image/...;base64,...`。
fn fetch_domain_icon(domain: &str) -> Option<String> {
    if !domain_resolves_to_public_ips(domain) {
        return None;
    }

    let agent = shared_avatar_agent();

    let candidates = [
        (domain, format!("https://{domain}/apple-touch-icon.png")),
        (domain, format!("https://{domain}/favicon.ico")),
        (
            &format!("www.{domain}"),
            format!("https://www.{domain}/apple-touch-icon.png"),
        ),
        (
            &format!("www.{domain}"),
            format!("https://www.{domain}/favicon.ico"),
        ),
    ];

    for (host, url) in candidates {
        if host != domain && !domain_resolves_to_public_ips(host) {
            continue;
        }
        let Ok(resp) = agent.get(&url).header("User-Agent", "Smail/0.3").call() else {
            continue;
        };
        if resp.status().as_u16() != 200 {
            continue;
        }
        let mut buf = Vec::new();
        let mut reader = resp
            .into_body()
            .into_reader()
            .take((MAX_ICON_BYTES + 1) as u64);
        if reader.read_to_end(&mut buf).is_err() || buf.len() > MAX_ICON_BYTES {
            continue;
        }
        if let Some(mime) = detect_image_mime(&buf) {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&buf);
            return Some(format!("data:{mime};base64,{encoded}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_mail_subdomains_and_rejects_local_or_reserved_domains() {
        assert_eq!(
            normalize_brand_domain("noreply@notifications.github.com").as_deref(),
            Some("github.com")
        );
        assert_eq!(
            normalize_brand_domain("notice@mail.163.com").as_deref(),
            Some("163.com")
        );
        assert_eq!(
            normalize_brand_domain("id@account.samsung.com").as_deref(),
            Some("samsung.com")
        );
        assert_eq!(
            normalize_brand_domain("info@mail.example.com.cn").as_deref(),
            Some("example.com.cn")
        );
        assert_eq!(normalize_brand_domain("user@example.com"), None);
        assert_eq!(normalize_brand_domain("user@localhost"), None);
        assert_eq!(normalize_brand_domain("user@127.0.0.1"), None);
    }

    #[test]
    fn detects_bitmap_magic_and_rejects_svg_or_html() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.resize(64, 0);
        assert_eq!(detect_image_mime(&png), Some("image/png"));

        let mut ico = vec![0x00, 0x00, 0x01, 0x00];
        ico.resize(64, 0);
        assert_eq!(detect_image_mime(&ico), Some("image/x-icon"));

        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
        assert_eq!(detect_image_mime(svg), None);

        let html = b"<!DOCTYPE html><html><body>404 Not Found</body></html>";
        assert_eq!(detect_image_mime(html), None);
    }

    #[test]
    fn disk_cache_writes_reads_and_clears() {
        let dir = tempfile::tempdir().unwrap();
        let store = AvatarStore::new(dir.path().to_path_buf());
        let sample_uri = "data:image/png;base64,iVBORw0KGgo=";
        store.write_disk("github.com", sample_uri).unwrap();
        assert_eq!(store.read_disk("github.com").as_deref(), Some(sample_uri));

        let removed = store.clear_cache().unwrap();
        assert_eq!(removed, 1);
        assert_eq!(store.read_disk("github.com"), None);
    }
}
