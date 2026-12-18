import {
  Inbox,
  Star,
  Send,
  FileText,
  Archive,
  Trash2,
  PenLine,
  Settings,
  Folder as FolderIcon,
} from "lucide-react";
import type { Account, Folder } from "../types";
import { PROVIDER_LABELS } from "../types";
import { avatarHue } from "../avatar";

/**
 * 桌面侧栏（WaftMail 的三层平面之一）：账户标题 + 副标题、写邮件、文件夹、
 * 账户与设置。
 *
 * ## 为什么从图标轨改回文字（2026-11 的结论，保留）
 *
 * 认图标比认文字慢，而文件夹是低频切换、名称又各不相同的入口——恰恰最需要文字。
 *
 * ## 这一版加了什么（2026-12-18）
 *
 * * 顶部是**账户名 + 「N 账号 · M 未读」**（WaftMail 的头部形态）。
 * * 文件夹右侧显示**当前文件夹的封数**（只有选中的那个有数——我们没有
 *   其它文件夹的未读统计，不编造）。
 * * 底部是账户列表（彩色圆点 + 邮箱）与「账户与设置」入口：账户切换从
 *   顶栏搬到这里，顶栏因此可以整个去掉。
 */
export default function FolderNav({
  title,
  subtitle,
  folders,
  selectedId,
  counts,
  onSelect,
  onCompose,
  composeDisabled,
  accounts,
  accountId,
  onSelectAccount,
  onOpenSettings,
}: {
  title: string;
  subtitle: string;
  folders: Folder[];
  selectedId: string | null;
  /** 文件夹 id → 封数（只给选中的那个传）。 */
  counts?: Record<string, number>;
  onSelect: (folder: Folder) => void;
  onCompose: () => void;
  composeDisabled: boolean;
  accounts: Account[];
  accountId: string | null;
  onSelectAccount: (account: Account) => void;
  onOpenSettings: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <h1 className="sidebar-title">{title}</h1>
        <p className="sidebar-sub">{subtitle}</p>
      </div>

      <button
        type="button"
        className="compose-button"
        onClick={onCompose}
        disabled={composeDisabled}
        title={composeDisabled ? "先添加一个账户" : "写邮件"}
      >
        <PenLine size={17} strokeWidth={2} />
        <span>写邮件</span>
      </button>

      <nav className="folder-nav" aria-label="文件夹">
        {folders.map((folder) => {
          const Icon = iconFor(folder);
          const active = folder.id === selectedId;
          const count = counts?.[folder.id];
          return (
            <button
              key={folder.id}
              type="button"
              className={active ? "folder-link folder-link-active" : "folder-link"}
              onClick={() => onSelect(folder)}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={17} strokeWidth={1.9} aria-hidden="true" />
              <span className="folder-link-label">{folder.name}</span>
              {count !== undefined && count > 0 && (
                <span className="folder-link-count">{count}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            className={
              account.id === accountId ? "account-row account-row-active" : "account-row"
            }
            // 无障碍名带「切换到」前缀：设置抽屉里的账户按钮也叫邮箱，
            // 两个同名控件会让读屏与测试都分不清（单元测试脚手架会报 multiple）。
            aria-label={`切换到 ${account.email}`}
            aria-current={account.id === accountId ? "true" : undefined}
            title={account.email}
            onClick={() => onSelectAccount(account)}
          >
            <span
              className="account-dot"
              aria-hidden="true"
              style={{ background: `var(--avatar-${avatarHue(account.email)}-ink)` }}
            />
            <span className="account-row-label">
              {PROVIDER_LABELS[account.provider] ?? account.provider} · {account.email}
            </span>
          </button>
        ))}
        <button
          type="button"
          className="sidebar-settings"
          data-testid="settings-toggle"
          aria-label="账户与设置"
          onClick={onOpenSettings}
        >
          <Settings size={16} strokeWidth={1.9} aria-hidden="true" />
          <span>账户与设置</span>
        </button>
      </div>
    </aside>
  );
}

/**
 * 按文件夹名挑图标。
 *
 * 认得出的用专用图标，用户自建文件夹统一用 `FolderIcon`——**不按名字猜**，
 * 猜错比统一更难理解。
 */
function iconFor(folder: Folder) {
  const name = folder.name.toLowerCase();
  if (name.includes("收件") || name === "inbox") return Inbox;
  if (name.includes("星")) return Star;
  if (name.includes("已发送") || name.includes("sent")) return Send;
  if (name.includes("草稿") || name.includes("draft")) return FileText;
  if (name.includes("归档") || name.includes("archive")) return Archive;
  if (name.includes("垃圾") || name.includes("trash") || name.includes("删除")) return Trash2;
  return FolderIcon;
}
