//! 通过 SOCKS5 / HTTP / HTTPS CONNECT 代理建立到目标邮件服务器的流隧道。
//!
//! 帧编码与状态码解析集中在 `smail_core::proxy`，本模块负责异步 Socket 读写、
//! HTTPS 代理外层 TLS 握手与超时控制。

use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use rustls::pki_types::ServerName;
use smail_core::proxy::{
    ProxyEndpoint, ProxyScheme, http_connect_request, parse_http_connect_status,
    socks5_connect_request, socks5_greeting, socks5_reply_error, socks5_userpass_auth,
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;

use crate::connection::{TlsTrust, build_tls_connector};

const MAX_HTTP_HEADER_BYTES: usize = 8192;

/// 下层传输流：直连 / SOCKS5 / HTTP 代理为明文 TCP，HTTPS 代理为外层 TLS 流。
///
/// 上层 IMAP 协议仍在此流之上与目标邮件服务器完成端到端 TLS 握手。
#[derive(Debug)]
pub enum ProxyStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for ProxyStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Plain(stream) => Pin::new(stream).poll_read(cx, buf),
            ProxyStream::Tls(stream) => Pin::new(stream.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for ProxyStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            ProxyStream::Plain(stream) => Pin::new(stream).poll_write(cx, buf),
            ProxyStream::Tls(stream) => Pin::new(stream.as_mut()).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Plain(stream) => Pin::new(stream).poll_flush(cx),
            ProxyStream::Tls(stream) => Pin::new(stream.as_mut()).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Plain(stream) => Pin::new(stream).poll_shutdown(cx),
            ProxyStream::Tls(stream) => Pin::new(stream.as_mut()).poll_shutdown(cx),
        }
    }
}

/// 通过指定代理建立到 `target_host:target_port` 的隧道（使用系统根校验 HTTPS 代理证书）。
pub async fn connect_via_proxy(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    timeout: Duration,
) -> Result<ProxyStream, String> {
    connect_via_proxy_with_trust(
        proxy,
        target_host,
        target_port,
        timeout,
        &TlsTrust::SystemRoots,
    )
    .await
}

/// 通过指定代理建立到 `target_host:target_port` 的隧道，并按给定信任根校验 HTTPS 代理证书。
pub async fn connect_via_proxy_with_trust(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    timeout: Duration,
    trust: &TlsTrust,
) -> Result<ProxyStream, String> {
    proxy.validate()?;
    tokio::time::timeout(
        timeout,
        connect_via_proxy_inner(proxy, target_host, target_port, trust),
    )
    .await
    .map_err(|_| {
        format!(
            "经代理 {}:{} 连接 {}:{} 超时",
            proxy.host, proxy.port, target_host, target_port
        )
    })?
}

async fn connect_via_proxy_inner(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    trust: &TlsTrust,
) -> Result<ProxyStream, String> {
    let mut stream = TcpStream::connect((proxy.host.as_str(), proxy.port))
        .await
        .map_err(|e| format!("连接代理服务器 {}:{} 失败：{e}", proxy.host, proxy.port))?;
    let _ = stream.set_nodelay(true);

    match proxy.scheme {
        ProxyScheme::Socks5 => {
            handshake_socks5(&mut stream, proxy, target_host, target_port).await?;
            Ok(ProxyStream::Plain(stream))
        }
        ProxyScheme::Http => {
            handshake_http_connect(&mut stream, proxy, target_host, target_port).await?;
            Ok(ProxyStream::Plain(stream))
        }
        ProxyScheme::Https => {
            let connector: TlsConnector = build_tls_connector(trust)
                .map_err(|e| format!("初始化 HTTPS 代理 TLS 失败：{e}"))?;
            let server_name = ServerName::try_from(proxy.host.clone())
                .map_err(|e| format!("HTTPS 代理主机名不合法：{e}"))?;
            let mut tls = connector
                .connect(server_name, stream)
                .await
                .map_err(|e| format!("HTTPS 代理 TLS 握手失败：{e}"))?;
            handshake_http_connect(&mut tls, proxy, target_host, target_port).await?;
            Ok(ProxyStream::Tls(Box::new(tls)))
        }
    }
}

async fn handshake_socks5(
    stream: &mut TcpStream,
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
) -> Result<(), String> {
    let creds = proxy.credentials();
    let greeting = socks5_greeting(creds.is_some());
    stream
        .write_all(&greeting)
        .await
        .map_err(|e| format!("发送 SOCKS5 握手失败：{e}"))?;

    let mut chosen = [0u8; 2];
    stream
        .read_exact(&mut chosen)
        .await
        .map_err(|e| format!("读取 SOCKS5 握手响应失败：{e}"))?;
    if chosen[0] != 0x05 {
        return Err(format!("代理服务器不是 SOCKS5 协议（版本 {}）", chosen[0]));
    }

    match chosen[1] {
        0x00 => {}
        0x02 => {
            let (user, pass) =
                creds.ok_or_else(|| "SOCKS5 代理要求用户名与密码认证".to_string())?;
            let frame = socks5_userpass_auth(user, pass)?;
            stream
                .write_all(&frame)
                .await
                .map_err(|e| format!("发送 SOCKS5 认证失败：{e}"))?;
            let mut auth_resp = [0u8; 2];
            stream
                .read_exact(&mut auth_resp)
                .await
                .map_err(|e| format!("读取 SOCKS5 认证结果失败：{e}"))?;
            if auth_resp[1] != 0x00 {
                return Err("SOCKS5 代理认证失败：请检查用户名与密码".into());
            }
        }
        0xFF => return Err("SOCKS5 代理拒绝认证方式（可能需要填写用户名和密码）".into()),
        other => return Err(format!("SOCKS5 代理返回不支持的认证方式：{other}")),
    }

    let req = socks5_connect_request(target_host, target_port)?;
    stream
        .write_all(&req)
        .await
        .map_err(|e| format!("发送 SOCKS5 CONNECT 请求失败：{e}"))?;

    let mut reply_head = [0u8; 4];
    stream
        .read_exact(&mut reply_head)
        .await
        .map_err(|e| format!("读取 SOCKS5 CONNECT 响应失败：{e}"))?;
    if reply_head[0] != 0x05 {
        return Err(format!("SOCKS5 响应版本异常（{}）", reply_head[0]));
    }
    if reply_head[1] != 0x00 {
        return Err(format!(
            "{}（错误码 0x{:02x}）",
            socks5_reply_error(reply_head[1]),
            reply_head[1]
        ));
    }

    // 精确读完 BND.ADDR + BND.PORT，绝不吞掉后续 TLS 握手字节。
    match reply_head[3] {
        0x01 => {
            let mut rest = [0u8; 6];
            stream
                .read_exact(&mut rest)
                .await
                .map_err(|e| format!("读取 SOCKS5 绑定地址失败：{e}"))?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            stream
                .read_exact(&mut len)
                .await
                .map_err(|e| format!("读取 SOCKS5 绑定域名长度失败：{e}"))?;
            let mut rest = vec![0u8; len[0] as usize + 2];
            stream
                .read_exact(&mut rest)
                .await
                .map_err(|e| format!("读取 SOCKS5 绑定域名失败：{e}"))?;
        }
        0x04 => {
            let mut rest = [0u8; 18];
            stream
                .read_exact(&mut rest)
                .await
                .map_err(|e| format!("读取 SOCKS5 IPv6 绑定地址失败：{e}"))?;
        }
        atyp => return Err(format!("SOCKS5 代理返回未知地址类型：{atyp}")),
    }

    Ok(())
}

async fn handshake_http_connect<S>(
    stream: &mut S,
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
) -> Result<(), String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let req = http_connect_request(target_host, target_port, proxy.credentials())?;
    stream
        .write_all(&req)
        .await
        .map_err(|e| format!("发送 HTTP CONNECT 请求失败：{e}"))?;
    stream
        .flush()
        .await
        .map_err(|e| format!("刷新 HTTP CONNECT 请求失败：{e}"))?;

    // 逐字节读到 `\r\n\r\n` 为止，避免预读吃掉后续 TLS 握手数据。
    let mut header = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        if header.len() >= MAX_HTTP_HEADER_BYTES {
            return Err("HTTP 代理响应头过长".into());
        }
        stream
            .read_exact(&mut byte)
            .await
            .map_err(|e| format!("读取 HTTP 代理响应失败：{e}"))?;
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            break;
        }
    }

    let status = parse_http_connect_status(&header)?;
    match status {
        200..=299 => Ok(()),
        407 => Err("HTTP 代理认证失败（407）：请检查代理用户名与密码".into()),
        code => Err(format!("HTTP 代理拒绝建立隧道（状态码 {code}）")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn socks5_tunnel_with_auth_passes_payload_cleanly() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 4];
            sock.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [0x05, 0x02, 0x00, 0x02]);
            sock.write_all(&[0x05, 0x02]).await.unwrap();

            let mut auth_head = [0u8; 2];
            sock.read_exact(&mut auth_head).await.unwrap();
            assert_eq!(auth_head[0], 0x01);
            let mut user = vec![0u8; auth_head[1] as usize];
            sock.read_exact(&mut user).await.unwrap();
            let mut plen = [0u8; 1];
            sock.read_exact(&mut plen).await.unwrap();
            let mut pass = vec![0u8; plen[0] as usize];
            sock.read_exact(&mut pass).await.unwrap();
            assert_eq!(user, b"alice");
            assert_eq!(pass, b"secret");
            sock.write_all(&[0x01, 0x00]).await.unwrap();

            let mut req_head = [0u8; 5];
            sock.read_exact(&mut req_head).await.unwrap();
            assert_eq!(&req_head[..4], &[0x05, 0x01, 0x00, 0x03]);
            let mut domain = vec![0u8; req_head[4] as usize];
            sock.read_exact(&mut domain).await.unwrap();
            let mut port = [0u8; 2];
            sock.read_exact(&mut port).await.unwrap();
            assert_eq!(domain, b"imap.gmail.com");
            assert_eq!(u16::from_be_bytes(port), 993);

            // 回复成功并立刻发送上游首包，验证握手不会吞掉后续字节。
            sock.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x03, 0xe1])
                .await
                .unwrap();
            sock.write_all(b"UPSTREAM-OK").await.unwrap();
        });

        let endpoint = ProxyEndpoint {
            scheme: ProxyScheme::Socks5,
            host: "127.0.0.1".into(),
            port: addr.port(),
            username: Some("alice".into()),
            password: Some("secret".into()),
        };
        let mut tunnel =
            connect_via_proxy(&endpoint, "imap.gmail.com", 993, Duration::from_secs(5))
                .await
                .unwrap();
        let mut payload = [0u8; 11];
        tunnel.read_exact(&mut payload).await.unwrap();
        assert_eq!(&payload, b"UPSTREAM-OK");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn http_connect_tunnel_preserves_upstream_bytes_and_reports_407() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. 成功隧道
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req = Vec::new();
            let mut b = [0u8; 1];
            while !req.ends_with(b"\r\n\r\n") {
                sock.read_exact(&mut b).await.unwrap();
                req.push(b[0]);
            }
            let text = String::from_utf8(req).unwrap();
            assert!(text.starts_with("CONNECT smtp.gmail.com:465 HTTP/1.1\r\n"));
            assert!(text.contains("Proxy-Authorization: Basic "));
            sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\nHELLO")
                .await
                .unwrap();

            // 2. 407 认证失败
            let (mut sock2, _) = listener.accept().await.unwrap();
            let mut req2 = Vec::new();
            while !req2.ends_with(b"\r\n\r\n") {
                sock2.read_exact(&mut b).await.unwrap();
                req2.push(b[0]);
            }
            sock2
                .write_all(b"HTTP/1.1 407 Proxy Auth Required\r\n\r\n")
                .await
                .unwrap();
        });

        let endpoint = ProxyEndpoint {
            scheme: ProxyScheme::Http,
            host: "127.0.0.1".into(),
            port: addr.port(),
            username: Some("bob".into()),
            password: Some("pw".into()),
        };
        let mut tunnel =
            connect_via_proxy(&endpoint, "smtp.gmail.com", 465, Duration::from_secs(5))
                .await
                .unwrap();
        let mut payload = [0u8; 5];
        tunnel.read_exact(&mut payload).await.unwrap();
        assert_eq!(&payload, b"HELLO");

        let err = connect_via_proxy(&endpoint, "smtp.gmail.com", 465, Duration::from_secs(5))
            .await
            .unwrap_err();
        assert!(err.contains("407"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn https_connect_tunnel_verifies_tls_and_forwards_bytes() {
        let cert = smail_testkit::ServerCertificate::self_signed("localhost").unwrap();
        let trust = TlsTrust::Roots(cert.root_store());
        let server_cfg = std::sync::Arc::new(
            rustls::ServerConfig::builder()
                .with_no_client_auth()
                .with_single_cert(cert.chain, cert.private_key)
                .unwrap(),
        );
        let acceptor = tokio_rustls::TlsAcceptor::from(server_cfg);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut tls = acceptor.accept(tcp).await.unwrap();
            let mut req = Vec::new();
            let mut b = [0u8; 1];
            while !req.ends_with(b"\r\n\r\n") {
                tls.read_exact(&mut b).await.unwrap();
                req.push(b[0]);
            }
            let text = String::from_utf8(req).unwrap();
            assert!(text.starts_with("CONNECT imap.gmail.com:993 HTTP/1.1\r\n"));
            assert!(text.contains("Proxy-Authorization: Basic "));
            tls.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\nTLS-TUNNEL-OK")
                .await
                .unwrap();
            tls.flush().await.unwrap();
        });

        let endpoint = ProxyEndpoint {
            scheme: ProxyScheme::Https,
            host: "localhost".into(),
            port: addr.port(),
            username: Some("smail".into()),
            password: Some("pw123".into()),
        };
        let mut tunnel = connect_via_proxy_with_trust(
            &endpoint,
            "imap.gmail.com",
            993,
            Duration::from_secs(5),
            &trust,
        )
        .await
        .unwrap();
        assert!(matches!(tunnel, ProxyStream::Tls(_)));
        let mut payload = [0u8; 13];
        tunnel.read_exact(&mut payload).await.unwrap();
        assert_eq!(&payload, b"TLS-TUNNEL-OK");
        server.await.unwrap();
    }
}
