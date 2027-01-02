import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  File as FileIcon,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
} from "./icons";
import type { Attachment, AttachmentDownload, Message } from "../types";

interface Props {
  accountId: string;
  folderId: string;
  message: Message;
  /** 正文加载完之后才去问附件，省一次往返。 */
  ready: boolean;
  onError: (message: string) => void;
}

/** 字节数格式成人能读的形式。 */
export function formatAttachmentSize(bytes: number): string {
  if (bytes <= 0) {
    return "大小未知";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 按文件扩展名或 MIME 挑图标。 */
function iconForAttachment(filename: string, contentType: string) {
  const lower = filename.toLowerCase();
  const mime = contentType.toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp)$/.test(lower)) {
    return FileImage;
  }
  if (/\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(lower) || mime.includes("zip")) {
    return FileArchive;
  }
  if (/\.(xlsx?|csv|ods)$/.test(lower) || mime.includes("spreadsheet")) {
    return FileSpreadsheet;
  }
  if (/\.(js|ts|tsx|jsx|rs|py|json|xml|html|css|sh|go|java|c|cpp)$/.test(lower)) {
    return FileCode;
  }
  if (/\.(pdf|docx?|txt|md|rtf)$/.test(lower) || mime.startsWith("text/")) {
    return FileText;
  }
  return FileIcon;
}

interface PendingState {
  attachmentId: string;
  kind: "downloading" | "opening" | "saving";
}

/**
 * 一封邮件的附件列表（字节不走 IPC，只返回元数据与本地路径）。
 */
export default function AttachmentPanel({
  accountId,
  folderId,
  message,
  ready,
  onError,
}: Props) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pending, setPending] = useState<PendingState | null>(null);
  const [lastSaved, setLastSaved] = useState<{
    attachmentId: string;
    path: string;
  } | null>(null);

  useEffect(() => {
    if (!ready) {
      return;
    }
    let disposed = false;
    setAttachments([]);
    setLastSaved(null);

    void invoke<Attachment[]>("list_attachments", { messageId: message.id })
      .then((result) => {
        if (!disposed) {
          setAttachments(result);
        }
      })
      .catch((e) => {
        if (!disposed) {
          onError(String(e));
        }
      });

    return () => {
      disposed = true;
    };
  }, [ready, message.id, onError]);

  const markDownloaded = useCallback(
    (attachmentId: string, download: AttachmentDownload) => {
      setAttachments((current) =>
        current.map((one) =>
          one.id === attachmentId
            ? {
                ...one,
                downloaded: true,
                downloadedAtMs: one.downloadedAtMs ?? Date.now(),
                localPath: download.path,
                size: download.size > 0 ? download.size : one.size,
              }
            : one,
        ),
      );
    },
    [],
  );

  const download = useCallback(
    async (attachment: Attachment): Promise<AttachmentDownload | null> => {
      setPending({ attachmentId: attachment.id, kind: "downloading" });
      try {
        const result = await invoke<AttachmentDownload>("download_attachment", {
          messageId: message.id,
          accountId,
          folderId,
          uid: message.uid,
          attachmentId: attachment.id,
        });
        markDownloaded(attachment.id, result);
        setLastSaved({ attachmentId: attachment.id, path: result.path });
        return result;
      } catch (e) {
        onError(String(e));
        return null;
      } finally {
        setPending(null);
      }
    },
    [accountId, folderId, message.id, message.uid, markDownloaded, onError],
  );

  const open = useCallback(
    async (attachment: Attachment) => {
      if (!attachment.downloaded) {
        const result = await download(attachment);
        if (!result) {
          return;
        }
      }
      setPending({ attachmentId: attachment.id, kind: "opening" });
      try {
        await invoke("open_attachment", {
          messageId: message.id,
          attachmentId: attachment.id,
        });
      } catch (e) {
        onError(String(e));
      } finally {
        setPending(null);
      }
    },
    [download, message.id, onError],
  );

  const saveAs = useCallback(
    async (attachment: Attachment) => {
      const target = await saveFileDialog({
        defaultPath: attachment.filename,
      });
      if (!target) {
        return;
      }
      setPending({ attachmentId: attachment.id, kind: "saving" });
      try {
        const saved = await invoke<string>("save_attachment_as", {
          messageId: message.id,
          attachmentId: attachment.id,
          targetPath: target,
        });
        setLastSaved({ attachmentId: attachment.id, path: saved });
      } catch (e) {
        onError(String(e));
      } finally {
        setPending(null);
      }
    },
    [message.id, onError],
  );

  const revealSaved = useCallback((path: string) => {
    void revealItemInDir(path).catch(() => undefined);
  }, []);

  if (attachments.length === 0) {
    return null;
  }

  return (
    <div className="message-attachments" data-testid="message-attachments">
      <h3 className="message-attachments-title">附件（{attachments.length}）</h3>
      <ul className="message-attachment-list">
        {attachments.map((attachment) => {
          const busy = pending?.attachmentId === attachment.id;
          const Icon = iconForAttachment(attachment.filename, attachment.contentType);
          return (
            <li
              key={attachment.id}
              className="message-attachment"
              data-testid="message-attachment"
            >
              <span className="message-attachment-icon" aria-hidden="true">
                <Icon size={16} strokeWidth={1.9} />
              </span>
              <div className="message-attachment-info">
                <span className="message-attachment-name" title={attachment.contentType}>
                  {attachment.filename}
                </span>
                <span className="message-detail">
                  {formatAttachmentSize(attachment.size)}
                  {attachment.downloaded ? " · 已在本地" : ""}
                </span>
              </div>
              <span className="message-attachment-actions">
                <button
                  type="button"
                  className="message-flag-button"
                  data-testid="attachment-download"
                  disabled={busy || attachment.downloaded}
                  onClick={() => void download(attachment)}
                >
                  {attachment.downloaded ? "已下载" : busy ? "下载中…" : "下载"}
                </button>
                <button
                  type="button"
                  className="message-flag-button"
                  data-testid="attachment-open"
                  disabled={busy}
                  onClick={() => void open(attachment)}
                >
                  打开
                </button>
                <button
                  type="button"
                  className="message-flag-button"
                  data-testid="attachment-save-as"
                  disabled={busy || !attachment.downloaded}
                  onClick={() => void saveAs(attachment)}
                >
                  另存为…
                </button>
              </span>
            </li>
          );
        })}
      </ul>

      {lastSaved && (
        <p className="message-attachment-saved" data-testid="attachment-saved">
          已保存到{" "}
          <button
            type="button"
            className="message-attachment-link"
            data-testid="attachment-reveal"
            onClick={() => revealSaved(lastSaved.path)}
          >
            {lastSaved.path}
          </button>
          <span className="message-detail">（点一下用文件管理器打开所在位置）</span>
        </p>
      )}
    </div>
  );
}
