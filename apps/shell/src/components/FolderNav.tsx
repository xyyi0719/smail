import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertCircle,
  Archive,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FileText,
  Flag,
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
  ShieldAlert,
  Sparkle,
  Star,
  Trash2,
} from "./icons";
import type { Account, Folder, SyncState } from "../types";
import { PROVIDER_SHORT_LABELS } from "../types";
import { getResolvedLocale, loadAppearance, subscribeAppearance } from "../appearance";
import { getFlagTexts } from "../i18n";
import { avatarHue } from "../avatar";
import { AccountBrandIcon } from "./BrandLogo";
import {
  buildFolderLayout,
  buildMyFolderTree,
  clearFolderOrder,
  defaultFolderRank,
  flattenMyFolderTree,
  isJunkFolder,
  isTrashFolder,
  loadFolderOrder,
  loadFolderRoleOverrides,
  loadMyFoldersOpen,
  moveNavItem,
  saveFolderOrder,
  saveFolderRoleOverride,
  saveMyFoldersOpen,
  type FolderOrderState,
  type FolderRole,
  type FolderRoleOverrides,
  type MyFolderTreeNode,
  type NavFolderBucket,
  type NavFolderItem,
} from "../folderOrder";

export type BadgeTone = "inbox" | "starred" | "alert" | "neutral";

/** 根据文件夹语义返回气泡色调。 */
export function badgeToneForItem(
  item: NavFolderItem,
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): BadgeTone {
  if (item.kind === "starred") return "starred";
  const rank = defaultFolderRank(item.folder, accountId, overrides);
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
 * 可自定义指针拖拽排序的文件夹列表（「我的文件夹」按真实路径去重展示且默认折叠，无原生残影）、
 * 点击收件箱/所有收件箱即触发增量刷新、右键文件夹支持刷新/指定已删除或垃圾箱/清空、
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
  onOpenBriefing,
  onToggleAiSidebar,
  aiSidebarOpen = false,
  onCompose,
  composeDisabled,
  onSync,
  syncing = false,
  syncDisabled = false,
  onEmptyFolder,
  folderRoles,
  onFolderRolesChange,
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
  onOpenBriefing?: () => void;
  onToggleAiSidebar?: () => void;
  aiSidebarOpen?: boolean;
  onCompose: () => void;
  composeDisabled: boolean;
  onSync?: () => void;
  syncing?: boolean;
  syncDisabled?: boolean;
  onEmptyFolder?: (folder: Folder, role: FolderRole) => void;
  folderRoles?: FolderRoleOverrides;
  onFolderRolesChange?: (next: FolderRoleOverrides) => void;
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
  const [appearance, setAppearance] = useState(() => loadAppearance());
  useEffect(() => subscribeAppearance(() => setAppearance(loadAppearance())), []);
  const flagTexts = getFlagTexts(appearance.flagStyle, getResolvedLocale(appearance));
  const [localRoles, setLocalRoles] = useState<FolderRoleOverrides>(() =>
    loadFolderRoleOverrides(accountId),
  );
  const effectiveRoles = folderRoles ?? localRoles;
  const [otherOpen, setOtherOpen] = useState<boolean>(() => loadMyFoldersOpen(accountId));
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
    setLocalRoles(loadFolderRoleOverrides(accountId));
    setOtherOpen(loadMyFoldersOpen(accountId));
  }, [accountId]);

  const layout = useMemo(
    () => buildFolderLayout(folders, savedOrder, accountId, effectiveRoles),
    [folders, savedOrder, accountId, effectiveRoles],
  );
  const myFolderTree = useMemo(
    () => buildMyFolderTree(layout.other, counts),
    [layout.other, counts],
  );
  const flatMyFolders = useMemo(
    () => flattenMyFolderTree(myFolderTree.roots),
    [myFolderTree.roots],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;

  const toggleOtherOpen = () => {
    setOtherOpen((prev) => {
      const next = !prev;
      if (accountIdRef.current) saveMyFoldersOpen(accountIdRef.current, next);
      return next;
    });
  };

  // 如果当前选中文件夹位于「我的文件夹」内，自动展开避免丢失高亮定位。
  const activeInOther = useMemo(
    () =>
      !starredActive &&
      !unifiedInboxActive &&
      layout.other.some((item) => item.kind === "folder" && item.folder.id === selectedId),
    [layout.other, selectedId, starredActive, unifiedInboxActive],
  );

  useEffect(() => {
    if (activeInOther) {
      setOtherOpen(true);
    }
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
          if (drag.targetBucket === "other") {
            setOtherOpen(true);
            if (accountIdRef.current) saveMyFoldersOpen(accountIdRef.current, true);
          }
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
    if (item.kind !== "folder") return;
    const rank = defaultFolderRank(item.folder, accountId, effectiveRoles);
    if (rank === 0) return;
    event.preventDefault();
    const maxX = Math.max(8, window.innerWidth - 200);
    const maxY = Math.max(8, window.innerHeight - 220);
    setFolderMenu({
      folder: item.folder,
      x: Math.min(Math.max(8, event.clientX), maxX),
      y: Math.min(Math.max(8, event.clientY), maxY),
    });
  };

  const handleAssignRole = (folder: Folder, role: FolderRole) => {
    if (!accountId) return;
    const isCurrentlyAssigned = effectiveRoles[role] === folder.id;
    const next = saveFolderRoleOverride(accountId, role, isCurrentlyAssigned ? null : folder.id);
    setLocalRoles(next);
    onFolderRolesChange?.(next);
    if (!isCurrentlyAssigned && savedOrder && savedOrder.otherIds.includes(folder.id)) {
      const updated = moveNavItem(layoutRef.current, folder.id, "primary");
      setSavedOrder(updated);
      saveFolderOrder(accountId, updated);
    }
    setFolderMenu(null);
  };

  const renderFolderItem = (
    item: NavFolderItem,
    bucket: NavFolderBucket,
    options?: { displayLabel?: string; fullPath?: string; depth?: number },
  ) => {
    const resolvedItemLabel = item.kind === "starred" ? flagTexts.folderLabel : item.label;
    const displayLabel = options?.displayLabel ?? resolvedItemLabel;
    const fullPath = options?.fullPath ?? resolvedItemLabel;
    const depth = options?.depth ?? 0;
    const Icon =
      item.kind === "starred" && appearance.flagStyle === "flag"
        ? Flag
        : iconForFolderItem(item, accountId, effectiveRoles);
    const tone = badgeToneForItem(item, accountId, effectiveRoles);
    const isInbox =
      item.kind === "folder" && defaultFolderRank(item.folder, accountId, effectiveRoles) === 0;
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
        ? `${fullPath}（${count}，点击刷新，按住拖动可调整顺序）`
        : `${fullPath}（点击刷新，按住拖动可调整顺序）`
      : hasCount
        ? `${fullPath}（${count}，按住拖动可调整顺序）`
        : `${fullPath}（按住拖动可调整顺序）`;

    const indentStyle = !collapsed && depth > 0 ? { paddingLeft: 12 + depth * 14 } : undefined;

    return (
      <button
        key={item.id}
        type="button"
        className={cls}
        style={indentStyle}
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
        <Icon
          size={16}
          active={active}
          activeWeight={collapsed ? "fill" : "duotone"}
          aria-hidden="true"
        />
        <span className="folder-link-label">{displayLabel}</span>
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
            <Layers
              size={16}
              active={unifiedInboxActive}
              activeWeight={collapsed ? "fill" : "duotone"}
              aria-hidden="true"
            />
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

        {flatMyFolders.length > 0 && (
          <div className="folder-group">
            <button
              type="button"
              data-folder-drop="other-header"
              data-testid="my-folders-toggle"
              className={
                dropOtherHeader
                  ? "folder-link folder-group-toggle folder-link-drop-into"
                  : "folder-link folder-group-toggle"
              }
              aria-expanded={otherOpen}
              aria-label="我的文件夹"
              title={`我的文件夹（${myFolderTree.folderCount}）`}
              onClick={toggleOtherOpen}
            >
              {otherOpen ? (
                <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
              )}
              <span className="folder-link-label">我的文件夹</span>
              {!collapsed && myFolderTree.folderCount > 0 && (
                <span className="folder-link-count folder-link-count-neutral" aria-hidden="true">
                  {myFolderTree.folderCount}
                </span>
              )}
            </button>

            {otherOpen && (
              <div className="folder-group-body" data-testid="my-folders-body">
                {flatMyFolders.map((node: MyFolderTreeNode) => {
                  if (node.item) {
                    return renderFolderItem(node.item, "other", {
                      displayLabel: node.label,
                      fullPath: node.fullPath,
                      depth: node.depth,
                    });
                  }
                  if (collapsed) return null;
                  return (
                    <div
                      key={node.key}
                      className="folder-tree-group-label"
                      style={{ paddingLeft: 12 + node.depth * 14 }}
                      title={node.fullPath}
                    >
                      <FolderIcon size={14} strokeWidth={1.8} aria-hidden="true" />
                      <span className="folder-link-label">{node.label}</span>
                    </div>
                  );
                })}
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
        {(onOpenAttachments || onOpenTodos || onOpenBriefing || onToggleAiSidebar) && (
          <div className="sidebar-tools-group">
            {onOpenBriefing && (
              <button
                type="button"
                className="folder-link"
                data-testid="home-briefing-btn"
                title={collapsed ? "今日简报" : undefined}
                onClick={onOpenBriefing}
              >
                <Sparkle size={16} aria-hidden="true" />
                <span className="folder-link-label">今日简报</span>
              </button>
            )}
            {onToggleAiSidebar && (
              <button
                type="button"
                className={
                  aiSidebarOpen ? "folder-link folder-link-active" : "folder-link"
                }
                data-testid="ai-sidebar-toggle-btn"
                aria-pressed={aiSidebarOpen}
                title={collapsed ? "AI 助手" : undefined}
                onClick={onToggleAiSidebar}
              >
                <Sparkle
                  size={16}
                  active={aiSidebarOpen}
                  activeWeight={collapsed ? "fill" : "duotone"}
                  aria-hidden="true"
                />
                <span className="folder-link-label">AI 助手</span>
              </button>
            )}
            {onOpenAttachments && (
              <button
                type="button"
                className="folder-link"
                data-testid="attachment-center-btn"
                title={collapsed ? "全部附件" : undefined}
                onClick={onOpenAttachments}
              >
                <Paperclip size={16} strokeWidth={1.75} aria-hidden="true" />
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
                  collapsed
                    ? todoCount > 0
                      ? `待办事项（${todoCount}）`
                      : "待办事项"
                    : undefined
                }
                onClick={onOpenTodos}
              >
                <CheckSquare size={16} strokeWidth={1.75} aria-hidden="true" />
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

      {folderMenu && (() => {
        const menuFolder = folderMenu.folder;
        const menuRank = defaultFolderRank(menuFolder, accountId, effectiveRoles);
        const menuIsTrash = isTrashFolder(menuFolder, accountId, effectiveRoles);
        const menuIsJunk = isJunkFolder(menuFolder, accountId, effectiveRoles);
        const menuCount = counts?.[menuFolder.id] ?? 0;
        const canAssignRole = Boolean(accountId) && menuRank !== 0 && menuRank !== 1 && menuRank !== 2 && menuRank !== 3 && menuRank !== 4;
        const trashOverrideActive = effectiveRoles.trash === menuFolder.id;
        const junkOverrideActive = effectiveRoles.junk === menuFolder.id;
        const showEmpty = Boolean(onEmptyFolder) && (menuIsTrash || menuIsJunk);

        return (
          <div
            ref={folderMenuRef}
            className="ctx-menu folder-ctx-menu"
            role="menu"
            aria-label="文件夹操作"
            data-testid="folder-context-menu"
            style={{ left: folderMenu.x, top: folderMenu.y }}
          >
            {onSync && (
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                disabled={syncDisabled}
                onClick={() => {
                  setFolderMenu(null);
                  onSync();
                }}
              >
                <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">刷新此文件夹</span>
              </button>
            )}
            {canAssignRole && (
              <>
                {onSync && <div className="ctx-menu-sep" role="separator" />}
                <button
                  type="button"
                  className="ctx-menu-item"
                  role="menuitem"
                  onClick={() => handleAssignRole(menuFolder, "trash")}
                >
                  <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                  <span className="ctx-menu-label">
                    {trashOverrideActive ? "取消已删除标记" : "设为已删除文件夹"}
                  </span>
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  role="menuitem"
                  onClick={() => handleAssignRole(menuFolder, "junk")}
                >
                  <ShieldAlert size={14} strokeWidth={1.9} aria-hidden="true" />
                  <span className="ctx-menu-label">
                    {junkOverrideActive ? "取消垃圾箱标记" : "设为垃圾箱"}
                  </span>
                </button>
              </>
            )}
            {showEmpty && (
              <>
                <div className="ctx-menu-sep" role="separator" />
                <button
                  type="button"
                  className="ctx-menu-item ctx-menu-item-danger"
                  role="menuitem"
                  disabled={menuCount === 0}
                  onClick={() => {
                    setFolderMenu(null);
                    onEmptyFolder?.(menuFolder, menuIsJunk ? "junk" : "trash");
                  }}
                >
                  {menuIsJunk ? (
                    <ShieldAlert size={14} strokeWidth={1.9} aria-hidden="true" />
                  ) : (
                    <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                  <span className="ctx-menu-label">
                    {menuIsJunk ? "清空垃圾箱" : "清空已删除"}
                  </span>
                </button>
              </>
            )}
          </div>
        );
      })()}
    </aside>
  );
}

/** 侧栏底部账户紧凑文案：省略「邮箱」字样与 `@域名` 后缀（如 `163 · alice`）。 */
function formatAccountCompact(account: Account): string {
  const provider = PROVIDER_SHORT_LABELS[account.provider] ?? account.provider;
  const local = account.email.split("@")[0]?.trim() || account.email;
  return `${provider} · ${local}`;
}

/** 按导航项语义与手动角色指定挑选图标：垃圾箱用 ShieldAlert，已删除用 Trash2。 */
export function iconForFolderItem(
  item: NavFolderItem,
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
) {
  if (item.kind === "starred") return Star;
  if (isJunkFolder(item.folder, accountId, overrides)) return ShieldAlert;
  if (isTrashFolder(item.folder, accountId, overrides)) return Trash2;
  return iconForLabel(item.label);
}

/** 按文件夹显示名挑选语义图标；自建文件夹统一用 `FolderIcon`。 */
export function iconForLabel(label: string) {
  const name = label.toLowerCase();
  if (name.includes("收件") || name === "inbox") return Inbox;
  if (name.includes("星")) return Star;
  if (name.includes("已发送") || name.includes("sent")) return Send;
  if (name.includes("草稿") || name.includes("draft")) return FileText;
  if (name.includes("归档") || name.includes("archive")) return Archive;
  if (name.includes("垃圾箱") || name.includes("垃圾邮件") || name === "junk" || name === "spam") {
    return ShieldAlert;
  }
  if (name.includes("删除") || name.includes("trash") || name.includes("废纸篓") || name.includes("垃圾桶")) {
    return Trash2;
  }
  return FolderIcon;
}
