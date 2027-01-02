import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, ExternalLink, File as FileIcon, Paperclip, Search, X } from "./icons";
import { formatAttachmentSize } from "./AttachmentPanel";
import { detectPlatform } from "./SettingsModal";
import { formatRowTime } from "../time";
import type { Account, AttachmentDownload } from "../types";

export interface GlobalAttachmentDto {
  attachmentId: string;
  messageId: string;
  accountId: string;
  accountEmail: string;
  folderId: string;
  uid: number;
  filename: string;
  contentType: string;
  size: number;
  downloaded: boolean;
  localPath: string | null;
  subject: string;
  sender: string;
  dateMs: number | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: Account[];
  onJumpToMessage: (target: { accountId: string; folderId: string; uid: number }) => void;
  onError: (msg: string) => void;
}

/**
 * 跨邮箱「全部附件」中心（#26）：
 * 按文件名/发件人/主题搜索、按账号与下载态筛选、按时间或大小排序，支持按需下载、打开和回跳原信。
 */
export default function AttachmentCenterModal({
  open,
  onOpenChange,
  accounts,
  onJumpToMessage,
  onError,
}: Props) {
  const [items, setItems] = useState<GlobalAttachmentDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [accountFilter, setAccountFilter] = useState("");
  const [downloadedOnly, setDownloadedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"date" | "size">("date");
  const [busyId, setBusyId] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const skipReturnFocusRef = useRef(false);

  if (open && !wasOpenRef.current) {
    skipReturnFocusRef.current = false;
    openerRef.current =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
  }
  wasOpenRef.current = open;

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setLoading(true);
    void invoke<GlobalAttachmentDto[]>("list_all_attachments", {
      query: query.trim() || null,
      accountId: accountFilter || null,
    })
      .then((res) => {
        if (!disposed) setItems(res ?? []);
      })
      .catch((e) => {
        if (!disposed) onError(String(e));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [open, query, accountFilter, onError]);

  const visible = useMemo(() => {
    const filtered = downloadedOnly ? items.filter((one) => one.downloaded) : items;
    return [...filtered].sort((a, b) =>
      sortBy === "size" ? b.size - a.size : (b.dateMs ?? 0) - (a.dateMs ?? 0),
    );
  }, [items, downloadedOnly, sortBy]);

  const handleOpenOrDownload = async (item: GlobalAttachmentDto) => {
    setBusyId(item.attachmentId);
    try {
      let path = item.localPath;
      if (!item.downloaded || !path) {
        const dl = await invoke<AttachmentDownload>("download_attachment", {
          messageId: item.messageId,
          accountId: item.accountId,
          folderId: item.folderId,
          uid: item.uid,
          attachmentId: item.attachmentId,
        });
        path = dl.path;
        setItems((prev) =>
          prev.map((one) =>
            one.attachmentId === item.attachmentId
              ? { ...one, downloaded: true, localPath: dl.path, size: dl.size || one.size }
              : one,
          ),
        );
      }
      if (path) {
        await invoke("open_attachment", {
          messageId: item.messageId,
          attachmentId: item.attachmentId,
        });
      }
    } catch (e) {
      onError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const isMac = detectPlatform() === "macos";
  const selectedAccountEmail = accountFilter
    ? accounts.find((a) => a.id === accountFilter)?.email || "全部账号"
    : "全部账号";

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-modal att-center-modal"
          aria-describedby={undefined}
          data-testid="attachment-center-modal"
          onOpenAutoFocus={(event) => {
            if (typeof window !== "undefined" && window.innerWidth <= 760) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".mob-select-backdrop, .toast-stack")
            ) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            const skip = skipReturnFocusRef.current;
            skipReturnFocusRef.current = false;
            const opener = openerRef.current;
            openerRef.current = null;
            if (!skip && opener && opener.isConnected) {
              event.preventDefault();
              opener.focus({ preventScroll: true });
            }
          }}
        >
          <div className="settings-main">
            <header
              className={isMac ? "settings-head settings-head-mac-close" : "settings-head"}
            >
              {isMac && (
                <Dialog.Close
                  className="settings-mac-close"
                  data-testid="attachment-center-mac-close"
                  aria-label="关闭附件中心"
                >
                  <X size={8} strokeWidth={3} aria-hidden="true" />
                </Dialog.Close>
              )}
              <div className="settings-head-copy">
                <Dialog.Title className="settings-title">全部附件</Dialog.Title>
              </div>
              {!isMac && (
                <Dialog.Close
                  className="settings-close"
                  data-testid="attachment-center-close"
                  aria-label="关闭附件中心"
                >
                  <X size={16} strokeWidth={2} aria-hidden="true" />
                </Dialog.Close>
              )}
            </header>

            <div className="att-center-toolbar">
              <div className="att-center-search">
                <Search size={14} strokeWidth={2} aria-hidden="true" />
                <input
                  type="text"
                  aria-label="搜索附件文件名、主题或发件人"
                  placeholder="搜索文件名、主题或发件人…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {accounts.length > 1 && (
                <select
                  className="settings-select att-center-select-account"
                  aria-label="按账号筛选附件"
                  title={selectedAccountEmail}
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                >
                  <option value="">全部账号</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>
              )}
              <select
                className="settings-select att-center-select-sort"
                aria-label="附件排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "date" | "size")}
              >
                <option value="date">按最新</option>
                <option value="size">按大小</option>
              </select>
              <label className="about-auto-check">
                <input
                  type="checkbox"
                  checked={downloadedOnly}
                  onChange={(e) => setDownloadedOnly(e.target.checked)}
                />
                <span>仅已下载</span>
              </label>
            </div>

            <div className="settings-body">
              {loading && <p className="att-center-empty">正在整理本机附件索引…</p>}
              {!loading && visible.length === 0 && (
                <div className="att-center-empty">
                  <Paperclip size={26} strokeWidth={1.6} aria-hidden="true" />
                  <p>暂无匹配的附件（点开含附件的邮件后会自动收录元数据）</p>
                </div>
              )}
              {!loading && visible.length > 0 && (
                <ul className="att-center-list">
                  {visible.map((item) => (
                    <li key={`${item.messageId}-${item.attachmentId}`} className="att-center-row">
                      <span className="att-center-icon" aria-hidden="true">
                        <FileIcon size={16} strokeWidth={1.9} />
                      </span>
                      <div className="att-center-info">
                        <div className="att-center-name" title={item.filename}>
                          {item.filename}
                        </div>
                        <div className="att-center-meta">
                          <span className="att-meta-item">{formatAttachmentSize(item.size)}</span>
                          <span className="att-meta-sep" aria-hidden="true">·</span>
                          <span className="att-meta-item att-meta-sender" title={item.sender}>
                            {item.sender}
                          </span>
                          {item.subject && (
                            <>
                              <span className="att-meta-sep" aria-hidden="true">·</span>
                              <span
                                className="att-meta-item att-meta-subject"
                                title={item.subject}
                              >
                                {item.subject}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="att-center-meta att-center-meta-sub">
                          <span className="att-meta-item">{item.accountEmail}</span>
                          {item.dateMs && (
                            <>
                              <span className="att-meta-sep" aria-hidden="true">·</span>
                              <span className="att-meta-item">{formatRowTime(item.dateMs)}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="att-center-actions">
                        <button
                          type="button"
                          className="vault-secondary-btn"
                          disabled={busyId === item.attachmentId}
                          onClick={() => void handleOpenOrDownload(item)}
                        >
                          <Download size={13} strokeWidth={1.9} aria-hidden="true" />
                          {busyId === item.attachmentId
                            ? "处理中…"
                            : item.downloaded
                              ? "打开"
                              : "下载并打开"}
                        </button>
                        <button
                          type="button"
                          className="vault-secondary-btn"
                          onClick={() => {
                            skipReturnFocusRef.current = true;
                            onOpenChange(false);
                            onJumpToMessage({
                              accountId: item.accountId,
                              folderId: item.folderId,
                              uid: item.uid,
                            });
                          }}
                        >
                          <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                          原信
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
