import { Check } from "lucide-react";
import type { Account, Folder } from "../types";
import { defaultFolderRank, displayFolderName } from "../folderOrder";
import { iconForLabel } from "./FolderNav";

interface Props {
  accounts: Account[];
  folders: Folder[];
  accountId: string | null;
  folderId: string | null;
  onSelectAccount: (account: Account) => void;
  onSelectFolder: (folder: Folder) => void;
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
  onSelectAccount,
  onSelectFolder,
  onClose,
}: Props) {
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
                <span className="mob-sheet-item-text">{account.email}</span>
                {account.id === accountId && (
                  <Check size={16} className="mob-sheet-item-check" aria-hidden="true" />
                )}
              </button>
            ))}
          </section>
        )}

        <section className="mob-sheet-section">
          <p className="mob-sheet-label">文件夹</p>
          {folders.map((folder) => {
            const label = displayFolderName(folder);
            const Icon = iconForLabel(label);
            const active = folder.id === folderId;
            const rank = defaultFolderRank(folder);
            const tone =
              rank === 0 ? "inbox" : rank === 1 ? "starred" : rank === 3 ? "alert" : "neutral";
            return (
              <button
                key={folder.id}
                type="button"
                data-badge-tone={tone}
                className={active ? "mob-sheet-item mob-sheet-item-active" : "mob-sheet-item"}
                onClick={() => onSelectFolder(folder)}
              >
                <span className="mob-sheet-item-main">
                  <Icon
                    size={16}
                    strokeWidth={1.9}
                    className="mob-sheet-item-icon"
                    aria-hidden="true"
                  />
                  <span className="mob-sheet-item-text">{label}</span>
                </span>
                {active && (
                  <Check size={16} className="mob-sheet-item-check" aria-hidden="true" />
                )}
              </button>
            );
          })}
        </section>
      </div>
    </div>
  );
}
