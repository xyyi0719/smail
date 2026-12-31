import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertCircle,
  Archive,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder as FolderIcon,
  Inbox,
  Keyboard,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import type { Account, Folder, SyncState } from "../types";
import { PROVIDER_SHORT_LABELS } from "../types";
import { avatarHue } from "../avatar";
import { AccountBrandIcon } from "./BrandLogo";
import {
  buildFolderLayout,
  clearFolderOrder,
  defaultFolderRank,
  loadFolderOrder,
  moveNavItem,
  saveFolderOrder,
  type FolderOrderState,
  type NavFolderBucket,
  type NavFolderItem,
} from "../folderOrder";

export type BadgeTone = "inbox" | "starred" | "alert" | "neutral";

/** 根据文件夹语义返回气泡色调。 */
export function badgeToneForItem(item: NavFolderItem): BadgeTone {
  if (item.kind === "starred") return "starred";
  const rank = defaultFolderRank(item.folder);
  if (rank === 0) return "inbox";
  if (rank === 1) return "starred";
  if (rank === 3) return "alert";
  return "neutral";
}

/** 格式化侧栏数量气泡显示文案，超过 99 收敛为 `99+`。 */
export function formatBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

interface PointerDragState {
  sourceId: string;
  startX: number;
  startY: number;
  active: boolean;
  targetBucket: NavFolderBucket | null;
  targetId: string | undefined;
}

/**
 * 桌面左侧导航栏（240px）：当前账户头部、写信单按钮、
 * 可自定义指针拖拽排序的文件夹列表（「其他 N 个文件夹」默认折叠，无原生残影）、
 * 点击收件箱/所有收件箱即触发增量刷新、右键其他文件夹刷新、
 * 账户快速切换与设置 / 快捷键入口。
 */
export default function FolderNav({
  title,
  subtitle,
  folders,
  selectedId,
  starredActive = false,
  unifiedInboxActive = false,
  unifiedInboxCount = 0,
  unifiedInboxSyncing = false,
  counts,
  onSelect,
  onSelectStarred,
  onSelectUnifiedInbox,
  onOpenAttachments,
  onOpenTodos,
  todoCount = 0,
  onCompose,
  composeDisabled,
  onSync,
  syncing = false,
  syncDisabled = false,
  accounts,
  accountId,
  syncStates,
  syncErrors,
  onSelectAccount,
  onOpenSettings,
  onOpenAccountSettings,
  onOpenShortcuts,
  collapsed = false,
  onToggleCollapse,
}: {
  title: string;
  subtitle: string;
  folders: Folder[];
  selectedId: string | null;
  starredActive?: boolean;
  unifiedInboxActive?: boolean;
  unifiedInboxCount?: number;
  unifiedInboxSyncing?: boolean;
  counts?: Record<string, number>;
  onSelect: (folder: Folder) => void;
  onSelectStarred?: () => void;
  onSelectUnifiedInbox?: () => void;
  onOpenAttachments?: () => void;
  onOpenTodos?: () => void;
  todoCount?: number;
  onCompose: () => void;
  composeDisabled: boolean;
  onSync?: () => void;
  syncing?: boolean;
  syncDisabled?: boolean;
  accounts: Account[];
  accountId: string | null;
  syncStates?: Record<string, SyncState>;
  syncErrors?: Record<string, string>;
  onSelectAccount: (account: Account) => void;
  onOpenSettings: () => void;
  onOpenAccountSettings?: (account: Account) => void;
  onOpenShortcuts?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const activeSyncState = accountId ? syncStates?.[accountId] : undefined;
  const activeAccount = accounts.find((one) => one.id === accountId) ?? null;
  const isInboxSyncing =
    syncing ||
    activeSyncState === "connecting" ||
    activeSyncState === "authenticating" ||
    activeSyncState === "syncing";

  const [savedOrder, setSavedOrder] = useState<FolderOrderState | null>(() =>
    loadFolderOrder(accountId),
  );
  const [otherOpen, setOtherOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropOtherHeader, setDropOtherHeader] = useState(false);
  const [folderMenu, setFolderMenu] = useState<{
    folder: Folder;
    x: number;
    y: number;
  } | null>(null);

  const dragRef = useRef<PointerDragState | null>(null);
  const suppressClickRef = useRef(false);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!folderMenu) return;
    const onPointerDown = (event: globalThis.MouseEvent) => {
      if (folderMenuRef.current && folderMenuRef.current.contains(event.target as Node)) {
        return;
      }
      setFolderMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setFolderMenu(null);
      }
    };
    const onDismiss = () => setFolderMenu(null);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
    };
  }, [folderMenu]);

  useEffect(() => {
    setSavedOrder(loadFolderOrder(accountId));
  }, [accountId]);

  const layout = useMemo(
    () => buildFolderLayout(folders, savedOrder),
    [folders, savedOrder],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;

  // 如果当前选中文件夹位于「其他」分组内，自动展开避免丢失高亮定位。
  const activeInOther = useMemo(
    () =>
      !starredActive &&
      !unifiedInboxActive &&
      layout.other.some((item) => item.kind === "folder" && item.folder.id === selectedId),
    [layout.other, selectedId, starredActive, unifiedInboxActive],
  );

  useEffect(() => {
    if (activeInOther) setOtherOpen(true);
  }, [activeInOther]);

  // 指针拖拽排序：替代原生 HTML5 draggable，彻底规避 Linux WebKitGTK 拖拽残影糊屏问题。
  useEffect(() => {
    const onPointerMove = (event: globalThis.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
          return;
        }
        drag.active = true;
        setDraggingId(drag.sourceId);
      }

      const el = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-folder-drop]");
      if (!el) {
        drag.targetBucket = null;
        drag.targetId = undefined;
        setDropTargetId(null);
        setDropOtherHeader(false);
        return;
      }

      const dropKind = el.dataset.folderDrop;
      if (dropKind === "other-header") {
        drag.targetBucket = "other";
        drag.targetId = undefined;
        setDropTargetId(null);
        setDropOtherHeader(true);
      } else if (dropKind === "item") {
        const targetId = el.dataset.folderId;
        const bucket = el.dataset.folderBucket as NavFolderBucket | undefined;
        if (targetId && bucket && targetId !== drag.sourceId) {
          drag.targetBucket = bucket;
          drag.targetId = targetId;
          setDropOtherHeader(false);
          setDropTargetId(targetId);
        } else {
          drag.targetBucket = null;
          drag.targetId = undefined;
          setDropTargetId(null);
          setDropOtherHeader(false);
        }
      }
    };

    const finishDrag = (commit: boolean) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      if (drag.active) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (commit && drag.targetBucket) {
          const next = moveNavItem(
            layoutRef.current,
            drag.sourceId,
            drag.targetBucket,
            drag.targetId,
          );
          setSavedOrder(next);
          if (accountIdRef.current) saveFolderOrder(accountIdRef.current, next);
          if (drag.targetBucket === "other") setOtherOpen(true);
        }
      }
      setDraggingId(null);
      setDropTargetId(null);
      setDropOtherHeader(false);
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, []);

  const handleItemPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    itemId: string,
  ) => {
    if (event.button !== 0) return;
    dragRef.current = {
      sourceId: itemId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      targetBucket: null,
      targetId: undefined,
    };
  };

  const handleResetOrder = () => {
    setSavedOrder(null);
    if (accountId) clearFolderOrder(accountId);
  };

  const handleFolderContextMenu = (
    event: ReactMouseEvent<HTMLButtonElement>,
    item: NavFolderItem,
  ) => {
    if (item.kind !== "folder" || defaultFolderRank(item.folder) === 0 || !onSync) {
      return;
    }
    event.preventDefault();
    const maxX = Math.max(8, window.innerWidth - 168);
    const maxY = Math.max(8, window.innerHeight - 52);
    setFolderMenu({
      folder: item.folder,
      x: Math.min(Math.max(8, event.clientX), maxX),
      y: Math.min(Math.max(8, event.clientY), maxY),
    });
  };

  const renderFolderItem = (item: NavFolderItem, bucket: NavFolderBucket) => {
    const Icon = iconForLabel(item.label);
    const tone = badgeToneForItem(item);
    const isInbox = item.kind === "folder" && defaultFolderRank(item.folder) === 0;
    const showSpinner = isInbox && isInboxSyncing;
    const active = unifiedInboxActive
      ? false
      : item.kind === "starred"
        ? starredActive
        : !starredActive && item.folder.id === selectedId;
    const count = counts?.[item.id];
    const hasCount = count !== undefined && count > 0;
    const cls = [
      "folder-link",
      active ? "folder-link-active" : "",
      draggingId === item.id ? "folder-link-dragging" : "",
      dropTargetId === item.id ? "folder-link-drop-before" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const titleText = isInbox
      ? hasCount
        ? `${item.label}（${count}，点击刷新，按住拖动可调整顺序）`
        : `${item.label}（点击刷新，按住拖动可调整顺序）`
      : hasCount
        ? `${item.label}（${count}，按住拖动可调整顺序）`
        : `${item.label}（按住拖动可调整顺序）`;

    return (
      <button
        key={item.id}
        type="button"
        className={cls}
        data-folder-drop="item"
        data-folder-id={item.id}
        data-folder-bucket={bucket}
        data-badge-tone={tone}
        data-has-count={hasCount || showSpinner ? "true" : undefined}
        aria-current={active ? "page" : undefined}
        title={titleText}
        onPointerDown={(event) => handleItemPointerDown(event, item.id)}
        onContextMenu={(event) => handleFolderContextMenu(event, item)}
        onClick={() => {
          if (suppressClickRef.current) return;
          if (item.kind === "starred") {
            onSelectStarred?.();
          } else {
            onSelect(item.folder);
          }
        }}
      >
        <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
        <span className="folder-link-label">{item.label}</span>
        {showSpinner ? (
          <RefreshCw
            size={13}
            strokeWidth={2}
            className="spin folder-link-sync-spin"
            aria-label="同步中"
          />
        ) : (
          hasCount && (
            <>
              <span
                className={`folder-link-count folder-link-count-${tone}`}
                data-badge-tone={tone}
                aria-label={`${count} 封`}
              >
                {formatBadgeCount(count)}
              </span>
              {collapsed && (
                <span
                  className={`folder-link-dot folder-link-dot-${tone}`}
                  aria-hidden="true"
                />
              )}
            </>
          )
        )}
      </button>
    );
  };

  return (
    <aside
      className={collapsed ? "sidebar sidebar-collapsed" : "sidebar"}
      data-collapsed={collapsed ? "true" : undefined}
    >
      <div className="sidebar-head">
        {!collapsed && (
          <div className="sidebar-head-copy">
            <h1 className="sidebar-title">{title}</h1>
            <p className="sidebar-sub">{subtitle}</p>
          </div>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            className="sidebar-collapse-btn"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            title={collapsed ? "展开侧栏（⌘\\ / Ctrl+\\）" : "收起侧栏（⌘\\ / Ctrl+\\）"}
            aria-pressed={collapsed}
            data-testid="sidebar-collapse-btn"
            onClick={onToggleCollapse}
          >
            {collapsed ? (
              <PanelLeftOpen size={16} strokeWidth={1.9} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={16} strokeWidth={1.9} aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      <div className="sidebar-primary-actions">
        <button
          type="button"
          className="compose-button"
          onClick={onCompose}
          disabled={composeDisabled}
          title={composeDisabled ? "先添加一个账户" : "写信（c）"}
        >
          <PenLine size={15} strokeWidth={2} aria-hidden="true" />
          <span>写信</span>
        </button>
      </div>

      <nav
        className={draggingId ? "folder-nav folder-nav-dragging" : "folder-nav"}
        aria-label="文件夹"
      >
        {accounts.length >= 2 && onSelectUnifiedInbox && (
          <button
            type="button"
            className={
              unifiedInboxActive ? "folder-link folder-link-active" : "folder-link"
            }
            data-testid="unified-inbox-btn"
            data-badge-tone="inbox"
            data-has-count={
              unifiedInboxCount > 0 || unifiedInboxSyncing ? "true" : undefined
            }
            aria-current={unifiedInboxActive ? "page" : undefined}
            title={
              unifiedInboxCount > 0
                ? `所有账号的收件箱汇总（${unifiedInboxCount}，点击刷新）`
                : "所有账号的收件箱汇总（点击刷新）"
            }
            onClick={onSelectUnifiedInbox}
          >
            <Layers size={16} strokeWidth={1.9} aria-hidden="true" />
            <span className="folder-link-label">所有收件箱</span>
            {unifiedInboxSyncing ? (
              <RefreshCw
                size={13}
                strokeWidth={2}
                className="spin folder-link-sync-spin"
                aria-label="同步中"
              />
            ) : (
              unifiedInboxCount > 0 && (
                <>
                  <span
                    className="folder-link-count folder-link-count-inbox"
                    data-badge-tone="inbox"
                    aria-label={`${unifiedInboxCount} 封`}
                  >
                    {formatBadgeCount(unifiedInboxCount)}
                  </span>
                  {collapsed && (
                    <span
                      className="folder-link-dot folder-link-dot-inbox"
                      aria-hidden="true"
                    />
                  )}
                </>
              )
            )}
          </button>
        )}

        {layout.primary.map((item) => renderFolderItem(item, "primary"))}

        {layout.other.length > 0 && (
          <div className="folder-group">
            <button
              type="button"
              data-folder-drop="other-header"
              className={
                dropOtherHeader
                  ? "folder-link folder-group-toggle folder-link-drop-into"
                  : "folder-link folder-group-toggle"
              }
              aria-expanded={otherOpen}
              onClick={() => setOtherOpen((prev) => !prev)}
            >
              {otherOpen ? (
                <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
              )}
              <span className="folder-link-label">
                其他 {layout.other.length} 个文件夹
              </span>
            </button>

            {otherOpen && (
              <div className="folder-group-body">
                {layout.other.map((item) => renderFolderItem(item, "other"))}
              </div>
            )}
          </div>
        )}

        {savedOrder && (
          <button
            type="button"
            className="folder-reset-btn"
            onClick={handleResetOrder}
            title="恢复默认文件夹顺序"
          >
            <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
            <span>恢复默认顺序</span>
          </button>
        )}
        {(onOpenAttachments || onOpenTodos) && (
          <div className="sidebar-tools-group">
            {onOpenAttachments && (
              <button
                type="button"
                className="folder-link"
                data-testid="attachment-center-btn"
                title="跨邮箱搜索全部附件"
                onClick={onOpenAttachments}
              >
                <Paperclip size={16} strokeWidth={1.9} aria-hidden="true" />
                <span className="folder-link-label">全部附件</span>
              </button>
            )}
            {onOpenTodos && (
              <button
                type="button"
                className="folder-link"
                data-testid="todo-center-btn"
                data-badge-tone="neutral"
                data-has-count={todoCount > 0 ? "true" : undefined}
                title={
                  todoCount > 0
                    ? `查看从邮件转入的待办事项（${todoCount}）`
                    : "查看从邮件转入的待办事项"
                }
                onClick={onOpenTodos}
              >
                <CheckSquare size={16} strokeWidth={1.9} aria-hidden="true" />
                <span className="folder-link-label">待办事项</span>
                {todoCount > 0 && (
                  <>
                    <span
                      className="folder-link-count folder-link-count-neutral"
                      data-badge-tone="neutral"
                      aria-label={`${todoCount} 项`}
                    >
                      {formatBadgeCount(todoCount)}
                    </span>
                    {collapsed && (
                      <span
                        className="folder-link-dot folder-link-dot-neutral"
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
              </button>
            )}
          </div>
        )}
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
              <AccountBrandIcon
                account={account}
                size={18}
                className="sidebar-account-brand"
                fallback={
                  <span
                    className="sidebar-account-dot"
                    aria-hidden="true"
                    style={{ background: `var(--avatar-${avatarHue(account.email)}-ink)` }}
                  />
                }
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

      {folderMenu && (
        <div
          ref={folderMenuRef}
          className="ctx-menu folder-ctx-menu"
          role="menu"
          aria-label="文件夹操作"
          data-testid="folder-context-menu"
          style={{ left: folderMenu.x, top: folderMenu.y }}
        >
          <button
            type="button"
            className="ctx-menu-item"
            role="menuitem"
            disabled={syncDisabled || !onSync}
            onClick={() => {
              setFolderMenu(null);
              onSync?.();
            }}
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            <span className="ctx-menu-label">刷新此文件夹</span>
          </button>
        </div>
      )}
    </aside>
  );
}

/** 侧栏底部账户紧凑文案：省略「邮箱」字样与 `@域名` 后缀（如 `163 · alice`）。 */
function formatAccountCompact(account: Account): string {
  const provider = PROVIDER_SHORT_LABELS[account.provider] ?? account.provider;
  const local = account.email.split("@")[0]?.trim() || account.email;
  return `${provider} · ${local}`;
}

/** 按文件夹显示名挑选语义图标；自建文件夹统一用 `FolderIcon`。 */
export function iconForLabel(label: string) {
  const name = label.toLowerCase();
  if (name.includes("收件") || name === "inbox") return Inbox;
  if (name.includes("星")) return Star;
  if (name.includes("已发送") || name.includes("sent")) return Send;
  if (name.includes("草稿") || name.includes("draft")) return FileText;
  if (name.includes("归档") || name.includes("archive")) return Archive;
  if (name.includes("垃圾") || name.includes("trash") || name.includes("删除")) return Trash2;
  return FolderIcon;
}
