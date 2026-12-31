# Apple 灵动岛与菜单栏实时收发状态适配方案（#8）

## 1. 隐私默认红线

- 所有锁屏、灵动岛、菜单栏实时状态**仅展示任务状态与数量**（如 `正在发送…`、`已发送`、`正在收信…`、`收到 3 封新邮件`、`发送结果未确认`）。
- 默认**绝不暴露**发件人、收件人、邮箱地址、邮件主题或正文片段。
- 用户可在「设置 → 通用 → 菜单栏 / 灵动岛实时收发状态」随时关闭。

## 2. 跨平台分层实现

| 平台与版本 | 当前实现状态 | 承载方式 |
| --- | --- | --- |
| **macOS 26.6 及更早 / Windows / Linux** | **已上线**（`tray.rs::update_live_status` + `cmd::update_live_activity_status`） | 菜单栏图标旁简洁状态文案（macOS `tray.set_title`）、顶部只读状态菜单项与 Tooltip；空闲时自动清空保持清爽。不依赖旁边有 iPhone。 |
| **全平台应用内兜底** | **已上线**（`app://live-activity` 事件 + 状态提示） | 当系统关闭实时活动或权限不可用时，应用内仍以真实收发状态驱动，不把后台暂停误报为已完成。 |
| **iPhone（iOS 16.1+ ActivityKit / WidgetKit）** | 协议与数据结构就绪，需 Xcode Widget Extension 目标 | 使用下方 `SmailActivityAttributes` 在灵动岛提供紧凑（图标+进度/数量）与展开（状态+快速回跳）视图；无灵动岛机型自动降级锁屏实时活动。 |
| **macOS 27.3+ 原生 Live Activities** | 协议就绪，需 macOS 27.3 SDK 构建 | 由桌面端直接通过 ActivityKit 创建实时活动，支持灵动岛的 Mac 在顶部展示，其余机型由系统托管在菜单栏；同时存在 iPhone 镜像时以统一 `activityId` 去重，避免重复提示。 |

## 3. Swift `ActivityAttributes` 共享契约（iOS / macOS 27.3+）

```swift
import ActivityKit
import Foundation

public struct SmailActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        /// "sending" | "sent" | "send_uncertain" | "send_failed" | "syncing" | "synced"
        public var phase: String
        /// 仅当存在可靠传输进度时提供 0..100，否则为 nil
        public var progressPercent: Int?
        /// 汇总新邮件数量（仅收信完成态使用）
        public var newMailCount: Int?
        /// 隐私安全的简短中文/本地化文案（绝不含主题、地址与正文）
        public var label: String
    }

    /// 跨端去重标识（例如 "send-<entryId>" 或 "manual-sync"）
    public var activityId: String
}
```

## 4. 防抖与防闪烁规则

- **短耗时操作不闪烁**：发送或手动收信在 350ms 内完成时跳过“进行中”阶段，直接展示简短结果并在 3 秒后自动收起恢复「就绪」。
- **后台静默轮询不打扰**：无新邮件时保持安静；有新邮件沿用系统通知，不与实时活动叠加重复气泡。
- **失败与结果未确认严格区分**：点击异常状态直接定位到对应草稿或邮件，绝不自动重发。
