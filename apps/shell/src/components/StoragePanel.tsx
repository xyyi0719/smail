import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { clearClientAvatarCache } from "../avatar";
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

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 设置 → 用量与存储面板（#39）：
 * 明确区分「邮箱服务器容量」与「本机缓存空间」，不拿本机缓存代替服务商配额。
 */
export default function StoragePanel({ accounts }: { accounts: Account[] }) {
  const [usage, setUsage] = useState<StorageUsageDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await invoke<StorageUsageDto>("storage_usage");
      setUsage(res);
    } catch (e) {
      setNote(`读取本机空间失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleClearAvatars = async () => {
    setClearing(true);
    setNote(null);
    try {
      const before = usage?.avatarsBytes ?? 0;
      const removed = await invoke<number>("clear_avatar_cache");
      clearClientAvatarCache();
      await load();
      setNote(
        removed > 0
          ? `已清理 ${removed} 个图标缓存（释放约 ${fmtBytes(before)}），不影响任何邮件与草稿。`
          : "图标缓存已为空。",
      );
    } catch (e) {
      setNote(String(e));
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="settings-stack" data-testid="storage-panel">
      <div className="settings-block">
        <h4 className="settings-group-label">本机存储空间</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <span className="settings-row-icon settings-row-icon-brand" aria-hidden="true">
              <HardDrive size={15} strokeWidth={1.9} />
            </span>
            <div className="settings-row-copy">
              <div className="settings-row-title">
                本机总占用：{usage ? fmtBytes(usage.totalBytes) : loading ? "统计中…" : "—"}
              </div>
              <div className="settings-row-desc">
                清理本机缓存仅释放本地磁盘，不会删除服务器上的邮件、草稿或你另存的文件。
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
            <span className="settings-kv-key">邮件数据库与索引</span>
            <span className="settings-kv-val tabular">
              {usage ? fmtBytes(usage.databaseBytes) : "—"}
            </span>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">
              已下载附件（{usage?.attachmentFileCount ?? 0} 个）
            </span>
            <span className="settings-kv-val tabular">
              {usage ? fmtBytes(usage.attachmentsBytes) : "—"}
            </span>
          </div>
          <div className="settings-kv-row">
            <span className="settings-kv-key">
              品牌图标缓存（{usage?.avatarFileCount ?? 0} 个）
            </span>
            <span className="settings-kv-val tabular">
              <span>{usage ? fmtBytes(usage.avatarsBytes) : "—"}</span>
              <button
                type="button"
                className="vault-secondary-btn"
                style={{ marginLeft: 10 }}
                disabled={clearing}
                onClick={() => void handleClearAvatars()}
              >
                <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
                清理图标缓存
              </button>
            </span>
          </div>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">邮箱服务器容量</h4>
        <section className="settings-group">
          {accounts.length === 0 ? (
            <div className="settings-kv-row">
              <span className="settings-kv-key">暂无账号</span>
              <span className="settings-kv-val">—</span>
            </div>
          ) : (
            accounts.map((acc) => (
              <div key={acc.id} className="settings-kv-row">
                <span className="settings-kv-key">{acc.email}</span>
                <span className="settings-kv-val">服务商未提供（不以本机缓存代替）</span>
              </div>
            ))
          )}
        </section>
      </div>

      {note && <p className="vault-message vault-ok">{note}</p>}
    </div>
  );
}
