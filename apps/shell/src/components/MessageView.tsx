import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Flag,
  FolderInput,
  Forward,
  Image as ImageIcon,
  ListTodo,
  Mail,
  MailOpen,
  MoreHorizontal,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from "./icons";
import AttachmentPanel from "./AttachmentPanel";
import EmailHtmlFrame from "./EmailHtmlFrame";
import MoveFolderMenu from "./MoveFolderMenu";
import { Skeleton } from "./ui/skeleton";
import { formatChineseDetailTime, formatRowTime, pickTime } from "../time";
import type { Folder, Message, MessageBody } from "../types";
import { getResolvedLocale, loadAppearance, subscribeAppearance } from "../appearance";
import { getFlagTexts } from "../i18n";
import { loadAliasesForAccount, subscribeDesktopPrefs } from "../preferences";
import {
  isAutoLoadRemoteImagesEnabled,
  subscribeReadingPrefs,
} from "../readingPrefs";
import { findArchiveFolder, formatAddress, isStarred, isUnread } from "../types";
import {
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
} from "../headerSanitizer";
import SenderAvatar from "./SenderAvatar";
import { useNarrow } from "../useNarrow";

interface Props {
  accountId: string;
  folderId: string;
  folders: Folder[];
  message: Message;
  onToggleSeen: (message: Message) => void | Promise<void>;
  onError: (message: string) => void;
  onAttachmentError: (message: string) => void;
  onBack: () => void;
  accountEmail?: string | null;
  isJunk?: boolean;
  onToggleStar?: () => void;
  onArchive?: (message: Message) => void | Promise<void>;
  onMarkJunk?: (message: Message) => void | Promise<void>;
  onNotJunk?: (message: Message) => void | Promise<void>;
  onMove?: (message: Message, destination: Folder) => void | Promise<void>;
  onDelete?: (message: Message) => void | Promise<void>;
  onReply?: (kind: "reply" | "reply_all" | "forward", body: MessageBody | null) => void;
  onAddTodo?: (message: Message) => void;
  onOpenInNewWindow?: (message: Message) => void;
  onNotice?: (text: string) => void;
  /** 正文加载完通知外层（便于快捷键 r/a/f 引用正文）。 */
  onBodyChange?: (body: MessageBody | null) => void;
}

/**
 * 邮件正文阅读区（桌面 + 移动共用结构）。
 *
 * - 只渲染后端消毒过的 `htmlSafe`（链接交由系统浏览器打开，不让应用跳走）。
 * - 打开未读邮件停留 1 秒自动标已读；工具栏保留唯一一份同名「标记为已读 / 标记为未读」。
 * - 完整接通归档 / 移动到文件夹 / 删除 / 回复 / 回复全部 / 转发。
 */
function MessageView({
  accountId,
  folderId,
  folders,
  message,
  onToggleSeen,
  onError,
  onAttachmentError,
  onBack,
  accountEmail = null,
  isJunk = false,
  onToggleStar,
  onArchive,
  onMarkJunk,
  onNotJunk,
  onMove,
  onDelete,
  onReply,
  onAddTodo,
  onOpenInNewWindow,
  onNotice,
  onBodyChange,
}: Props) {
  const [body, setBody] = useState<MessageBody | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [appearance, setAppearance] = useState(() => loadAppearance());
  const [, setTimePrefsTick] = useState(0);
  useEffect(() => subscribeAppearance(() => setAppearance(loadAppearance())), []);
  useEffect(() => subscribeDesktopPrefs(() => setTimePrefsTick((n) => n + 1)), []);
  const flagTexts = getFlagTexts(appearance.flagStyle, getResolvedLocale(appearance));
  const FlagIcon = appearance.flagStyle === "flag" ? Flag : Star;
  const [moveOpen, setMoveOpen] = useState(false);
  const [mobMoveOpen, setMobMoveOpen] = useState(false);
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [autoLoadRemoteImages, setAutoLoadRemoteImages] = useState(() =>
    isAutoLoadRemoteImagesEnabled(),
  );
  const [remoteImagesAllowed, setRemoteImagesAllowed] = useState(false);
  const [loadingImages, setLoadingImages] = useState(false);
  const narrow = useNarrow();

  useEffect(
    () =>
      subscribeReadingPrefs(() => {
        setAutoLoadRemoteImages(isAutoLoadRemoteImagesEnabled());
      }),
    [],
  );

  const starred = isStarred(message);
  const unread = isUnread(message);
  const sender = message.from[0] ?? null;
  const senderName = sender
    ? sanitizeDisplaySender(sender.name, sender.email, "（未知发件人）")
    : "（未知发件人）";
  const senderEmail = sender?.email ?? "";
  const archiveFolder = findArchiveFolder(folders);
  const canDirectArchive = archiveFolder !== null && archiveFolder.id !== folderId;
  const sentMs = pickTime(message.dateSent, message.internalDate);
  const matchedAlias = (() => {
    const aliases = loadAliasesForAccount(accountId);
    if (aliases.length === 0) return null;
    const recips = [...message.to, ...message.cc].map((a) => a.email.trim().toLowerCase());
    return aliases.find((a) => recips.includes(a.email.trim().toLowerCase())) ?? null;
  })();

  useEffect(() => {
    setMoreOpen(false);
    setMoveOpen(false);
    setMobMoveOpen(false);
    setMetaExpanded(false);
    setRemoteImagesAllowed(false);
    setLoadingImages(false);
  }, [accountId, folderId, message.uid]);

  useEffect(() => {
    let disposed = false;
    setBody(null);
    onBodyChange?.(null);
    setLoading(true);

    void invoke<MessageBody | null>("open_message", {
      accountId,
      folderId,
      uid: message.uid,
      ...(autoLoadRemoteImages ? { allowRemoteImages: true } : {}),
    })
      .then((result) => {
        if (!disposed) {
          setBody(result);
          onBodyChange?.(result);
        }
      })
      .catch((e) => {
        if (!disposed) {
          onError(String(e));
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [accountId, folderId, message.uid, autoLoadRemoteImages, onError, onBodyChange]);

  const plain = body?.textPlain ?? null;
  const html = body?.htmlSafe ?? null;
  const blockedImages = body?.blockedRemoteImages ?? 0;

  const handleLoadRemoteImages = async () => {
    setLoadingImages(true);
    try {
      const result = await invoke<MessageBody | null>("open_message", {
        accountId,
        folderId,
        uid: message.uid,
        allowRemoteImages: true,
      });
      if (result) {
        setBody(result);
        onBodyChange?.(result);
        setRemoteImagesAllowed(true);
      }
    } catch (e) {
      onError(String(e));
    } finally {
      setLoadingImages(false);
    }
  };

  const isDarkTheme =
    appearance.theme === "dark" ||
    (appearance.theme === "system" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const handleOpenExternalUrl = (href: string) => {
    void openUrl(href).catch(() => undefined);
  };

  const handleArchiveClick = (isMobile: boolean) => {
    if (canDirectArchive && onArchive) {
      void onArchive(message);
    } else if (isMobile) {
      setMobMoveOpen(true);
    } else {
      setMoveOpen(true);
    }
  };

  const handleExportEml = async () => {
    const safeName = (message.subject || `message-${message.uid}`)
      .replace(/[\\/:*?"<>|]/g, "_")
      .slice(0, 60);
    try {
      const targetPath = await saveFileDialog({
        title: "导出邮件为 .eml",
        defaultPath: `${safeName}.eml`,
        filters: [{ name: "EML 邮件", extensions: ["eml"] }],
      });
      if (!targetPath) return;
      await invoke<string>("export_message_eml", {
        accountId,
        folderId,
        uid: message.uid,
        targetPath,
      });
      onNotice?.("已导出为 .eml 文件");
    } catch (e) {
      onError(String(e));
    }
  };

  const moveTargets = folders.filter((folder) => folder.id !== folderId);

  return (
    <article className="reader">
      {/* ---- 移动端专属顶部圆钮栏 + 更多菜单 ---- */}
      {narrow && (
        <>
          <div className="mob-detail-top">
            <button type="button" className="mob-circle-btn" aria-label="返回列表" onClick={onBack}>
              <ChevronLeft size={22} strokeWidth={2.2} />
            </button>
            <div className="mob-detail-top-right">
              {onToggleStar && (
                <button
                  type="button"
                  className={
                    starred
                      ? appearance.flagStyle === "flag"
                        ? "mob-circle-btn mob-circle-star-on row-flag-on"
                        : "mob-circle-btn mob-circle-star-on"
                      : "mob-circle-btn"
                  }
                  aria-label={starred ? flagTexts.removeLabel : flagTexts.addLabel}
                  aria-pressed={starred}
                  onClick={onToggleStar}
                >
                  <FlagIcon size={18} strokeWidth={1.9} fill={starred ? "currentColor" : "none"} />
                </button>
              )}
              <button
                type="button"
                className="mob-circle-btn"
                aria-label="更多操作"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
              >
                <MoreHorizontal size={20} />
              </button>
            </div>
          </div>
          {moreOpen && (
            <div className="mob-more-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  void onToggleSeen(message);
                }}
              >
                {unread ? (
                  <MailOpen size={16} strokeWidth={1.9} aria-hidden="true" />
                ) : (
                  <Mail size={16} strokeWidth={1.9} aria-hidden="true" />
                )}
                {unread ? "标记为已读" : "标记为未读"}
              </button>
              {onArchive && canDirectArchive && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    handleArchiveClick(true);
                  }}
                >
                  <Archive size={16} strokeWidth={1.9} aria-hidden="true" />
                  归档
                </button>
              )}
              {isJunk
                ? onNotJunk && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        void onNotJunk(message);
                      }}
                    >
                      <ShieldCheck size={16} strokeWidth={1.9} aria-hidden="true" />
                      不是垃圾邮件
                    </button>
                  )
                : onMarkJunk && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        void onMarkJunk(message);
                      }}
                    >
                      <ShieldAlert size={16} strokeWidth={1.9} aria-hidden="true" />
                      移到垃圾箱
                    </button>
                  )}
              {onMove && moveTargets.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    setMobMoveOpen(true);
                  }}
                >
                  <FolderInput size={16} strokeWidth={1.9} aria-hidden="true" />
                  移动到文件夹…
                </button>
              )}
              {onAddTodo && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    onAddTodo(message);
                  }}
                >
                  <ListTodo size={16} strokeWidth={1.9} aria-hidden="true" />
                  加入待办
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  void handleExportEml();
                }}
              >
                <Download size={16} strokeWidth={1.9} aria-hidden="true" />
                导出邮件 (.eml)
              </button>

        {onDelete && (
                <button
                  type="button"
                  role="menuitem"
                  className="mob-menu-danger"
                  onClick={() => {
                    setMoreOpen(false);
                    void onDelete(message);
                  }}
                >
                  <Trash2 size={16} strokeWidth={1.9} aria-hidden="true" />
                  删除
                </button>
              )}
            </div>
          )}
          {mobMoveOpen && onMove && (
            <div
              className="mob-sheet-backdrop"
              data-testid="move-sheet"
              onClick={() => setMobMoveOpen(false)}
              role="presentation"
            >
              <div
                className="mob-sheet"
                role="dialog"
                aria-label="移动到文件夹"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="mob-sheet-handle" aria-hidden="true" />
                <h2 className="mob-sheet-title">移动到文件夹</h2>
                {moveTargets.length === 0 ? (
                  <p className="mob-search-hint">没有其他文件夹</p>
                ) : (
                  moveTargets.map((folder) => (
                    <button
                      key={folder.id}
                      type="button"
                      className="mob-sheet-item"
                      onClick={() => {
                        setMobMoveOpen(false);
                        void onMove(message, folder);
                      }}
                    >
                      <span className="mob-sheet-item-text">{folder.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* ---- 桌面端顶部操作工具条 ---- */}
      <div className="reader-toolbar">
        <button
          type="button"
          className="tool-btn reader-back"
          aria-label="返回列表"
          data-tip="返回列表"
          title="返回列表"
          onClick={onBack}
        >
          <ArrowLeft size={17} strokeWidth={1.9} />
        </button>

        {onArchive && (
          <button
            type="button"
            className="tool-btn"
            data-tip={canDirectArchive ? "归档（e）" : "归档"}
            title={canDirectArchive ? "归档（e）" : "归档（选择目标文件夹）"}
            aria-label="归档"
            onClick={() => handleArchiveClick(false)}
          >
            <Archive size={17} strokeWidth={1.9} />
          </button>
        )}

        {isJunk
          ? onNotJunk && (
              <button
                type="button"
                className="tool-btn"
                data-tip="不是垃圾邮件"
                title="不是垃圾邮件（移回收件箱）"
                aria-label="移回收件箱"
                onClick={() => void onNotJunk(message)}
              >
                <ShieldCheck size={17} strokeWidth={1.9} />
              </button>
            )
          : onMarkJunk && (
              <button
                type="button"
                className="tool-btn"
                data-tip="移到垃圾箱"
                title="移到垃圾箱"
                aria-label="移到垃圾箱"
                onClick={() => void onMarkJunk(message)}
              >
                <ShieldAlert size={17} strokeWidth={1.9} />
              </button>
            )}

        {onMove && (
          <div className="move-menu-anchor">
            <button
              type="button"
              className="tool-btn"
              data-tip="移动到文件夹"
              title="移动到文件夹"
              aria-label="移动到"
              aria-expanded={moveOpen}
              onClick={() => setMoveOpen((prev) => !prev)}
            >
              <FolderInput size={17} strokeWidth={1.9} />
            </button>
            {moveOpen && (
              <MoveFolderMenu
                folders={folders}
                currentFolderId={folderId}
                onSelect={(folder) => void onMove(message, folder)}
                onClose={() => setMoveOpen(false)}
              />
            )}
          </div>
        )}

        <button
          type="button"
          className="tool-btn"
          data-tip={unread ? "标记为已读（u）" : "标记为未读（u）"}
          title={unread ? "标记为已读（u）" : "标记为未读（u）"}
          aria-label={unread ? "标记为已读" : "标记为未读"}
          onClick={() => void onToggleSeen(message)}
        >
          {unread ? <MailOpen size={17} strokeWidth={1.9} /> : <Mail size={17} strokeWidth={1.9} />}
        </button>

        {onToggleStar && (
          <button
            type="button"
            className={
              starred
                ? appearance.flagStyle === "flag"
                  ? "tool-btn tool-btn-star-on row-flag-on"
                  : "tool-btn tool-btn-star-on"
                : "tool-btn"
            }
            data-tip={starred ? `${flagTexts.removeLabel}（s）` : `${flagTexts.addLabel}（s）`}
            title={starred ? `${flagTexts.removeLabel}（s）` : `${flagTexts.addLabel}（s）`}
            aria-label={starred ? flagTexts.removeLabel : flagTexts.addLabel}
            aria-pressed={starred}
            onClick={onToggleStar}
          >
            <FlagIcon size={17} strokeWidth={1.9} fill={starred ? "currentColor" : "none"} />
          </button>
        )}

        {onReply && (
          <>
            <span className="reader-toolbar-sep" aria-hidden="true" />
            <button
              type="button"
              className="tool-btn"
              data-tip="回复（r）"
              title="回复（r）"
              aria-label="回复此邮件"
              onClick={() => onReply("reply", body)}
            >
              <Reply size={17} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="tool-btn"
              data-tip="回复全部（a）"
              title="回复全部（a）"
              aria-label="全部回复此邮件"
              onClick={() => onReply("reply_all", body)}
            >
              <ReplyAll size={17} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="tool-btn"
              data-tip="转发（f）"
              title="转发（f）"
              aria-label="转发此邮件"
              onClick={() => onReply("forward", body)}
            >
              <Forward size={17} strokeWidth={1.9} />
            </button>
          </>
        )}

        {onAddTodo && (
          <button
            type="button"
            className="tool-btn"
            data-tip="加入待办"
            title="加入待办"
            aria-label="加入待办"
            onClick={() => onAddTodo(message)}
          >
            <ListTodo size={17} strokeWidth={1.9} />
          </button>
        )}

        <button
          type="button"
          className="tool-btn"
          data-tip="导出 .eml"
          title="导出 .eml 原文"
          aria-label="导出邮件"
          onClick={() => void handleExportEml()}
        >
          <Download size={17} strokeWidth={1.9} />
        </button>

        {onDelete && (
          <button
            type="button"
            className="tool-btn tool-btn-danger reader-toolbar-end"
            data-tip="删除（#）"
            title="删除（#）"
            aria-label="删除"
            onClick={() => void onDelete(message)}
          >
            <Trash2 size={17} strokeWidth={1.9} />
          </button>
        )}
      </div>

      <div className="reader-scroll">
        <div className="reader-inner">
          {isJunk && onNotJunk && (
            <div className="reader-junk-banner" data-testid="junk-notice-banner" role="region" aria-label="垃圾箱提示">
              <span className="reader-junk-banner-text">
                <ShieldAlert size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>此邮件位于垃圾箱中</span>
              </span>
              <button
                type="button"
                className="reader-junk-banner-btn"
                onClick={() => void onNotJunk(message)}
              >
                <ShieldCheck size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>不是垃圾邮件</span>
              </button>
            </div>
          )}

          <h2 className="reader-subject">{sanitizeDisplaySubject(message.subject)}</h2>

          {/* ---- 发件人行（点击展开/收起完整元信息） ---- */}
          <div className="reader-sender">
            <SenderAvatar email={senderEmail} name={senderName} />
            <div className="reader-sender-text">
              <button
                type="button"
                className="reader-sender-toggle"
                aria-expanded={metaExpanded}
                onClick={() => setMetaExpanded((prev) => !prev)}
              >
                <span>{senderName}</span>
                {metaExpanded ? (
                  <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
                )}
              </button>
              <div className="reader-sender-sub">{senderEmail}</div>
            </div>
            <div className="reader-sender-right">
              <span className="reader-sender-time">{formatRowTime(sentMs)}</span>
              {matchedAlias && (
                <span
                  className="account-badge"
                  data-testid="reader-alias-badge"
                  title={`寄给替身地址 ${matchedAlias.email}`}
                >
                  寄给：{matchedAlias.email}
                </span>
              )}
              {accountEmail && <span className="account-badge">{accountEmail}</span>}
              {!narrow && onOpenInNewWindow && (
                <button
                  type="button"
                  className="tool-btn"
                  data-testid="reader-open-new-window-btn"
                  title="在独立窗口打开"
                  aria-label="在独立窗口打开"
                  onClick={() => onOpenInNewWindow(message)}
                >
                  <ExternalLink size={15} strokeWidth={1.9} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* 完整元信息（默认紧凑呈现，点击发件人行展开完整时间与账号） */}
          <div className={metaExpanded ? "detail-meta detail-meta-expanded" : "detail-meta"}>
            <div className="meta-row">
              <span className="meta-label">收件人</span>
              <span className="meta-value">
                {message.to.length > 0
                  ? message.to.map(formatAddress).join(", ")
                  : "（无收件人）"}
              </span>
            </div>
            {message.cc.length > 0 && (
              <div className="meta-row">
                <span className="meta-label">抄送</span>
                <span className="meta-value">{message.cc.map(formatAddress).join(", ")}</span>
              </div>
            )}
            {metaExpanded && (
              <>
                <div className="meta-row">
                  <span className="meta-label">时间</span>
                  <span className="meta-value">{formatChineseDetailTime(sentMs)}</span>
                </div>
                <div className="meta-row">
                  <span className="meta-label">账号</span>
                  <span className="meta-value">{accountEmail ?? "当前账户"}</span>
                </div>
              </>
            )}
          </div>

          <div className="reader-body-divider" aria-hidden="true" />

          <AttachmentPanel
            accountId={accountId}
            folderId={folderId}
            message={message}
            ready={!loading}
            onError={onAttachmentError}
          />

          {loading && (
            <div className="reader-skeleton" aria-label="正在加载正文">
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          )}

          {!loading && html && blockedImages > 0 && !remoteImagesAllowed && (
            <div className="reader-remote-banner" data-testid="remote-images-banner">
              <span className="reader-remote-text">
                <ImageIcon size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>已拦截 {blockedImages} 张远程图片以保护隐私</span>
              </span>
              <button
                type="button"
                className="reader-remote-btn"
                disabled={loadingImages}
                onClick={() => void handleLoadRemoteImages()}
              >
                {loadingImages ? "加载中…" : "显示远程图片"}
              </button>
            </div>
          )}

          {!loading && html && (
            <EmailHtmlFrame
              html={html}
              allowRemoteImages={autoLoadRemoteImages || remoteImagesAllowed}
              darkMode={isDarkTheme}
              onOpenUrl={handleOpenExternalUrl}
            />
          )}

          {!loading && !html && plain && <pre className="message-body">{plain}</pre>}

          {!loading && !html && !plain && <p className="reader-empty">这封邮件没有正文。</p>}

          {/* ---- 桌面端底部快捷回复栏 ---- */}
          {!narrow && onReply && (
            <div className="reader-reply-bar">
              <button
                type="button"
                className="reader-reply-btn"
                onClick={() => onReply("reply", body)}
              >
                <Reply size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>回复</span>
              </button>
              <button
                type="button"
                className="reader-reply-btn"
                onClick={() => onReply("reply_all", body)}
              >
                <ReplyAll size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>回复全部</span>
              </button>
              <button
                type="button"
                className="reader-reply-btn"
                onClick={() => onReply("forward", body)}
              >
                <Forward size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>转发</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ---- 移动端底部悬浮动作条 ---- */}
      {narrow && onReply && (
        <div className="mob-actionbar">
          <button type="button" onClick={() => onReply("reply", body)}>
            <Reply size={18} strokeWidth={1.9} aria-hidden="true" />
            <span>回复</span>
          </button>
          <button type="button" onClick={() => onReply("reply_all", body)}>
            <ReplyAll size={18} strokeWidth={1.9} aria-hidden="true" />
            <span>回复全部</span>
          </button>
          <button type="button" onClick={() => onReply("forward", body)}>
            <Forward size={18} strokeWidth={1.9} aria-hidden="true" />
            <span>转发</span>
          </button>
        </div>
      )}
    </article>
  );
}

export default MessageView;
