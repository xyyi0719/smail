import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flag,
  Folder as FolderIcon,
  FolderInput,
  Forward,
  Mail,
  MailOpen,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  Square,
  Star,
  Trash2,
} from "./icons";
import { getResolvedLocale, loadAppearance, subscribeAppearance } from "../appearance";
import { getFlagTexts } from "../i18n";
import type { FlagTarget, Folder, Message } from "../types";
import { isStarred, isUnread } from "../types";

export interface ContextMenuState {
  message: Message;
  x: number;
  y: number;
}

interface Props {
  state: ContextMenuState;
  /** 批量模式：当多选 > 1 封且右键落在已选行上时，菜单作用于整批勾选邮件。 */
  batchCount: number;
  checked: boolean;
  folders: Folder[];
  currentFolderId: string | null;
  isJunkView?: boolean;
  onClose: () => void;
  onToggleSeen?: (message: Message) => void | Promise<void>;
  onToggleStar: (message: Message) => void | Promise<void>;
  onToggleCheck?: (id: string) => void;
  onReply?: (message: Message, kind: "reply" | "reply_all" | "forward") => void | Promise<void>;
  onOpenInNewWindow?: (message: Message) => void | Promise<void>;
  onArchive?: (message: Message) => void | Promise<void>;
  onMarkJunk?: (message: Message) => void | Promise<void>;
  onNotJunk?: (message: Message) => void | Promise<void>;
  onMove?: (message: Message, destination: Folder) => void | Promise<void>;
  onDelete?: (message: Message) => void | Promise<void>;
  onBatchFlag?: (flag: FlagTarget, value: boolean) => void | Promise<void>;
  onBatchArchive?: () => void | Promise<void>;
  onBatchMarkJunk?: () => void | Promise<void>;
  onBatchNotJunk?: () => void | Promise<void>;
  onBatchMove?: (destination: Folder) => void | Promise<void>;
  onBatchDelete?: () => void | Promise<void>;
}

const VIEWPORT_MARGIN = 8;

/**
 * 邮件列表右键菜单（桌面端）。
 *
 * - 自动按视口边界校正位置，避免贴近底部或右边缘时被裁切；
 * - 「移动到」采用内嵌展开列表，避免二级悬停菜单斜向移动丢失焦点；
 * - 多选态右键已勾选行时自动切换为批量操作菜单。
 */
export default function MessageContextMenu({
  state,
  batchCount,
  checked,
  folders,
  currentFolderId,
  isJunkView = false,
  onClose,
  onToggleSeen,
  onToggleStar,
  onToggleCheck,
  onReply,
  onOpenInNewWindow,
  onArchive,
  onMarkJunk,
  onNotJunk,
  onMove,
  onDelete,
  onBatchFlag,
  onBatchArchive,
  onBatchMarkJunk,
  onBatchNotJunk,
  onBatchMove,
  onBatchDelete,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: state.x,
    top: state.y,
  });
  const [moveOpen, setMoveOpen] = useState(false);
  const [appearance, setAppearance] = useState(() => loadAppearance());
  useEffect(() => subscribeAppearance(() => setAppearance(loadAppearance())), []);
  const flagTexts = getFlagTexts(appearance.flagStyle, getResolvedLocale(appearance));
  const FlagIcon = appearance.flagStyle === "flag" ? Flag : Star;

  const isBatch = batchCount > 1 && checked;
  const unread = isUnread(state.message);
  const starred = isStarred(state.message);
  const moveTargets = folders.filter((f) => f.id !== currentFolderId);

  // 切换右键目标时重置坐标与展开态。
  useEffect(() => {
    setPos({ left: state.x, top: state.y });
    setMoveOpen(false);
  }, [state.message.uid, state.x, state.y]);

  // 测量尺寸并钳制在视口内（展开「移动到」时同步重新校正）。
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    const nextLeft = Math.min(Math.max(VIEWPORT_MARGIN, state.x), maxLeft);
    const nextTop = Math.min(Math.max(VIEWPORT_MARGIN, state.y), maxTop);
    setPos((prev) =>
      prev.left === nextLeft && prev.top === nextTop ? prev : { left: nextLeft, top: nextTop },
    );
  }, [state.x, state.y, moveOpen, isBatch]);

  // 点击外部 / Esc / 滚动 / 失焦自动关闭。
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      onClose();
    };
    const onDismiss = () => onClose();

    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [onClose]);

  const runAndClose = (fn?: () => void | Promise<void>) => {
    onClose();
    if (fn) void fn();
  };

  const canMove = isBatch ? Boolean(onBatchMove) : Boolean(onMove);

  const menu = (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      aria-label="邮件操作菜单"
      data-testid="message-context-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {isBatch ? (
        <>
          <div className="ctx-menu-header">已选 {batchCount} 封邮件</div>
          {onBatchFlag && (
            <>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onBatchFlag("seen", true))}
              >
                <MailOpen size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">标为已读</span>
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onBatchFlag("seen", false))}
              >
                <Mail size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">标为未读</span>
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onBatchFlag("flagged", true))}
              >
                <FlagIcon size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">{flagTexts.batchAddLabel}</span>
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onBatchFlag("flagged", false))}
              >
                <FlagIcon size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">{flagTexts.batchRemoveLabel}</span>
              </button>
            </>
          )}
        </>
      ) : (
        <>
          {onOpenInNewWindow && (
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              data-testid="ctx-open-new-window"
              onClick={() => runAndClose(() => onOpenInNewWindow(state.message))}
            >
              <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
              <span className="ctx-menu-label">在新窗口打开</span>
            </button>
          )}
          {onToggleSeen && (
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              onClick={() => runAndClose(() => onToggleSeen(state.message))}
            >
              {unread ? (
                <MailOpen size={14} strokeWidth={1.9} aria-hidden="true" />
              ) : (
                <Mail size={14} strokeWidth={1.9} aria-hidden="true" />
              )}
              <span className="ctx-menu-label">{unread ? "标为已读" : "标为未读"}</span>
              <span className="ctx-menu-kbd">u</span>
            </button>
          )}
          <button
            type="button"
            className="ctx-menu-item"
            role="menuitem"
            onClick={() => runAndClose(() => onToggleStar(state.message))}
          >
            <FlagIcon
              size={14}
              strokeWidth={1.9}
              aria-hidden="true"
              fill={starred ? "currentColor" : "none"}
            />
            <span className="ctx-menu-label">
              {starred ? flagTexts.removeLabel : flagTexts.addLabel}
            </span>
            <span className="ctx-menu-kbd">s</span>
          </button>
          {onToggleCheck && (
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              onClick={() => runAndClose(() => onToggleCheck(state.message.id))}
            >
              {checked ? (
                <CheckSquare size={14} strokeWidth={1.9} aria-hidden="true" />
              ) : (
                <Square size={14} strokeWidth={1.9} aria-hidden="true" />
              )}
              <span className="ctx-menu-label">{checked ? "取消勾选" : "勾选此邮件"}</span>
              <span className="ctx-menu-kbd">x</span>
            </button>
          )}

          {onReply && (
            <>
              <div className="ctx-menu-sep" role="separator" />
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onReply(state.message, "reply"))}
              >
                <Reply size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">回复</span>
                <span className="ctx-menu-kbd">r</span>
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onReply(state.message, "reply_all"))}
              >
                <ReplyAll size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">回复全部</span>
                <span className="ctx-menu-kbd">a</span>
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onReply(state.message, "forward"))}
              >
                <Forward size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">转发</span>
                <span className="ctx-menu-kbd">f</span>
              </button>
            </>
          )}
        </>
      )}

      {(onArchive ||
        onBatchArchive ||
        onMarkJunk ||
        onNotJunk ||
        onBatchMarkJunk ||
        onBatchNotJunk ||
        canMove ||
        onDelete ||
        onBatchDelete) && <div className="ctx-menu-sep" role="separator" />}

      {isJunkView
        ? isBatch
          ? onBatchNotJunk && (
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(onBatchNotJunk)}
              >
                <ShieldCheck size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">不是垃圾邮件</span>
              </button>
            )
          : onNotJunk && (
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onNotJunk(state.message))}
              >
                <ShieldCheck size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">不是垃圾邮件</span>
              </button>
            )
        : isBatch
          ? onBatchMarkJunk && (
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(onBatchMarkJunk)}
              >
                <ShieldAlert size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">移到垃圾箱</span>
              </button>
            )
          : onMarkJunk && (
              <button
                type="button"
                className="ctx-menu-item"
                role="menuitem"
                onClick={() => runAndClose(() => onMarkJunk(state.message))}
              >
                <ShieldAlert size={14} strokeWidth={1.9} aria-hidden="true" />
                <span className="ctx-menu-label">移到垃圾箱</span>
              </button>
            )}

      {isBatch
        ? onBatchArchive && (
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              onClick={() => runAndClose(onBatchArchive)}
            >
              <Archive size={14} strokeWidth={1.9} aria-hidden="true" />
              <span className="ctx-menu-label">归档</span>
            </button>
          )
        : onArchive && (
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              onClick={() => runAndClose(() => onArchive(state.message))}
            >
              <Archive size={14} strokeWidth={1.9} aria-hidden="true" />
              <span className="ctx-menu-label">归档</span>
              <span className="ctx-menu-kbd">e</span>
            </button>
          )}

      {canMove && (
        <>
          <button
            type="button"
            className="ctx-menu-item"
            role="menuitem"
            aria-expanded={moveOpen}
            onClick={() => setMoveOpen((prev) => !prev)}
          >
            <FolderInput size={14} strokeWidth={1.9} aria-hidden="true" />
            <span className="ctx-menu-label">移动到</span>
            {moveOpen ? (
              <ChevronDown size={13} strokeWidth={2} className="ctx-menu-chevron" aria-hidden="true" />
            ) : (
              <ChevronRight size={13} strokeWidth={2} className="ctx-menu-chevron" aria-hidden="true" />
            )}
          </button>
          {moveOpen && (
            <div className="ctx-menu-sub" role="group" aria-label="目标文件夹">
              {moveTargets.length === 0 ? (
                <div className="ctx-menu-empty">没有其他文件夹</div>
              ) : (
                moveTargets.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    className="ctx-menu-item ctx-menu-sub-item"
                    role="menuitem"
                    onClick={() =>
                      runAndClose(() =>
                        isBatch
                          ? onBatchMove?.(folder)
                          : onMove?.(state.message, folder),
                      )
                    }
                  >
                    <FolderIcon size={13} strokeWidth={1.9} aria-hidden="true" />
                    <span className="ctx-menu-label">{folder.name}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </>
      )}

      {isBatch
        ? onBatchDelete && (
            <button
              type="button"
              className="ctx-menu-item ctx-menu-item-danger"
              role="menuitem"
              onClick={() => runAndClose(onBatchDelete)}
            >
              <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
              <span className="ctx-menu-label">删除</span>
            </button>
          )
        : onDelete && (
            <button
              type="button"
              className="ctx-menu-item ctx-menu-item-danger"
              role="menuitem"
              onClick={() => runAndClose(() => onDelete(state.message))}
            >
              <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
              <span className="ctx-menu-label">删除</span>
              <span className="ctx-menu-kbd">#</span>
            </button>
          )}
    </div>
  );

  return createPortal(menu, document.body);
}
