import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  Inbox,
  ListTodo,
  RefreshCw,
  Square,
  X,
} from "./icons";
import {
  formatBriefingClock,
  formatCoverageLabel,
  resolveRequestedAccountIds,
  resolveTimeBounds,
  type BriefingAccountScope,
  type BriefingBackendResponse,
  type BriefingItem,
  type BriefingTimeRange,
} from "../briefingEngine";
import {
  MAIL_CATEGORY_LABELS,
  addSenderCategoryRule,
  classifyMessage,
  evaluateReplyNeed,
  loadAiReadIds,
  loadCategoryRules,
  loadManualCategoryOverrides,
  markAiReadIds,
  setManualCategoryOverride,
  type MailCategory,
} from "../mailClassifier";
import {
  hasGarbledReplacement,
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
} from "../headerSanitizer";
import { formatRowTime, pickTime } from "../time";
import {
  findMatchingBriefingTodo,
  type MailTodo,
} from "../todoAndContacts";
import { detectPlatform } from "./SettingsModal";
import { isUnread, type Account, type Message, type Notice } from "../types";
import "../styles/briefing.css";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string | null;
  accountEmail?: string | null;
  accounts?: Account[];
  todos?: MailTodo[];
  messages: Message[];
  onOpenMessage: (msg: Message) => void;
  onAddTodo: (msg: Message) => void;
  onToggleTodoItem?: (item: BriefingItem, nextDone: boolean) => void;
  onJumpToMessage?: (target: { accountId: string; folderId: string; uid: number }) => void;
  onMarkMessagesRead?: (msgs: Message[]) => void | Promise<void>;
  onOpenSubscriptions?: () => void;
  onNotice?: (notice: Notice) => void;
}

type BriefingTab = "focus" | "classify";

const CATEGORIES: MailCategory[] = [
  "personal",
  "transaction",
  "notification",
  "subscription",
  "promotion",
  "uncategorized",
];

const PREVIEW_LIMIT = 5;
const CLASSIFY_PREVIEW_LIMIT = 30;

const TIME_RANGE_OPTIONS: Array<[BriefingTimeRange, string]> = [
  ["today", "今日"],
  ["yesterday", "昨天"],
  ["7d", "近 7 天"],
  ["all", "全部历史"],
  ["custom", "自定义日期"],
];

interface FetchedState {
  messages: Message[];
  coveredAccountIds: string[];
  unsyncedAccountIds: string[];
  excludedUnauthorizedCount: number;
  totalScanned: number;
  usingAllLocalAccounts: boolean;
  generatedAt: number;
}

function accountShortLabel(account: Account): string {
  const display = account.displayName?.trim();
  if (display) return display;
  const at = account.email.indexOf("@");
  return at > 0 ? account.email.slice(0, at) : account.email;
}

/**
 * 首页「今日简报与智能分类」（#89 / #99 / #100 / #101）：
 * - 时间范围与账号范围彻底解耦于当前浏览列表，默认「今日」（含已读与未读）；
 * - 优先通过后端只读接口 `list_briefing_messages` 跨账号拉取，失败时保留上次数据并给出重试；
 * - 隔离单测未 mock IPC 时平滑回退到传入的 `messages` prop；
 * - 条目勾选完成态与 `todos` 双向联动。
 */
export default function HomeBriefingModal({
  open,
  onOpenChange,
  accountId,
  accountEmail = null,
  accounts = [],
  todos = [],
  messages,
  onOpenMessage,
  onAddTodo,
  onToggleTodoItem,
  onJumpToMessage,
  onMarkMessagesRead,
  onOpenSubscriptions,
  onNotice,
}: Props) {
  const mac = detectPlatform() === "macos";
  const [activeTab, setActiveTab] = useState<BriefingTab>("focus");
  const [timeRange, setTimeRange] = useState<BriefingTimeRange>("today");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [accountScope, setAccountScope] = useState<BriefingAccountScope>("current");
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(() =>
    accountId ? [accountId] : [],
  );
  const [selectedCategory, setSelectedCategory] = useState<MailCategory | "all">("all");
  const [showZeroCats, setShowZeroCats] = useState(false);
  const [onlyAiReadUnread, setOnlyAiReadUnread] = useState(false);
  const [aiReadIds, setAiReadIds] = useState<Set<string>>(() => loadAiReadIds());
  const [overrides, setOverrides] = useState(() => loadManualCategoryOverrides());
  const [rules, setRules] = useState(() => loadCategoryRules());
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [lastCorrected, setLastCorrected] = useState<{
    messageId: string;
    email: string;
    category: MailCategory;
  } | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<{
    reply: boolean;
    due: boolean;
    important: boolean;
    classify: boolean;
  }>({
    reply: false,
    due: false,
    important: false,
    classify: false,
  });

  const [fetched, setFetched] = useState<FetchedState | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [localDoneMap, setLocalDoneMap] = useState<Record<string, boolean>>({});
  const fetchSeqRef = useRef(0);

  // 当默认账号变化且用户尚未勾选任何指定账号时，顺手预填当前账号
  useEffect(() => {
    if (accountId && selectedAccountIds.length === 0) {
      setSelectedAccountIds([accountId]);
    }
  }, [accountId, selectedAccountIds.length]);

  const fetchBackendMessages = useCallback(async () => {
    if (!open) return;
    const seq = ++fetchSeqRef.current;
    const { sinceMs, untilMs } = resolveTimeBounds(
      timeRange,
      customStartDate || null,
      customEndDate || null,
    );
    const requestedIds = resolveRequestedAccountIds(
      accountScope,
      accountId,
      selectedAccountIds,
    );

    if (accountScope === "selected" && requestedIds.length === 0) {
      setFetched({
        messages: [],
        coveredAccountIds: [],
        unsyncedAccountIds: [],
        excludedUnauthorizedCount: 0,
        totalScanned: 0,
        usingAllLocalAccounts: false,
        generatedAt: Date.now(),
      });
      setFetchError(null);
      setFetching(false);
      return;
    }

    setFetching(true);
    try {
      const resp = await invoke<BriefingBackendResponse | undefined>(
        "list_briefing_messages",
        {
          request: {
            accountIds: requestedIds,
            sinceMs,
            untilMs,
            limitPerAccount: 120,
          },
        },
      );
      if (seq !== fetchSeqRef.current) return;
      if (resp && Array.isArray(resp.messages)) {
        setFetched({
          messages: resp.messages,
          coveredAccountIds: resp.coveredAccountIds ?? [],
          unsyncedAccountIds: resp.unsyncedAccountIds ?? [],
          excludedUnauthorizedCount: resp.excludedUnauthorizedCount ?? 0,
          totalScanned: resp.totalScanned ?? resp.messages.length,
          usingAllLocalAccounts: resp.usingAllLocalAccounts ?? false,
          generatedAt: Date.now(),
        });
        setFetchError(null);
      } else {
        // 独立单测中 invoke 返回 undefined/null 时平滑回退到传入的 messages prop
        setFetched((prev) => (prev === null ? prev : null));
        setFetchError((prev) => (prev === null ? prev : null));
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      // 保留上次成功的数据，仅记录错误供重试
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === fetchSeqRef.current) {
        setFetching(false);
      }
    }
  }, [open, timeRange, customStartDate, customEndDate, accountScope, accountId, selectedAccountIds]);

  useEffect(() => {
    if (!open) return;
    void fetchBackendMessages();
    return () => {
      fetchSeqRef.current += 1;
    };
  }, [open, fetchBackendMessages]);

  const updatedLabel = useMemo(
    () => formatBriefingClock(fetched?.generatedAt ?? Date.now()),
    [fetched?.generatedAt, open, messages.length],
  );

  const effectiveAccountEmail = useMemo(() => {
    if (accountEmail) return accountEmail;
    if (!accountId) return null;
    return accounts.find((acc) => acc.id === accountId)?.email ?? null;
  }, [accountEmail, accountId, accounts]);

  const accountEmailsById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const acc of accounts) {
      map[acc.id] = acc.email;
    }
    return map;
  }, [accounts]);

  const accountById = useMemo(() => {
    const map: Record<string, Account> = {};
    for (const acc of accounts) {
      map[acc.id] = acc;
    }
    return map;
  }, [accounts]);

  // 使用后端跨账号查询结果；若未返回则回退到传入的 `messages` prop
  const sourceMessages = fetched ? fetched.messages : messages;

  // 严格按「账号范围」与「时间范围」过滤，确保回退模式与后端模式语义一致
  const scopedMessages = useMemo(() => {
    const { sinceMs, untilMs } = resolveTimeBounds(
      timeRange,
      customStartDate || null,
      customEndDate || null,
    );
    const requestedIds = resolveRequestedAccountIds(
      accountScope,
      accountId,
      selectedAccountIds,
    );
    const requestedSet = new Set(requestedIds);

    return sourceMessages
      .filter((msg) => {
        if (accountScope === "selected" && requestedSet.size === 0) {
          return false;
        }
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
  }, [sourceMessages, accountScope, accountId, selectedAccountIds, timeRange, customStartDate, customEndDate]);

  const coveredCount = useMemo(() => {
    if (fetched) return fetched.coveredAccountIds.length;
    const ids = new Set(scopedMessages.map((m) => m.accountId).filter(Boolean));
    if (ids.size === 0 && accountScope === "current" && accountId) return 1;
    return ids.size;
  }, [fetched, scopedMessages, accountScope, accountId]);

  const coverageLabel = useMemo(
    () =>
      formatCoverageLabel({
        timeRange,
        customStartDate: customStartDate || null,
        customEndDate: customEndDate || null,
        coveredCount,
        totalMessages: scopedMessages.length,
        unsyncedCount: fetched?.unsyncedAccountIds.length ?? 0,
        excludedUnauthorizedCount: fetched?.excludedUnauthorizedCount ?? 0,
        usingAllLocalAccounts: fetched?.usingAllLocalAccounts ?? false,
      }),
    [timeRange, customStartDate, customEndDate, coveredCount, scopedMessages.length, fetched],
  );

  const classified = useMemo(
    () =>
      scopedMessages.map((msg) => {
        const msgAccountEmail =
          accountEmailsById[msg.accountId] ?? effectiveAccountEmail;
        const cls = classifyMessage(msg, {
          accountId: msg.accountId || accountId,
          accountEmail: msgAccountEmail,
          rules,
          overrides,
        });
        const replyNeed = evaluateReplyNeed(msg, cls, {
          accountEmail: msgAccountEmail,
        });
        return { msg, cls, replyNeed };
      }),
    [scopedMessages, accountId, accountEmailsById, effectiveAccountEmail, rules, overrides],
  );

  const counts = useMemo(() => {
    const map: Record<MailCategory, number> = {
      personal: 0,
      transaction: 0,
      notification: 0,
      subscription: 0,
      promotion: 0,
      uncategorized: 0,
    };
    for (const item of classified) {
      map[item.cls.category] += 1;
    }
    return map;
  }, [classified]);

  const isItemDone = useCallback(
    (msgId: string, itemKey: string, todoId?: string): boolean => {
      if (todoId) {
        const found = todos.find((t) => t.id === todoId);
        if (found) return found.done;
      }
      const matched = findMatchingBriefingTodo(todos, msgId, itemKey, "todo");
      if (matched) return matched.done;
      return Boolean(localDoneMap[`${itemKey}:${msgId}`]);
    },
    [todos, localDoneMap],
  );

  const handleToggleItem = (item: BriefingItem, nextDone: boolean) => {
    if (onToggleTodoItem) {
      onToggleTodoItem(item, nextDone);
      return;
    }
    setLocalDoneMap((prev) => ({
      ...prev,
      [`${item.todoItemKey ?? item.kind}:${item.messageId}`]: nextDone,
    }));
  };

  // 真实全量数组（绝不先 slice(0,5) 导致徽章总数失真）。
  const needReplyAll = useMemo(
    () => classified.filter((item) => item.replyNeed.level === "actionable"),
    [classified],
  );

  const uncertainReplyCount = useMemo(
    () => classified.filter((item) => item.replyNeed.level === "uncertain").length,
    [classified],
  );

  const dueTodayAll = useMemo(() => {
    const now = new Date();
    const endOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    ).getTime();
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).getTime();
    const requestedIds = resolveRequestedAccountIds(
      accountScope,
      accountId,
      selectedAccountIds,
    );
    const requestedSet = new Set(requestedIds);

    return todos
      .filter((todo) => {
        if (accountScope === "selected" && requestedSet.size === 0) return false;
        if (requestedSet.size > 0 && !requestedSet.has(todo.accountId)) {
          return false;
        }
        if (typeof todo.dueAt !== "number" || todo.dueAt > endOfToday) {
          return false;
        }
        if (!todo.done) return true;
        return todo.source === "briefing" && todo.dueAt >= startOfToday;
      })
      .map((todo) => ({
        todo,
        overdue: !todo.done && typeof todo.dueAt === "number" && todo.dueAt < startOfToday,
      }))
      .sort((a, b) => (a.todo.dueAt ?? 0) - (b.todo.dueAt ?? 0));
  }, [todos, accountScope, accountId, selectedAccountIds]);

  const importantAll = useMemo(
    () =>
      classified.filter(
        (item) =>
          (item.cls.category === "transaction" || item.cls.category === "notification") &&
          isUnread(item.msg),
      ),
    [classified],
  );

  const visibleList = useMemo(
    () =>
      classified.filter((item) => {
        if (selectedCategory !== "all" && item.cls.category !== selectedCategory) {
          return false;
        }
        if (onlyAiReadUnread && !(aiReadIds.has(item.msg.id) && isUnread(item.msg))) {
          return false;
        }
        return true;
      }),
    [classified, selectedCategory, onlyAiReadUnread, aiReadIds],
  );

  const aiReadUnreadMsgs = useMemo(
    () => scopedMessages.filter((msg) => aiReadIds.has(msg.id) && isUnread(msg)),
    [scopedMessages, aiReadIds],
  );

  const needReplyUndoneCount = useMemo(
    () => needReplyAll.filter((item) => !isItemDone(item.msg.id, "need_reply")).length,
    [needReplyAll, isItemDone],
  );
  const dueTodayUndoneCount = useMemo(
    () => dueTodayAll.filter((item) => !item.todo.done).length,
    [dueTodayAll],
  );
  const importantUndoneCount = useMemo(
    () => importantAll.filter((item) => !isItemDone(item.msg.id, "follow_up")).length,
    [importantAll, isItemDone],
  );

  const summarySentence = useMemo(() => {
    const parts: string[] = [];
    if (needReplyUndoneCount > 0) parts.push(`${needReplyUndoneCount} 封待回复`);
    if (dueTodayUndoneCount > 0) parts.push(`${dueTodayUndoneCount} 项今天到期`);
    if (importantUndoneCount > 0) parts.push(`${importantUndoneCount} 条待跟进`);

    const rangeLabel =
      timeRange === "today"
        ? "今天"
        : timeRange === "yesterday"
          ? "昨天"
          : timeRange === "7d"
            ? "近 7 天"
            : "当前范围内";
    if (parts.length === 0) {
      return `${rangeLabel}暂无需要优先处理的重点事项，可以安心浏览「智能分类」。`;
    }
    return `${rangeLabel}有 ${parts.join("、")}，建议按顺序优先处理。`;
  }, [needReplyUndoneCount, dueTodayUndoneCount, importantUndoneCount, timeRange]);

  const focusTotal = needReplyUndoneCount + dueTodayUndoneCount + importantUndoneCount;
  const activeGroupCount =
    (needReplyAll.length > 0 ? 1 : 0) +
    (dueTodayAll.length > 0 ? 1 : 0) +
    (importantAll.length > 0 ? 1 : 0);

  const visibleCategoryButtons = useMemo(
    () =>
      CATEGORIES.filter(
        (cat) => showZeroCats || counts[cat] > 0 || selectedCategory === cat,
      ),
    [showZeroCats, counts, selectedCategory],
  );
  const hiddenZeroCatCount = useMemo(
    () =>
      CATEGORIES.filter(
        (cat) => counts[cat] === 0 && selectedCategory !== cat,
      ).length,
    [counts, selectedCategory],
  );

  const emitNotice = (next: Notice) => {
    if (onNotice) {
      onNotice(next);
      return;
    }
    setLocalNotice(next.text);
  };

  const handleMarkCurrentAiRead = () => {
    const ids = visibleList.map((item) => item.msg.id);
    const next = markAiReadIds(ids);
    setAiReadIds(new Set(next));
    setLastCorrected(null);
    emitNotice({
      kind: "ok",
      text: `已将当前 ${ids.length} 封标记为「AI 已读」（本地标记，未改动服务器未读状态）。`,
    });
  };

  const handleCorrectCategory = (msg: Message, category: MailCategory) => {
    const nextOverrides = setManualCategoryOverride(msg.id, category);
    setOverrides(nextOverrides);
    const senderEmail = msg.from?.[0]?.email?.trim() ?? "";
    setLastCorrected(
      senderEmail ? { messageId: msg.id, email: senderEmail, category } : null,
    );
    emitNotice({
      kind: "ok",
      text: `已仅将此封邮件改归为「${MAIL_CATEGORY_LABELS[category]}」，重点与计数已即时刷新。`,
    });
  };

  const handleRememberSenderRule = () => {
    if (!lastCorrected) return;
    setRules(addSenderCategoryRule(lastCorrected.email, lastCorrected.category));
    emitNotice({
      kind: "ok",
      text: `已记住发件人规则：${lastCorrected.email} → ${MAIL_CATEGORY_LABELS[lastCorrected.category]}。`,
    });
    setLastCorrected(null);
  };

  const handleToggleSelectedAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const openOriginalMessage = (msg: Message) => {
    onOpenMessage(msg);
    onOpenChange(false);
  };

  const openTodoOrigin = (todo: MailTodo) => {
    if (onJumpToMessage) {
      onJumpToMessage({
        accountId: todo.accountId,
        folderId: todo.folderId,
        uid: todo.uid,
      });
      onOpenChange(false);
      return;
    }
    const found = sourceMessages.find((m) => m.id === todo.messageId);
    if (found) openOriginalMessage(found);
  };

  const replyPreview = expandedGroups.reply
    ? needReplyAll
    : needReplyAll.slice(0, PREVIEW_LIMIT);
  const duePreview = expandedGroups.due
    ? dueTodayAll
    : dueTodayAll.slice(0, PREVIEW_LIMIT);
  const importantPreview = expandedGroups.important
    ? importantAll
    : importantAll.slice(0, PREVIEW_LIMIT);

  const emptyGroups: Array<{ label: string; testId: string }> = [];
  if (needReplyAll.length === 0) emptyGroups.push({ label: "待回复", testId: "briefing-empty-reply" });
  if (dueTodayAll.length === 0) emptyGroups.push({ label: "今天到期", testId: "briefing-empty-due" });
  if (importantAll.length === 0) emptyGroups.push({ label: "重要提醒", testId: "briefing-empty-important" });

  const renderMessageFocusRow = (
    msg: Message,
    kind: "need_reply" | "follow_up",
    category: MailCategory,
    reason: string,
    extraTag?: string,
  ) => {
    const rawSubject = msg.subject;
    const garbled = hasGarbledReplacement(rawSubject);
    const displaySubject = sanitizeDisplaySubject(rawSubject);
    const sender = msg.from?.[0];
    const displaySender = sanitizeDisplaySender(sender?.name, sender?.email);
    const rowTime = pickTime(msg.dateSent, msg.internalDate);
    const rowTimeLabel = formatRowTime(rowTime);
    const itemKey = kind;
    const done = isItemDone(msg.id, itemKey);

    const briefingItem: BriefingItem = {
      key: `${kind}:${msg.id}`,
      kind,
      messageId: msg.id,
      accountId: msg.accountId,
      folderId: msg.folderId,
      uid: msg.uid,
      subject: displaySubject,
      sender: displaySender,
      timeMs: rowTime,
      dueAt: null,
      reason,
      unread: isUnread(msg),
      category,
      todoItemKey: itemKey,
      todoKind: "todo",
      done,
    };

    return (
      <div
        key={msg.id}
        className={done ? "briefing-focus-row briefing-item-done" : "briefing-focus-row"}
      >
        <button
          type="button"
          className="briefing-check-btn"
          data-testid={`briefing-modal-check-${kind}:${msg.id}`}
          aria-label={done ? `取消完成：${displaySubject}` : `标记完成：${displaySubject}`}
          aria-pressed={done}
          onClick={() => handleToggleItem(briefingItem, !done)}
        >
          {done ? (
            <CheckSquare size={15} aria-hidden="true" />
          ) : (
            <Square size={15} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className="briefing-focus-row-main"
          onClick={() => openOriginalMessage(msg)}
        >
          <span
            className={
              garbled
                ? "briefing-focus-subject briefing-focus-subject-garbled"
                : "briefing-focus-subject"
            }
          >
            {displaySubject}
          </span>
          <span className="briefing-focus-meta">
            {displaySender} · {rowTimeLabel}
            {extraTag && <span className="briefing-focus-tag">{extraTag}</span>}
            {accountScope !== "current" && accountById[msg.accountId] && (
              <span className="briefing-focus-tag">
                {accountShortLabel(accountById[msg.accountId]!)}
              </span>
            )}
          </span>
        </button>
        <div className="briefing-focus-row-actions">
          <button
            type="button"
            className="list-action-btn briefing-row-action"
            onClick={() => onAddTodo(msg)}
          >
            <ListTodo size={12} aria-hidden="true" />
            转待办
          </button>
        </div>
      </div>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="shortcuts-dialog briefing-dialog"
          aria-describedby={undefined}
          data-testid="home-briefing-modal"
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest(".toast-stack")) {
              event.preventDefault();
            }
          }}
        >
          {/* 极简克制单行顶部栏 */}
          <header className={mac ? "briefing-head briefing-head-mac" : "briefing-head"}>
            <div className="briefing-head-left">
              {mac && (
                <Dialog.Close
                  className="settings-mac-close"
                  aria-label="关闭今日简报"
                >
                  <X size={8} strokeWidth={3} aria-hidden="true" />
                </Dialog.Close>
              )}
              <Dialog.Title className="briefing-title">今日简报</Dialog.Title>
            </div>

            <div className="briefing-head-right">
              <span className="briefing-updated">更新于 {updatedLabel}</span>

              {!mac && (
                <Dialog.Close className="settings-close" aria-label="关闭今日简报">
                  <X size={16} aria-hidden="true" />
                </Dialog.Close>
              )}
            </div>
          </header>

          {/* 解耦的时间范围与账号范围控制栏 */}
          <div className="briefing-scope-bar" data-testid="briefing-scope-bar">
            <div className="briefing-scope-controls">
              <div className="briefing-segmented" role="group" aria-label="时间范围">
                {TIME_RANGE_OPTIONS.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    data-testid={`briefing-range-${value}`}
                    className={
                      timeRange === value
                        ? "briefing-seg-btn briefing-seg-btn-active"
                        : "briefing-seg-btn"
                    }
                    onClick={() => setTimeRange(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {timeRange === "custom" && (
                <div className="briefing-custom-dates" data-testid="briefing-custom-dates">
                  <input
                    type="date"
                    className="briefing-date-input"
                    aria-label="开始日期"
                    data-testid="briefing-custom-start"
                    value={customStartDate}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                  />
                  <span className="briefing-date-sep">至</span>
                  <input
                    type="date"
                    className="briefing-date-input"
                    aria-label="结束日期"
                    data-testid="briefing-custom-end"
                    value={customEndDate}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                  />
                </div>
              )}

              {accounts.length > 1 && (
                <div className="briefing-segmented" role="group" aria-label="邮箱范围">
                  <button
                    type="button"
                    data-testid="briefing-scope-current"
                    className={
                      accountScope === "current"
                        ? "briefing-seg-btn briefing-seg-btn-active"
                        : "briefing-seg-btn"
                    }
                    onClick={() => setAccountScope("current")}
                  >
                    当前邮箱
                  </button>
                  <button
                    type="button"
                    data-testid="briefing-scope-selected"
                    className={
                      accountScope === "selected"
                        ? "briefing-seg-btn briefing-seg-btn-active"
                        : "briefing-seg-btn"
                    }
                    onClick={() => setAccountScope("selected")}
                  >
                    指定账号
                  </button>
                  <button
                    type="button"
                    data-testid="briefing-scope-all"
                    className={
                      accountScope === "all_authorized"
                        ? "briefing-seg-btn briefing-seg-btn-active"
                        : "briefing-seg-btn"
                    }
                    onClick={() => setAccountScope("all_authorized")}
                  >
                    所有已授权邮箱
                  </button>
                </div>
              )}
            </div>

            {accounts.length > 1 && accountScope === "selected" && (
              <div className="briefing-account-chips" data-testid="briefing-account-chips">
                {accounts.map((acc) => {
                  const active = selectedAccountIds.includes(acc.id);
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      data-testid={`briefing-account-chip-${acc.id}`}
                      aria-pressed={active}
                      className={
                        active
                          ? "briefing-account-chip briefing-account-chip-active"
                          : "briefing-account-chip"
                      }
                      onClick={() => handleToggleSelectedAccount(acc.id)}
                    >
                      {acc.email}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 双页签栏 */}
          <div className="briefing-tabs" role="tablist" aria-label="简报视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "focus"}
              data-testid="briefing-tab-focus"
              className={
                activeTab === "focus" ? "briefing-tab briefing-tab-active" : "briefing-tab"
              }
              onClick={() => setActiveTab("focus")}
            >
              <span>今日重点</span>
              <span className="briefing-tab-count">{focusTotal}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "classify"}
              data-testid="briefing-tab-classify"
              className={
                activeTab === "classify" ? "briefing-tab briefing-tab-active" : "briefing-tab"
              }
              onClick={() => setActiveTab("classify")}
            >
              <span>智能分类</span>
              <span className="briefing-tab-count">{classified.length}</span>
            </button>
          </div>

          <div className="briefing-content">
            {/* 诚实范围覆盖条 + 刷新 */}
            <div className="briefing-coverage-bar" data-testid="briefing-coverage-bar">
              <span>{coverageLabel}</span>
              <button
                type="button"
                className="briefing-coverage-refresh"
                data-testid="briefing-modal-refresh"
                disabled={fetching}
                onClick={() => void fetchBackendMessages()}
              >
                <RefreshCw
                  size={12}
                  className={fetching ? "briefing-spin" : undefined}
                  aria-hidden="true"
                />
                <span>{fetching ? "更新中…" : "刷新"}</span>
              </button>
            </div>

            {fetchError && (
              <div
                className="briefing-error-banner"
                role="alert"
                data-testid="briefing-modal-error"
              >
                <div className="briefing-error-copy">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>刷新失败（已保留上次结果）：{fetchError}</span>
                </div>
                <button
                  type="button"
                  className="briefing-error-retry"
                  data-testid="briefing-modal-retry"
                  onClick={() => void fetchBackendMessages()}
                >
                  重试
                </button>
              </div>
            )}

            {activeTab === "focus" ? (
              <div role="tabpanel" aria-label="今日重点">
                {scopedMessages.length === 0 && dueTodayAll.length === 0 ? (
                  <div className="briefing-empty-state" data-testid="briefing-empty-all">
                    <Inbox
                      size={26}
                      className="briefing-empty-state-icon"
                      aria-hidden="true"
                    />
                    <p className="briefing-empty-state-title">当前范围内暂无邮件</p>
                    <p className="briefing-empty-state-desc">
                      可切换上方时间范围或邮箱范围查看更多邮件
                    </p>
                  </div>
                ) : activeGroupCount === 0 ? (
                  <div className="briefing-empty-state" data-testid="briefing-empty-focus">
                    <CheckCircle2
                      size={26}
                      className="briefing-empty-state-icon"
                      aria-hidden="true"
                    />
                    <p className="briefing-empty-state-title">今天暂无急需处理的邮件</p>
                    <p className="briefing-empty-state-desc">
                      已整理当前范围内的 {classified.length} 封邮件
                      {uncertainReplyCount > 0
                        ? `，其中 ${uncertainReplyCount} 封待确认是否需回复`
                        : ""}
                    </p>
                    <button
                      type="button"
                      className="vault-secondary-btn briefing-empty-cta"
                      data-testid="briefing-goto-classify-btn"
                      onClick={() => setActiveTab("classify")}
                    >
                      查看智能分类
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="briefing-summary-banner" data-testid="briefing-summary-banner">
                      <p className="briefing-summary-text">{summarySentence}</p>
                      {uncertainReplyCount > 0 && (
                        <p className="briefing-summary-sub">
                          另有 {uncertainReplyCount} 封往来或未分类邮件待确认是否需要回复，可前往「智能分类」核对。
                        </p>
                      )}
                    </div>

                    <div
                      data-testid="briefing-focus-grid"
                      className={
                        activeGroupCount === 1
                          ? "briefing-focus-grid briefing-focus-grid-single"
                          : "briefing-focus-grid"
                      }
                    >
                      {needReplyAll.length > 0 && (
                        <section
                          className="briefing-group-card"
                          data-testid="briefing-group-reply"
                        >
                          <div className="briefing-group-head">
                            <h4 className="briefing-group-title">
                              <span>待回复</span>
                              <span
                                className="briefing-group-badge"
                                data-testid="briefing-count-reply"
                              >
                                {needReplyUndoneCount}
                              </span>
                            </h4>
                          </div>
                          {replyPreview.map(({ msg, cls, replyNeed }) =>
                            renderMessageFocusRow(
                              msg,
                              "need_reply",
                              cls.category,
                              replyNeed.reason,
                              !isUnread(msg) ? "已读仍待回复" : undefined,
                            ),
                          )}
                          {needReplyAll.length > PREVIEW_LIMIT && (
                            <button
                              type="button"
                              className="briefing-expand-btn"
                              data-testid="briefing-expand-reply"
                              onClick={() =>
                                setExpandedGroups((prev) => ({
                                  ...prev,
                                  reply: !prev.reply,
                                }))
                              }
                            >
                              {expandedGroups.reply
                                ? "收起"
                                : `展开其余 ${needReplyAll.length - PREVIEW_LIMIT} 封`}
                            </button>
                          )}
                        </section>
                      )}

                      {dueTodayAll.length > 0 && (
                        <section
                          className="briefing-group-card"
                          data-testid="briefing-group-due"
                        >
                          <div className="briefing-group-head">
                            <h4 className="briefing-group-title">
                              <span>今天到期</span>
                              <span
                                className="briefing-group-badge briefing-group-badge-warn"
                                data-testid="briefing-count-due"
                              >
                                {dueTodayUndoneCount}
                              </span>
                            </h4>
                          </div>
                          {duePreview.map(({ todo, overdue }) => {
                            const briefingItem: BriefingItem = {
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
                              overdue,
                              reason: overdue ? "已逾期" : "今天到期",
                              unread: false,
                              category: "uncategorized",
                              todoId: todo.id,
                              todoItemKey: todo.itemKey,
                              todoKind: todo.kind,
                              done: todo.done,
                            };
                            return (
                              <div
                                key={todo.id}
                                className={
                                  todo.done
                                    ? "briefing-focus-row briefing-item-done"
                                    : "briefing-focus-row"
                                }
                              >
                                <button
                                  type="button"
                                  className="briefing-check-btn"
                                  data-testid={`briefing-modal-check-due:${todo.id}`}
                                  aria-label={
                                    todo.done
                                      ? `取消完成：${briefingItem.subject}`
                                      : `标记完成：${briefingItem.subject}`
                                  }
                                  aria-pressed={todo.done}
                                  onClick={() => handleToggleItem(briefingItem, !todo.done)}
                                >
                                  {todo.done ? (
                                    <CheckSquare size={15} aria-hidden="true" />
                                  ) : (
                                    <Square size={15} aria-hidden="true" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="briefing-focus-row-main"
                                  onClick={() => openTodoOrigin(todo)}
                                >
                                  <span className="briefing-focus-subject">
                                    {sanitizeDisplaySubject(todo.title)}
                                  </span>
                                  <span className="briefing-focus-meta">
                                    {sanitizeDisplaySender(todo.sender, null)}
                                    {typeof todo.dueAt === "number" &&
                                      ` · ${formatRowTime(todo.dueAt)}`}
                                    {overdue && (
                                      <span className="briefing-focus-tag briefing-focus-tag-warn">
                                        已逾期
                                      </span>
                                    )}
                                  </span>
                                </button>
                              </div>
                            );
                          })}
                          {dueTodayAll.length > PREVIEW_LIMIT && (
                            <button
                              type="button"
                              className="briefing-expand-btn"
                              data-testid="briefing-expand-due"
                              onClick={() =>
                                setExpandedGroups((prev) => ({
                                  ...prev,
                                  due: !prev.due,
                                }))
                              }
                            >
                              {expandedGroups.due
                                ? "收起"
                                : `展开其余 ${dueTodayAll.length - PREVIEW_LIMIT} 项`}
                            </button>
                          )}
                        </section>
                      )}

                      {importantAll.length > 0 && (
                        <section
                          className="briefing-group-card"
                          data-testid="briefing-group-important"
                        >
                          <div className="briefing-group-head">
                            <h4 className="briefing-group-title">
                              <span>重要提醒</span>
                              <span
                                className="briefing-group-badge briefing-group-badge-neutral"
                                data-testid="briefing-count-important"
                              >
                                {importantUndoneCount}
                              </span>
                            </h4>
                          </div>
                          {importantPreview.map(({ msg, cls }) =>
                            renderMessageFocusRow(
                              msg,
                              "follow_up",
                              cls.category,
                              cls.reason,
                              MAIL_CATEGORY_LABELS[cls.category],
                            ),
                          )}
                          {importantAll.length > PREVIEW_LIMIT && (
                            <button
                              type="button"
                              className="briefing-expand-btn"
                              data-testid="briefing-expand-important"
                              onClick={() =>
                                setExpandedGroups((prev) => ({
                                  ...prev,
                                  important: !prev.important,
                                }))
                              }
                            >
                              {expandedGroups.important
                                ? "收起"
                                : `展开其余 ${importantAll.length - PREVIEW_LIMIT} 封`}
                            </button>
                          )}
                        </section>
                      )}
                    </div>
                  </>
                )}

                {activeGroupCount > 0 && emptyGroups.length > 0 && (
                  <div className="briefing-empty-strips" data-testid="briefing-empty-strips">
                    {emptyGroups.map((group) => (
                      <span
                        key={group.testId}
                        className="briefing-empty-strip"
                        data-testid={group.testId}
                      >
                        {group.label} · 0 · 暂无
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div role="tabpanel" aria-label="智能分类">
                <div className="briefing-cats" role="group" aria-label="邮件分类筛选">
                  <button
                    type="button"
                    className={
                      selectedCategory === "all"
                        ? "list-action-btn list-action-btn-active"
                        : "list-action-btn"
                    }
                    onClick={() => setSelectedCategory("all")}
                  >
                    全部（{classified.length}）
                  </button>
                  {visibleCategoryButtons.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      data-testid={`briefing-cat-${cat}`}
                      className={
                        selectedCategory === cat
                          ? "list-action-btn list-action-btn-active"
                          : "list-action-btn"
                      }
                      onClick={() => setSelectedCategory(cat)}
                    >
                      {MAIL_CATEGORY_LABELS[cat]}（{counts[cat]}）
                    </button>
                  ))}
                  {hiddenZeroCatCount > 0 && (
                    <button
                      type="button"
                      data-testid="briefing-toggle-zero-cats"
                      className="list-action-btn"
                      onClick={() => setShowZeroCats(true)}
                    >
                      显示空分类（{hiddenZeroCatCount}）
                    </button>
                  )}
                  {showZeroCats && (
                    <button
                      type="button"
                      data-testid="briefing-toggle-zero-cats"
                      className="list-action-btn"
                      onClick={() => setShowZeroCats(false)}
                    >
                      收起空分类
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="briefing-ai-read-filter"
                    className={
                      onlyAiReadUnread
                        ? "list-action-btn list-action-btn-active"
                        : "list-action-btn"
                    }
                    onClick={() => setOnlyAiReadUnread((v) => !v)}
                  >
                    AI 已读但我未看（{aiReadUnreadMsgs.length}）
                  </button>
                </div>

                <div className="briefing-toolbar">
                  <button
                    type="button"
                    className="vault-secondary-btn"
                    data-testid="briefing-mark-ai-read-btn"
                    onClick={handleMarkCurrentAiRead}
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />
                    将当前 {visibleList.length} 封标为 AI 已读（不改服务器状态）
                  </button>
                  {onOpenSubscriptions && (
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      data-testid="briefing-manage-subscriptions-btn"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenSubscriptions();
                      }}
                    >
                      管理订阅来源
                    </button>
                  )}
                  {onMarkMessagesRead && aiReadUnreadMsgs.length > 0 && (
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      data-testid="briefing-commit-read-btn"
                      onClick={() => void onMarkMessagesRead(aiReadUnreadMsgs)}
                    >
                      将这 {aiReadUnreadMsgs.length} 封同步标为已读
                    </button>
                  )}
                </div>

                {!onNotice && localNotice && (
                  <div className="briefing-notice" data-testid="briefing-notice">
                    <span>{localNotice}</span>
                    {lastCorrected && (
                      <button
                        type="button"
                        className="briefing-notice-action"
                        onClick={handleRememberSenderRule}
                      >
                        记住发件人规则
                      </button>
                    )}
                  </div>
                )}

                {visibleList.length === 0 ? (
                  <div className="briefing-empty-state">
                    <Inbox
                      size={24}
                      className="briefing-empty-state-icon"
                      aria-hidden="true"
                    />
                    <p className="briefing-empty-state-title">当前分类下没有邮件</p>
                  </div>
                ) : (
                  <div className="briefing-list">
                    {(expandedGroups.classify
                      ? visibleList
                      : visibleList.slice(0, CLASSIFY_PREVIEW_LIMIT)
                    ).map(({ msg, cls }) => {
                      const displaySubject = sanitizeDisplaySubject(msg.subject);
                      const sender = msg.from?.[0];
                      const displaySender = sanitizeDisplaySender(
                        sender?.name,
                        sender?.email,
                      );
                      const showInlineRemember =
                        Boolean(onNotice) && lastCorrected?.messageId === msg.id;
                      return (
                        <div key={msg.id} className="briefing-row">
                          <button
                            type="button"
                            className="briefing-row-main"
                            onClick={() => openOriginalMessage(msg)}
                          >
                            <span className="briefing-row-subject">
                              {displaySubject}
                            </span>
                            <span className="briefing-row-meta">
                              {displaySender} · {MAIL_CATEGORY_LABELS[cls.category]}（
                              {cls.reason}）
                            </span>
                          </button>
                          <div className="briefing-row-controls">
                            {showInlineRemember && (
                              <button
                                type="button"
                                className="briefing-remember-btn"
                                data-testid="briefing-remember-rule-btn"
                                onClick={handleRememberSenderRule}
                              >
                                记住发件人规则
                              </button>
                            )}
                            <select
                              className="settings-select briefing-cat-select"
                              aria-label={`修改分类 ${displaySubject}`}
                              value={cls.category}
                              onChange={(e) =>
                                handleCorrectCategory(
                                  msg,
                                  e.target.value as MailCategory,
                                )
                              }
                            >
                              {CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  只改这封：{MAIL_CATEGORY_LABELS[c]}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })}
                    {visibleList.length > CLASSIFY_PREVIEW_LIMIT && (
                      <button
                        type="button"
                        className="briefing-expand-btn"
                        onClick={() =>
                          setExpandedGroups((prev) => ({
                            ...prev,
                            classify: !prev.classify,
                          }))
                        }
                      >
                        {expandedGroups.classify
                          ? "收起"
                          : `展开其余 ${visibleList.length - CLASSIFY_PREVIEW_LIMIT} 封`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
