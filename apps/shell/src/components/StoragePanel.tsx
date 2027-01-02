import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { FolderInput, HardDrive, Paperclip, RefreshCw, Sparkle, Trash2 } from "./icons";
import { formatBytes } from "../attachmentLimits";
import { clearClientAvatarCache } from "../avatar";
import { dismissToast, showToast } from "../toast";
import type { Account } from "../types";

export interface StorageUsageDto {
  databaseBytes: number;
  attachmentsBytes: number;
  avatarsBytes: number;
  totalBytes: number;
  accountCount: number;
  attachmentFileCount: number;
  avatarFileCount: number;
}

export interface AccountQuotaDto {
  accountId: string;
  email: string;
  supported: boolean;
  usedBytes: number | null;
  limitBytes: number | null;
  checkedAtMs: number;
  note: string;
}

export interface AiUsageGroupDto {
  key: string;
  requests: number;
  estimatedTokens: number;
  hasExactBilling: boolean;
}

export interface AiUsageStatsDto {
  totalRequests: number;
  totalEstimatedTokens: number;
  byProvider: AiUsageGroupDto[];
  byTask: AiUsageGroupDto[];
}

interface ClearCacheResultDto {
  removedFiles: number;
  freedBytes: number;
}

interface AttachmentDownloadDirDto {
  dir: string;
  defaultDir: string;
  isCustom: boolean;
}

const TASK_LABELS: Record<string, string> = {
  summarize: "邮件摘要",
  draft_reply: "代拟回复",
  briefing: "今日简报",
  classify: "智能分类",
  custom: "自由提问",
};

/**
 * 设置 → 用量与存储面板（#39）：
 * 明确分开「邮箱服务器容量」「本机存储空间」与「AI 用量统计」，清理前明确展示预计释放空间与保留范围。
 */
export default function StoragePanel({
  accounts,
  onOpenAttachments,
}: {
  accounts: Account[];
  onOpenAttachments?: () => void;
}) {
  const [usage, setUsage] = useState<StorageUsageDto | null>(null);
  const [quotas, setQuotas] = useState<AccountQuotaDto[]>([]);
  const [aiUsage, setAiUsage] = useState<AiUsageStatsDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState<"avatars" | "attachments" | "ai" | null>(null);
  const [downloadDirInfo, setDownloadDirInfo] = useState<AttachmentDownloadDirDto | null>(null);
  const [changingDir, setChangingDir] = useState(false);
  const isMobileOs =
    typeof navigator !== "undefined" &&
    /android|iphone|ipad|ipod/i.test(navigator.userAgent || "");

  const setNote = (text: string | null, kind: "ok" | "error" = "ok") => {
    if (text) {
      showToast({
        kind,
        text,
        id: "storage-note",
        testId: "storage-note",
      });
    } else {
      dismissToast("storage-note");
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [u, q, ai, dlDir] = await Promise.all([
        invoke<StorageUsageDto>("storage_usage"),
        invoke<AccountQuotaDto[]>("get_account_quotas").catch(() => []),
        invoke<AiUsageStatsDto>("get_ai_usage_stats").catch(() => null),
        !isMobileOs
          ? invoke<AttachmentDownloadDirDto>("get_attachment_download_dir").catch(() => null)
          : Promise.resolve(null),
      ]);
      setUsage(u);
      setQuotas(Array.isArray(q) ? q : []);
      setAiUsage(ai);
      if (dlDir && typeof dlDir.dir === "string") {
        setDownloadDirInfo(dlDir);
      }
    } catch (e) {
      setNote(`读取空间与用量统计失败：${String(e)}`, "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleClearAvatars = async () => {
    setClearing("avatars");
    setNote(null);
    try {
      const before = usage?.avatarsBytes ?? 0;
      const removed = await invoke<number>("clear_avatar_cache");
      clearClientAvatarCache();
      await load();
      setNote(
        removed > 0
          ? `已清理 ${removed} 个图标缓存（实际释放约 ${formatBytes(before)}），不影响草稿、待发附件、本地归档和另存文件。`
          : "图标缓存已为空。",
      );
    } catch (e) {
      setNote(String(e), "error");
    } finally {
      setClearing(null);
    }
  };

  const handleClearAttachmentCache = async () => {
    setClearing("attachments");
    setNote(null);
    try {
      const res = await invoke<ClearCacheResultDto>("clear_attachment_cache");
      await load();
      setNote(
        res.removedFiles > 0
          ? `已清理 ${res.removedFiles} 个已下载附件缓存（实际释放 ${formatBytes(res.freedBytes)}）。草稿、待发附件、本地归档与你另存的文件已完整保留，邮件里的附件可随时重新下载。`
          : "当前没有可清理的附件缓存。",
      );
    } catch (e) {
      setNote(String(e), "error");
    } finally {
      setClearing(null);
    }
  };

  const handleChooseDownloadDir = async () => {
    setChangingDir(true);
    try {
      const picked = await openFileDialog({
        directory: true,
        multiple: false,
        title: "选择附件默认下载目录",
        defaultPath: downloadDirInfo?.dir || undefined,
      });
      if (!picked || Array.isArray(picked)) return;
      const updated = await invoke<AttachmentDownloadDirDto>("set_attachment_download_dir", {
        dir: picked,
      });
      setDownloadDirInfo(updated);
      setNote(`已将附件默认下载目录更改为：${updated.dir}`);
    } catch (e) {
      setNote(String(e), "error");
    } finally {
      setChangingDir(false);
    }
  };

  const handleResetDownloadDir = async () => {
    setChangingDir(true);
    try {
      const updated = await invoke<AttachmentDownloadDirDto>("set_attachment_download_dir", {
        dir: null,
      });
      setDownloadDirInfo(updated);
      setNote(`已恢复默认附件下载目录：${updated.dir}`);
    } catch (e) {
      setNote(String(e), "error");
    } finally {
      setChangingDir(false);
    }
  };

  const handleClearAiUsage = async () => {
    setClearing("ai");
    setNote(null);
    try {
      await invoke("clear_ai_usage_stats");
      await load();
      setNote("已清空本机 AI 调用统计记录。");
    } catch (e) {
      setNote(String(e), "error");
    } finally {
      setClearing(null);
    }
  };

  const quotaRows: AccountQuotaDto[] =
    quotas.length > 0
      ? quotas
      : accounts.map((acc) => ({
          accountId: acc.id,
          email: acc.email,
          supported: false,
          usedBytes: null,
          limitBytes: null,
          checkedAtMs: Date.now(),
          note: "服务商未提供（不以本机缓存代替）",
        }));

  return (
    <div className="settings-stack" data-testid="storage-panel">
      {/* 1. 本机空间 */}
      <div className="settings-block">
        <h4 className="settings-group-label">本机存储空间</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <span className="settings-row-icon settings-row-icon-brand" aria-hidden="true">
              <HardDrive size={15} strokeWidth={1.9} />
            </span>
            <div className="settings-row-copy">
              <div className="settings-row-title">
                本机总占用：{usage ? formatBytes(usage.totalBytes) : loading ? "统计中…" : "—"}
              </div>
            </div>
            <button
              type="button"
              className="vault-secondary-btn"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
              刷新
            </button>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">邮件数据库、正文与全文索引</span>
            <span className="settings-kv-val tabular">
              {usage ? formatBytes(usage.databaseBytes) : "—"}
            </span>
          </div>
          {!isMobileOs && (
            <div className="settings-action-row" data-testid="attachment-download-dir-row">
              <div className="settings-row-copy">
                <div className="settings-row-title">附件默认下载位置</div>
                <div
                  className="settings-kv-mono"
                  style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2, wordBreak: "break-all" }}
                  data-testid="attachment-download-dir-value"
                >
                  {downloadDirInfo?.dir ?? "系统下载目录 / Smail"}
                </div>
              </div>
              <div className="storage-inline-val">
                <button
                  type="button"
                  className="vault-secondary-btn storage-clear-btn"
                  data-testid="change-download-dir-btn"
                  disabled={changingDir}
                  onClick={() => void handleChooseDownloadDir()}
                >
                  <FolderInput size={13} strokeWidth={1.9} aria-hidden="true" />
                  更改目录
                </button>
                {downloadDirInfo?.isCustom && (
                  <button
                    type="button"
                    className="vault-secondary-btn storage-clear-btn"
                    data-testid="reset-download-dir-btn"
                    disabled={changingDir}
                    onClick={() => void handleResetDownloadDir()}
                  >
                    恢复默认
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="settings-kv-row">
            <span className="settings-kv-key">
              已下载附件缓存（{usage?.attachmentFileCount ?? 0} 个 · 清理预计释放{" "}
              {usage ? formatBytes(usage.attachmentsBytes) : "—"}）
            </span>
            <span className="settings-kv-val storage-inline-val tabular">
              {onOpenAttachments && (
                <button
                  type="button"
                  className="vault-secondary-btn storage-clear-btn"
                  data-testid="storage-open-attachments-btn"
                  onClick={onOpenAttachments}
                >
                  <Paperclip size={13} strokeWidth={1.9} aria-hidden="true" />
                  筛选大附件
                </button>
              )}
              <button
                type="button"
                className="vault-secondary-btn storage-clear-btn"
                data-testid="clear-attachment-cache-btn"
                disabled={clearing !== null || !usage || usage.attachmentsBytes === 0}
                onClick={() => void handleClearAttachmentCache()}
              >
                <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
                {clearing === "attachments" ? "清理中…" : "清理缓存"}
              </button>
            </span>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">
              品牌图标缓存（{usage?.avatarFileCount ?? 0} 个 · 预计释放{" "}
              {usage ? formatBytes(usage.avatarsBytes) : "—"}）
            </span>
            <span className="settings-kv-val storage-inline-val tabular">
              <button
                type="button"
                className="vault-secondary-btn storage-clear-btn"
                data-testid="clear-avatar-cache-storage-btn"
                disabled={clearing !== null}
                onClick={() => void handleClearAvatars()}
              >
                <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
                {clearing === "avatars" ? "清理中…" : "清理图标缓存"}
              </button>
            </span>
          </div>
        </section>
      </div>

      {/* 2. 邮箱服务器容量 */}
      <div className="settings-block">
        <h4 className="settings-group-label">邮箱服务器容量</h4>
        <section className="settings-group">
          {quotaRows.length === 0 ? (
            <div className="settings-kv-row">
              <span className="settings-kv-key">暂无账号</span>
              <span className="settings-kv-val">—</span>
            </div>
          ) : (
            quotaRows.map((q) => (
              <div key={q.accountId} className="settings-kv-row" data-testid="storage-quota-row">
                <span className="settings-kv-key">{q.email}</span>
                <span className="settings-kv-val tabular">
                  {q.supported && q.usedBytes != null && q.limitBytes != null
                    ? `${formatBytes(q.usedBytes)} / ${formatBytes(q.limitBytes)}`
                    : q.note}
                </span>
              </div>
            ))
          )}
        </section>
      </div>

      {/* 3. AI 用量统计（桌面端专属） */}
      {!isMobileOs && (
      <div className="settings-block">
        <h4 className="settings-group-label">AI 本机调用统计</h4>
        <section className="settings-group" data-testid="storage-ai-usage">
          <div className="settings-action-row">
            <span className="settings-row-icon settings-row-icon-neutral" aria-hidden="true">
              <Sparkle size={15} strokeWidth={1.9} />
            </span>
            <div className="settings-row-copy">
              <div className="settings-row-title">
                累计调用 {aiUsage?.totalRequests ?? 0} 次 · 约{" "}
                {(aiUsage?.totalEstimatedTokens ?? 0).toLocaleString()} Tokens（估算）
              </div>
            </div>
            <button
              type="button"
              className="vault-secondary-btn"
              data-testid="clear-ai-usage-btn"
              disabled={clearing !== null || !aiUsage || aiUsage.totalRequests === 0}
              onClick={() => void handleClearAiUsage()}
            >
              <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
              清除统计
            </button>
          </div>
          {aiUsage && aiUsage.byProvider.length > 0 && (
            <>
              {aiUsage.byProvider.map((g) => (
                <div key={`p-${g.key}`} className="settings-kv-row">
                  <span className="settings-kv-key">{g.key}</span>
                  <span className="settings-kv-val tabular">
                    {g.requests} 次 · 约 {g.estimatedTokens.toLocaleString()} Tokens
                    {g.hasExactBilling ? "" : "（估算）"}
                  </span>
                </div>
              ))}
              {aiUsage.byTask.map((g) => (
                <div key={`t-${g.key}`} className="settings-kv-row">
                  <span className="settings-kv-key">
                    功能 · {TASK_LABELS[g.key] ?? g.key}
                  </span>
                  <span className="settings-kv-val tabular">{g.requests} 次</span>
                </div>
              ))}
            </>
          )}
        </section>
      </div>
      )}
    </div>
  );
}
