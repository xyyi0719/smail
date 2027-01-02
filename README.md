# Smail

**多端、多账号、隐私优先的本地邮箱客户端。** 核心全部以 Rust 实现，界面基于 Tauri 2 + React 19，数据与全文索引默认仅保存在本机。

> 维护者：xyyi0719 · 📖 **[中文使用手册（快速开始与各邮箱授权码教程）](https://xyyi0719.github.io/smail/)**（源文件：[docs/guide/index.html](docs/guide/index.html)）

---

## 界面预览

### 桌面三栏（浅色 / 液态玻璃）
![桌面三栏主界面](docs/screenshots/01-mailbox.png)

### 深色模式
![深色模式](docs/screenshots/04-dark.png)

### 写信与分组设置
![写信面板](docs/screenshots/02-compose.png)

![设置分组与多账号管理](docs/screenshots/05-settings.png)

### 移动端界面
<p align="center">
  <img src="docs/screenshots/06-mobile.png" alt="移动端收件箱" width="320" />
</p>

---

## 核心功能

- **多邮箱接入与低耗同步**：内置 **163、126、QQ、沃邮箱、Gmail（应用专用密码）** 预设与智能服务商匹配，支持通用 IMAP/SMTP 手动配置；基于 `Scheduler` + IDLE 会话复用 + 后台省电调度 + 崩溃对账实现低耗后台同步，支持桌面托盘、开机自启与前后台互斥新邮件提醒。
- **现代交互与视觉体验**：统一 Phosphor 图标体系与原生液态玻璃 / Mica 窗口材质，支持 5 套强调色、简繁英多语言、星标/红旗样式切换、桌面三栏列宽自由拖拽、多账号「所有收件箱」聚合与会话视图、跨邮箱「全部附件」中心、待办事项（支持 `.ics` 导出）与虚拟列表顺滑滚动。
- **安全 HTML 渲染与附件防护**：后端白名单 HTML 消毒器拦截脚本、事件处理器与追踪像素，支持远程图片加载开关与安全内联排版；附件流式下载、字节不经 IPC，自动拦截高危可执行/脚本附件直接运行，支持跨邮箱附件检索与本地 EML / MBOX 归档迁移。
- **发信安全与可撤回缓冲**：支持富文本写信、独立写信/读信窗口（可放回右栏）、草稿自动保存、附件遗漏检测、可取消延迟发送（10 秒 / 2 分钟 / 10 分钟）、发信替身别名与可选 DKIM 签名（私钥仅存系统钥匙串）。
- **端到端加密云端同步**：通过坚果云等 WebDAV 端到端加密同步（Argon2id + ChaCha20-Poly1305），支持按邮箱分组多选上传/拉取，并可独立勾选同步「外观与阅读 / 发信与通用偏好 / 通讯录联系人」（远程图片与通知按设备独立保留）。
- **桌面端本地 MCP 与 AI 助手（双独立总开关）**：支持仅监听 `127.0.0.1` 的本地 MCP 服务（按客户端 Token 与邮箱隔离、防 DNS Rebinding）、只读沙箱下的本机 Agent CLI / 自定义 OpenAI 兼容 API、内置 S Agent 与每日简报；桌面端支持离开自动应用锁（Argon2id 口令 / macOS Touch ID）。
- **网络代理与品牌头像**：内置 **SOCKS5 / HTTP / HTTPS** 代理与按邮箱类型分流；支持离线彩色品牌 Logo 与带 SSRF 防护及 LRU 上限的域名图标缓存。

---

## 平台支持现状

| 平台 | 打包格式 | 钥匙串 | 当前状态 |
|---|---|---|---|
| **Linux** | `.deb` / `.AppImage` | Secret Service（D-Bus） | ✅ 已实机验证（收发、托盘、代理、坚果云、多窗口） |
| **Windows** | `.exe`（中文 NSIS 安装向导） | Windows 凭据管理器 | ✅ CI 构建与真机收发、在线静默更新已验证 |
| **Android** | `.apk`（ARMv8 / ARMv7 / Universal） | Android Keystore | ✅ 已真机实测验证（原生返回栈、沉浸式安全区、精简设置） |
| **macOS / iOS** | `.dmg` / `.ipa` | Keychain / Touch ID | 🟡 已适配 macOS 原生顶栏/钥匙串与 iOS 移动端一致配置，待接入 Apple 签名发布 |

---

## 架构与技术栈

```
┌────────────────────────────────────────────────────────────┐
│  React 19 + TypeScript + 原生 CSS          仅渲染与交互    │
└─────────────────────────▲──────────────────────────────────┘
                          │ Tauri Command / Event
┌─────────────────────────┴──────────────────────────────────┐
│  apps/shell/src-tauri   托盘 / 通知 / 钥匙串 / 代理 / AI   │
├────────────────────────────────────────────────────────────┤
│  crates/                全部核心逻辑在 Rust 侧             │
│  smail-core     领域模型、HTML 消毒、代理配置              │
│  smail-store    SQLite (sqlx, WAL) + FTS5 全文索引         │
│  smail-sync     同步引擎、IDLE 复用、后台省电与崩溃对账    │
│  smail-message  MIME 解析与构建                            │
│  smail-protocol-imap / -smtp   IMAP / 自研 SMTP 协议层     │
│  smail-crypto / smail-vault    E2EE 加密封装与 WebDAV 同步 │
│  smail-dkim     DKIM 签名（ring）                          │
│  smail-api / smail-testkit / smail-diagnostics             │
└────────────────────────────────────────────────────────────┘
```

- **外壳与前端**：Tauri 2 · React 19 · TypeScript · Vite 8 · 原生 CSS（零运行时 CSS 框架依赖，兼容 Android WebView 83）
- **Rust 后端**：Tokio · `sqlx` 0.9（SQLite WAL + FTS5 trigram）· `async-imap` · 自研 `rustls` SMTP · `ureq` · `argon2` + `chacha20poly1305` · `ring`
- **凭据隔离**：邮箱授权码、DKIM 私钥、AI API Key 与 WebDAV 凭据由系统钥匙串托管，绝不写入 SQLite 或 `localStorage`

---

## 快速开始

### 环境要求

- **Rust** ≥ 1.94（`rustup update stable`）
- **Node.js** ≥ 20
- 桌面端依赖见 [Tauri 2 前置依赖](https://v2.tauri.app/start/prerequisites/)；编译 Android 需额外准备 Android SDK / NDK 与 JDK 17

### 常用命令

```bash
# 安装前端依赖
npm install --prefix apps/shell

# 启动桌面开发版
npm run tauri dev --prefix apps/shell

# 构建桌面安装包（Linux .deb / Windows .exe）
cd apps/shell && npx tauri build

# 构建 Android APK
cd apps/shell && npx tauri android init && npx tauri android build --apk

# 本地测试与检查
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd apps/shell && npx tsc --noEmit && npm test -- --run && npm run test:e2e
```

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [docs/PRD.md](docs/PRD.md) | 产品需求基线与功能验收范围 |
| [docs/UI_DESIGN.md](docs/UI_DESIGN.md) | 三栏/两栏与移动端界面设计规范 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 模块职责、线程模型与数据流 |
| [docs/PROTOCOLS.md](docs/PROTOCOLS.md) | 各邮箱服务商 IMAP/SMTP 实测参数 |
| [docs/SECURITY.md](docs/SECURITY.md) | 威胁模型、凭据托管与 HTML 沙箱边界 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 里程碑与演进路线 |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | 开发约定与提交流程 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更日志 |

## 许可

MIT OR Apache-2.0
