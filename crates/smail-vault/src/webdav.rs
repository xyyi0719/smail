//! WebDAV 传输层（坚果云为主）。
//!
//! ## 为什么在 vault crate 里
//!
//! 传输与载荷格式是**成对**的：换成别的服务端（S3、网盘）要换这一段，但加密载荷
//! 不变。放在一起便于替换。本模块**只做 HTTP**，不碰数据库/钥匙串。
//!
//! ## 坚果云的实测约束（2021/2026 官方帮助）
//!
//! * 地址固定 `https://dav.jianguoyun.com/dav/`，**必须 HTTPS**。
//! * 认证用「邮箱 + **应用密码**」（不是登录密码）。应用密码在网页端
//!   「账户信息 → 安全选项 → 第三方应用管理」生成。
//! * 上传大小上限 500 MB（我们的密文远小于此）。
//! * 请求频率：免费 600 次/30 分钟、付费 1500 次/30 分钟。
//!   **手动同步**一次只发 2–3 个请求（PROPFIND + GET/PUT），完全够。
//! * **PUT 到不存在的目录会失败**，要先用 MKCOL 建目录。
//!   坚果云对已存在的 MKCOL 会返回 405，我们要把它当成功。
//!
//! ## 认证方式
//!
//! 用 HTTP Basic（坚果云要求）。**必须在 HTTPS 之上**——本模块拒绝非 `https://`
//! 的地址，避免把应用密码以明文 Basic 头发出去。

use std::time::Duration;

use ureq::Agent;

/// WebDAV 连接参数（手写脱敏 Debug，避免应用密码进入日志）。
#[derive(Clone)]
pub struct WebDavConfig {
    /// 服务端根地址，必须以 `https://` 开头，以 `/` 结尾。
    /// 坚果云是 `https://dav.jianguoyun.com/dav/`。
    pub base_url: String,
    /// 用户名（坚果云是注册邮箱）。
    pub username: String,
    /// **应用密码**（不是登录密码）。
    pub app_password: String,
    /// 远端目录（相对 base_url），如 `smail`。
    pub remote_dir: String,
}

impl std::fmt::Debug for WebDavConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebDavConfig")
            .field("base_url", &self.base_url)
            .field("username", &self.username)
            .field("app_password", &"<redacted>")
            .field("remote_dir", &self.remote_dir)
            .finish()
    }
}

/// 传输层错误。
#[derive(Debug, thiserror::Error)]
pub enum WebDavError {
    /// 配置不合法（如非 HTTPS）。
    #[error("WebDAV 配置错误：{0}")]
    Config(String),
    /// 网络/HTTP 层失败。
    #[error("WebDAV 请求失败：{0}")]
    Transport(String),
    /// 服务端返回了非预期的状态码。
    #[error("WebDAV 服务端返回 {status}：{detail}")]
    Status { status: u16, detail: String },
    /// 认证失败（用户名或应用密码不对）。
    #[error("WebDAV 认证失败：请检查邮箱与应用密码是否正确")]
    Unauthorized,
}

/// 一个 WebDAV 客户端。
///
/// 内部持有 `ureq::Agent`（连接复用）。**同步阻塞**——调用方在 async 上下文里
/// 要用 `tokio::task::spawn_blocking` 包一层。
pub struct WebDavClient {
    config: WebDavConfig,
    agent: Agent,
    /// 规范化后的服务端根地址（已含结尾 `/`）。
    base_url: String,
    /// 拼接好的「远端目录」绝对 URL（已含结尾 `/`）。
    dir_url: String,
}

impl WebDavClient {
    /// 构造客户端并校验配置。
    pub fn new(config: WebDavConfig) -> Result<Self, WebDavError> {
        let base_trimmed = config.base_url.trim();
        if !base_trimmed.starts_with("https://") {
            // 明文 Basic 认证会把应用密码直接暴露在网络上，绝不允许。
            return Err(WebDavError::Config(
                "服务端地址必须以 https:// 开头（坚果云固定是 https://dav.jianguoyun.com/dav/）"
                    .into(),
            ));
        }
        Self::build(config)
    }

    /// 内部构造（单测可借本地 `http://127.0.0.1` 假服务端验证 `MKCOL` / `GET` / `PUT`）。
    fn build(mut config: WebDavConfig) -> Result<Self, WebDavError> {
        config.base_url = config.base_url.trim().to_string();
        config.username = config.username.trim().to_string();
        config.app_password = config.app_password.trim().to_string();
        config.remote_dir = config.remote_dir.trim().to_string();

        let base_url = if config.base_url.ends_with('/') {
            config.base_url.clone()
        } else {
            format!("{}/", config.base_url)
        };
        let dir = config.remote_dir.trim_matches('/');
        if dir.contains('\\')
            || dir
                .split('/')
                .any(|seg| seg == "." || seg == ".." || seg.chars().any(|c| c.is_control()))
        {
            return Err(WebDavError::Config(
                "远端目录包含非法路径段（不允许 . / .. / 反斜杠或控制字符）".into(),
            ));
        }
        let dir_url = if dir.is_empty() {
            base_url.clone()
        } else {
            format!("{base_url}{dir}/")
        };

        // 1. 显式超时：ureq 3 默认没有任何超时，服务端挂起会永久阻塞 spawn_blocking 线程。
        // 2. 必须开启 `allow_non_standard_methods(true)`：ureq 3 默认只允许 RFC 9110
        //    标准方法（GET/POST/PUT 等），会直接拒绝 WebDAV 的 `MKCOL`（报 MethodVersionMismatch），
        //    导致任何非空 `remote_dir` 的上传在发包前就失败。
        // 3. 禁用自动重定向（max_redirects(0)），避免 Basic 认证凭据被重定向到第三方或降级到明文 HTTP。
        let agent: Agent = Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(30)))
            .max_redirects(0)
            .allow_non_standard_methods(true)
            .build()
            .into();

        Ok(Self {
            config,
            agent,
            base_url,
            dir_url,
        })
    }

    /// 某文件的完整 URL。
    pub fn file_url(&self, filename: &str) -> String {
        format!("{}{}", self.dir_url, filename.trim_start_matches('/'))
    }

    fn auth(&self) -> String {
        format!("{}:{}", self.config.username, self.config.app_password)
    }

    /// 确保远端目录存在（支持多级目录，如 `Apps/smail`）。
    ///
    /// **必须用 WebDAV 的 `MKCOL` 方法**——`PUT` 到一个目录 URL 不会建目录
    /// （那只是"上传一个同名文件"，会失败或造出一个文件而非目录）。
    /// 已存在时：标准 WebDAV 返回 `405 Method Not Allowed`，坚果云实测幂等返回 `201`，
    /// 两者都视为成功。
    pub fn ensure_dir(&self) -> Result<(), WebDavError> {
        let trimmed = self.config.remote_dir.trim_matches('/');
        if trimmed.is_empty() {
            return Ok(());
        }
        let mut current = self.base_url.clone();
        for segment in trimmed.split('/').filter(|s| !s.is_empty()) {
            current.push_str(segment);
            current.push('/');
            let request = ureq::http::Request::builder()
                .method(ureq::http::Method::from_bytes(b"MKCOL").expect("MKCOL 是合法方法名"))
                .uri(&current)
                .header("Authorization", self.basic_header())
                .body(())
                .map_err(|e| WebDavError::Config(format!("构造 MKCOL 请求失败：{e}")))?;
            match self.agent.run(request) {
                Ok(_) => {}
                Err(ureq::Error::StatusCode(405)) => {} // 目录已存在
                Err(ureq::Error::StatusCode(401)) => return Err(WebDavError::Unauthorized),
                Err(ureq::Error::StatusCode(code)) => {
                    return Err(WebDavError::Status {
                        status: code,
                        detail: format!("建目录 {current}"),
                    });
                }
                Err(e) => return Err(WebDavError::Transport(e.to_string())),
            }
        }
        Ok(())
    }

    fn basic_header(&self) -> String {
        // ureq 3 支持 `Authorization: Basic base64(user:pass)`，但为免引入 base64
        // 依赖，这里手写一个最小的 base64 编码（标准字母表）。
        format!("Basic {}", base64(&self.auth()))
    }

    /// 下载文件。文件或远端目录尚不存在时返回 `Ok(None)`。
    pub fn get(&self, filename: &str) -> Result<Option<Vec<u8>>, WebDavError> {
        let url = self.file_url(filename);
        let resp = self
            .agent
            .get(&url)
            .header("Authorization", &self.basic_header())
            .call();
        match resp {
            Ok(mut r) => {
                let bytes = r
                    .body_mut()
                    .read_to_vec()
                    .map_err(|e| WebDavError::Transport(e.to_string()))?;
                Ok(Some(bytes))
            }
            // 404：目录存在但文件不存在；
            // 409：坚果云在父目录（如 `smail/`）尚未创建时返回 `409 Conflict (AncestorsNotFound)`。
            Err(ureq::Error::StatusCode(404 | 409)) => Ok(None),
            Err(ureq::Error::StatusCode(401)) => Err(WebDavError::Unauthorized),
            Err(ureq::Error::StatusCode(code)) => Err(WebDavError::Status {
                status: code,
                detail: format!("下载 {url}"),
            }),
            Err(e) => Err(WebDavError::Transport(e.to_string())),
        }
    }

    /// 上传（覆盖）文件。返回写入的字节数。
    pub fn put(&self, filename: &str, body: &[u8]) -> Result<usize, WebDavError> {
        let url = self.file_url(filename);
        let resp = self
            .agent
            .put(&url)
            .header("Authorization", &self.basic_header())
            .header("Content-Type", "application/octet-stream")
            .send(body);
        match resp {
            Ok(_) => Ok(body.len()),
            Err(ureq::Error::StatusCode(401)) => Err(WebDavError::Unauthorized),
            Err(ureq::Error::StatusCode(code)) => Err(WebDavError::Status {
                status: code,
                detail: format!("上传 {url}"),
            }),
            Err(e) => Err(WebDavError::Transport(e.to_string())),
        }
    }
}

/// 最小 base64 编码（标准字母表，带 `=` 填充）。
///
/// 只为拼 HTTP Basic 头，不引入额外依赖。
fn base64(input: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(ALPHABET[((n >> 18) & 0x3F) as usize] as char);
        out.push(ALPHABET[((n >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[((n >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[(n & 0x3F) as usize] as char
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
    fn base64_matches_known_vectors() {
        // RFC 4648 的标准测试向量。
        assert_eq!(base64(""), "");
        assert_eq!(base64("f"), "Zg==");
        assert_eq!(base64("fo"), "Zm8=");
        assert_eq!(base64("foo"), "Zm9v");
        assert_eq!(base64("foob"), "Zm9vYg==");
        assert_eq!(base64("fooba"), "Zm9vYmE=");
        assert_eq!(base64("foobar"), "Zm9vYmFy");
        // Basic 认证会用到的形态。
        assert_eq!(base64("user@x.com:pass"), "dXNlckB4LmNvbTpwYXNz");
    }

    #[test]
    fn rejects_plaintext_http() {
        let cfg = WebDavConfig {
            base_url: "http://dav.jianguoyun.com/dav/".into(),
            username: "u".into(),
            app_password: "p".into(),
            remote_dir: "smail".into(),
        };
        assert!(matches!(
            WebDavClient::new(cfg),
            Err(WebDavError::Config(_))
        ));
    }

    #[test]
    fn builds_urls_with_trailing_slash() {
        let cfg = WebDavConfig {
            base_url: "https://dav.jianguoyun.com/dav".into(), // 故意不带结尾斜杠
            username: "u".into(),
            app_password: "p".into(),
            remote_dir: "/smail/".into(),
        };
        let c = WebDavClient::new(cfg).unwrap();
        assert_eq!(
            c.file_url("vault.bin"),
            "https://dav.jianguoyun.com/dav/smail/vault.bin"
        );
    }

    type RecordedRequest = (String, String, Vec<u8>);

    /// 极简本地 HTTP 假服务端：逐条吃请求行 + 请求头 + 请求体，按顺序回预设响应。
    fn spawn_mock_server(
        responses: Vec<(&'static str, &'static [u8])>,
    ) -> (String, std::thread::JoinHandle<Vec<RecordedRequest>>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let mut recorded = Vec::new();
            for (status, resp_body) in responses {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end = loop {
                    let n = stream.read(&mut tmp).expect("read");
                    assert!(n > 0, "unexpected EOF before headers");
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                let content_len: usize = head
                    .lines()
                    .find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") {
                            v.trim().parse().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + content_len {
                    let n = stream.read(&mut tmp).expect("read body");
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let req_line = head.lines().next().unwrap_or("").to_string();
                let body = buf[header_end..header_end + content_len].to_vec();
                recorded.push((req_line, head, body));

                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                stream.write_all(reply.as_bytes()).unwrap();
                stream.write_all(resp_body).unwrap();
            }
            recorded
        });
        (format!("http://{addr}/dav/"), handle)
    }

    #[test]
    fn ensure_dir_sends_mkcol_and_handles_nested_and_405() {
        let (base_url, server) =
            spawn_mock_server(vec![("405 Method Not Allowed", b""), ("201 Created", b"")]);
        let client = WebDavClient::build(WebDavConfig {
            base_url,
            username: " user@x.com ".into(),
            app_password: " pass\n".into(),
            remote_dir: "/Apps/smail/".into(),
        })
        .unwrap();

        client.ensure_dir().expect("MKCOL 应放行 405 与 201");

        let reqs = server.join().unwrap();
        assert_eq!(reqs.len(), 2);
        assert!(reqs[0].0.starts_with("MKCOL /dav/Apps/ HTTP/1.1"));
        assert!(reqs[1].0.starts_with("MKCOL /dav/Apps/smail/ HTTP/1.1"));
        // 凭据首尾空白已被裁剪。
        assert!(
            reqs[0]
                .1
                .contains("Authorization: Basic dXNlckB4LmNvbTpwYXNz")
                || reqs[0]
                    .1
                    .contains("authorization: Basic dXNlckB4LmNvbTpwYXNz")
        );
    }

    #[test]
    fn get_treats_404_and_409_as_not_found() {
        let (base_url, server) = spawn_mock_server(vec![
            ("409 Conflict", b"<d:error>AncestorsNotFound</d:error>"),
            ("404 Not Found", b""),
            ("200 OK", b"ciphertext"),
            ("401 Unauthorized", b""),
        ]);
        let client = WebDavClient::build(WebDavConfig {
            base_url,
            username: "u".into(),
            app_password: "p".into(),
            remote_dir: "smail".into(),
        })
        .unwrap();

        assert_eq!(client.get("vault.bin").unwrap(), None);
        assert_eq!(client.get("vault.bin").unwrap(), None);
        assert_eq!(
            client.get("vault.bin").unwrap(),
            Some(b"ciphertext".to_vec())
        );
        assert!(matches!(
            client.get("vault.bin"),
            Err(WebDavError::Unauthorized)
        ));

        let reqs = server.join().unwrap();
        assert_eq!(reqs.len(), 4);
    }

    #[test]
    fn put_uploads_ciphertext_bytes() {
        let (base_url, server) = spawn_mock_server(vec![("201 Created", b"")]);
        let client = WebDavClient::build(WebDavConfig {
            base_url,
            username: "u".into(),
            app_password: "p".into(),
            remote_dir: "smail".into(),
        })
        .unwrap();

        let written = client.put("smail-vault.bin", b"secret-bytes").unwrap();
        assert_eq!(written, 12);

        let reqs = server.join().unwrap();
        assert_eq!(reqs.len(), 1);
        assert!(reqs[0].0.starts_with("PUT /dav/smail/smail-vault.bin "));
        assert_eq!(reqs[0].2, b"secret-bytes");
    }

    /// 实测坚果云真实 WebDAV 链路（`MKCOL` + `PUT` + `GET` + 不存在目录 `409` → `None`）。
    ///
    /// 默认忽略；需要真机回归时传入凭证文件路径（两行：邮箱、应用密码）：
    /// `SMAIL_JIANGUO_CREDS=/path/to/creds.txt cargo test -p smail-vault jianguoyun_live -- --ignored`
    #[test]
    #[ignore = "需要真实坚果云账号与网络，通过 SMAIL_JIANGUO_CREDS 显式触发"]
    fn jianguoyun_live_roundtrip() {
        let path = std::env::var("SMAIL_JIANGUO_CREDS")
            .expect("请设置 SMAIL_JIANGUO_CREDS 指向两行凭证文件");
        let raw = std::fs::read_to_string(&path).expect("读取凭证文件失败");
        let mut lines = raw.lines().map(str::trim).filter(|l| !l.is_empty());
        let username = lines.next().expect("缺少第 1 行：邮箱").to_string();
        let app_password = lines.next().expect("缺少第 2 行：应用密码").to_string();

        // 1. 不存在的目录下载应返回 Ok(None)（坚果云返回 409 AncestorsNotFound）。
        let missing_dir_client = WebDavClient::new(WebDavConfig {
            base_url: "https://dav.jianguoyun.com/dav/".into(),
            username: username.clone(),
            app_password: app_password.clone(),
            remote_dir: "smail-nonexistent-check-0000".into(),
        })
        .unwrap();
        assert_eq!(missing_dir_client.get("smail-vault.bin").unwrap(), None);

        // 2. 正常目录 ensure_dir (MKCOL) + PUT + GET 往返，随后删除临时探针文件。
        let client = WebDavClient::new(WebDavConfig {
            base_url: "https://dav.jianguoyun.com/dav/".into(),
            username,
            app_password,
            remote_dir: "smail".into(),
        })
        .unwrap();
        client.ensure_dir().expect("坚果云 MKCOL 失败");
        let probe_name = "smail-live-probe.bin";
        let payload = b"smail-jianguoyun-live-ok";
        let n = client.put(probe_name, payload).expect("坚果云 PUT 失败");
        assert_eq!(n, payload.len());
        let got = client.get(probe_name).expect("坚果云 GET 失败");
        assert_eq!(got.as_deref(), Some(payload.as_slice()));

        // 清理探针文件，不给用户网盘留垃圾。
        let del_url = client.file_url(probe_name);
        let _ = client
            .agent
            .delete(&del_url)
            .header("Authorization", &client.basic_header())
            .call();
    }
}
