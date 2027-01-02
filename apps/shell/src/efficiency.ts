/**
 * 第 3 类效率管理核心引擎：
 * - #19 / #27 待办时间桶（已逾期 / 今天 / 接下来 / 等待回复）、稍后处理与自动回复过滤
 * - #22 动态搜索视图（滚动相对时间计算）
 * - #33 订阅来源聚合与静音/移出/退订状态
 * - #34 本机定时发送计划（防离线错过批量乱发）
 * - #35 发送保护语义明确区分
 * - #18 按账号通知、VIP、跨夜勿扰与样信模拟
 */

import { classifyMessage, type MailCategory } from "./mailClassifier";
import type { MailTodo } from "./todoAndContacts";
import { isStarred, isUnread, type Message } from "./types";

// ---------------------------------------------------------------------------
// #19 / #27 待办、稍后处理与等待回复
// ---------------------------------------------------------------------------

export function computeSnoozeTimestamp(
  preset: "tonight" | "tomorrow" | "next_workday",
  now: Date = new Date(),
): number {
  const target = new Date(now.getTime());
  if (preset === "tonight") {
    target.setHours(20, 0, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target.getTime();
  }
  if (preset === "tomorrow") {
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
    return target.getTime();
  }
  // next_workday: 周五/周六跳至下周一，否则明天 09:00
  const day = target.getDay();
  const addDays = day === 5 ? 3 : day === 6 ? 2 : 1;
  target.setDate(target.getDate() + addDays);
  target.setHours(9, 0, 0, 0);
  return target.getTime();
}

export function isAutoReplyMessage(subject: string, snippet?: string | null): boolean {
  const text = `${subject} ${snippet ?? ""}`.toLowerCase();
  return /(automatic reply|auto-?reply|out of office|自动回复|休假回复|离开办公室|autoreply)/i.test(
    text,
  );
}

/** 收到同会话新信时判断是否应自动结束「等回复」跟进（自动回复不算完成 #19）。 */
export function isEffectiveReplyForWaiting(
  incomingSubject: string,
  incomingSnippet?: string | null,
): boolean {
  return !isAutoReplyMessage(incomingSubject, incomingSnippet);
}

export interface GroupedTodos {
  overdue: MailTodo[];
  today: MailTodo[];
  upcoming: MailTodo[];
  waitingReply: MailTodo[];
  done: MailTodo[];
}

export function groupTodosByTimeBucket(
  todos: MailTodo[],
  now: Date = new Date(),
): GroupedTodos {
  const endOfToday = new Date(now.getTime());
  endOfToday.setHours(23, 59, 59, 999);
  const startOfToday = new Date(now.getTime());
  startOfToday.setHours(0, 0, 0, 0);

  const result: GroupedTodos = {
    overdue: [],
    today: [],
    upcoming: [],
    waitingReply: [],
    done: [],
  };

  for (const t of todos) {
    if (t.done) {
      result.done.push(t);
      continue;
    }
    if (t.kind === "waiting_reply") {
      result.waitingReply.push(t);
      continue;
    }
    if (typeof t.dueAt === "number") {
      if (t.dueAt < startOfToday.getTime()) {
        result.overdue.push(t);
      } else if (t.dueAt <= endOfToday.getTime()) {
        result.today.push(t);
      } else {
        result.upcoming.push(t);
      }
    } else {
      result.today.push(t);
    }
  }
  return result;
}

/** 生成可导入 Apple 提醒事项 / 日历的标准 VTODO .ics 片段（#27）。 */
export function buildReminderIcs(todo: MailTodo): string {
  const due = new Date(todo.dueAt ?? Date.now() + 3600_000);
  const fmt = (d: Date) =>
    d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Smail//Mail Reminder//CN",
    "BEGIN:VTODO",
    `UID:${todo.id}@smail.app`,
    `DTSTAMP:${fmt(new Date())}`,
    `DUE:${fmt(due)}`,
    `SUMMARY:${todo.title.replace(/[\r\n]+/g, " ")}`,
    `DESCRIPTION:来自 ${todo.sender}（在 Smail 中打开原信）`,
    "STATUS:NEEDS-ACTION",
    "END:VTODO",
    "END:VCALENDAR",
  ].join("\r\n");
}

// ---------------------------------------------------------------------------
// #22 动态搜索视图（Saved Smart Views）
// ---------------------------------------------------------------------------

export interface SavedSearchView {
  id: string;
  name: string;
  query?: string;
  accountId?: string;
  withinDays?: number;
  unreadOnly?: boolean;
  starredOnly?: boolean;
  hasAttachment?: boolean;
  category?: MailCategory;
}

const SAVED_VIEWS_KEY = "smail.saved_views";

export function loadSavedViews(): SavedSearchView[] {
  try {
    const raw = window.localStorage.getItem(SAVED_VIEWS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SavedSearchView[]) : [];
  } catch {
    return [];
  }
}

export function saveSavedViews(views: SavedSearchView[]): void {
  try {
    window.localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(views));
  } catch {
    // ignore
  }
}

export function addSavedView(view: Omit<SavedSearchView, "id">): SavedSearchView[] {
  const next: SavedSearchView[] = [
    {
      ...view,
      id: `view-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    },
    ...loadSavedViews(),
  ];
  saveSavedViews(next);
  return next;
}

export function removeSavedView(id: string): SavedSearchView[] {
  const next = loadSavedViews().filter((v) => v.id !== id);
  saveSavedViews(next);
  return next;
}

/** 按滚动相对时间与组合条件过滤邮件列表（#22）。 */
export function filterMessagesBySavedView(
  view: SavedSearchView,
  messages: Message[],
  nowMs: number = Date.now(),
): Message[] {
  const q = (view.query ?? "").trim().toLowerCase();
  const minTime =
    typeof view.withinDays === "number" && view.withinDays > 0
      ? nowMs - view.withinDays * 86_400_000
      : null;

  return messages.filter((msg) => {
    if (view.accountId && msg.accountId && msg.accountId !== view.accountId) {
      return false;
    }
    if (view.unreadOnly && !isUnread(msg)) return false;
    if (view.starredOnly && !isStarred(msg)) return false;
    if (view.hasAttachment && !msg.hasAttachment) return false;
    if (minTime !== null) {
      const ts = msg.dateSent ?? msg.internalDate ?? 0;
      if (ts < minTime) return false;
    }
    if (view.category && classifyMessage(msg).category !== view.category) {
      return false;
    }
    if (q) {
      const hay = `${msg.subject ?? ""} ${msg.snippet ?? ""} ${(msg.from ?? [])
        .map((a) => `${a.name ?? ""} ${a.email}`)
        .join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// #33 订阅管理
// ---------------------------------------------------------------------------

export type UnsubscribeStatus = "idle" | "submitted" | "manual" | "failed";

export interface SubscriptionSourceGroup {
  key: string;
  accountId: string;
  senderEmail: string;
  senderName: string;
  count30d: number;
  latestAt: number;
  sampleSubject: string;
  messageIds: string[];
}

export function aggregateSubscriptions(
  messages: Message[],
  nowMs: number = Date.now(),
): SubscriptionSourceGroup[] {
  const cutoff = nowMs - 30 * 86_400_000;
  const map = new Map<string, SubscriptionSourceGroup>();

  for (const msg of messages) {
    const cls = classifyMessage(msg);
    if (cls.category !== "subscription" && cls.category !== "promotion") {
      continue;
    }
    const sender = msg.from?.[0];
    const email = (sender?.email ?? "unknown").toLowerCase();
    const acc = msg.accountId ?? "default";
    // 同一域名下不同发件地址/简报独立分组
    const key = `${acc}::${email}`;
    const ts = msg.dateSent ?? msg.internalDate ?? 0;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        accountId: acc,
        senderEmail: email,
        senderName: sender?.name || email,
        count30d: ts >= cutoff ? 1 : 0,
        latestAt: ts,
        sampleSubject: msg.subject || "（无主题）",
        messageIds: [msg.id],
      });
    } else {
      if (ts >= cutoff) existing.count30d += 1;
      if (ts > existing.latestAt) {
        existing.latestAt = ts;
        existing.sampleSubject = msg.subject || existing.sampleSubject;
      }
      existing.messageIds.push(msg.id);
    }
  }

  return Array.from(map.values()).sort((a, b) => b.latestAt - a.latestAt);
}

// ---------------------------------------------------------------------------
// #34 本机定时发送计划 & #35 发送保护语义
// ---------------------------------------------------------------------------

export interface ScheduledSendItem {
  id: string;
  accountId: string;
  accountEmail: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  scheduledAt: number;
  timezone: string;
  status: "scheduled" | "missed" | "sent" | "cancelled";
}

const SCHEDULED_KEY = "smail.scheduled_sends";

export function loadScheduledSends(nowMs: number = Date.now()): ScheduledSendItem[] {
  try {
    const raw = window.localStorage.getItem(SCHEDULED_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as ScheduledSendItem[];
    if (!Array.isArray(arr)) return [];
    // 重启或恢复后若错过超过 2 分钟，不自动批量乱发，标为 missed 等待用户决定（#34）
    return arr.map((item) =>
      item.status === "scheduled" && item.scheduledAt < nowMs - 120_000
        ? { ...item, status: "missed" }
        : item,
    );
  } catch {
    return [];
  }
}

export function saveScheduledSends(items: ScheduledSendItem[]): void {
  try {
    window.localStorage.setItem(SCHEDULED_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function addScheduledSend(
  item: Omit<ScheduledSendItem, "id" | "status" | "timezone">,
): ScheduledSendItem[] {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  const next: ScheduledSendItem[] = [
    {
      ...item,
      id: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timezone: tz,
      status: "scheduled",
    },
    ...loadScheduledSends(),
  ];
  saveScheduledSends(next);
  return next;
}

export function rescheduleSend(id: string, newScheduledAt: number): ScheduledSendItem[] {
  const next = loadScheduledSends().map((item) =>
    item.id === id
      ? { ...item, scheduledAt: newScheduledAt, status: "scheduled" as const }
      : item,
  );
  saveScheduledSends(next);
  return next;
}

export function cancelScheduledSend(id: string): ScheduledSendItem[] {
  const next = loadScheduledSends().filter((item) => item.id !== id);
  saveScheduledSends(next);
  return next;
}

export type SendProtectionKind =
  | "delayed_cancel"
  | "withdrawn_to_draft"
  | "delivered_cannot_recall"
  | "uncertain";

/** 明确区分四类发送保护与投递结果语义（#35）。 */
export function describeSendProtection(kind: SendProtectionKind): {
  title: string;
  detail: string;
} {
  switch (kind) {
    case "delayed_cancel":
      return {
        title: "已取消发送（未提交服务器）",
        detail: "在延迟倒计时内拦截成功，邮件从未离开本机，你可以继续修改。",
      };
    case "withdrawn_to_draft":
      return {
        title: "已取回为草稿",
        detail: "该待确认发信已转回草稿箱，确认服务器未投递后再决定是否重新发送。",
      };
    case "delivered_cannot_recall":
      return {
        title: "已交由邮件服务器投递（标准协议不可撤回）",
        detail: "标准 SMTP 投递完成后无法单方面从对方收件箱撤回；如需更正请发送补充说明。",
      };
    case "uncertain":
      return {
        title: "投递结果待确认（不会自动重发）",
        detail: "网络中断导致未收到服务器最终回执，请先检查「已发送」避免重复投递。",
      };
  }
}

// ---------------------------------------------------------------------------
// #18 按账号通知管理、VIP、跨夜勿扰与样信预览
// ---------------------------------------------------------------------------

export type AccountNotifyMode = "all" | "vip_only" | "muted";
export type BadgeCountMode = "all_unread" | "important_unread" | "off";

export interface AccountNotifyPref {
  mode: AccountNotifyMode;
  badge: BadgeCountMode;
}

export interface NotificationSettings {
  /** 新邮件通知总开关（默认开启；关闭后静默全部应用内气泡与系统通知） */
  enabled?: boolean;
  perAccount: Record<string, AccountNotifyPref>;
  vipSenders: string[];
  mutedSources: string[];
  dndEnabled: boolean;
  dndStartHour: number;
  dndEndHour: number;
  dndAllowVip: boolean;
  hidePreviewOnLock: boolean;
  digestEnabled: boolean;
  digestHour: number;
}

const NOTIFY_KEY = "smail.notification_settings";

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  perAccount: {},
  vipSenders: [],
  mutedSources: [],
  dndEnabled: false,
  dndStartHour: 22,
  dndEndHour: 8,
  dndAllowVip: true,
  hidePreviewOnLock: true,
  digestEnabled: false,
  digestHour: 9,
};

export function loadNotificationSettings(): NotificationSettings {
  try {
    const raw = window.localStorage.getItem(NOTIFY_KEY);
    if (!raw) return DEFAULT_NOTIFICATION_SETTINGS;
    return {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...(JSON.parse(raw) as Partial<NotificationSettings>),
    };
  } catch {
    return DEFAULT_NOTIFICATION_SETTINGS;
  }
}

export function saveNotificationSettings(next: NotificationSettings): void {
  try {
    window.localStorage.setItem(NOTIFY_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function isInDndWindow(
  hour: number,
  startHour: number,
  endHour: number,
): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // 跨夜勿扰（如 22:00 → 次日 08:00）
  return hour >= startHour || hour < endHour;
}

export function evaluateNotificationDecision(
  settings: NotificationSettings,
  input: {
    accountId: string;
    senderEmail: string;
    hour: number;
  },
): { notify: boolean; reason: string } {
  if (settings.enabled === false) {
    return { notify: false, reason: "已关闭新邮件通知总开关" };
  }
  const email = input.senderEmail.trim().toLowerCase();
  const isVip = settings.vipSenders.some((v) => v.trim().toLowerCase() === email);
  const accPref = settings.perAccount[input.accountId] ?? {
    mode: "all",
    badge: "all_unread",
  };

  if (settings.mutedSources.some((m) => m.trim().toLowerCase() === email)) {
    return { notify: false, reason: "该订阅来源已被静音，不弹出提醒" };
  }
  if (accPref.mode === "muted") {
    return { notify: false, reason: "该邮箱账号已关闭新信提醒" };
  }
  if (accPref.mode === "vip_only" && !isVip) {
    return { notify: false, reason: "该账号设为「仅 VIP 提醒」，当前发件人不在 VIP 列表" };
  }
  if (
    settings.dndEnabled &&
    isInDndWindow(input.hour, settings.dndStartHour, settings.dndEndHour)
  ) {
    if (isVip && settings.dndAllowVip) {
      return { notify: true, reason: "处于勿扰时段，但已放行 VIP 例外提醒" };
    }
    return {
      notify: false,
      reason: `处于勿扰时段（${settings.dndStartHour}:00 - ${settings.dndEndHour}:00），已静音且结束后不连弹积压提醒`,
    };
  }
  return {
    notify: true,
    reason: isVip ? "命中 VIP 重要发件人，将弹出提醒" : "满足账号提醒规则，将弹出提醒",
  };
}

/**
 * 判断 `sync://new-mail` 到信事件是否应展示应用内气泡。
 * - 后台已弹出系统横幅（`!focused && systemNotified`）时不再重复弹气泡；
 * - 该账号已关闭提醒或当前处于勿扰时段时保持安静；
 * - 仅依赖计数与偏好设置，不接触发件人、主题或正文。
 */
export function shouldShowInAppNewMailNotice(
  settings: NotificationSettings,
  input: {
    accountId: string;
    focused: boolean;
    systemNotified: boolean;
    hour?: number;
  },
): boolean {
  if (settings.enabled === false) {
    return false;
  }
  if (!input.focused && input.systemNotified) {
    return false;
  }
  const accPref = settings.perAccount[input.accountId] ?? {
    mode: "all",
    badge: "all_unread",
  };
  if (accPref.mode === "muted") {
    return false;
  }
  const hour = input.hour ?? new Date().getHours();
  if (
    settings.dndEnabled &&
    isInDndWindow(hour, settings.dndStartHour, settings.dndEndHour)
  ) {
    return false;
  }
  return true;
}
