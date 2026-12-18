import { useState } from "react";
import { Paperclip, Star } from "lucide-react";
import { formatRowTime, pickTime } from "../time";
import VirtualList, { ROW_HEIGHT } from "./VirtualList";
import { useNarrow } from "../useNarrow";
import { avatarHue, avatarInitial } from "../avatar";
import type { Message } from "../types";
import { isStarred, isUnread, shortName } from "../types";

interface Props {
  /**
   * **已经排好序**的邮件（新的在上）。排序由调用方负责——
   * 键盘导航和列表渲染要看到同一份顺序，排序放在一处做一次即可。
   */
  ordered: Message[];
  selectedUid: number | null;
  onSelect: (message: Message) => void;
  /**
   * 切换星标。
   *
   * 返回 Promise 是为了让列表知道请求还在路上——连点两次会把
   * 「加星 / 取消星」互相抵消，所以请求没回来之前按钮是禁用的。
   */
  onToggleStar: (message: Message) => void | Promise<void>;
  /** 当前账户的邮箱（移动端每行右侧的「账号」小字；桌面在侧栏里，不显示）。 */
  accountEmail?: string | null;
}

/** 移动端列表行高：三行文字（名字/主题/摘要）+ 内边距。与 `mail.css` 的 86px 一致。 */
const MOBILE_ROW_HEIGHT = 86;

/**
 * 邮件列表（桌面与移动端**同一套结构**，只按屏幕改密度）。
 *
 * 一行三段（参考 WaftMail）：
 *
 * * 未读点槽（10px）——未读靠字重 + 一个 6px 圆点，不靠底色；
 * * 头像（浅底彩字，按地址哈希取色相——同一发件人永远同色）；
 * * 三行文字：发件人 + 时间 / 主题 / 摘要（移动端第二行右侧多一个「账号」）。
 *
 * 星标、附件图标与时间在主按钮**外面**的 `.row-side` 里：按钮里不能套按钮。
 * 点那一小块等同于点这一行，点星标只切星标。
 */
function MessageList({
  ordered,
  selectedUid,
  onSelect,
  onToggleStar,
  accountEmail = null,
}: Props) {
  // 正在提交星标意图的那封邮件（uid）；同一时刻只允许一个。
  const [pendingUid, setPendingUid] = useState<number | null>(null);
  // 移动端行高与桌面不同；虚拟列表的滚动位置按行高算，所以必须传进去。
  const narrow = useNarrow();

  if (ordered.length === 0) {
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
    const sender = message.from[0] ?? null;
    const senderName = sender ? shortName(sender) : "（未知发件人）";
    const rowTime = formatRowTime(pickTime(message.dateSent, message.internalDate));
    return (
      <div
        className={
          message.uid === selectedUid ? "message-row message-row-active" : "message-row"
        }
        data-unread={unread ? "true" : undefined}
      >
        <button
          type="button"
          className={
            message.uid === selectedUid ? "message-item message-item-active" : "message-item"
          }
          onClick={() => onSelect(message)}
          data-testid="message-item"
        >
          {/* 未读圆点：独立槽位，不挤头像。 */}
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
        <div className="row-side" onClick={() => onSelect(message)}>
          <button
            type="button"
            className={starred ? "row-star row-star-on" : "row-star"}
            onClick={(event) => {
              event.stopPropagation();
              void toggleStar(message);
            }}
            disabled={pendingUid === message.uid}
            aria-pressed={starred}
            aria-label={starred ? "取消星标" : "加星标"}
            title={starred ? "取消星标" : "加星标"}
          >
            <Star size={15} strokeWidth={1.9} aria-hidden="true" fill={starred ? "currentColor" : "none"} />
          </button>
          {message.hasAttachment && (
            <Paperclip size={13} strokeWidth={2} className="row-clip" aria-label="有附件" />
          )}
          <span className="row-date">{rowTime}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="list-body">
      {/* **虚拟列表**：只渲染视口里那十几行。全渲染时 500 封是 3148 个 DOM 节点、
          首次打开 262ms（2026-11-10 实测）；虚拟化后渲染行数与总数无关。
          代价见 `VirtualList` 的注释：行高必须是常数。 */}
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
