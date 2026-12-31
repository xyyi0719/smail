import * as Dialog from "@radix-ui/react-dialog";
import { useRef } from "react";
import { CheckSquare, ExternalLink, Square, Trash2, X } from "lucide-react";
import { detectPlatform } from "./SettingsModal";
import type { MailTodo } from "../todoAndContacts";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  todos: MailTodo[];
  onToggleDone: (id: string) => void;
  onRemove: (id: string) => void;
  onJumpToMessage: (target: { accountId: string; folderId: string; uid: number }) => void;
}

/**
 * 邮件待办面板（#19）：
 * 查看从邮件转入的跟进事项，支持勾选完成、移除，以及一键回跳原邮件。
 */
export default function TodoModal({
  open,
  onOpenChange,
  todos,
  onToggleDone,
  onRemove,
  onJumpToMessage,
}: Props) {
  const pendingCount = todos.filter((t) => !t.done).length;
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

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-modal todo-modal"
          aria-describedby={undefined}
          data-testid="todo-modal"
          onCloseAutoFocus={(event) => {
            const skip = skipReturnFocusRef.current;
            skipReturnFocusRef.current = false;
            const opener = openerRef.current;
            openerRef.current = null;
            if (!skip && opener && opener.isConnected) {
              event.preventDefault();
              opener.focus();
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
                  在阅读邮件时点击顶部「加入待办」即可收藏至此，随时回跳原信处理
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
                <ul className="att-center-list">
                  {todos.map((item) => (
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
                        <div className="att-center-name">{item.title}</div>
                        <div className="att-center-meta">
                          <span>来自 {item.sender}</span>
                        </div>
                      </div>
                      <div className="att-center-actions">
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
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
