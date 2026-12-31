import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  CloudDownload,
  CloudUpload,
  Download,
  FolderInput,
  Lock,
  ShieldCheck,
} from "./icons";
import type { Account, Folder } from "../types";

const JIANGUO_BASE = "https://dav.jianguoyun.com/dav/";
const VAULT_STATUS_KEY = "smail.vault.status";

export interface VaultSyncStatus {
  kind: "upload" | "import";
  at: number;
  baseUrl: string;
  username: string;
  remoteDir: string;
  accountCount: number;
  ciphertextBytes?: number;
}

/** 读取本机记录的最近一次云端同步元信息（绝不含应用密码或主密码）。 */
export function loadVaultSyncStatus(): VaultSyncStatus | null {
  try {
    const raw = window.localStorage.getItem(VAULT_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VaultSyncStatus>;
    if (
      (parsed.kind !== "upload" && parsed.kind !== "import") ||
      typeof parsed.at !== "number" ||
      typeof parsed.baseUrl !== "string" ||
      typeof parsed.username !== "string" ||
      typeof parsed.remoteDir !== "string" ||
      typeof parsed.accountCount !== "number"
    ) {
      return null;
    }
    return {
      kind: parsed.kind,
      at: parsed.at,
      baseUrl: parsed.baseUrl,
      username: parsed.username,
      remoteDir: parsed.remoteDir,
      accountCount: parsed.accountCount,
      ciphertextBytes:
        typeof parsed.ciphertextBytes === "number" ? parsed.ciphertextBytes : undefined,
    };
  } catch {
    return null;
  }
}

function saveVaultSyncStatus(status: VaultSyncStatus): void {
  try {
    window.localStorage.setItem(VAULT_STATUS_KEY, JSON.stringify(status));
  } catch {
    // localStorage 不可用时退化为内存态
  }
}

function clearVaultSyncStatus(): void {
  try {
    window.localStorage.removeItem(VAULT_STATUS_KEY);
  } catch {
    // ignore
  }
}

function formatSyncTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatRemotePath(remoteDir: string): string {
  const dir = remoteDir.replace(/^\/+|\/+$/g, "");
  return dir ? `${dir}/smail-vault.bin` : "smail-vault.bin";
}

interface UploadResult {
  accountCount: number;
  ciphertextBytes: number;
  persisted?: boolean;
}
interface QuickUploadResult {
  accountCount: number;
  ciphertextBytes: number;
  baseUrl: string;
  username: string;
  remoteDir: string;
}
interface ImportResult {
  imported: number;
  skippedExisting: string[];
  withoutCredential: string[];
  persisted?: boolean;
}
interface VaultConnectionStatus {
  connected: boolean;
  persisted: boolean;
  baseUrl: string | null;
  username: string | null;
  remoteDir: string | null;
}

interface ImportPreviewDto {
  fileCount: number;
  messageCount: number;
  corruptedFiles: string[];
  sampleSubjects: string[];
}

interface ImportMailResultDto {
  imported: number;
  skippedDuplicates: number;
  failedCount: number;
  errors: string[];
  targetFolderId: string;
  targetFolderName: string;
}

interface ExportMailResultDto {
  exported: number;
  incompleteCount: number;
  outputPath: string;
}

interface Props {
  accounts?: Account[];
  onImported?: () => void;
  onStatusChange?: (status: VaultSyncStatus | null) => void;
}

/**
 * 账户配置备份与迁移（WebDAV + 客户端端到端加密）与 EML / MBOX 历史邮件迁移（#36）。
 */
export default function VaultSyncPanel({
  accounts = [],
  onImported,
  onStatusChange,
}: Props = {}) {
  const [status, setStatus] = useState<VaultSyncStatus | null>(() => loadVaultSyncStatus());
  const [baseUrl, setBaseUrl] = useState(() => status?.baseUrl || JIANGUO_BASE);
  const [username, setUsername] = useState(() => status?.username || "");
  const [appPassword, setAppPassword] = useState("");
  const [remoteDir, setRemoteDir] = useState(() =>
    status ? status.remoteDir : "smail",
  );
  const [passphrase, setPassphrase] = useState("");
  const [conn, setConn] = useState<VaultConnectionStatus | null>(null);
  const [connLoading, setConnLoading] = useState(true);
  const [busy, setBusy] = useState<"upload" | "quick" | "import" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  // #36 历史邮件 EML / MBOX 导入导出状态
  const [migAccountId, setMigAccountId] = useState<string>(() => accounts[0]?.id ?? "");
  const [migFolders, setMigFolders] = useState<Folder[]>([]);
  const [exportFolderId, setExportFolderId] = useState<string>("");
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);
  const [importPreview, setImportPreview] = useState<ImportPreviewDto | null>(null);
  const [migBusy, setMigBusy] = useState<"preview" | "import" | "export" | null>(null);
  const [migMessage, setMigMessage] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (!migAccountId && accounts[0]) {
      setMigAccountId(accounts[0].id);
    }
  }, [accounts, migAccountId]);

  useEffect(() => {
    if (!migAccountId) {
      setMigFolders([]);
      setExportFolderId("");
      return;
    }
    let disposed = false;
    void invoke<Folder[]>("list_folders", { accountId: migAccountId })
      .then((list) => {
        if (disposed || !Array.isArray(list)) return;
        setMigFolders(list);
        setExportFolderId((curr) =>
          list.some((f) => f.id === curr) ? curr : (list[0]?.id ?? ""),
        );
      })
      .catch(() => {
        if (!disposed) setMigFolders([]);
      });
    return () => {
      disposed = true;
    };
  }, [migAccountId]);

  const handlePickImportFiles = async () => {
    setMigMessage(null);
    try {
      const picked = await openFileDialog({
        title: "选择要导入的 EML 或 MBOX 邮件文件",
        multiple: true,
        filters: [{ name: "邮件文件 (EML / MBOX)", extensions: ["eml", "mbox"] }],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (paths.length === 0) return;
      setSelectedImportPaths(paths);
      setMigBusy("preview");
      const preview = await invoke<ImportPreviewDto>("preview_mail_import", { paths });
      setImportPreview(preview);
    } catch (e) {
      setMigMessage({ kind: "err", text: `预览文件失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  const handleConfirmMailImport = async () => {
    if (!migAccountId || selectedImportPaths.length === 0) return;
    setMigBusy("import");
    setMigMessage(null);
    try {
      const res = await invoke<ImportMailResultDto>("import_mail_files", {
        accountId: migAccountId,
        folderName: "本地归档",
        paths: selectedImportPaths,
      });
      const parts = [`已导入 ${res.imported} 封邮件至「${res.targetFolderName}」`];
      if (res.skippedDuplicates > 0) {
        parts.push(`跳过 ${res.skippedDuplicates} 封重复邮件`);
      }
      if (res.failedCount > 0) {
        parts.push(`${res.failedCount} 封损坏或无法解析（${res.errors.slice(0, 2).join("；")}）`);
      }
      setMigMessage({
        kind: res.failedCount > 0 ? "warn" : "ok",
        text: parts.join("；") + "。导入仅保存在本机，不会自动上传至任何邮箱服务器。",
      });
      setSelectedImportPaths([]);
      setImportPreview(null);
      onImported?.();
    } catch (e) {
      setMigMessage({ kind: "err", text: `导入失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  const handleExportMbox = async () => {
    if (!migAccountId || !exportFolderId) return;
    setMigBusy("export");
    setMigMessage(null);
    try {
      const folder = migFolders.find((f) => f.id === exportFolderId);
      const safeName = (folder?.name || folder?.rawName || "mail-export")
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 48);
      const targetPath = await saveFileDialog({
        title: "导出文件夹邮件为 MBOX",
        defaultPath: `${safeName}.mbox`,
        filters: [{ name: "MBOX 归档", extensions: ["mbox"] }],
      });
      if (!targetPath) return;
      const res = await invoke<ExportMailResultDto>("export_folder_mbox", {
        accountId: migAccountId,
        folderId: exportFolderId,
        targetPath,
      });
      const suffix =
        res.incompleteCount > 0
          ? `；其中 ${res.incompleteCount} 封尚未在本机下载完整正文（仅导出邮件头与摘要，请先打开或同步完整正文后再备份）`
          : "";
      setMigMessage({
        kind: res.incompleteCount > 0 ? "warn" : "ok",
        text: `已导出 ${res.exported} 封邮件至 ${res.outputPath}${suffix}。`,
      });
    } catch (e) {
      setMigMessage({ kind: "err", text: `导出失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  useEffect(() => {
    let disposed = false;
    void invoke<VaultConnectionStatus>("vault_connection_status")
      .then((res) => {
        if (disposed || !res) return;
        setConn(res);
        if (res.connected) {
          if (res.baseUrl) setBaseUrl((prev) => prev || res.baseUrl!);
          if (res.username) setUsername((prev) => prev || res.username!);
          if (res.remoteDir != null) setRemoteDir((prev) => prev || res.remoteDir!);
        }
      })
      .catch(() => {
        if (!disposed) {
          setConn({
            connected: false,
            persisted: false,
            baseUrl: null,
            username: null,
            remoteDir: null,
          });
        }
      })
      .finally(() => {
        if (!disposed) setConnLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const canSubmit =
    baseUrl.trim() !== "" &&
    username.trim() !== "" &&
    appPassword.trim() !== "" &&
    passphrase.trim() !== "" &&
    busy === null;

  const params = () => ({
    baseUrl: baseUrl.trim(),
    username: username.trim(),
    appPassword: appPassword.trim(),
    remoteDir: remoteDir.trim(),
  });

  const commitStatus = (next: VaultSyncStatus) => {
    saveVaultSyncStatus(next);
    setStatus(next);
    onStatusChange?.(next);
  };

  const handleClearStatus = () => {
    clearVaultSyncStatus();
    setStatus(null);
    setConn({
      connected: false,
      persisted: false,
      baseUrl: null,
      username: null,
      remoteDir: null,
    });
    setMessage(null);
    onStatusChange?.(null);
    void invoke("vault_clear_connection").catch(() => undefined);
  };

  const handleQuickUpload = async () => {
    setBusy("quick");
    setMessage(null);
    try {
      const r = await invoke<QuickUploadResult>("vault_quick_upload");
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      setMessage({
        kind: "ok",
        text: `已上传 ${r.accountCount} 个账户（密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。`,
      });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleUpload = async () => {
    setBusy("upload");
    setMessage(null);
    const current = params();
    try {
      const r = await invoke<UploadResult>("vault_upload", {
        params: current,
        passphrase,
      });
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      setConn({
        connected: true,
        persisted: Boolean(r.persisted),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
      });
      setMessage({
        kind: "ok",
        text: `已上传 ${r.accountCount} 个账户（密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。换设备后用同样的主密码「下载」即可恢复。`,
      });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async () => {
    setBusy("import");
    setMessage(null);
    const current = params();
    try {
      const r = await invoke<ImportResult>("vault_import", {
        params: current,
        passphrase,
      });
      commitStatus({
        kind: "import",
        at: Date.now(),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
        accountCount: r.imported + r.skippedExisting.length,
      });
      setConn({
        connected: true,
        persisted: Boolean(r.persisted),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
      });
      const parts = [`已导入 ${r.imported} 个账户`];
      if (r.skippedExisting.length > 0) {
        parts.push(`跳过 ${r.skippedExisting.length} 个本机已存在的账户（${r.skippedExisting.join("、")}）`);
      }
      if (r.withoutCredential.length > 0) {
        parts.push(
          `其中 ${r.withoutCredential.join("、")} 的授权码没能写入本机钥匙串，请在账户设置里重新填写`,
        );
      }
      setMessage({
        kind: r.withoutCredential.length > 0 ? "warn" : "ok",
        text: parts.join("；") + "。",
      });
      onImported?.();
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-stack" data-testid="vault-sync-panel">
      {/* 顶部概览与状态卡 */}
      <section className="settings-group" data-testid="vault-status-card">
        <div className="vault-hero">
          <span
            className={
              status
                ? "settings-row-icon settings-row-icon-ok vault-hero-icon"
                : "settings-row-icon settings-row-icon-brand vault-hero-icon"
            }
            aria-hidden="true"
          >
            {status ? (
              <ShieldCheck size={18} strokeWidth={1.9} />
            ) : (
              <CloudUpload size={18} strokeWidth={1.9} />
            )}
          </span>
          <div className="vault-hero-copy">
            <div className="vault-hero-title-row">
              <h3 className="vault-hero-title">端到端加密账户同步</h3>
              <span
                className={
                  status
                    ? "settings-pill settings-pill-ok"
                    : "settings-pill settings-pill-neutral"
                }
                data-testid="vault-status-pill"
              >
                {status ? (
                  <>
                    <ShieldCheck size={11} strokeWidth={2.2} aria-hidden="true" />
                    {status.kind === "upload" ? "已备份到云端" : "已从云端恢复"}
                  </>
                ) : (
                  "未备份"
                )}
              </span>
            </div>
            <p className="vault-hero-desc">
              将本机账户配置与授权码在本地加密后上传至坚果云等 WebDAV 服务，换设备时输入同一主密码即可一键恢复。
            </p>
          </div>
          {(status || conn?.connected) && (
            <button
              type="button"
              className="settings-row-action"
              data-testid="vault-clear-connection-btn"
              onClick={handleClearStatus}
            >
              {conn?.connected ? "退出登录" : "清除记录"}
            </button>
          )}
        </div>

        {(status || conn?.connected) && (
          <div className="vault-status-meta" data-testid="vault-status-meta">
            {status && (
              <div className="settings-kv-row">
                <span className="settings-kv-key">最近同步</span>
                <span className="settings-kv-val tabular">
                  {status.kind === "upload"
                    ? `已上传 ${status.accountCount} 个账户${
                        status.ciphertextBytes != null
                          ? `（${(status.ciphertextBytes / 1024).toFixed(1)} KB）`
                          : ""
                      }`
                    : `已同步 ${status.accountCount} 个账户`}
                  {" · "}
                  {formatSyncTime(status.at)}
                </span>
              </div>
            )}
            <div className="settings-kv-row">
              <span className="settings-kv-key">云端位置</span>
              <span className="settings-kv-val settings-kv-mono">
                {status?.username ?? conn?.username ?? "—"} ·{" "}
                {formatRemotePath(status?.remoteDir ?? conn?.remoteDir ?? "smail")}
              </span>
            </div>
            {conn?.connected ? (
              <div className="vault-status-actions">
                <button
                  type="button"
                  className="btn-primary vault-quick-btn"
                  data-testid="vault-quick-upload"
                  onClick={() => void handleQuickUpload()}
                  disabled={busy !== null}
                >
                  <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
                  {busy === "quick" ? "上传中…" : "上传现有设置"}
                </button>
                <span className="vault-status-hint">
                  {conn.persisted
                    ? "已保存登录凭据至系统钥匙串，无需重复输入密码"
                    : "仅本次会话有效（系统钥匙串不可用）"}
                </span>
              </div>
            ) : (
              status &&
              !connLoading && (
                <p className="vault-status-relogin-hint">
                  在下方填写密码登录一次后，即可直接点击「上传现有设置」免密同步。
                </p>
              )
            )}
          </div>
        )}
      </section>

      {!conn?.connected && (
      <form
        className="settings-stack"
        data-testid="vault-config-form"
        onSubmit={(e) => e.preventDefault()}
      >
        {/* 分组一：WebDAV 服务凭据 */}
        <div className="settings-block">
          <h4 className="settings-group-label">WebDAV 服务</h4>
          <section className="settings-group vault-section-pad">
            <div className="vault-form-grid">
              <label className="field">
                <span>坚果云账号（邮箱）</span>
                <input
                  type="email"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="off"
                />
              </label>

              <label className="field">
                <span>应用密码</span>
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder="第三方应用密码，非登录密码"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              <label className="field">
                <span>服务端地址</span>
                <input
                  type="url"
                  className="vault-mono-input"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={JIANGUO_BASE}
                  spellCheck={false}
                />
              </label>

              <label className="field">
                <span>远端目录</span>
                <input
                  type="text"
                  className="vault-mono-input"
                  value={remoteDir}
                  onChange={(e) => setRemoteDir(e.target.value)}
                  placeholder="smail"
                  spellCheck={false}
                />
              </label>
            </div>
          </section>
        </div>

        {/* 分组二：端到端加密主密码 */}
        <div className="settings-block">
          <h4 className="settings-group-label">端到端加密</h4>
          <section className="settings-group vault-section-pad">
            <label className="field">
              <span>主密码（端到端加密密钥）</span>
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="用于加解密同步密文，请妥善记忆"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <div className="vault-security-note">
              <Lock size={13} strokeWidth={2} aria-hidden="true" />
              <span>
                主密码不上传服务端；登录成功后凭据仅托管于本机系统钥匙串（供一键「上传现有设置」），遗忘主密码后密文无法解开；本机已有同邮箱账户不会被覆盖。
              </span>
            </div>
          </section>
        </div>

        {/* 底部操作条 */}
        <div className="vault-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleUpload()}
            disabled={!canSubmit}
          >
            <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
            {busy === "upload" ? "上传中…" : "上传到坚果云"}
          </button>
          <button
            type="button"
            className="vault-secondary-btn"
            onClick={() => void handleImport()}
            disabled={!canSubmit}
          >
            <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
            {busy === "import" ? "下载中…" : "从这里下载"}
          </button>
        </div>
      </form>
      )}

      {message && (
        <p
          className={
            message.kind === "ok"
              ? "vault-message vault-ok"
              : message.kind === "warn"
                ? "vault-message vault-warn"
                : "vault-message vault-err"
          }
          data-testid="vault-message"
        >
          {message.kind === "ok" ? (
            <ShieldCheck size={15} strokeWidth={2} aria-hidden="true" />
          ) : (
            <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{message.text}</span>
        </p>
      )}

      {/* #36 历史邮件 EML / MBOX 导入与导出 */}
      <div className="settings-block" data-testid="mail-migration-section">
        <h4 className="settings-group-label">历史邮件迁移（EML / MBOX）</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">目标账号</div>
              <div className="settings-row-desc">
                导入的邮件默认存放在该账号下的「本地归档」文件夹，仅保存在本机，绝不自动上传至任何邮箱服务器。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="迁移目标账号"
              data-testid="migration-account-select"
              value={migAccountId}
              disabled={accounts.length === 0}
              onChange={(e) => setMigAccountId(e.target.value)}
            >
              {accounts.length === 0 ? (
                <option value="">请先添加至少一个账号</option>
              ) : (
                accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.email}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">导入邮件（.eml / .mbox）</div>
              <div className="settings-row-desc">
                自动跳过重复邮件（同主题不同内容不会被误合并），损坏文件单独报错不影响其他邮件。
              </div>
            </div>
            <button
              type="button"
              className="vault-secondary-btn"
              data-testid="migration-pick-import-btn"
              disabled={!migAccountId || migBusy !== null}
              onClick={() => void handlePickImportFiles()}
            >
              <FolderInput size={14} strokeWidth={1.9} aria-hidden="true" />
              {migBusy === "preview" ? "扫描中…" : "选择文件…"}
            </button>
          </div>

          {importPreview && (
            <div className="settings-action-row settings-action-row-stack" data-testid="migration-preview-box">
              <div className="settings-row-copy">
                <div className="settings-row-title">
                  预览：已选 {importPreview.fileCount} 个文件，检测到 {importPreview.messageCount} 封可导入邮件
                </div>
                {importPreview.sampleSubjects.length > 0 && (
                  <div className="settings-row-desc">
                    样例主题：{importPreview.sampleSubjects.join(" / ")}
                  </div>
                )}
                {importPreview.corruptedFiles.length > 0 && (
                  <div className="settings-row-desc">
                    异常文件：{importPreview.corruptedFiles.join("；")}
                  </div>
                )}
                <div className="ai-inline-row">
                  <button
                    type="button"
                    className="vault-primary-btn"
                    data-testid="migration-confirm-import-btn"
                    disabled={migBusy !== null || importPreview.messageCount === 0}
                    onClick={() => void handleConfirmMailImport()}
                  >
                    {migBusy === "import" ? "导入中…" : "确认导入到本地归档"}
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn"
                    disabled={migBusy !== null}
                    onClick={() => {
                      setImportPreview(null);
                      setSelectedImportPaths([]);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="settings-action-row settings-action-row-stack">
            <div className="settings-row-copy">
              <div className="settings-row-title">导出邮件（.mbox）</div>
              <div className="settings-row-desc">
                导出的 MBOX 文件可能包含敏感邮件正文与附件，请妥善保管；导出绝不混入邮箱授权码或应用配置。
              </div>
              <div className="ai-inline-row">
                <select
                  className="settings-select"
                  aria-label="选择导出文件夹"
                  data-testid="migration-export-folder-select"
                  value={exportFolderId}
                  disabled={migFolders.length === 0}
                  onChange={(e) => setExportFolderId(e.target.value)}
                >
                  {migFolders.length === 0 ? (
                    <option value="">暂无可导出文件夹</option>
                  ) : (
                    migFolders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name || f.rawName}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  data-testid="migration-export-btn"
                  disabled={!migAccountId || !exportFolderId || migBusy !== null}
                  onClick={() => void handleExportMbox()}
                >
                  <Download size={14} strokeWidth={1.9} aria-hidden="true" />
                  {migBusy === "export" ? "导出中…" : "导出 MBOX…"}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      {migMessage && (
        <p
          className={
            migMessage.kind === "err"
              ? "vault-message vault-err"
              : migMessage.kind === "warn"
                ? "vault-message vault-warn"
                : "vault-message vault-ok"
          }
          data-testid="migration-feedback"
        >
          {migMessage.kind === "err" ? (
            <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
          ) : (
            <ShieldCheck size={15} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{migMessage.text}</span>
        </p>
      )}
    </div>
  );
}
