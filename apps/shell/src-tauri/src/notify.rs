//! 新邮件通知（P5-L 的 D-Bus 通知）。
//!
//! ## 策略：什么时候该弹通知
//!
//! 这几条是**产品取舍**，不是实现细节，所以写在这里：
//!
//! 1. **只通知 `INBOX`。** 别的文件夹有新信（已发送的自副本、归档、垃圾箱里
//!    新来的垃圾邮件）都不该打断用户。判据是 `FolderSyncReport.remote_name`
//!    与 `INBOX` 比较——IMAP 规定收件箱的名字就是 `INBOX`（大小写不敏感），
//!    而且它**不做** modified UTF-7 编码（RFC 3501 §5.1.3 明确排除了它），
//!    所以这里可以直接按名字比，不需要走 `utf7::decode`。
//! 2. **应用在前台时不通知。** 用户就盯着界面，再弹一个系统通知是噪音；
//!    而且前台时列表本来就在刷新，他会直接看到。判据是主窗口是否
//!    `is_focused()`——注意不是 `is_visible()`：窗口被托盘藏起来时
//!    `visible == false`，那正是**需要**通知的时候。
//! 3. **首次同步不通知。** 第一次接一个邮箱时本地会一口气拉几百上千封，
//!    那不是「新邮件」，那是历史。`FolderSyncReport.first_sync` 正是这个信号；
//!    epoch 切换（`epoch_changed`）同理——服务器重建了文件夹，全量重拉，
//!    一封都不是新的。
//! 4. **聚合显示。** 一轮同步来了 50 封，弹 50 个通知等于骚扰。只弹一条，
//!    标题写清账号与封数；超过 3 封时正文改成「还有 N 封」。
//!    **不逐封弹**是这一条的全部意义。
//!
//!    正文里**没有**发件人与主题：`FolderSyncReport` 里只有计数，要拿发件人
//!    与主题得多查一次库。这点信息对一条通知不值一次额外的数据库往返，
//!    而且查库会让「同步结果」和「通知内容」之间多一个可能不一致的时刻。
//!    （这一段的**上一版写着「正文取最新那封的发件人与主题」——那是没实现的
//!    描述，已按实际改掉。）
//!
//! ## 未做：点击通知
//!
//! 现在**没有**处理通知的点击：`notify_new_mail` 只做「申请权限 + show」，
//! 点通知大概率没有任何反应。要做到「点一下聚焦主窗口」甚至「跳到那一封」，
//! 需要插件的点击回调 + 前端配合（切换账户 → 文件夹 → 选中邮件），
//! 是一条独立的交互链路，**本轮没有实现**。
//! （上一版这里写着「先保证用户点一下至少能回到应用」——同样是没有实现
//! 的承诺，已删掉。）
//!
//! ## 为什么不做「去重」
//!
//! 同一封信在相邻两轮同步里不会被算成两次新邮件：`added` 来自
//! `UidDiff`，本地已经有了就不会再算。所以这里不需要额外的去重状态——
//! 加一份「已经通知过哪些 UID」的表，反而要处理清理、epoch 失效、
//! 崩溃恢复，代价远大于收益。
//!
//! ## 失败怎么办
//!
//! **只记日志，不影响同步。** 通知是锦上添花：没有通知守护进程的机器
//! （无头 CI、没装通知服务的桌面）本来就发不出来，那不该让一轮同步失败。

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_notification::{NotificationExt, PermissionState};

/// 统一的新邮件到达事件名。
pub const NEW_MAIL_EVENT: &str = "sync://new-mail";

/// 新邮件同步触发来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NewMailSource {
    /// 后台自动轮询 / IDLE 推送触发。
    Poll,
    /// 用户主动手动刷新触发。
    Manual,
}

/// 派发给前端的结构化新邮件到达事件。
///
/// 只携带计数与前后台分流结果，绝不包含发件人、主题或正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMailEvent {
    pub account_id: String,
    pub email: String,
    pub added: usize,
    pub source: NewMailSource,
    pub focused: bool,
    pub system_notified: bool,
}

/// 一次新邮件提醒的分流决策（纯数据，便于单测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMailPlan {
    pub added: usize,
    pub focused: bool,
    pub send_system_notice: bool,
    pub notice: NewMailNotice,
}

/// 测试系统通知横幅的执行结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestNotificationResult {
    pub permission: String,
    pub sent: bool,
    pub message: String,
}

/// 收件箱的线路名（IMAP 规定它就是 `INBOX`，且**不做** modified UTF-7 编码）。
const INBOX: &str = "INBOX";

/// 正文里最多列几封的明细。超过就改成「还有 N 封」。
const MAX_LISTED: usize = 3;

/// 一条待发的通知。
///
/// 抽成纯数据是为了**能单测**：真正的 `show()` 要一个图形会话，
/// 而「该不该通知、通知写什么」这些判断才是容易写错、也最该钉住的部分。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMailNotice {
    /// 通知标题。
    pub title: String,
    /// 通知正文。
    pub body: String,
}

/// 一轮同步里 `INBOX` 新增的封数。
///
/// 返回 `None` 表示「这一轮没有值得通知的新邮件」，原因可能是：
/// 不是 INBOX、首次同步、epoch 切换、或者一封都没新增。
pub fn inbox_added(reports: &[smail_sync::pull::FolderSyncReport]) -> Option<usize> {
    let inbox = reports.iter().find(|report| {
        // `INBOX` 与服务器实际返回的线路名可能大小写不同（RFC 3501 §5.1.3：
        // 收件箱名大小写不敏感）。别的文件夹名**是**大小写敏感的，
        // 但这里只关心收件箱，所以只对这一个名字放宽。
        report.remote_name.eq_ignore_ascii_case(INBOX)
    })?;

    // 首次同步 / epoch 切换都是「全量重拉历史」，不是新邮件。
    if inbox.first_sync || inbox.epoch_changed {
        return None;
    }

    (inbox.added > 0).then_some(inbox.added)
}

/// 由同步结果拼一条通知；没有值得通知的东西就返回 `None`。
///
/// `account_address` 是账号的邮箱地址（用来在标题里区分是哪个邮箱）。
pub fn compose_notice(
    account_address: &str,
    reports: &[smail_sync::pull::FolderSyncReport],
) -> Option<NewMailNotice> {
    let added = inbox_added(reports)?;

    // 取最新的那几封：`last_uid` 越大越新，列表里也是按它排的。
    //
    // 这里拿不到主题与发件人（`FolderSyncReport` 只有计数），所以正文只能
    // 用「N 封新邮件」这种说法。**不为了好看去多查一次库**——通知是一条
    // 低价值的旁路，为一句话多打一次数据库往返不划算，而且查库会让
    // 「同步结果」与「通知内容」之间多一个可能不一致的时刻。
    let title = if added == 1 {
        format!("{account_address} 收到 1 封新邮件")
    } else {
        format!("{account_address} 收到 {added} 封新邮件")
    };

    let body = if added > MAX_LISTED {
        format!("还有 {} 封未读", added - MAX_LISTED)
    } else {
        "打开 Smail 查看".to_string()
    };

    Some(NewMailNotice { title, body })
}

/// 主窗口是不是正被用户盯着。
///
/// 判据用 `is_focused()` 而不是 `is_visible()`：窗口被托盘藏起来时
/// `visible == false`，那正是**需要**通知的场景；反过来窗口开着但在后台
/// （`visible == true, focused == false`），用户看不见，也该通知。
///
/// 拿不到窗口时返回 `false`（当作「不在前台」）——宁可多弹一条通知，
/// 也不要因为窗口状态读不出来就让用户彻底收不到提醒。
fn window_is_focused<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .unwrap_or(false)
}

/// 根据同步报告、窗口聚焦状态与触发来源计算前后台分流决策。
///
/// * 仅在 `source == Poll` 且主窗口未聚焦（后台/最小化）时发送系统通知横幅；
/// * 主窗口聚焦时交由前端展示应用内气泡，绝不重复叠弹；
/// * 手动刷新交由前台展示聚合气泡，不弹系统横幅。
pub fn plan_new_mail(
    account_address: &str,
    reports: &[smail_sync::pull::FolderSyncReport],
    focused: bool,
    source: NewMailSource,
) -> Option<NewMailPlan> {
    let added = inbox_added(reports)?;
    let notice = compose_notice(account_address, reports)?;
    let send_system_notice = !focused && matches!(source, NewMailSource::Poll);
    Some(NewMailPlan {
        added,
        focused,
        send_system_notice,
        notice,
    })
}

/// 将插件返回的权限枚举映射到统一字符串。
pub fn permission_state_label(state: PermissionState) -> &'static str {
    match state {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        PermissionState::Prompt | PermissionState::PromptWithRationale => "prompt",
    }
}

/// 查询当前系统通知权限状态（`granted` / `denied` / `prompt` / `unsupported`）。
pub fn query_permission_status<R: Runtime>(app: &AppHandle<R>) -> String {
    match app.notification().permission_state() {
        Ok(state) => permission_state_label(state).to_string(),
        Err(error) => {
            tracing::debug!(%error, "通知：查询权限状态失败");
            "unsupported".to_string()
        }
    }
}

/// 主动向系统申请通知权限（已授权时直接返回 `granted`，不重复弹窗）。
pub fn request_permission_status<R: Runtime>(app: &AppHandle<R>) -> String {
    let current = match app.notification().permission_state() {
        Ok(state) => state,
        Err(error) => {
            tracing::debug!(%error, "通知：申请前查询权限状态失败");
            return "unsupported".to_string();
        }
    };
    if current == PermissionState::Granted {
        return "granted".to_string();
    }
    match app.notification().request_permission() {
        Ok(next) => permission_state_label(next).to_string(),
        Err(error) => {
            tracing::debug!(%error, "通知：主动申请权限失败");
            permission_state_label(current).to_string()
        }
    }
}

/// 主动申请权限（如尚未授权）并发送一条测试系统通知横幅。
pub fn send_test_notification<R: Runtime>(app: &AppHandle<R>) -> TestNotificationResult {
    let current = match app.notification().permission_state() {
        Ok(state) => state,
        Err(error) => {
            tracing::debug!(%error, "通知：查询权限状态失败");
            return TestNotificationResult {
                permission: "unsupported".to_string(),
                sent: false,
                message: "当前环境不支持系统通知横幅，请使用应用内气泡提醒。".to_string(),
            };
        }
    };

    let effective = if current == PermissionState::Granted {
        current
    } else {
        match app.notification().request_permission() {
            Ok(next) => next,
            Err(error) => {
                tracing::debug!(%error, "通知：申请权限失败");
                return TestNotificationResult {
                    permission: permission_state_label(current).to_string(),
                    sent: false,
                    message: "未能向系统申请通知权限，请前往系统设置手动开启 Smail 通知。"
                        .to_string(),
                };
            }
        }
    };

    let permission = permission_state_label(effective).to_string();
    if effective != PermissionState::Granted {
        return TestNotificationResult {
            permission,
            sent: false,
            message: "系统通知权限尚未开启，请前往系统设置允许 Smail 发送通知。".to_string(),
        };
    }

    match app
        .notification()
        .builder()
        .title("Smail 提醒测试")
        .body("系统通知横幅已正常工作")
        .show()
    {
        Ok(()) => TestNotificationResult {
            permission,
            sent: true,
            message: if cfg!(target_os = "macos") {
                "测试请求已提交给系统通知中心。若未看到横幅，请检查「系统设置 → 通知 → Smail」或专注模式。"
                    .to_string()
            } else {
                "测试系统通知横幅已发送。".to_string()
            },
        },
        Err(error) => {
            tracing::debug!(%error, "通知：测试横幅发送失败");
            TestNotificationResult {
                permission,
                sent: false,
                message: format!("发送测试通知失败：{error}"),
            }
        }
    }
}

/// 一轮同步完成后，按需更新托盘状态、发送系统横幅并向前端派发 `sync://new-mail`。
///
/// 所有通知发送失败都只记日志，绝不影响同步主流程。
pub fn notify_new_mail<R: Runtime>(
    app: &AppHandle<R>,
    account_id: &str,
    account_address: &str,
    reports: &[smail_sync::pull::FolderSyncReport],
    source: NewMailSource,
) -> Option<NewMailEvent> {
    let focused = window_is_focused(app);
    let plan = plan_new_mail(account_address, reports, focused, source)?;

    #[cfg(desktop)]
    crate::tray::flash_new_mail_status(app, plan.added);

    let mut system_notified = false;
    if plan.send_system_notice {
        // 权限：Linux 上通常无需显式申请，Windows/Android 需要。
        match app.notification().request_permission() {
            Ok(PermissionState::Granted) => {
                match app
                    .notification()
                    .builder()
                    .title(&plan.notice.title)
                    .body(&plan.notice.body)
                    .show()
                {
                    Ok(()) => {
                        system_notified = true;
                        tracing::debug!(title = %plan.notice.title, "已弹出新邮件通知");
                    }
                    // 发不出去（没有通知守护进程）是正常情况，降级为 debug。
                    Err(error) => {
                        tracing::debug!(%error, "通知：发送失败（多半是没有通知守护进程）");
                    }
                }
            }
            Ok(state) => {
                tracing::debug!(?state, "通知：系统权限未授权，跳过系统横幅");
            }
            Err(error) => {
                tracing::debug!(%error, "通知：申请权限失败，跳过");
            }
        }
    }

    let event = NewMailEvent {
        account_id: account_id.to_string(),
        email: account_address.to_string(),
        added: plan.added,
        source,
        focused: plan.focused,
        system_notified,
    };
    let _ = app.emit(NEW_MAIL_EVENT, &event);
    Some(event)
}

#[cfg(test)]
mod tests {
    use super::*;
    use smail_sync::pull::FolderSyncReport;

    /// 造一份文件夹报告。
    fn report(remote_name: &str, added: usize) -> FolderSyncReport {
        FolderSyncReport {
            folder_id: format!("f-{remote_name}"),
            remote_name: remote_name.to_string(),
            uidvalidity: 1,
            full_fetch: false,
            epoch_changed: false,
            first_sync: false,
            added,
            removed: 0,
            retained: 0,
            last_uid: Some(100),
        }
    }

    #[test]
    fn only_the_inbox_produces_a_notice() {
        // 别的文件夹有新信（已发送的自副本、归档、垃圾箱里新来的垃圾邮件）
        // 都不该打断用户。
        assert!(compose_notice("a@163.com", &[report("已发送", 5)]).is_none());
        assert!(compose_notice("a@163.com", &[report("Archives", 3)]).is_none());
        assert!(compose_notice("a@163.com", &[report("INBOX", 2)]).is_some());
    }

    #[test]
    fn the_inbox_name_is_case_insensitive() {
        // RFC 3501 §5.1.3：收件箱名大小写不敏感，服务器可能回 `Inbox`。
        assert!(compose_notice("a@163.com", &[report("Inbox", 1)]).is_some());
        assert!(compose_notice("a@163.com", &[report("inbox", 1)]).is_some());
    }

    #[test]
    fn a_first_sync_never_notifies() {
        // 第一次接邮箱会一口气拉几百上千封历史，那不是「新邮件」。
        let mut first = report("INBOX", 500);
        first.first_sync = true;
        assert!(
            compose_notice("a@163.com", &[first]).is_none(),
            "首次同步拉的历史不能当成新邮件弹通知"
        );
    }

    #[test]
    fn an_epoch_change_never_notifies() {
        // 服务器重建了文件夹，全量重拉，一封都不是新的。
        let mut rebuilt = report("INBOX", 300);
        rebuilt.epoch_changed = true;
        assert!(compose_notice("a@163.com", &[rebuilt]).is_none());
    }

    #[test]
    fn no_new_mail_means_no_notice() {
        assert!(compose_notice("a@163.com", &[report("INBOX", 0)]).is_none());
        assert!(compose_notice("a@163.com", &[]).is_none());
    }

    #[test]
    fn the_notice_aggregates_instead_of_listing_every_message() {
        // 一轮来 50 封：只弹**一条**，不能弹 50 条。
        let notice = compose_notice("a@163.com", &[report("INBOX", 50)]).expect("应当通知");
        assert!(
            notice.title.contains("50"),
            "标题要说清封数：{}",
            notice.title
        );
        assert!(notice.title.contains("a@163.com"), "标题要能认出是哪个邮箱");
        assert!(
            notice.body.contains("47"),
            "超过 3 封时正文改成「还有 N 封」：{}",
            notice.body
        );
    }

    #[test]
    fn a_single_message_gets_a_plain_title() {
        let notice = compose_notice("a@163.com", &[report("INBOX", 1)]).expect("应当通知");
        assert!(notice.title.contains('1'));
        assert!(notice.title.contains("a@163.com"));
    }

    #[test]
    fn several_folders_only_count_the_inbox() {
        // 同一轮里别的文件夹也变了，但通知只看 INBOX 的封数。
        let reports = [report("已发送", 9), report("INBOX", 2), report("Trash", 4)];
        assert_eq!(inbox_added(&reports), Some(2));
        let notice = compose_notice("a@163.com", &reports).expect("应当通知");
        assert!(
            notice.title.contains('2'),
            "只数 INBOX 的：{}",
            notice.title
        );
    }

    #[test]
    fn poll_when_unfocused_sends_system_notice() {
        let plan = plan_new_mail(
            "a@163.com",
            &[report("INBOX", 3)],
            false,
            NewMailSource::Poll,
        )
        .expect("后台轮询到信应当生成提醒计划");
        assert_eq!(plan.added, 3);
        assert!(!plan.focused);
        assert!(plan.send_system_notice);
    }

    #[test]
    fn poll_when_focused_skips_system_notice_to_avoid_duplicate_alert() {
        let plan = plan_new_mail(
            "a@163.com",
            &[report("INBOX", 2)],
            true,
            NewMailSource::Poll,
        )
        .expect("前台轮询到信仍应派发事件给前端气泡");
        assert_eq!(plan.added, 2);
        assert!(plan.focused);
        assert!(
            !plan.send_system_notice,
            "前台聚焦时跳过系统横幅，交由应用内气泡提示"
        );
    }

    #[test]
    fn manual_sync_skips_system_notice_even_if_unfocused() {
        let plan = plan_new_mail(
            "a@163.com",
            &[report("INBOX", 4)],
            false,
            NewMailSource::Manual,
        )
        .expect("手动同步到信应当返回计划供前端聚合提示");
        assert!(!plan.send_system_notice);
    }

    #[test]
    fn permission_state_maps_to_expected_labels() {
        assert_eq!(permission_state_label(PermissionState::Granted), "granted");
        assert_eq!(permission_state_label(PermissionState::Denied), "denied");
        assert_eq!(permission_state_label(PermissionState::Prompt), "prompt");
        assert_eq!(
            permission_state_label(PermissionState::PromptWithRationale),
            "prompt"
        );
    }

    #[test]
    fn new_mail_event_serializes_in_camel_case() {
        let event = NewMailEvent {
            account_id: "acc-1".to_string(),
            email: "a@163.com".to_string(),
            added: 2,
            source: NewMailSource::Poll,
            focused: true,
            system_notified: false,
        };
        let value = serde_json::to_value(event).expect("序列化失败");
        assert_eq!(value["accountId"], "acc-1");
        assert_eq!(value["email"], "a@163.com");
        assert_eq!(value["added"], 2);
        assert_eq!(value["source"], "poll");
        assert_eq!(value["focused"], true);
        assert_eq!(value["systemNotified"], false);
    }
}
