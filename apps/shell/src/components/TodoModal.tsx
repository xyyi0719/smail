import * as Dialog from "@radix-ui/react-dialog";
import { useMemo, useRef } from "react";
import { Calendar, CheckSquare, Clock, ExternalLink, Square, Trash2, X } from "./icons";
import { detectPlatform } from "./SettingsModal";
import {
  buildReminderIcs,
  computeSnoozeTimestamp,
  groupTodosByTimeBucket,
} from "../efficiency";
import { showToast } from "../toast";
import { updateTodoItem, type MailTodo } from "../todoAndContacts";
import {
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
} from "../headerSanitizer";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  todos: MailTodo[];
  onToggleDone: (id: string) => void;
  onRemove: (id: string) => void;
  onJumpToMessage: (target: { accountId: string; folderId: string; uid: number }) => void;
  onTodosChange?: (next: MailTodo[]) => void;
}

/**
 * 邮件待办、稍后处理与提醒中心（#19 / #27）：
 * - 按「已逾期 / 今天 / 接下来 / 等待回复 / 已完成」清晰分组；
 * - 支持一键延期（今晚 / 明天 / 下个工作日）、导出 Apple 提醒事项（.ics）及回跳原信。
 */
export default function TodoModal({
  open,
  onOpenChange,
  todos,
  onToggleDone,
  onRemove,
  onJumpToMessage,
  onTodosChange,
}: Props) {
  const pendingCount = todos.filter((t) => !t.done).length;
  const grouped = useMemo(() => groupTodosByTimeBucket(todos), [todos]);
  const isMac = detectPlatform() === "macos";
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const skipReturnFocusRef = useRef(false);

  if (open && !wasOpenRef.current) {
    skipReturnFocusRef.current = false;
    openerRef.current =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
  }
  wasOpenRef.current = open;

  const handleSnooze = (id: string, preset: "tonight" | "tomorrow" | "next_workday") => {
    const dueAt = computeSnoozeTimestamp(preset);
    const next = updateTodoItem(id, { dueAt, kind: "snooze" });
    onTodosChange?.(next);
    const label =
      preset === "tonight" ? "今晚 20:00" : preset === "tomorrow" ? "明早 09:00" : "下个工作日 09:00";
    showToast({
      kind: "ok",
      text: `已延期至 ${label} 提醒处理。`,
      id: "todo-notice",
      testId: "todo-notice",
    });
  };

  const handleExportReminder = (item: MailTodo) => {
    const ics = buildReminderIcs(item);
    try {
      const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `smail-todo-${item.id}.ics`;
      a.click();
      URL.revokeObjectURL(url);
      showToast({
        kind: "ok",
        text: "已生成提醒事项 .ics 文件，可在 Apple 提醒事项或日历中打开导入。",
        id: "todo-notice",
        testId: "todo-notice",
      });
    } catch {
      showToast({
        kind: "info",
        text: "已生成 VTODO 提醒内容。",
        id: "todo-notice",
        testId: "todo-notice",
      });
    }
  };

  const renderSection = (label: string, items: MailTodo[]) => {
    if (items.length === 0) return null;
    return (
      <div className="settings-block" key={label}>
        <h4 className="settings-group-label">
          {label}（{items.length}）
        </h4>
        <ul className="att-center-list">
          {items.map((item) => (
            <li
              key={item.id}
              className={item.done ? "att-center-row todo-row-done" : "att-center-row"}
            >
              <button
                type="button"
                className="todo-check-btn"
                aria-label={item.done ? "标记为未完成" : "标记为已完成"}
                aria-pressed={item.done}
                onClick={() => onToggleDone(item.id)}
              >
                {item.done ? (
                  <CheckSquare size={17} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <Square size={17} strokeWidth={2} aria-hidden="true" />
                )}
              </button>
              <div className="att-center-info">
                <div className="att-center-name">
                  {sanitizeDisplaySubject(item.title, "（无主题邮件）")}
                </div>
                <div className="att-center-meta">
                  <span>来自 {sanitizeDisplaySender(item.sender, null)}</span>
                  {item.dueAt && (
                    <span> · {new Date(item.dueAt).toLocaleString()}</span>
                  )}
                </div>
              </div>
              <div className="att-center-actions">
                {!item.done && (
                  <>
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      title="稍后处理：延期至明早 9 点"
                      onClick={() => handleSnooze(item.id, "tomorrow")}
                    >
                      <Clock size={13} aria-hidden="true" />
                      明早
                    </button>
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      title="导出至 Apple 提醒事项 / 日历"
                      onClick={() => handleExportReminder(item)}
                    >
                      <Calendar size={13} aria-hidden="true" />
                      提醒事项
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="vault-secondary-btn"
                  onClick={() => {
                    skipReturnFocusRef.current = true;
                    onOpenChange(false);
                    onJumpToMessage({
                      accountId: item.accountId,
                      folderId: item.folderId,
                      uid: item.uid,
                    });
                  }}
                >
                  <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                  原信
                </button>
                <button
                  type="button"
                  className="settings-inline-icon-btn"
                  aria-label={`移除待办 ${item.title}`}
                  title="移除待办"
                  onClick={() => onRemove(item.id)}
                >
                  <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-modal todo-modal"
          aria-describedby={undefined}
          data-testid="todo-modal"
          onOpenAutoFocus={(event) => {
            if (typeof window !== "undefined" && window.innerWidth <= 760) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            const skip = skipReturnFocusRef.current;
            skipReturnFocusRef.current = false;
            const opener = openerRef.current;
            openerRef.current = null;
            if (!skip && opener && opener.isConnected) {
              event.preventDefault();
              opener.focus({ preventScroll: true });
            }
          }}
        >
          <div className="settings-main">
            <header
              className={isMac ? "settings-head settings-head-mac-close" : "settings-head"}
            >
              {isMac && (
                <Dialog.Close
                  className="settings-mac-close"
                  data-testid="todo-mac-close"
                  aria-label="关闭待办"
                >
                  <X size={8} strokeWidth={3} aria-hidden="true" />
                </Dialog.Close>
              )}
              <div className="settings-head-copy">
                <Dialog.Title className="settings-title">
                  待办事项{pendingCount > 0 ? `（${pendingCount} 项未完成）` : ""}
                </Dialog.Title>
                <p className="settings-subtitle">
                  按已逾期 / 今天 / 接下来 / 等待回复分组管理，支持一键延期与导出提醒事项
                </p>
              </div>
              {!isMac && (
                <Dialog.Close
                  className="settings-close"
                  data-testid="todo-close"
                  aria-label="关闭待办"
                >
                  <X size={16} strokeWidth={2} aria-hidden="true" />
                </Dialog.Close>
              )}
            </header>

            <div className="settings-body">
              {todos.length === 0 ? (
                <div className="att-center-empty">
                  <CheckSquare size={26} strokeWidth={1.6} aria-hidden="true" />
                  <p>暂无邮件待办</p>
                </div>
              ) : (
                <>
                  {renderSection("已逾期", grouped.overdue)}
                  {renderSection("今天", grouped.today)}
                  {renderSection("接下来", grouped.upcoming)}
                  {renderSection("等待回复", grouped.waitingReply)}
                  {renderSection("已完成", grouped.done)}
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
