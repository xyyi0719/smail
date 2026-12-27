import {
  AlertCircle,
  Archive,
  FileText,
  Folder as FolderIcon,
  Inbox,
  Keyboard,
  PenLine,
  RefreshCw,
  Send,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import type { Account, Folder, SyncState } from "../types";
import { PROVIDER_SHORT_LABELS } from "../types";
import { avatarHue } from "../avatar";

/**
 * 桌面左侧导航栏（240px）：当前账户头部、写邮件主按钮、文件夹列表、
 * 账户快速切换（含实时同步状态指示）与设置 / 快捷键入口。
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
  syncStates,
  syncErrors,
  onSelectAccount,
  onOpenSettings,
  onOpenAccountSettings,
  onOpenShortcuts,
}: {
  title: string;
  subtitle: string;
  folders: Folder[];
  selectedId: string | null;
  counts?: Record<string, number>;
  onSelect: (folder: Folder) => void;
  onCompose: () => void;
  composeDisabled: boolean;
  accounts: Account[];
  accountId: string | null;
  syncStates?: Record<string, SyncState>;
  syncErrors?: Record<string, string>;
  onSelectAccount: (account: Account) => void;
  onOpenSettings: () => void;
  onOpenAccountSettings?: (account: Account) => void;
  onOpenShortcuts?: () => void;
}) {
  const activeSyncState = accountId ? syncStates?.[accountId] : undefined;
  const activeAccount = accounts.find((one) => one.id === accountId) ?? null;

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
        title={composeDisabled ? "先添加一个账户" : "写邮件（c）"}
      >
        <PenLine size={16} strokeWidth={2} aria-hidden="true" />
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
              <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
              <span className="folder-link-label">{folder.name}</span>
              {count !== undefined && count > 0 && (
                <span className="folder-link-count">{count}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        {accounts.map((account) => {
          const state = syncStates?.[account.id];
          const err = syncErrors?.[account.id];
          const isSyncing =
            state === "connecting" || state === "authenticating" || state === "syncing";
          const isReconnecting = state === "reconnecting";
          const isAlert = state === "reauth_required" || state === "failed";

          return (
            <button
              key={account.id}
              type="button"
              className={
                account.id === accountId
                  ? "sidebar-account-row sidebar-account-row-active"
                  : "sidebar-account-row"
              }
              aria-label={`切换到 ${account.email}`}
              aria-current={account.id === accountId ? "true" : undefined}
              title={err ? `${account.email}：${err}` : account.email}
              onClick={() => onSelectAccount(account)}
            >
              <span
                className="sidebar-account-dot"
                aria-hidden="true"
                style={{ background: `var(--avatar-${avatarHue(account.email)}-ink)` }}
              />
              <span className="sidebar-account-label">
                {formatAccountCompact(account)}
              </span>
              {isSyncing && (
                <span className="sidebar-sync-indicator" title="同步中">
                  <RefreshCw
                    size={12}
                    strokeWidth={2}
                    className="spin sidebar-sync-spin"
                    aria-label="同步中"
                  />
                </span>
              )}
              {isReconnecting && (
                <span className="sidebar-sync-indicator" title="重连中">
                  <span className="sidebar-sync-warn-dot" aria-label="重连中" />
                </span>
              )}
              {isAlert && (
                <span
                  className="sidebar-sync-indicator"
                  title={
                    state === "reauth_required"
                      ? "授权码已失效，请重新填写"
                      : err || "同步失败"
                  }
                >
                  <AlertCircle
                    size={13}
                    strokeWidth={2}
                    className="sidebar-sync-alert"
                    aria-label={state === "reauth_required" ? "需要重新授权" : "同步失败"}
                  />
                </span>
              )}
            </button>
          );
        })}

        {activeAccount && activeSyncState === "reauth_required" && (
          <button
            type="button"
            className="sidebar-reauth-banner"
            onClick={() => onOpenAccountSettings?.(activeAccount)}
          >
            授权码已失效，点击前往账户设置重新填写
          </button>
        )}

        <div className="sidebar-foot-actions">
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
          {onOpenShortcuts && (
            <button
              type="button"
              className="sidebar-shortcut-btn"
              title="键盘快捷键（?）"
              aria-label="键盘快捷键"
              onClick={onOpenShortcuts}
            >
              <Keyboard size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

/** 侧栏底部账户紧凑文案：省略「邮箱」字样与 `@域名` 后缀（如 `163 · alice`）。 */
function formatAccountCompact(account: Account): string {
  const provider = PROVIDER_SHORT_LABELS[account.provider] ?? account.provider;
  const local = account.email.split("@")[0]?.trim() || account.email;
  return `${provider} · ${local}`;
}

/** 按文件夹名挑选语义图标；自建文件夹统一用 `FolderIcon`。 */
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
