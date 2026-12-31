import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, ListTodo, Sparkle, X } from "./icons";
import {
  MAIL_CATEGORY_LABELS,
  addSenderCategoryRule,
  classifyMessage,
  loadAiReadIds,
  loadCategoryRules,
  loadManualCategoryOverrides,
  markAiReadIds,
  setManualCategoryOverride,
  type MailCategory,
} from "../mailClassifier";
import { detectPlatform } from "./SettingsModal";
import { isUnread, type Message } from "../types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string | null;
  messages: Message[];
  onOpenMessage: (msg: Message) => void;
  onAddTodo: (msg: Message) => void;
  onMarkMessagesRead?: (msgs: Message[]) => void | Promise<void>;
  onOpenSubscriptions?: () => void;
}

const CATEGORIES: MailCategory[] = [
  "personal",
  "transaction",
  "notification",
  "subscription",
  "promotion",
  "uncategorized",
];

/**
 * 首页「今日简报与智能分类」（#15 + #16）：
 * - 汇总需要回复、重要通知/交易与可稍后看的分类卡片，点任意结论直接定位原信；
 * - 支持「AI 已读」本地标记（看简报不改服务器未读数），并提供显式确认范围的批量标为已读；
 * - 支持点击任意邮件纠错分类（「只改这封」或「以后也这样分」），手动纠错永不被重跑覆盖。
 */
export default function HomeBriefingModal({
  open,
  onOpenChange,
  accountId,
  messages,
  onOpenMessage,
  onAddTodo,
  onMarkMessagesRead,
  onOpenSubscriptions,
}: Props) {
  const mac = detectPlatform() === "macos";
  const [selectedCategory, setSelectedCategory] = useState<MailCategory | "all">("all");
  const [onlyAiReadUnread, setOnlyAiReadUnread] = useState(false);
  const [aiReadIds, setAiReadIds] = useState<Set<string>>(() => loadAiReadIds());
  const [overrides, setOverrides] = useState(() => loadManualCategoryOverrides());
  const [rules, setRules] = useState(() => loadCategoryRules());
  const [notice, setNotice] = useState<string | null>(null);

  const classified = useMemo(
    () =>
      messages.map((msg) => ({
        msg,
        cls: classifyMessage(msg, { accountId, rules, overrides }),
      })),
    [messages, accountId, rules, overrides],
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

  const needReply = useMemo(
    () =>
      classified
        .filter((i) => i.cls.category === "personal" && isUnread(i.msg))
        .slice(0, 5),
    [classified],
  );

  const importantChanges = useMemo(
    () =>
      classified
        .filter(
          (i) =>
            (i.cls.category === "transaction" || i.cls.category === "notification") &&
            isUnread(i.msg),
        )
        .slice(0, 5),
    [classified],
  );

  const visibleList = useMemo(
    () =>
      classified.filter((i) => {
        if (selectedCategory !== "all" && i.cls.category !== selectedCategory) {
          return false;
        }
        if (onlyAiReadUnread && !(aiReadIds.has(i.msg.id) && isUnread(i.msg))) {
          return false;
        }
        return true;
      }),
    [classified, selectedCategory, onlyAiReadUnread, aiReadIds],
  );

  const aiReadUnreadMsgs = useMemo(
    () => messages.filter((m) => aiReadIds.has(m.id) && isUnread(m)),
    [messages, aiReadIds],
  );

  const handleMarkCurrentAiRead = () => {
    const ids = visibleList.map((i) => i.msg.id);
    const next = markAiReadIds(ids);
    setAiReadIds(new Set(next));
    setNotice(
      `已将当前 ${ids.length} 封标记为「AI 已读」（本地标记，未改动服务器未读状态）。`,
    );
  };

  const handleCorrectCategory = (
    msg: Message,
    category: MailCategory,
    alwaysForSender: boolean,
  ) => {
    const nextOverrides = setManualCategoryOverride(msg.id, category);
    setOverrides(nextOverrides);
    if (alwaysForSender && msg.from?.[0]?.email) {
      setRules(addSenderCategoryRule(msg.from[0].email, category));
      setNotice(`已归类为「${MAIL_CATEGORY_LABELS[category]}」并记住发件人规则。`);
    } else {
      setNotice(`已仅将此封邮件改归为「${MAIL_CATEGORY_LABELS[category]}」。`);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="shortcuts-dialog briefing-dialog"
          aria-describedby={undefined}
          data-testid="home-briefing-modal"
        >
          <header className={mac ? "shortcuts-head shortcuts-head-mac" : "shortcuts-head"}>
            {mac && (
              <Dialog.Close
                className="settings-mac-close"
                aria-label="关闭今日简报"
              >
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <Dialog.Title className="shortcuts-title">
              <Sparkle size={16} weight="duotone" aria-hidden="true" />
              <span>今日邮件简报与智能分类</span>
            </Dialog.Title>
            {!mac && (
              <Dialog.Close className="settings-close" aria-label="关闭今日简报">
                <X size={16} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>

          <div className="briefing-body">
            {/* 汇总摘要卡片 */}
            <div className="briefing-summary-grid">
              <section className="briefing-card">
                <h4>需要回复 · {needReply.length}</h4>
                {needReply.length === 0 ? (
                  <p className="briefing-muted">当前无待回复往来邮件</p>
                ) : (
                  needReply.map(({ msg }) => (
                    <div key={msg.id} className="briefing-item">
                      <span className="briefing-item-subject">
                        {msg.subject || "（无主题）"}
                      </span>
                      <div className="briefing-item-ops">
                        <button
                          type="button"
                          className="list-action-btn"
                          onClick={() => {
                            onOpenMessage(msg);
                            onOpenChange(false);
                          }}
                        >
                          查看原信
                        </button>
                        <button
                          type="button"
                          className="list-action-btn"
                          onClick={() => onAddTodo(msg)}
                        >
                          <ListTodo size={12} aria-hidden="true" />
                          转待办
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </section>

              <section className="briefing-card">
                <h4>交易与重要提醒 · {importantChanges.length}</h4>
                {importantChanges.length === 0 ? (
                  <p className="briefing-muted">暂无新的交易或安全通知</p>
                ) : (
                  importantChanges.map(({ msg }) => (
                    <div key={msg.id} className="briefing-item">
                      <span className="briefing-item-subject">
                        {msg.subject || "（无主题）"}
                      </span>
                      <button
                        type="button"
                        className="list-action-btn"
                        onClick={() => {
                          onOpenMessage(msg);
                          onOpenChange(false);
                        }}
                      >
                        查看原信
                      </button>
                    </div>
                  ))
                )}
              </section>
            </div>

            {/* 分类入口与 AI 已读栏 */}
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
              {CATEGORIES.map((cat) => (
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
                将当前列表标为 AI 已读（不改服务器状态）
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

            {notice && (
              <p className="briefing-notice" data-testid="briefing-notice">
                {notice}
              </p>
            )}

            {/* 分类明细与纠错 */}
            <div className="briefing-list">
              {visibleList.slice(0, 30).map(({ msg, cls }) => (
                <div key={msg.id} className="briefing-row">
                  <button
                    type="button"
                    className="briefing-row-main"
                    onClick={() => {
                      onOpenMessage(msg);
                      onOpenChange(false);
                    }}
                  >
                    <span className="briefing-row-subject">
                      {msg.subject || "（无主题）"}
                    </span>
                    <span className="briefing-row-meta">
                      {msg.from?.[0]?.name || msg.from?.[0]?.email || "未知发件人"} ·{" "}
                      {MAIL_CATEGORY_LABELS[cls.category]}（{cls.reason}）
                    </span>
                  </button>
                  <select
                    className="settings-select briefing-cat-select"
                    aria-label={`修改分类 ${msg.subject || msg.id}`}
                    value={cls.category}
                    onChange={(e) =>
                      handleCorrectCategory(
                        msg,
                        e.target.value as MailCategory,
                        false,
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
              ))}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
