import { Check, CheckSquare, Layers, Paperclip } from "lucide-react";
import { buildFolderLayout } from "../folderOrder";
import type { Account, Folder } from "../types";
import { badgeToneForItem, formatBadgeCount, iconForLabel } from "./FolderNav";
import { AccountBrandIcon } from "./BrandLogo";

interface Props {
  accounts: Account[];
  folders: Folder[];
  accountId: string | null;
  folderId: string | null;
  starredActive?: boolean;
  unifiedInboxActive?: boolean;
  unifiedInboxCount?: number;
  counts?: Record<string, number>;
  todoCount?: number;
  onSelectAccount: (account: Account) => void;
  onSelectFolder: (folder: Folder) => void;
  onSelectStarred?: () => void;
  onSelectUnifiedInbox?: () => void;
  onOpenAttachments?: () => void;
  onOpenTodos?: () => void;
  onClose: () => void;
}

/**
 * 移动端「全部邮箱 ▾」的底部弹层：切账户 / 切文件夹。
 *
 * 移动端没有桌面侧栏（文件夹导航）也没有账户切换器——原来这些都挤在
 * 底部标签栏里，全新设计把标签栏换成了「首页 / 设置」的悬浮 dock，
 * 这两个入口就收进这个弹层。
 */
export default function MobileMailboxSheet({
  accounts,
  folders,
  accountId,
  folderId,
  starredActive = false,
  unifiedInboxActive = false,
  unifiedInboxCount = 0,
  counts,
  todoCount = 0,
  onSelectAccount,
  onSelectFolder,
  onSelectStarred,
  onSelectUnifiedInbox,
  onOpenAttachments,
  onOpenTodos,
  onClose,
}: Props) {
  const layout = buildFolderLayout(folders, null);
  const items = [...layout.primary, ...layout.other];

  return (
    <div
      className="mob-sheet-backdrop"
      data-testid="mailbox-sheet"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="mob-sheet"
        role="dialog"
        aria-label="邮箱与文件夹"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mob-sheet-handle" aria-hidden="true" />
        <h2 className="mob-sheet-title">邮箱与文件夹</h2>

        {accounts.length >= 2 && onSelectUnifiedInbox && (
          <section className="mob-sheet-section">
            <p className="mob-sheet-label">聚合视图</p>
            <button
              type="button"
              data-testid="mob-unified-inbox-btn"
              data-badge-tone="inbox"
              data-has-count={unifiedInboxCount > 0 ? "true" : undefined}
              className={
                unifiedInboxActive ? "mob-sheet-item mob-sheet-item-active" : "mob-sheet-item"
              }
              aria-current={unifiedInboxActive ? "page" : undefined}
              onClick={onSelectUnifiedInbox}
            >
              <span className="mob-sheet-item-main">
                <Layers
                  size={16}
                  strokeWidth={1.9}
                  className="mob-sheet-item-icon"
                  aria-hidden="true"
                />
                <span className="mob-sheet-item-text">所有收件箱</span>
              </span>
              <span className="mob-sheet-item-meta">
                {unifiedInboxCount > 0 && (
                  <span
                    className="mob-sheet-item-count folder-link-count folder-link-count-inbox"
                    data-badge-tone="inbox"
                    aria-label={`${unifiedInboxCount} 封`}
                  >
                    {formatBadgeCount(unifiedInboxCount)}
                  </span>
                )}
                {unifiedInboxActive && (
                  <Check size={16} className="mob-sheet-item-check" aria-hidden="true" />
                )}
              </span>
            </button>
          </section>
        )}

        {accounts.length > 1 && (
          <section className="mob-sheet-section">
            <p className="mob-sheet-label">邮箱</p>
            {accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                className={
                  account.id === accountId ? "mob-sheet-item mob-sheet-item-active" : "mob-sheet-item"
                }
                onClick={() => onSelectAccount(account)}
              >
                <span className="mob-sheet-item-main">
                  <AccountBrandIcon
                    account={account}
                    size={20}
                    className="mob-sheet-account-brand"
                  />
                  <span className="mob-sheet-item-text">{account.email}</span>
                </span>
                {account.id === accountId && (
                  <Check size={16} className="mob-sheet-item-check" aria-hidden="true" />
                )}
              </button>
            ))}
          </section>
        )}

        <section className="mob-sheet-section">
          <p className="mob-sheet-label">文件夹</p>
          {items.map((item) => {
            const Icon = iconForLabel(item.label);
            const tone = badgeToneForItem(item);
            const active = unifiedInboxActive
              ? false
              : item.kind === "starred"
                ? starredActive
                : !starredActive && item.folder.id === folderId;
            const count = counts?.[item.id];
            return (
              <button
                key={item.id}
                type="button"
                data-badge-tone={tone}
                className={active ? "mob-sheet-item mob-sheet-item-active" : "mob-sheet-item"}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  if (item.kind === "starred") {
                    onSelectStarred?.();
                  } else {
                    onSelectFolder(item.folder);
                  }
                }}
              >
                <span className="mob-sheet-item-main">
                  <Icon
                    size={16}
                    strokeWidth={1.9}
                    className="mob-sheet-item-icon"
                    aria-hidden="true"
                  />
                  <span className="mob-sheet-item-text">{item.label}</span>
                </span>
                <span className="mob-sheet-item-meta">
                  {count !== undefined && count > 0 && (
                    <span
                      className={`mob-sheet-item-count folder-link-count folder-link-count-${tone}`}
                      data-badge-tone={tone}
                    >
                      {formatBadgeCount(count)}
                    </span>
                  )}
                  {active && (
                    <Check size={16} className="mob-sheet-item-check" aria-hidden="true" />
                  )}
                </span>
              </button>
            );
          })}
        </section>

        {(onOpenAttachments || onOpenTodos) && (
          <section className="mob-sheet-section">
            <p className="mob-sheet-label">效率工具</p>
            {onOpenAttachments && (
              <button
                type="button"
                className="mob-sheet-item"
                data-testid="mob-attachment-center-btn"
                onClick={onOpenAttachments}
              >
                <span className="mob-sheet-item-main">
                  <Paperclip
                    size={16}
                    strokeWidth={1.9}
                    className="mob-sheet-item-icon"
                    aria-hidden="true"
                  />
                  <span className="mob-sheet-item-text">全部附件</span>
                </span>
              </button>
            )}
            {onOpenTodos && (
              <button
                type="button"
                className="mob-sheet-item"
                data-testid="mob-todo-center-btn"
                onClick={onOpenTodos}
              >
                <span className="mob-sheet-item-main">
                  <CheckSquare
                    size={16}
                    strokeWidth={1.9}
                    className="mob-sheet-item-icon"
                    aria-hidden="true"
                  />
                  <span className="mob-sheet-item-text">待办事项</span>
                </span>
                {todoCount > 0 && (
                  <span className="mob-sheet-item-meta">
                    <span
                      className="mob-sheet-item-count folder-link-count folder-link-count-neutral"
                      aria-label={`${todoCount} 项`}
                    >
                      {formatBadgeCount(todoCount)}
                    </span>
                  </span>
                )}
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
