/**
 * 独立后台自动今日简报引擎（Issue #89）：
 * - 管理偏好设置（`smail.briefing.prefs.v1`）、当日快照缓存（`smail.briefing.cache.v1`）、
 *   每日首次打开弹窗记录（`smail.briefing.last_popup_date.v1`）与置顶卡片折叠态；
 * - 完全独立于 `HomeBriefingModal` 运行：支持冷启动秒开、本地跨日滚动重置、
 *   同步事件防抖合批刷新与失败保留上次成功结果；
 * - 复用 `mailClassifier.ts`、`headerSanitizer.ts` 与 `todoAndContacts.ts`。
 */

import { invoke } from "@tauri-apps/api/core";
import {
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
} from "./headerSanitizer";
import {
  classifyMessage,
  evaluateReplyNeed,
  loadCategoryRules,
  loadManualCategoryOverrides,
  type CategoryRule,
  type MailCategory,
} from "./mailClassifier";
import { pickTime } from "./time";
import {
  findMatchingBriefingTodo,
  type MailTodo,
  type TodoKind,
} from "./todoAndContacts";
import { isUnread, type Account, type Message } from "./types";

export const BRIEFING_PREFS_KEY = "smail.briefing.prefs.v1";
export const BRIEFING_CACHE_KEY = "smail.briefing.cache.v1";
export const BRIEFING_LAST_POPUP_DATE_KEY = "smail.briefing.last_popup_date.v1";
export const BRIEFING_COLLAPSED_KEY = "smail.briefing.collapsed.v1";

export type BriefingTimeRange = "today" | "yesterday" | "7d" | "all" | "custom";
export type BriefingAccountScope = "current" | "selected" | "all_authorized";

export interface AutoBriefingPrefs {
  enabled: boolean;
  firstOpenPopup: boolean;
  defaultTimeRange: BriefingTimeRange;
  defaultAccountScope: BriefingAccountScope;
  selectedAccountIds: string[];
}

export const DEFAULT_BRIEFING_PREFS: AutoBriefingPrefs = {
  enabled: false,
  firstOpenPopup: false,
  defaultTimeRange: "today",
  defaultAccountScope: "all_authorized",
  selectedAccountIds: [],
};

export interface BriefingBackendResponse {
  messages: Message[];
  coveredAccountIds: string[];
  unsyncedAccountIds: string[];
  excludedUnauthorizedCount: number;
  totalScanned: number;
  usingAllLocalAccounts?: boolean;
}

export interface BriefingItem {
  key: string;
  kind: "need_reply" | "due_today" | "follow_up";
  messageId: string;
  accountId: string;
  folderId: string;
  uid: number;
  subject: string;
  sender: string;
  timeMs: number | null;
  dueAt: number | null;
  overdue?: boolean;
  reason: string;
  unread: boolean;
  category: MailCategory;
  todoId?: string;
  todoItemKey?: string;
  todoKind?: TodoKind;
  done: boolean;
}

export interface BriefingCoverage {
  coveredAccountIds: string[];
  unsyncedAccountIds: string[];
  excludedUnauthorizedCount: number;
  totalMessages: number;
  totalScanned: number;
  usingAllLocalAccounts: boolean;
  scopeLabel: string;
}

export interface BriefingSnapshot {
  dateKey: string;
  generatedAt: number;
  timeRange: BriefingTimeRange;
  customStartDate: string | null;
  customEndDate: string | null;
  accountScope: BriefingAccountScope;
  selectedAccountIds: string[];
  coverage: BriefingCoverage;
  needReply: BriefingItem[];
  dueToday: BriefingItem[];
  followUp: BriefingItem[];
  lastError: string | null;
}

const prefsListeners = new Set<() => void>();
const stateListeners = new Set<() => void>();

let inMemorySnapshot: BriefingSnapshot | null = null;
let inMemorySnapshotLoaded = false;
let refreshSeq = 0;
let debounceTimer: number | null = null;

function emitPrefs(): void {
  for (const fn of prefsListeners) {
    fn();
  }
}

function emitState(): void {
  for (const fn of stateListeners) {
    fn();
  }
}

export function subscribeBriefingPrefs(listener: () => void): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

export function subscribeBriefingState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 本地时区日期键（`YYYY-MM-DD`）。 */
export function getLocalDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatBriefingClock(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseLocalDateStart(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (Number.isNaN(d.getTime())) return null;
  return d.getTime();
}

function parseLocalDateEnd(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day, 23, 59, 59, 999);
  if (Number.isNaN(d.getTime())) return null;
  return d.getTime();
}

export function resolveTimeBounds(
  timeRange: BriefingTimeRange,
  customStartDate?: string | null,
  customEndDate?: string | null,
  now: Date = new Date(),
): { sinceMs: number | null; untilMs: number | null } {
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();

  switch (timeRange) {
    case "today":
      return { sinceMs: startOfToday, untilMs: endOfToday };
    case "yesterday": {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 1,
        0,
        0,
        0,
        0,
      ).getTime();
      const end = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 1,
        23,
        59,
        59,
        999,
      ).getTime();
      return { sinceMs: start, untilMs: end };
    }
    case "7d":
      return { sinceMs: startOfToday - 6 * 86_400_000, untilMs: endOfToday };
    case "all":
      return { sinceMs: null, untilMs: null };
    case "custom": {
      let sinceMs = parseLocalDateStart(customStartDate);
      let untilMs = parseLocalDateEnd(customEndDate);
      if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) {
        const startSwap = parseLocalDateStart(customEndDate);
        const endSwap = parseLocalDateEnd(customStartDate);
        sinceMs = startSwap;
        untilMs = endSwap;
      }
      return { sinceMs, untilMs };
    }
  }
}

export function formatTimeRangeLabel(
  timeRange: BriefingTimeRange,
  customStartDate?: string | null,
  customEndDate?: string | null,
): string {
  switch (timeRange) {
    case "today":
      return "今日";
    case "yesterday":
      return "昨天";
    case "7d":
      return "近 7 天";
    case "all":
      return "全部历史";
    case "custom": {
      if (customStartDate && customEndDate) {
        return `${customStartDate} 至 ${customEndDate}`;
      }
      if (customStartDate) return `${customStartDate} 起`;
      if (customEndDate) return `截至 ${customEndDate}`;
      return "自定义日期";
    }
  }
}

export function resolveRequestedAccountIds(
  scope: BriefingAccountScope,
  currentAccountId: string | null,
  selectedAccountIds: string[],
): string[] {
  if (scope === "current") {
    return currentAccountId ? [currentAccountId] : [];
  }
  if (scope === "selected") {
    return Array.from(new Set(selectedAccountIds.map((id) => id.trim()).filter(Boolean)));
  }
  return [];
}

export function formatCoverageLabel(params: {
  timeRange: BriefingTimeRange;
  customStartDate?: string | null;
  customEndDate?: string | null;
  coveredCount: number;
  totalMessages: number;
  unsyncedCount: number;
  excludedUnauthorizedCount: number;
  usingAllLocalAccounts?: boolean;
}): string {
  const parts: string[] = [
    formatTimeRangeLabel(
      params.timeRange,
      params.customStartDate,
      params.customEndDate,
    ),
    `覆盖 ${params.coveredCount} 个账号`,
    `共 ${params.totalMessages} 封`,
  ];
  if (params.unsyncedCount > 0) {
    parts.push(`${params.unsyncedCount} 个账号未同步`);
  }
  if (params.excludedUnauthorizedCount > 0) {
    parts.push(`${params.excludedUnauthorizedCount} 个未授权已排除`);
  } else if (params.usingAllLocalAccounts) {
    parts.push("本地规则汇总");
  }
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------
// 偏好设置持久化
// ---------------------------------------------------------------------------

function normalizePrefs(raw: unknown): AutoBriefingPrefs {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_BRIEFING_PREFS };
  }
  const obj = raw as Partial<AutoBriefingPrefs>;
  const validRanges: BriefingTimeRange[] = ["today", "yesterday", "7d", "all", "custom"];
  const validScopes: BriefingAccountScope[] = ["current", "selected", "all_authorized"];
  return {
    enabled: obj.enabled === true,
    firstOpenPopup: obj.firstOpenPopup === true,
    defaultTimeRange:
      obj.defaultTimeRange && validRanges.includes(obj.defaultTimeRange)
        ? obj.defaultTimeRange
        : "today",
    defaultAccountScope:
      obj.defaultAccountScope && validScopes.includes(obj.defaultAccountScope)
        ? obj.defaultAccountScope
        : "all_authorized",
    selectedAccountIds: Array.isArray(obj.selectedAccountIds)
      ? Array.from(new Set(obj.selectedAccountIds.map(String).filter(Boolean)))
      : [],
  };
}

export function loadBriefingPrefs(): AutoBriefingPrefs {
  try {
    const raw = window.localStorage.getItem(BRIEFING_PREFS_KEY);
    if (!raw) return { ...DEFAULT_BRIEFING_PREFS };
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BRIEFING_PREFS };
  }
}

export function saveBriefingPrefs(prefs: AutoBriefingPrefs): AutoBriefingPrefs {
  const normalized = normalizePrefs(prefs);
  try {
    window.localStorage.setItem(BRIEFING_PREFS_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage errors
  }
  emitPrefs();
  return normalized;
}

export function updateBriefingPrefs(
  patch: Partial<AutoBriefingPrefs>,
): AutoBriefingPrefs {
  const next = { ...loadBriefingPrefs(), ...patch };
  return saveBriefingPrefs(next);
}

// ---------------------------------------------------------------------------
// 折叠态与每日首次弹窗状态
// ---------------------------------------------------------------------------

export function isBriefingCardCollapsed(): boolean {
  try {
    return window.localStorage.getItem(BRIEFING_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function setBriefingCardCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(BRIEFING_COLLAPSED_KEY, collapsed ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getLastBriefingPopupDate(): string | null {
  try {
    return window.localStorage.getItem(BRIEFING_LAST_POPUP_DATE_KEY);
  } catch {
    return null;
  }
}

export function markBriefingPopupShown(dateKey: string = getLocalDateKey()): void {
  try {
    window.localStorage.setItem(BRIEFING_LAST_POPUP_DATE_KEY, dateKey);
  } catch {
    // ignore
  }
}

export function shouldAutoPopupBriefing(
  aiEnabled: boolean,
  prefs: AutoBriefingPrefs,
  now: Date = new Date(),
): boolean {
  if (!aiEnabled || !prefs.enabled || !prefs.firstOpenPopup) return false;
  return getLastBriefingPopupDate() !== getLocalDateKey(now);
}

// ---------------------------------------------------------------------------
// 快照缓存与跨日滚动
// ---------------------------------------------------------------------------

export function loadBriefingSnapshot(now: Date = new Date()): BriefingSnapshot | null {
  const todayKey = getLocalDateKey(now);
  try {
    const raw = window.localStorage.getItem(BRIEFING_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BriefingSnapshot>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.dateKey !== todayKey ||
      !Array.isArray(parsed.needReply) ||
      !Array.isArray(parsed.dueToday) ||
      !Array.isArray(parsed.followUp) ||
      !parsed.coverage
    ) {
      return null;
    }
    return parsed as BriefingSnapshot;
  } catch {
    return null;
  }
}

function persistSnapshot(snapshot: BriefingSnapshot | null): void {
  try {
    if (!snapshot) {
      window.localStorage.removeItem(BRIEFING_CACHE_KEY);
    } else {
      window.localStorage.setItem(BRIEFING_CACHE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore
  }
}

export function getBriefingSnapshot(now: Date = new Date()): BriefingSnapshot | null {
  if (!inMemorySnapshotLoaded) {
    inMemorySnapshot = loadBriefingSnapshot(now);
    inMemorySnapshotLoaded = true;
  }
  if (inMemorySnapshot && inMemorySnapshot.dateKey !== getLocalDateKey(now)) {
    inMemorySnapshot = null;
    persistSnapshot(null);
  }
  return inMemorySnapshot;
}

export function resetBriefingCacheForTests(): void {
  cancelPendingBriefingRefresh();
  inMemorySnapshot = null;
  inMemorySnapshotLoaded = false;
  refreshSeq += 1;
  persistSnapshot(null);
}

export function setBriefingSnapshot(snapshot: BriefingSnapshot | null): void {
  inMemorySnapshotLoaded = true;
  inMemorySnapshot = snapshot;
  persistSnapshot(snapshot);
  emitState();
}

export function ensureDailyRollover(now: Date = new Date()): boolean {
  const current = getBriefingSnapshot(now);
  if (current === null) {
    emitState();
    return true;
  }
  return false;
}

export function syncSnapshotWithTodos(
  snapshot: BriefingSnapshot | null,
  todos: MailTodo[],
): BriefingSnapshot | null {
  if (!snapshot) return null;
  const updateList = (items: BriefingItem[]) =>
    items.map((item) => {
      if (item.kind === "due_today" && item.todoId) {
        const todo = todos.find((t) => t.id === item.todoId);
        return todo ? { ...item, done: todo.done } : item;
      }
      const matched = findMatchingBriefingTodo(
        todos,
        item.messageId,
        item.todoItemKey,
        item.todoKind,
      );
      return matched ? { ...item, done: matched.done, todoId: matched.id } : { ...item, done: false };
    });

  return {
    ...snapshot,
    needReply: updateList(snapshot.needReply),
    dueToday: updateList(snapshot.dueToday),
    followUp: updateList(snapshot.followUp),
  };
}

// ---------------------------------------------------------------------------
// 核心简报计算（纯函数）
// ---------------------------------------------------------------------------

export interface ComputeBriefingParams {
  messages: Message[];
  todos: MailTodo[];
  accounts: Account[];
  currentAccountId: string | null;
  timeRange: BriefingTimeRange;
  customStartDate?: string | null;
  customEndDate?: string | null;
  accountScope: BriefingAccountScope;
  selectedAccountIds?: string[];
  coveredAccountIds?: string[];
  unsyncedAccountIds?: string[];
  excludedUnauthorizedCount?: number;
  totalScanned?: number;
  usingAllLocalAccounts?: boolean;
  rules?: CategoryRule[];
  overrides?: Record<string, MailCategory>;
  now?: Date;
}

export function computeBriefingSnapshot(
  params: ComputeBriefingParams,
): BriefingSnapshot {
  const now = params.now ?? new Date();
  const dateKey = getLocalDateKey(now);
  const { sinceMs, untilMs } = resolveTimeBounds(
    params.timeRange,
    params.customStartDate,
    params.customEndDate,
    now,
  );
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();

  const selectedIds = params.selectedAccountIds ?? [];
  const requestedIds = resolveRequestedAccountIds(
    params.accountScope,
    params.currentAccountId,
    selectedIds,
  );
  const requestedSet = new Set(requestedIds);

  const accountEmailsById: Record<string, string> = {};
  for (const acc of params.accounts) {
    accountEmailsById[acc.id] = acc.email;
  }

  const scopedMessages = params.messages
    .filter((msg) => {
      if (requestedSet.size > 0 && msg.accountId && !requestedSet.has(msg.accountId)) {
        return false;
      }
      if (sinceMs !== null || untilMs !== null) {
        const ts = pickTime(msg.dateSent, msg.internalDate);
        if (ts === null) return false;
        if (sinceMs !== null && ts < sinceMs) return false;
        if (untilMs !== null && ts > untilMs) return false;
      }
      return true;
    })
    .sort(
      (a, b) =>
        (pickTime(b.dateSent, b.internalDate) ?? 0) -
        (pickTime(a.dateSent, a.internalDate) ?? 0),
    );

  const rules = params.rules ?? loadCategoryRules();
  const overrides = params.overrides ?? loadManualCategoryOverrides();

  const needReply: BriefingItem[] = [];
  const followUp: BriefingItem[] = [];
  const needReplyMsgIds = new Set<string>();
  const followUpMsgIds = new Set<string>();

  for (const msg of scopedMessages) {
    const accEmail = accountEmailsById[msg.accountId] ?? null;
    const cls = classifyMessage(msg, {
      accountId: msg.accountId || params.currentAccountId,
      accountEmail: accEmail,
      rules,
      overrides,
    });
    const replyNeed = evaluateReplyNeed(msg, cls, {
      accountEmail: accEmail,
    });
    const sender = msg.from?.[0];
    const displaySubject = sanitizeDisplaySubject(msg.subject);
    const displaySender = sanitizeDisplaySender(sender?.name, sender?.email);
    const timeMs = pickTime(msg.dateSent, msg.internalDate);
    const unread = isUnread(msg);

    if (replyNeed.level === "actionable") {
      const matched = findMatchingBriefingTodo(
        params.todos,
        msg.id,
        "need_reply",
        "todo",
      );
      needReplyMsgIds.add(msg.id);
      needReply.push({
        key: `need_reply:${msg.id}`,
        kind: "need_reply",
        messageId: msg.id,
        accountId: msg.accountId,
        folderId: msg.folderId,
        uid: msg.uid,
        subject: displaySubject,
        sender: displaySender,
        timeMs,
        dueAt: matched?.dueAt ?? null,
        reason: replyNeed.reason,
        unread,
        category: cls.category,
        todoId: matched?.id,
        todoItemKey: "need_reply",
        todoKind: "todo",
        done: matched?.done ?? false,
      });
      continue;
    }

    const isImportantAlert =
      (cls.category === "transaction" || cls.category === "notification") && unread;
    const isWaitingTodo = params.todos.some(
      (t) => !t.done && t.kind === "waiting_reply" && t.messageId === msg.id,
    );
    const isFollowUp =
      cls.category !== "promotion" &&
      cls.category !== "subscription" &&
      (isImportantAlert || replyNeed.level === "uncertain" || isWaitingTodo);

    if (isFollowUp && !needReplyMsgIds.has(msg.id) && !followUpMsgIds.has(msg.id)) {
      const matched = findMatchingBriefingTodo(
        params.todos,
        msg.id,
        "follow_up",
        "todo",
      );
      followUpMsgIds.add(msg.id);
      followUp.push({
        key: `follow_up:${msg.id}`,
        kind: "follow_up",
        messageId: msg.id,
        accountId: msg.accountId,
        folderId: msg.folderId,
        uid: msg.uid,
        subject: displaySubject,
        sender: displaySender,
        timeMs,
        dueAt: matched?.dueAt ?? null,
        reason: isImportantAlert
          ? cls.reason
          : isWaitingTodo
            ? "正在等待对方回复"
            : replyNeed.reason,
        unread,
        category: cls.category,
        todoId: matched?.id,
        todoItemKey: "follow_up",
        todoKind: "todo",
        done: matched?.done ?? false,
      });
    }
  }

  // 今日到期 / 逾期事项（与共享 todos 双向联动）
  const dueToday: BriefingItem[] = params.todos
    .filter((todo) => {
      if (requestedSet.size > 0 && !requestedSet.has(todo.accountId)) {
        return false;
      }
      if (typeof todo.dueAt !== "number" || todo.dueAt > endOfToday) {
        return false;
      }
      if (!todo.done) return true;
      // 保留当天已勾选完成的简报联动事项（便于取消勾选撤销），避免历史旧已完成任务污染今日视图
      return todo.source === "briefing" && todo.dueAt >= startOfToday;
    })
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0))
    .map((todo) => ({
      key: `due:${todo.id}`,
      kind: "due_today",
      messageId: todo.messageId,
      accountId: todo.accountId,
      folderId: todo.folderId,
      uid: todo.uid,
      subject: sanitizeDisplaySubject(todo.title, "（无主题邮件）"),
      sender: sanitizeDisplaySender(todo.sender, null),
      timeMs: todo.dueAt ?? todo.createdAt,
      dueAt: todo.dueAt ?? null,
      overdue: !todo.done && typeof todo.dueAt === "number" && todo.dueAt < startOfToday,
      reason:
        !todo.done && typeof todo.dueAt === "number" && todo.dueAt < startOfToday
          ? "已逾期"
          : "今天到期",
      unread: false,
      category: "uncategorized",
      todoId: todo.id,
      todoItemKey: todo.itemKey,
      todoKind: todo.kind,
      done: todo.done,
    }));

  const coveredAccountIds =
    params.coveredAccountIds ??
    Array.from(new Set(scopedMessages.map((m) => m.accountId).filter(Boolean)));
  const unsyncedAccountIds = params.unsyncedAccountIds ?? [];
  const excludedUnauthorizedCount = params.excludedUnauthorizedCount ?? 0;
  const totalScanned = params.totalScanned ?? scopedMessages.length;
  const usingAllLocalAccounts = params.usingAllLocalAccounts ?? false;

  return {
    dateKey,
    generatedAt: now.getTime(),
    timeRange: params.timeRange,
    customStartDate: params.customStartDate ?? null,
    customEndDate: params.customEndDate ?? null,
    accountScope: params.accountScope,
    selectedAccountIds: selectedIds,
    coverage: {
      coveredAccountIds,
      unsyncedAccountIds,
      excludedUnauthorizedCount,
      totalMessages: scopedMessages.length,
      totalScanned,
      usingAllLocalAccounts,
      scopeLabel: formatCoverageLabel({
        timeRange: params.timeRange,
        customStartDate: params.customStartDate,
        customEndDate: params.customEndDate,
        coveredCount: coveredAccountIds.length,
        totalMessages: scopedMessages.length,
        unsyncedCount: unsyncedAccountIds.length,
        excludedUnauthorizedCount,
        usingAllLocalAccounts,
      }),
    },
    needReply,
    dueToday,
    followUp,
    lastError: null,
  };
}

// ---------------------------------------------------------------------------
// 后台刷新与防抖调度
// ---------------------------------------------------------------------------

export interface RefreshBriefingOptions {
  accounts?: Account[];
  todos?: MailTodo[];
  currentAccountId?: string | null;
  timeRange?: BriefingTimeRange;
  customStartDate?: string | null;
  customEndDate?: string | null;
  accountScope?: BriefingAccountScope;
  selectedAccountIds?: string[];
  now?: Date;
}

export function cancelPendingBriefingRefresh(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

export function scheduleDebouncedBriefingRefresh(
  runner: () => void | Promise<void>,
  delayMs = 1200,
): void {
  cancelPendingBriefingRefresh();
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void runner();
  }, delayMs);
}

export async function refreshBriefing(
  options: RefreshBriefingOptions = {},
): Promise<BriefingSnapshot> {
  const seq = ++refreshSeq;
  const prefs = loadBriefingPrefs();
  const now = options.now ?? new Date();
  const dateKey = getLocalDateKey(now);
  const timeRange = options.timeRange ?? prefs.defaultTimeRange;
  const accountScope = options.accountScope ?? prefs.defaultAccountScope;
  const selectedAccountIds = options.selectedAccountIds ?? prefs.selectedAccountIds;
  const customStartDate = options.customStartDate ?? null;
  const customEndDate = options.customEndDate ?? null;
  const currentAccountId = options.currentAccountId ?? null;
  const { sinceMs, untilMs } = resolveTimeBounds(
    timeRange,
    customStartDate,
    customEndDate,
    now,
  );
  const requestedAccountIds = resolveRequestedAccountIds(
    accountScope,
    currentAccountId,
    selectedAccountIds,
  );

  try {
    const resp = await invoke<BriefingBackendResponse>("list_briefing_messages", {
      request: {
        accountIds: requestedAccountIds,
        sinceMs,
        untilMs,
        limitPerAccount: 120,
      },
    });
    if (!resp || !Array.isArray(resp.messages)) {
      throw new Error("简报接口返回格式异常");
    }
    const snapshot = computeBriefingSnapshot({
      messages: resp.messages,
      todos: options.todos ?? [],
      accounts: options.accounts ?? [],
      currentAccountId,
      timeRange,
      customStartDate,
      customEndDate,
      accountScope,
      selectedAccountIds,
      coveredAccountIds: resp.coveredAccountIds ?? [],
      unsyncedAccountIds: resp.unsyncedAccountIds ?? [],
      excludedUnauthorizedCount: resp.excludedUnauthorizedCount ?? 0,
      totalScanned: resp.totalScanned ?? resp.messages.length,
      usingAllLocalAccounts: resp.usingAllLocalAccounts ?? false,
      now,
    });
    if (seq === refreshSeq) {
      setBriefingSnapshot(snapshot);
    }
    return snapshot;
  } catch (err) {
    const errText = err instanceof Error ? err.message : String(err);
    const prev = getBriefingSnapshot(now);
    const preserved: BriefingSnapshot =
      prev && prev.dateKey === dateKey
        ? { ...prev, lastError: errText }
        : {
            dateKey,
            generatedAt: now.getTime(),
            timeRange,
            customStartDate,
            customEndDate,
            accountScope,
            selectedAccountIds,
            coverage: {
              coveredAccountIds: [],
              unsyncedAccountIds: [],
              excludedUnauthorizedCount: 0,
              totalMessages: 0,
              totalScanned: 0,
              usingAllLocalAccounts: false,
              scopeLabel: formatCoverageLabel({
                timeRange,
                customStartDate,
                customEndDate,
                coveredCount: 0,
                totalMessages: 0,
                unsyncedCount: 0,
                excludedUnauthorizedCount: 0,
              }),
            },
            needReply: [],
            dueToday: [],
            followUp: [],
            lastError: errText,
          };
    if (seq === refreshSeq) {
      setBriefingSnapshot(preserved);
    }
    return preserved;
  }
}
