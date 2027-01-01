import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, Inbox, ListTodo, X } from "./icons";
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
import type { MailTodo } from "../todoAndContacts";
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
  onJumpToMessage?: (target: { accountId: string; folderId: string; uid: number }) => void;
  onMarkMessagesRead?: (msgs: Message[]) => void | Promise<void>;
  onOpenSubscriptions?: () => void;
  onNotice?: (notice: Notice) => void;
}

type TimeRange = "today" | "7d" | "all";
type AccountScope = "current" | "all";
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

function formatUpdatedClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * 首页「今日简报与智能分类」（#99 / #100 / #101）：
 * - 克制极简顶部栏：纯文字标题、Apple 风格轻量分段控制器与淡灰更新时间；
 * - 直角平直底栏双页签：「今日重点」与「智能分类」；
 * - 空态仅保留唯一一个大留白居中提示，不重复堆叠摘要横幅；
 * - 操作提醒优先通过 `onNotice` 外抛至全局气泡，不在弹窗内插入横条。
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
  onJumpToMessage,
  onMarkMessagesRead,
  onOpenSubscriptions,
  onNotice,
}: Props) {
  const mac = detectPlatform() === "macos";
  const [activeTab, setActiveTab] = useState<BriefingTab>("focus");
  const [timeRange, setTimeRange] = useState<TimeRange>("all");
  const [accountScope, setAccountScope] = useState<AccountScope>("current");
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

  const updatedLabel = useMemo(() => formatUpdatedClock(new Date()), [open, messages.length]);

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

  // 严格先按「账号范围」与「时间范围」过滤全量列表，再进行分类与统计。
  const scopedMessages = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const cutoff7d = now.getTime() - 7 * 86_400_000;

    return messages
      .filter((msg) => {
        if (accountScope === "current" && accountId && msg.accountId && msg.accountId !== accountId) {
          return false;
        }
        if (timeRange !== "all") {
          const ts = pickTime(msg.dateSent, msg.internalDate) ?? 0;
          if (timeRange === "today" && ts < startOfToday) return false;
          if (timeRange === "7d" && ts < cutoff7d) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (pickTime(b.dateSent, b.internalDate) ?? 0) -
          (pickTime(a.dateSent, a.internalDate) ?? 0),
      );
  }, [messages, accountScope, accountId, timeRange]);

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

    return todos
      .filter((todo) => {
        if (todo.done) return false;
        if (accountScope === "current" && accountId && todo.accountId !== accountId) {
          return false;
        }
        return typeof todo.dueAt === "number" && todo.dueAt <= endOfToday;
      })
      .map((todo) => ({
        todo,
        overdue: typeof todo.dueAt === "number" && todo.dueAt < startOfToday,
      }))
      .sort((a, b) => (a.todo.dueAt ?? 0) - (b.todo.dueAt ?? 0));
  }, [todos, accountScope, accountId]);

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

  const summarySentence = useMemo(() => {
    const parts: string[] = [];
    if (needReplyAll.length > 0) parts.push(`${needReplyAll.length} 封待回复`);
    if (dueTodayAll.length > 0) parts.push(`${dueTodayAll.length} 项今天到期`);
    if (importantAll.length > 0) parts.push(`${importantAll.length} 条重要提醒`);

    const rangeLabel =
      timeRange === "today" ? "今天" : timeRange === "7d" ? "近 7 天" : "当前范围内";
    if (parts.length === 0) {
      return `${rangeLabel}暂无需要优先处理的重点事项，可以安心浏览「智能分类」。`;
    }
    return `${rangeLabel}有 ${parts.join("、")}，建议按顺序优先处理。`;
  }, [needReplyAll.length, dueTodayAll.length, importantAll.length, timeRange]);

  const focusTotal = needReplyAll.length + dueTodayAll.length + importantAll.length;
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
    const found = messages.find((m) => m.id === todo.messageId);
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

  const renderMessageFocusRow = (msg: Message, extraTag?: string) => {
    const rawSubject = msg.subject;
    const garbled = hasGarbledReplacement(rawSubject);
    const displaySubject = sanitizeDisplaySubject(rawSubject);
    const sender = msg.from?.[0];
    const displaySender = sanitizeDisplaySender(sender?.name, sender?.email);
    const rowTime = formatRowTime(pickTime(msg.dateSent, msg.internalDate));

    return (
      <div key={msg.id} className="briefing-focus-row">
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
            {displaySender} · {rowTime}
            {extraTag && <span className="briefing-focus-tag">{extraTag}</span>}
          </span>
        </button>
        <button
          type="button"
          className="list-action-btn briefing-row-action"
          onClick={() => onAddTodo(msg)}
        >
          <ListTodo size={12} aria-hidden="true" />
          转待办
        </button>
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
              <div className="briefing-segmented" role="group" aria-label="时间范围">
                {(
                  [
                    ["today", "今日"],
                    ["7d", "近 7 天"],
                    ["all", "全部"],
                  ] as Array<[TimeRange, string]>
                ).map(([value, label]) => (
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
                    data-testid="briefing-scope-all"
                    className={
                      accountScope === "all"
                        ? "briefing-seg-btn briefing-seg-btn-active"
                        : "briefing-seg-btn"
                    }
                    onClick={() => setAccountScope("all")}
                  >
                    全部邮箱
                  </button>
                </div>
              )}

              <span className="briefing-updated">更新于 {updatedLabel}</span>

              {!mac && (
                <Dialog.Close className="settings-close" aria-label="关闭今日简报">
                  <X size={16} aria-hidden="true" />
                </Dialog.Close>
              )}
            </div>
          </header>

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
                    {/* 仅存在重点事项时渲染克制的无框自然摘要 */}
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
                              {needReplyAll.length}
                            </span>
                          </h4>
                        </div>
                        {replyPreview.map(({ msg }) =>
                          renderMessageFocusRow(
                            msg,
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
                              {dueTodayAll.length}
                            </span>
                          </h4>
                        </div>
                        {duePreview.map(({ todo, overdue }) => (
                          <div key={todo.id} className="briefing-focus-row">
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
                        ))}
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
                              {importantAll.length}
                            </span>
                          </h4>
                        </div>
                        {importantPreview.map(({ msg, cls }) =>
                          renderMessageFocusRow(msg, MAIL_CATEGORY_LABELS[cls.category]),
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

                {/* 空分组收起成极简单行 */}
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
                {/* 分类筛选胶囊（默认隐藏零计数） */}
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

                {/* 工具栏：AI 已读标记、订阅管理、同步标为已读（显式影响封数） */}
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

                {/* 分类明细与纠错 */}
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
