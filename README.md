# Smail

**多端、多账号、隐私优先的本地邮箱客户端。** 核心全部以 Rust 实现，界面基于 Tauri 2 + React 19，数据与全文索引默认仅保存在本机。

> 版本：`v0.4.3+` · 维护者：xyyi0719 · 📖 **[中文使用手册（快速开始与各邮箱授权码教程）](https://xyyi0719.github.io/smail/)**（源文件：[docs/guide/index.html](docs/guide/index.html)）

---

## 界面预览

![邮件列表与正文](docs/screenshots/01-mailbox.png)

![深色模式](docs/screenshots/04-dark.png)

![写信面板](docs/screenshots/02-compose.png)

---

## 核心功能

- **多邮箱接入与后台同步**：内置 **163、126、QQ、沃邮箱、Gmail（应用专用密码）** 预设，并支持通用 IMAP/SMTP 手动配置；基于 `Scheduler` + IDLE + 崩溃对账实现后台同步，支持桌面托盘、开机自启与新邮件通知。
- **高效阅读与列表交互**：无顶栏三栏 / 两栏自由切换、虚拟列表滚动、全局本地 FTS5 全文搜索、打开邮件 1 秒自动标已读、勾选框多选与批量操作、右键上下文菜单、快捷键操作（`j`/`k`/`c`/`e`/`u`/`s`/`?`）。
- **跨文件夹星标与自定义文件夹排序**：默认按「收件箱 → 星标邮件 → 草稿箱 → 已删除 → 订阅邮件 → 其他 N 个文件夹」排列，支持跨全部文件夹聚合查看星标邮件及指针拖拽自定义排序。
- **安全 HTML 渲染与附件**：后端手写白名单 HTML 消毒器，自动拦截脚本、事件处理器与 1×1 追踪像素，默认拦截远程图片并支持按需放行，安全内联 `<style>` 与表格样式；附件前置到正文上方，流式下载且字节不经 IPC。
- **发信与 DKIM**：支持富文本写信、草稿自动保存、附件校验、发送结果不确定时的安全重发/撤回，以及可选 DKIM 签名（私钥仅存系统钥匙串）。
- **网络代理与品牌头像**：内置 **SOCKS5 / HTTP / HTTPS** 代理与按邮箱类型分流（如仅 Gmail 走代理）；可选按发件域名本地缓存品牌 Logo（14 天有效，失败自动回退首字母）。
- **端到端加密云端备份**：通过坚果云等 WebDAV 同步账户配置与授权码（Argon2id + ChaCha20-Poly1305 本地加密），支持已登录后一键免密「上传现有设置」。

---

## 平台支持现状

| 平台 | 打包格式 | 钥匙串 | 当前状态 |
|---|---|---|---|
| **Linux** | `.deb` / `.AppImage` | Secret Service（D-Bus） | ✅ 已实机验证（收发、托盘、代理、坚果云、Emoji） |
| **Windows** | `.msi` / `.exe`（NSIS） | Windows 凭据管理器 | ✅ CI 构建与真机收发已验证 |
| **Android** | `.apk`（arm64 / universal） | Android Keystore | 🟡 已可编译出包，真机运行时与通知持续验证中 |
| **macOS / iOS** | `.dmg` / `.ipa` | Keychain（待接入） | ⬜ 待接入 Keychain 与 Apple 签名工作流 |

---

## 架构与技术栈

```
┌────────────────────────────────────────────────────────────┐
│  React 19 + TypeScript + 原生 CSS          仅渲染与交互    │
└─────────────────────────▲──────────────────────────────────┘
                          │ Tauri Command / Event
┌─────────────────────────┴──────────────────────────────────┐
│  apps/shell/src-tauri   托盘 / 通知 / 钥匙串 / 代理 / 头像 │
├────────────────────────────────────────────────────────────┤
│  crates/                全部核心逻辑在 Rust 侧             │
│  smail-core     领域模型、HTML 消毒、代理配置              │
│  smail-store    SQLite (sqlx, WAL) + FTS5 全文索引         │
│  smail-sync     同步引擎、调度器、IDLE 与崩溃对账          │
│  smail-message  MIME 解析与构建                            │
│  smail-protocol-imap / -smtp   IMAP / 自研 SMTP 协议层     │
│  smail-crypto / smail-vault    E2EE 加密封装与 WebDAV 同步 │
│  smail-dkim     DKIM 签名（ring）                          │
│  smail-api / smail-testkit / smail-diagnostics             │
└────────────────────────────────────────────────────────────┘
```

- **外壳与前端**：Tauri 2.12 · React 19 · TypeScript · Vite 8 · 原生 CSS（零 CSS 框架依赖，兼容 Android WebView 83）
- **Rust 后端**：Tokio · `sqlx` 0.9（SQLite WAL + FTS5 trigram）· `async-imap` · 自研 `rustls` SMTP · `ureq` · `argon2` + `chacha20poly1305` · `ring`
- **凭据隔离**：邮箱授权码、DKIM 私钥与 WebDAV 凭据由系统钥匙串托管，绝不写入 SQLite 或 `localStorage`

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

# 构建桌面安装包（Linux .deb / Windows .msi）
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
