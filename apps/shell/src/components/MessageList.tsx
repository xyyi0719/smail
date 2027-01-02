import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Flag, Paperclip, Star } from "./icons";
import { getResolvedLocale, loadAppearance, subscribeAppearance } from "../appearance";
import { getFlagTexts } from "../i18n";
import { subscribeDesktopPrefs } from "../preferences";
import { formatRowTime, pickTime } from "../time";
import VirtualList, { ROW_HEIGHT } from "./VirtualList";
import { useNarrow } from "../useNarrow";
import SenderAvatar from "./SenderAvatar";
import {
  sanitizeDisplaySubject,
  sanitizeSenderShortName,
} from "../headerSanitizer";
import type { FlagTarget, Folder, MailFilter, Message } from "../types";
import { isStarred, isUnread } from "../types";
import MessageContextMenu, { type ContextMenuState } from "./MessageContextMenu";

interface Props {
  ordered: Message[];
  selectedUid: number | null;
  /** 唯一消息 ID 选中态（跨文件夹星标视图下避免同 UID 多行高亮）。 */
  selectedId?: string | null;
  onSelect: (message: Message) => void;
  onToggleStar: (message: Message) => void | Promise<void>;
  onQuickToggleSeen?: (message: Message) => void | Promise<void>;
  onQuickArchive?: (message: Message) => void | Promise<void>;
  onQuickDelete?: (message: Message) => void | Promise<void>;
  onQuickMarkJunk?: (message: Message) => void | Promise<void>;
  onQuickNotJunk?: (message: Message) => void | Promise<void>;
  /** 右键菜单与移动子菜单所需文件夹列表及回调。 */
  folders?: Folder[];
  currentFolderId?: string | null;
  isJunkView?: boolean;
  onMove?: (message: Message, destination: Folder) => void | Promise<void>;
  onReply?: (message: Message, kind: "reply" | "reply_all" | "forward") => void | Promise<void>;
  onOpenInNewWindow?: (message: Message) => void | Promise<void>;
  onBatchFlag?: (flag: FlagTarget, value: boolean) => void | Promise<void>;
  onBatchArchive?: () => void | Promise<void>;
  onBatchMarkJunk?: () => void | Promise<void>;
  onBatchNotJunk?: () => void | Promise<void>;
  onBatchMove?: (destination: Folder) => void | Promise<void>;
  onBatchDelete?: () => void | Promise<void>;
  /** 多选批量态：已勾选的唯一消息 ID 集合。 */
  selectedIds?: Set<string>;
  /** 显式选择模式（点击列表头「选择」进入，不依赖悬停）。 */
  selectionMode?: boolean;
  onToggleCheck?: (id: string) => void;
  /** 当前筛选（用于空态文案与「清除筛选」快捷按钮）。 */
  filter?: MailFilter;
  onClearFilter?: () => void;
  /** 当前账户的邮箱（移动端每行右侧小字）。 */
  accountEmail?: string | null;
  /** 多账号统一视图下按 accountId 查源账号邮箱，用于在每行显示来源标签。 */
  accountEmailsById?: Record<string, string> | null;
  /** 会话折叠模式下，按会话头消息 id 映射该会话总封数（>1 时展示胶囊）。 */
  threadCounts?: Record<string, number> | null;
}

/** 移动端列表行高：三行文字 + 内边距，与 `styles/shell.css` 的 86px 严格一致。 */
const MOBILE_ROW_HEIGHT = 86;

/**
 * 邮件列表（桌面 72px 定高 + 移动 86px 定高，零过渡保 60fps 虚拟滚动）。
 *
 * 桌面交互：
 * - 左侧头像前独立勾选列（Hover 或多选态显示，绝不遮挡头像）；
 * - 右键任意邮件行弹出上下文菜单（多选态右键已勾选行自动作用于批量）；
 * - 右上角时间平滑切换为「归档 / 删除 / 标为已读或未读 / 星标」快捷组，
 *   快捷按钮使用独立 aria-label，避免与阅读区主按钮同名冲突。
 */
function MessageList({
  ordered,
  selectedUid,
  selectedId = null,
  onSelect,
  onToggleStar,
  onQuickToggleSeen,
  onQuickArchive,
  onQuickDelete,
  onQuickMarkJunk,
  onQuickNotJunk,
  folders = [],
  currentFolderId = null,
  isJunkView = false,
  onMove,
  onReply,
  onOpenInNewWindow,
  onBatchFlag,
  onBatchArchive,
  onBatchMarkJunk,
  onBatchNotJunk,
  onBatchMove,
  onBatchDelete,
  selectedIds,
  selectionMode = false,
  onToggleCheck,
  filter = "all",
  onClearFilter,
  accountEmail = null,
  accountEmailsById = null,
  threadCounts = null,
}: Props) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [appearance, setAppearance] = useState(() => loadAppearance());
  const [, setTimePrefsTick] = useState(0);
  useEffect(() => subscribeAppearance(() => setAppearance(loadAppearance())), []);
  useEffect(() => subscribeDesktopPrefs(() => setTimePrefsTick((n) => n + 1)), []);
  const flagTexts = getFlagTexts(appearance.flagStyle, getResolvedLocale(appearance));
  const FlagIcon = appearance.flagStyle === "flag" ? Flag : Star;
  const flagOnClass =
    appearance.flagStyle === "flag" ? "row-star row-star-on row-flag-on" : "row-star row-star-on";
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const narrow = useNarrow();
  const selecting = (selectedIds?.size ?? 0) > 0 || selectionMode;
  const activeIndex = useMemo(() => {
    if (selectedId === null && selectedUid === null) return -1;
    return ordered.findIndex((m) =>
      selectedId !== null ? m.id === selectedId : m.uid === selectedUid,
    );
  }, [ordered, selectedId, selectedUid]);
  const [visibleRange, setVisibleRange] = useState<{
    firstVisible: number;
    lastVisible: number;
    viewportHeight: number;
  }>({ firstVisible: 0, lastVisible: Number.MAX_SAFE_INTEGER, viewportHeight: 0 });
  const visibleRangeRef = useRef(visibleRange);
  visibleRangeRef.current = visibleRange;
  const [scrollRequestKey, setScrollRequestKey] = useState(0);
  const prevActiveKeyRef = useRef<string | null>(null);

  const handleVisibleRangeChange = useCallback(
    (range: { firstVisible: number; lastVisible: number; viewportHeight: number }) => {
      setVisibleRange((prev) =>
        prev.firstVisible === range.firstVisible &&
        prev.lastVisible === range.lastVisible &&
        prev.viewportHeight === range.viewportHeight
          ? prev
          : range,
      );
    },
    [],
  );

  // 当切换阅读目标（例如点击「原信」、搜索跳转、快捷键上下切换）且目标不在视野内时自动定位滚动过去。
  useEffect(() => {
    const nextKey =
      activeIndex >= 0 ? (selectedId ?? (selectedUid !== null ? String(selectedUid) : null)) : null;
    if (nextKey && nextKey !== prevActiveKeyRef.current) {
      const range = visibleRangeRef.current;
      if (
        range.viewportHeight > 0 &&
        (activeIndex < range.firstVisible || activeIndex > range.lastVisible)
      ) {
        setScrollRequestKey((k) => k + 1);
      }
    }
    prevActiveKeyRef.current = nextKey;
  }, [activeIndex, selectedId, selectedUid]);

  const activeDirection: "up" | "down" | null =
    !narrow && activeIndex >= 0 && visibleRange.viewportHeight > 0
      ? activeIndex < visibleRange.firstVisible
        ? "up"
        : activeIndex > visibleRange.lastVisible
          ? "down"
          : null
      : null;

  if (ordered.length === 0) {
    if (filter !== "all") {
      return (
        <div className="list-empty">
          <p className="list-empty-title">
            {filter === "unread" ? "没有未读邮件" : flagTexts.emptyLabel}
          </p>
          <p className="list-empty-hint">切换回「全部」查看这个文件夹里的所有邮件。</p>
          {onClearFilter && (
            <button type="button" className="btn-ghost" onClick={onClearFilter}>
              清除筛选
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="list-empty">
        <p className="list-empty-title">这个文件夹里没有邮件</p>
      </div>
    );
  }

  const toggleStar = async (message: Message) => {
    setPendingId(message.id);
    try {
      await onToggleStar(message);
    } finally {
      setPendingId(null);
    }
  };

  const renderRow = (message: Message) => {
    const starred = isStarred(message);
    const unread = isUnread(message);
    const active = selectedId !== null ? message.id === selectedId : message.uid === selectedUid;
    const checked = selectedIds?.has(message.id) ?? false;
    const currentFolder = folders.find((f) => f.id === currentFolderId);
    const inSentFolder =
      currentFolder !== undefined &&
      ["已发送", "sent", "sent items", "sent mail", "sent messages", "[gmail]/sent mail"].includes(
        (currentFolder.rawName || currentFolder.name).trim().toLowerCase(),
      );
    const sender = inSentFolder ? (message.to[0] ?? message.from[0] ?? null) : (message.from[0] ?? null);
    const senderName = sender
      ? inSentFolder
        ? `发给 ${sanitizeSenderShortName(sender)}`
        : sanitizeSenderShortName(sender)
      : inSentFolder
        ? "（无收件人）"
        : "（未知发件人）";
    const rowTime = formatRowTime(pickTime(message.dateSent, message.internalDate));
    const sourceEmail = accountEmailsById?.[message.accountId] ?? null;
    const threadSize = threadCounts?.[message.id] ?? 1;

    const contextActive = contextMenu?.message.id === message.id;

    const rowClass = [
      "message-row",
      active ? "message-row-active" : "",
      checked ? "message-row-selected" : "",
      selecting ? "message-row-selecting" : "",
      contextActive ? "message-row-context" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        className={rowClass}
        data-unread={unread ? "true" : undefined}
        onContextMenu={(event) => {
          if (narrow) return;
          event.preventDefault();
          setContextMenu({
            message,
            x: event.clientX,
            y: event.clientY,
          });
        }}
      >
        <button
          type="button"
          className={active ? "message-item message-item-active" : "message-item"}
          onClick={() => onSelect(message)}
          onDoubleClick={() => {
            if (!narrow && onOpenInNewWindow) void onOpenInNewWindow(message);
          }}
          data-testid="message-item"
        >
          <span className="row-dot" aria-hidden="true" />
          <SenderAvatar
            email={sender?.email ?? ""}
            name={sender?.name ?? sender?.email ?? "?"}
          />
          <span className="row-from">
            {senderName}
            {sourceEmail && (
              <span className="row-unified-account" title={sourceEmail}>
                {sourceEmail.split("@")[0]}
              </span>
            )}
          </span>
          <span className={unread ? "row-subject row-unread" : "row-subject"}>
            {sanitizeDisplaySubject(message.subject)}
            {threadSize > 1 && (
              <span className="row-thread-count tabular" data-testid="thread-count">
                {threadSize}
              </span>
            )}
          </span>
          <span className="row-snippet">{message.snippet ?? ""}</span>
          {(sourceEmail || accountEmail) && (
            <span className="row-account">{sourceEmail || accountEmail}</span>
          )}
        </button>

        {!narrow && onToggleCheck && (
          <button
            type="button"
            className="row-checkbox-btn"
            aria-label={checked ? "取消勾选此邮件" : "勾选此邮件"}
            aria-pressed={checked}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCheck(message.id);
            }}
          >
            <span className={checked ? "row-checkbox-box row-checkbox-box-on" : "row-checkbox-box"} aria-hidden="true">
              {checked && <Check size={12} strokeWidth={3} aria-hidden="true" />}
            </span>
          </button>
        )}

        <div className="row-side" onClick={() => onSelect(message)}>
          <div className="row-meta-group">
            <button
              type="button"
              className={starred ? flagOnClass : "row-star row-star-idle"}
              onClick={(event) => {
                event.stopPropagation();
                void toggleStar(message);
              }}
              disabled={pendingId === message.id}
              aria-pressed={starred}
              aria-label={starred ? flagTexts.removeLabel : flagTexts.addLabel}
              title={starred ? flagTexts.removeLabel : flagTexts.addLabel}
            >
              <FlagIcon
                size={14}
                strokeWidth={1.9}
                aria-hidden="true"
                fill={starred ? "currentColor" : "none"}
              />
            </button>
            {message.hasAttachment && (
              <Paperclip size={13} strokeWidth={2} className="row-clip" aria-label="有附件" />
            )}
            <span className="row-date">{rowTime}</span>
          </div>
        </div>
      </div>
    );
  };

  // 如果列表里已刷新（如右键操作或后台同步更新了该邮件标记），保持菜单中的邮件对象为最新一份。
  const liveContextMenu = contextMenu
    ? (() => {
        const latest = ordered.find((item) => item.uid === contextMenu.message.uid);
        return latest ? { ...contextMenu, message: latest } : null;
      })()
    : null;

  return (
    <div className="list-body">
      <VirtualList
        items={ordered}
        renderItem={renderRow}
        className="message-list"
        testId="message-list"
        rowHeight={narrow ? MOBILE_ROW_HEIGHT : ROW_HEIGHT}
        scrollToIndex={activeIndex >= 0 ? activeIndex : null}
        scrollRequestKey={scrollRequestKey}
        onVisibleRangeChange={handleVisibleRangeChange}
      />
      {activeDirection && (
        <button
          type="button"
          className={
            activeDirection === "up"
              ? "list-locate-pill list-locate-pill-top"
              : "list-locate-pill list-locate-pill-bottom"
          }
          data-testid="locate-active-message"
          aria-label="定位到当前阅读的邮件"
          onClick={() => setScrollRequestKey((k) => k + 1)}
        >
          <span>{activeDirection === "up" ? "↑ 定位当前邮件" : "↓ 定位当前邮件"}</span>
        </button>
      )}
      {!narrow && liveContextMenu && (
        <MessageContextMenu
          state={liveContextMenu}
          batchCount={selectedIds?.size ?? 0}
          checked={selectedIds?.has(liveContextMenu.message.id) ?? false}
          folders={folders}
          currentFolderId={currentFolderId}
          isJunkView={isJunkView}
          onClose={() => setContextMenu(null)}
          onToggleSeen={onQuickToggleSeen}
          onToggleStar={toggleStar}
          onToggleCheck={onToggleCheck}
          onReply={onReply}
          onOpenInNewWindow={onOpenInNewWindow}
          onArchive={onQuickArchive}
          onMarkJunk={onQuickMarkJunk}
          onNotJunk={onQuickNotJunk}
          onMove={onMove}
          onDelete={onQuickDelete}
          onBatchFlag={onBatchFlag}
          onBatchArchive={onBatchArchive}
          onBatchMarkJunk={onBatchMarkJunk}
          onBatchNotJunk={onBatchNotJunk}
          onBatchMove={onBatchMove}
          onBatchDelete={onBatchDelete}
        />
      )}
    </div>
  );
}

export default MessageList;
