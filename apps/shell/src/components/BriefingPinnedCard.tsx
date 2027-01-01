import { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  Square,
} from "./icons";
import {
  formatBriefingClock,
  isBriefingCardCollapsed,
  setBriefingCardCollapsed,
  syncSnapshotWithTodos,
  type BriefingItem,
  type BriefingSnapshot,
} from "../briefingEngine";
import { formatRowTime } from "../time";
import type { MailTodo } from "../todoAndContacts";
import type { Account } from "../types";
import "../styles/briefing.css";

interface Props {
  snapshot: BriefingSnapshot | null;
  loading: boolean;
  todos: MailTodo[];
  accounts: Account[];
  multiAccount: boolean;
  onRefresh: () => void;
  onOpenFullModal: () => void;
  onToggleItemDone: (item: BriefingItem, nextDone: boolean) => void;
  onJumpToMessage: (target: { accountId: string; folderId: string; uid: number }) => void;
}

function accountShortLabel(account: Account | undefined, fallbackId: string): string {
  if (!account) return fallbackId;
  const label = account.displayName?.trim();
  if (label) return label;
  const at = account.email.indexOf("@");
  return at > 0 ? account.email.slice(0, at) : account.email;
}

/**
 * 收件箱顶部可折叠「今日简报」置顶卡片（Issue #89）：
 * - 独立挂载于 `<MessageList />` 上方，绝不混入邮件列表数组、不影响计数/全选/批量操作；
 * - 遵循 Apple / Google 极简风格：低对比中性底色、细腻边线、清晰信息层级；
 * - 勾选完成态与共享 `todos` 双向实时联动。
 */
export default function BriefingPinnedCard({
  snapshot,
  loading,
  todos,
  accounts,
  multiAccount,
  onRefresh,
  onOpenFullModal,
  onToggleItemDone,
  onJumpToMessage,
}: Props) {
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    isBriefingCardCollapsed(),
  );

  const accountById = useMemo(() => {
    const map: Record<string, Account> = {};
    for (const acc of accounts) {
      map[acc.id] = acc;
    }
    return map;
  }, [accounts]);

  const syncedSnapshot = useMemo(
    () => syncSnapshotWithTodos(snapshot, todos),
    [snapshot, todos],
  );

  const needReply = syncedSnapshot?.needReply ?? [];
  const dueToday = syncedSnapshot?.dueToday ?? [];
  const followUp = syncedSnapshot?.followUp ?? [];

  const needReplyCount = needReply.filter((i) => !i.done).length;
  const dueTodayCount = dueToday.filter((i) => !i.done).length;
  const followUpCount = followUp.filter((i) => !i.done).length;
  const totalItems = needReply.length + dueToday.length + followUp.length;

  const updatedLabel = syncedSnapshot
    ? formatBriefingClock(syncedSnapshot.generatedAt)
    : "--:--";

  const handleToggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      setBriefingCardCollapsed(next);
      return next;
    });
  };

  const renderSection = (title: string, items: BriefingItem[], testId: string) => {
    if (items.length === 0) return null;
    return (
      <div className="briefing-pinned-section" data-testid={testId}>
        <div className="briefing-pinned-section-head">
          <span className="briefing-pinned-section-title">{title}</span>
          <span className="briefing-pinned-section-count">
            {items.filter((i) => !i.done).length}
          </span>
        </div>
        <div className="briefing-pinned-rows">
          {items.map((item) => {
            const timeText = item.dueAt
              ? formatRowTime(item.dueAt)
              : formatRowTime(item.timeMs);
            return (
              <div
                key={item.key}
                className={
                  item.done
                    ? "briefing-pinned-row briefing-item-done"
                    : "briefing-pinned-row"
                }
                data-testid={`briefing-pinned-item-${item.key}`}
              >
                <button
                  type="button"
                  className="briefing-check-btn"
                  data-testid={`briefing-pinned-check-${item.key}`}
                  aria-label={
                    item.done
                      ? `取消完成：${item.subject}`
                      : `标记完成：${item.subject}`
                  }
                  aria-pressed={item.done}
                  onClick={() => onToggleItemDone(item, !item.done)}
                >
                  {item.done ? (
                    <CheckSquare size={15} aria-hidden="true" />
                  ) : (
                    <Square size={15} aria-hidden="true" />
                  )}
                </button>

                <div className="briefing-pinned-row-body">
                  <div className="briefing-pinned-row-title">{item.subject}</div>
                  <div className="briefing-pinned-row-meta">
                    <span className="briefing-pinned-row-sender">{item.sender}</span>
                    {timeText && (
                      <span
                        className={
                          item.overdue
                            ? "briefing-pinned-row-time briefing-pinned-row-overdue"
                            : "briefing-pinned-row-time"
                        }
                      >
                        {item.overdue ? `已逾期 · ${timeText}` : timeText}
                      </span>
                    )}
                    {multiAccount && item.accountId && (
                      <span className="briefing-account-pill">
                        {accountShortLabel(accountById[item.accountId], item.accountId)}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="briefing-origin-btn"
                  aria-label={`打开原信：${item.subject}`}
                  onClick={() =>
                    onJumpToMessage({
                      accountId: item.accountId,
                      folderId: item.folderId,
                      uid: item.uid,
                    })
                  }
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>原信</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <section
      className="briefing-pinned-card"
      data-testid="briefing-pinned-card"
      aria-label="今日简报置顶卡片"
    >
      <div className="briefing-pinned-head">
        <button
          type="button"
          className="briefing-pinned-summary-btn"
          data-testid="briefing-pinned-toggle"
          aria-expanded={!collapsed}
          onClick={handleToggleCollapse}
        >
          {collapsed ? (
            <ChevronRight size={14} className="briefing-pinned-chevron" aria-hidden="true" />
          ) : (
            <ChevronDown size={14} className="briefing-pinned-chevron" aria-hidden="true" />
          )}
          <span className="briefing-pinned-title">今日简报</span>
          <span className="briefing-pinned-counts" data-testid="briefing-pinned-counts">
            <span>需回复 {needReplyCount}</span>
            <span className="briefing-pinned-dot" aria-hidden="true">·</span>
            <span>今日到期 {dueTodayCount}</span>
            <span className="briefing-pinned-dot" aria-hidden="true">·</span>
            <span>待跟进 {followUpCount}</span>
          </span>
        </button>

        <div className="briefing-pinned-actions">
          <span className="briefing-pinned-updated" data-testid="briefing-pinned-updated">
            {loading ? "更新中…" : updatedLabel}
          </span>
          <button
            type="button"
            className="briefing-pinned-icon-btn"
            data-testid="briefing-pinned-refresh"
            aria-label="刷新今日简报"
            title="刷新今日简报"
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw
              size={13}
              className={loading ? "briefing-spin" : undefined}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            className="briefing-pinned-link-btn"
            data-testid="briefing-pinned-open-modal"
            onClick={onOpenFullModal}
          >
            完整简报
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="briefing-pinned-body" data-testid="briefing-pinned-body">
          {syncedSnapshot?.coverage.scopeLabel && (
            <div
              className="briefing-pinned-coverage"
              data-testid="briefing-pinned-coverage"
            >
              {syncedSnapshot.coverage.scopeLabel}
            </div>
          )}

          {syncedSnapshot?.lastError && (
            <div
              className="briefing-error-banner"
              role="alert"
              data-testid="briefing-pinned-error"
            >
              <div className="briefing-error-copy">
                <AlertCircle size={13} aria-hidden="true" />
                <span>更新失败（已保留上次结果）：{syncedSnapshot.lastError}</span>
              </div>
              <button
                type="button"
                className="briefing-error-retry"
                data-testid="briefing-pinned-retry"
                onClick={onRefresh}
              >
                重试
              </button>
            </div>
          )}

          {totalItems === 0 ? (
            <div className="briefing-pinned-empty" data-testid="briefing-pinned-empty">
              {loading && !syncedSnapshot
                ? "正在汇总今日收件箱…"
                : "今天暂无需要立即回复或跟进的邮件"}
            </div>
          ) : (
            <div className="briefing-pinned-sections">
              {renderSection("需要回复", needReply, "briefing-pinned-reply")}
              {renderSection("今天到期", dueToday, "briefing-pinned-due")}
              {renderSection("待跟进", followUp, "briefing-pinned-followup")}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
