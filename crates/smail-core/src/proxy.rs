//! 网络代理配置与隧道协议编解码（SOCKS5 / HTTP CONNECT）。
//!
//! 本模块留在 `smail-core` 里，**不依赖** `tokio` 或任何网络运行时：
//! * 数据模型（[`ProxySettings`] / [`ProxyEndpoint`]）供协议层、存储层与前端共用；
//! * 协议帧编解码供 `smail-protocol-imap` 与 `smail-protocol-smtp` 共用，避免两套实现漂移。

use std::fmt;
use std::net::IpAddr;

use serde::{Deserialize, Serialize};

use crate::model::ProviderKind;

/// 代理协议类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ProxyScheme {
    /// SOCKS5 代理（RFC 1928，域名交由代理端解析，适合防 DNS 污染）。
    #[default]
    #[serde(rename = "socks5")]
    Socks5,
    /// HTTP CONNECT 隧道代理（RFC 9110）。
    #[serde(rename = "http")]
    Http,
    /// HTTPS 隧道代理（先与代理服务器完成 TLS 握手，再发送 HTTP CONNECT；代理账密全程加密）。
    #[serde(rename = "https")]
    Https,
}

/// 代理分流模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ProxyRouteMode {
    /// 关闭代理，全部直连。
    #[default]
    #[serde(rename = "off")]
    Off,
    /// 全部邮箱账户均走代理。
    #[serde(rename = "all")]
    All,
    /// 仅勾选的邮箱服务商类型走代理，其余直连。
    #[serde(rename = "selected_providers")]
    SelectedProviders,
}

/// 单次连接使用的代理端点（密码不进 Debug）。
#[derive(Clone, PartialEq, Eq)]
pub struct ProxyEndpoint {
    pub scheme: ProxyScheme,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

impl fmt::Debug for ProxyEndpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxyEndpoint")
            .field("scheme", &self.scheme)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

impl ProxyEndpoint {
    /// 校验代理端点字段合法性（拦截空主机、非法端口与控制字符注入）。
    pub fn validate(&self) -> Result<(), String> {
        let host = self.host.trim();
        if host.is_empty() {
            return Err("代理服务器地址不能为空".into());
        }
        if has_forbidden_chars(host) || host.chars().any(char::is_whitespace) {
            return Err("代理服务器地址不能包含空白或换行字符".into());
        }
        if self.port == 0 {
            return Err("代理端口必须在 1 到 65535 之间".into());
        }
        if let Some(user) = &self.username
            && has_forbidden_chars(user)
        {
            return Err("代理用户名包含非法控制字符".into());
        }
        if let Some(pass) = &self.password
            && has_forbidden_chars(pass)
        {
            return Err("代理密码包含非法控制字符".into());
        }
        Ok(())
    }

    /// 是否有非空代理认证凭据。
    pub fn credentials(&self) -> Option<(&str, &str)> {
        let user = self.username.as_deref().unwrap_or("").trim();
        let pass = self.password.as_deref().unwrap_or("");
        if user.is_empty() && pass.is_empty() {
            None
        } else {
            Some((user, pass))
        }
    }
}

/// 应用级网络代理配置。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxySettings {
    #[serde(default)]
    pub mode: ProxyRouteMode,
    #[serde(default)]
    pub scheme: ProxyScheme,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_proxy_port")]
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    /// 当 `mode == SelectedProviders` 时生效的邮箱类型列表。
    #[serde(default = "default_proxy_providers")]
    pub providers: Vec<ProviderKind>,
}

fn default_proxy_port() -> u16 {
    7890
}

fn default_proxy_providers() -> Vec<ProviderKind> {
    vec![ProviderKind::Google, ProviderKind::Exchange]
}

impl Default for ProxySettings {
    fn default() -> Self {
        Self {
            mode: ProxyRouteMode::Off,
            scheme: ProxyScheme::Socks5,
            host: String::new(),
            port: default_proxy_port(),
            username: None,
            password: None,
            providers: default_proxy_providers(),
        }
    }
}

impl fmt::Debug for ProxySettings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxySettings")
            .field("mode", &self.mode)
            .field("scheme", &self.scheme)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .field("providers", &self.providers)
            .finish()
    }
}

impl ProxySettings {
    /// 规范化字段（去空白，空用户名/密码转为 `None`）。
    pub fn normalized(mut self) -> Self {
        self.host = self.host.trim().to_string();
        self.username = self
            .username
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty());
        self.password = self.password.filter(|p| !p.is_empty());
        // 去重，保持顺序
        let mut dedup = Vec::with_capacity(self.providers.len());
        for provider in self.providers {
            if !dedup.contains(&provider) {
                dedup.push(provider);
            }
        }
        self.providers = dedup;
        self
    }

    /// 构造代理端点（不检查 `mode`，用于「测试连接」）。
    pub fn to_endpoint(&self) -> Result<ProxyEndpoint, String> {
        let ep = ProxyEndpoint {
            scheme: self.scheme,
            host: self.host.trim().to_string(),
            port: self.port,
            username: self
                .username
                .as_ref()
                .map(|u| u.trim().to_string())
                .filter(|u| !u.is_empty()),
            password: self.password.clone().filter(|p| !p.is_empty()),
        };
        ep.validate()?;
        Ok(ep)
    }

    /// 校验配置：开启代理时必须填写合法主机/端口；按类型分流时至少选一项。
    pub fn validate(&self) -> Result<(), String> {
        if self.mode == ProxyRouteMode::Off {
            return Ok(());
        }
        self.to_endpoint()?;
        if self.mode == ProxyRouteMode::SelectedProviders && self.providers.is_empty() {
            return Err("按邮箱类型分流时，请至少勾选一种邮箱类型".into());
        }
        Ok(())
    }

    /// 为指定邮箱服务商解析应使用的代理端点；不需要代理时返回 `None`。
    pub fn resolve_for(&self, provider: ProviderKind) -> Option<ProxyEndpoint> {
        match self.mode {
            ProxyRouteMode::Off => None,
            ProxyRouteMode::All => self.to_endpoint().ok(),
            ProxyRouteMode::SelectedProviders => {
                if self.providers.contains(&provider) {
                    self.to_endpoint().ok()
                } else {
                    None
                }
            }
        }
    }
}

// ============================================================================
// SOCKS5 (RFC 1928 / RFC 1929) 与 HTTP CONNECT (RFC 9110) 帧编解码
// ============================================================================

/// 构造 SOCKS5 握手问候帧。
pub fn socks5_greeting(has_credentials: bool) -> Vec<u8> {
    if has_credentials {
        vec![0x05, 0x02, 0x00, 0x02]
    } else {
        vec![0x05, 0x01, 0x00]
    }
}

/// 构造 SOCKS5 RFC 1929 用户名/密码子协商帧。
pub fn socks5_userpass_auth(username: &str, password: &str) -> Result<Vec<u8>, String> {
    let u = username.as_bytes();
    let p = password.as_bytes();
    if u.len() > 255 || p.len() > 255 {
        return Err("SOCKS5 代理用户名或密码长度超过 255 字节".into());
    }
    let mut buf = Vec::with_capacity(3 + u.len() + p.len());
    buf.push(0x01);
    buf.push(u.len() as u8);
    buf.extend_from_slice(u);
    buf.push(p.len() as u8);
    buf.extend_from_slice(p);
    Ok(buf)
}

/// 构造 SOCKS5 CONNECT 请求帧（域名优先走 ATYP=0x03，由代理端解析 DNS）。
pub fn socks5_connect_request(target_host: &str, target_port: u16) -> Result<Vec<u8>, String> {
    let host = target_host.trim();
    if host.is_empty() || has_forbidden_chars(host) {
        return Err("目标服务器主机名不合法".into());
    }
    let mut buf = vec![0x05, 0x01, 0x00];
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => {
            buf.push(0x01);
            buf.extend_from_slice(&v4.octets());
        }
        Ok(IpAddr::V6(v6)) => {
            buf.push(0x04);
            buf.extend_from_slice(&v6.octets());
        }
        Err(_) => {
            let domain = host.as_bytes();
            if domain.len() > 255 {
                return Err("目标服务器域名长度超过 255 字节".into());
            }
            buf.push(0x03);
            buf.push(domain.len() as u8);
            buf.extend_from_slice(domain);
        }
    }
    buf.extend_from_slice(&target_port.to_be_bytes());
    Ok(buf)
}

/// 把 SOCKS5 回复码翻译成可读错误。
pub fn socks5_reply_error(code: u8) -> &'static str {
    match code {
        0x01 => "SOCKS5 代理内部错误",
        0x02 => "SOCKS5 代理规则拒绝连接该目标",
        0x03 => "代理端网络不可达",
        0x04 => "代理端无法到达目标主机",
        0x05 => "目标服务器拒绝连接",
        0x06 => "连接 TTL 过期",
        0x07 => "SOCKS5 代理不支持 CONNECT 命令",
        0x08 => "SOCKS5 代理不支持该地址类型",
        _ => "SOCKS5 代理返回未知错误",
    }
}

/// 构造 HTTP CONNECT 请求报文。
pub fn http_connect_request(
    target_host: &str,
    target_port: u16,
    credentials: Option<(&str, &str)>,
) -> Result<Vec<u8>, String> {
    let host = target_host.trim();
    if host.is_empty() || has_forbidden_chars(host) || host.chars().any(char::is_whitespace) {
        return Err("目标服务器主机名不合法".into());
    }
    let authority = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{target_port}")
    } else {
        format!("{host}:{target_port}")
    };
    let mut req = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    if let Some((user, pass)) = credentials {
        if has_forbidden_chars(user) || has_forbidden_chars(pass) {
            return Err("代理认证凭据包含非法字符".into());
        }
        let encoded = encode_base64(&format!("{user}:{pass}"));
        req.push_str(&format!("Proxy-Authorization: Basic {encoded}\r\n"));
    }
    req.push_str("\r\n");
    Ok(req.into_bytes())
}

/// 解析 HTTP CONNECT 响应头中的状态码（仅检查第一行 `HTTP/1.x <code> ...`）。
pub fn parse_http_connect_status(header_bytes: &[u8]) -> Result<u16, String> {
    let text = std::str::from_utf8(header_bytes)
        .map_err(|_| "HTTP 代理返回了无法解析的响应头".to_string())?;
    let status_line = text
        .lines()
        .next()
        .ok_or_else(|| "HTTP 代理返回了空响应".to_string())?;
    let mut parts = status_line.split_whitespace();
    let version = parts
        .next()
        .ok_or_else(|| "HTTP 代理响应缺少协议版本".to_string())?;
    if !version.starts_with("HTTP/") {
        return Err(format!("HTTP 代理响应格式异常：{status_line}"));
    }
    let code_str = parts
        .next()
        .ok_or_else(|| format!("HTTP 代理响应缺少状态码：{status_line}"))?;
    code_str
        .parse::<u16>()
        .map_err(|_| format!("HTTP 代理状态码无效：{status_line}"))
}

fn has_forbidden_chars(s: &str) -> bool {
    s.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

fn encode_base64(input: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        let n = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_resolution_respects_mode_and_provider_list() {
        let mut settings = ProxySettings {
            mode: ProxyRouteMode::Off,
            scheme: ProxyScheme::Socks5,
            host: "127.0.0.1".into(),
            port: 7890,
            username: None,
            password: None,
            providers: vec![ProviderKind::Google],
        };
        assert!(settings.resolve_for(ProviderKind::Google).is_none());

        settings.mode = ProxyRouteMode::SelectedProviders;
        assert!(settings.resolve_for(ProviderKind::Google).is_some());
        assert!(settings.resolve_for(ProviderKind::Netease163).is_none());

        settings.mode = ProxyRouteMode::All;
        assert!(settings.resolve_for(ProviderKind::Netease163).is_some());
        assert!(settings.resolve_for(ProviderKind::Tencent).is_some());
    }

    #[test]
    fn debug_never_leaks_proxy_password() {
        let settings = ProxySettings {
            mode: ProxyRouteMode::All,
            scheme: ProxyScheme::Http,
            host: "127.0.0.1".into(),
            port: 7890,
            username: Some("alice".into()),
            password: Some("super-secret-proxy-pass".into()),
            providers: vec![],
        };
        let rendered = format!("{settings:?}");
        assert!(!rendered.contains("super-secret-proxy-pass"));
        assert!(rendered.contains("<redacted>"));
    }

    #[test]
    fn socks5_connect_uses_domain_atyp_for_hostnames() {
        let req = socks5_connect_request("imap.gmail.com", 993).unwrap();
        assert_eq!(&req[..4], &[0x05, 0x01, 0x00, 0x03]);
        assert_eq!(req[4] as usize, "imap.gmail.com".len());
        assert_eq!(&req[5..5 + 14], b"imap.gmail.com");
        assert_eq!(&req[req.len() - 2..], &993u16.to_be_bytes());
    }

    #[test]
    fn http_connect_request_includes_basic_auth_and_rejects_crlf() {
        let raw = http_connect_request("imap.gmail.com", 993, Some(("u", "p"))).unwrap();
        let text = String::from_utf8(raw).unwrap();
        assert!(text.starts_with("CONNECT imap.gmail.com:993 HTTP/1.1\r\n"));
        assert!(text.contains("Proxy-Authorization: Basic dTpw\r\n"));
        assert!(http_connect_request("imap.gmail.com\r\nEvil: 1", 993, None).is_err());
    }

    #[test]
    fn parses_http_connect_status_codes() {
        assert_eq!(
            parse_http_connect_status(b"HTTP/1.1 200 Connection Established\r\n\r\n").unwrap(),
            200
        );
        assert_eq!(
            parse_http_connect_status(b"HTTP/1.0 407 Proxy Authentication Required\r\n\r\n")
                .unwrap(),
            407
        );
    }
}
