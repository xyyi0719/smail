import { useState } from "react";
import { Archive, Check, Mail, MailOpen, Paperclip, Star, Trash2 } from "lucide-react";
import { formatRowTime, pickTime } from "../time";
import VirtualList, { ROW_HEIGHT } from "./VirtualList";
import { useNarrow } from "../useNarrow";
import { avatarHue, avatarInitial } from "../avatar";
import type { MailFilter, Message } from "../types";
import { isStarred, isUnread, shortName } from "../types";

interface Props {
  ordered: Message[];
  selectedUid: number | null;
  onSelect: (message: Message) => void;
  onToggleStar: (message: Message) => void | Promise<void>;
  onQuickToggleSeen?: (message: Message) => void | Promise<void>;
  onQuickArchive?: (message: Message) => void | Promise<void>;
  onQuickDelete?: (message: Message) => void | Promise<void>;
  /** 多选批量态：已勾选的 uid 集合。 */
  selectedUids?: Set<number>;
  onToggleCheck?: (uid: number) => void;
  /** 当前筛选（用于空态文案与「清除筛选」快捷按钮）。 */
  filter?: MailFilter;
  onClearFilter?: () => void;
  /** 当前账户的邮箱（移动端每行右侧小字）。 */
  accountEmail?: string | null;
}

/** 移动端列表行高：三行文字 + 内边距，与 `styles/shell.css` 的 86px 严格一致。 */
const MOBILE_ROW_HEIGHT = 86;

/**
 * 邮件列表（桌面 72px 定高 + 移动 86px 定高，零过渡保 60fps 虚拟滚动）。
 *
 * 桌面 Hover 交互：
 * - 左侧头像位叠加多选复选框（多选态下全部行显示）；
 * - 右上角时间平滑切换为「归档 / 删除 / 标为已读或未读 / 星标」快捷组，
 *   快捷按钮使用独立 aria-label，避免与阅读区主按钮同名冲突。
 */
function MessageList({
  ordered,
  selectedUid,
  onSelect,
  onToggleStar,
  onQuickToggleSeen,
  onQuickArchive,
  onQuickDelete,
  selectedUids,
  onToggleCheck,
  filter = "all",
  onClearFilter,
  accountEmail = null,
}: Props) {
  const [pendingUid, setPendingUid] = useState<number | null>(null);
  const narrow = useNarrow();
  const selecting = (selectedUids?.size ?? 0) > 0;

  if (ordered.length === 0) {
    if (filter !== "all") {
      return (
        <div className="list-empty">
          <p className="list-empty-title">
            {filter === "unread" ? "没有未读邮件" : "没有星标邮件"}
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
    setPendingUid(message.uid);
    try {
      await onToggleStar(message);
    } finally {
      setPendingUid(null);
    }
  };

  const renderRow = (message: Message) => {
    const starred = isStarred(message);
    const unread = isUnread(message);
    const active = message.uid === selectedUid;
    const checked = selectedUids?.has(message.uid) ?? false;
    const sender = message.from[0] ?? null;
    const senderName = sender ? shortName(sender) : "（未知发件人）";
    const rowTime = formatRowTime(pickTime(message.dateSent, message.internalDate));

    const rowClass = [
      "message-row",
      active ? "message-row-active" : "",
      checked ? "message-row-selected" : "",
      selecting ? "message-row-selecting" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div className={rowClass} data-unread={unread ? "true" : undefined}>
        <button
          type="button"
          className={active ? "message-item message-item-active" : "message-item"}
          onClick={() => onSelect(message)}
          data-testid="message-item"
        >
          <span className="row-dot" aria-hidden="true" />
          <span className="row-avatar" aria-hidden="true" data-hue={avatarHue(sender?.email ?? "")}>
            {avatarInitial(sender?.name ?? sender?.email ?? "?")}
          </span>
          <span className="row-from">{senderName}</span>
          <span className={unread ? "row-subject row-unread" : "row-subject"}>
            {message.subject || "（无主题）"}
          </span>
          <span className="row-snippet">{message.snippet ?? ""}</span>
          {accountEmail && <span className="row-account">{accountEmail}</span>}
        </button>

        {!narrow && onToggleCheck && (
          <button
            type="button"
            className="row-checkbox-btn"
            aria-label={checked ? "取消勾选此邮件" : "勾选此邮件"}
            aria-pressed={checked}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCheck(message.uid);
            }}
          >
            {checked ? (
              <Check size={15} strokeWidth={2.6} aria-hidden="true" />
            ) : (
              <span
                aria-hidden="true"
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 4,
                  border: "1.5px solid var(--text-tertiary)",
                  display: "block",
                }}
              />
            )}
          </button>
        )}

        <div className="row-side" onClick={() => onSelect(message)}>
          <div className="row-meta-group">
            <button
              type="button"
              className={starred ? "row-star row-star-on" : "row-star row-star-idle"}
              onClick={(event) => {
                event.stopPropagation();
                void toggleStar(message);
              }}
              disabled={pendingUid === message.uid}
              aria-pressed={starred}
              aria-label={starred ? "取消星标" : "加星标"}
              title={starred ? "取消星标" : "加星标"}
            >
              <Star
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

          {!narrow && (
            <div className="row-hover-actions">
              {onQuickArchive && (
                <button
                  type="button"
                  className="row-quick-btn"
                  title="归档（e）"
                  aria-label="归档此邮件"
                  onClick={(event) => {
                    event.stopPropagation();
                    void onQuickArchive(message);
                  }}
                >
                  <Archive size={14} strokeWidth={1.9} aria-hidden="true" />
                </button>
              )}
              {onQuickDelete && (
                <button
                  type="button"
                  className="row-quick-btn row-quick-btn-danger"
                  title="删除（#）"
                  aria-label="删除此邮件"
                  onClick={(event) => {
                    event.stopPropagation();
                    void onQuickDelete(message);
                  }}
                >
                  <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                </button>
              )}
              {onQuickToggleSeen && (
                <button
                  type="button"
                  className="row-quick-btn"
                  title={unread ? "标为已读（u）" : "标为未读（u）"}
                  aria-label={unread ? "标为已读" : "标为未读"}
                  onClick={(event) => {
                    event.stopPropagation();
                    void onQuickToggleSeen(message);
                  }}
                >
                  {unread ? (
                    <MailOpen size={14} strokeWidth={1.9} aria-hidden="true" />
                  ) : (
                    <Mail size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="button"
                className={starred ? "row-quick-btn tool-btn-star-on" : "row-quick-btn"}
                title={starred ? "取消星标（s）" : "加星标（s）"}
                aria-label={starred ? "取消星标（快捷）" : "加星标（快捷）"}
                aria-pressed={starred}
                disabled={pendingUid === message.uid}
                onClick={(event) => {
                  event.stopPropagation();
                  void toggleStar(message);
                }}
              >
                <Star
                  size={14}
                  strokeWidth={1.9}
                  aria-hidden="true"
                  fill={starred ? "currentColor" : "none"}
                />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="list-body">
      <VirtualList
        items={ordered}
        renderItem={renderRow}
        className="message-list"
        testId="message-list"
        rowHeight={narrow ? MOBILE_ROW_HEIGHT : ROW_HEIGHT}
      />
    </div>
  );
}

export default MessageList;
