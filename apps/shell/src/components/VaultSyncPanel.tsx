import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  CloudDownload,
  CloudUpload,
  Lock,
  ShieldCheck,
} from "lucide-react";

const JIANGUO_BASE = "https://dav.jianguoyun.com/dav/";

interface UploadResult {
  accountCount: number;
  ciphertextBytes: number;
}
interface ImportResult {
  imported: number;
  skippedExisting: string[];
  withoutCredential: string[];
}

/**
 * 账户配置备份与迁移（WebDAV + 客户端端到端加密）。
 * 采用 Inset-Grouped 分组卡片结构，将连接凭据与加密口令清晰分层。
 */
export default function VaultSyncPanel({ onImported }: { onImported?: () => void } = {}) {
  const [baseUrl, setBaseUrl] = useState(JIANGUO_BASE);
  const [username, setUsername] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [remoteDir, setRemoteDir] = useState("xremail");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState<"upload" | "import" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  const canSubmit =
    baseUrl.trim() !== "" &&
    username.trim() !== "" &&
    appPassword.trim() !== "" &&
    passphrase.trim() !== "" &&
    busy === null;

  const params = () => ({
    baseUrl: baseUrl.trim(),
    username: username.trim(),
    appPassword,
    remoteDir: remoteDir.trim(),
  });

  const handleUpload = async () => {
    setBusy("upload");
    setMessage(null);
    try {
      const r = await invoke<UploadResult>("vault_upload", {
        params: params(),
        passphrase,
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
    try {
      const r = await invoke<ImportResult>("vault_import", {
        params: params(),
        passphrase,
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
      {/* 顶部概览卡 */}
      <section className="settings-group vault-hero">
        <span className="settings-row-icon settings-row-icon-brand vault-hero-icon" aria-hidden="true">
          <CloudUpload size={18} strokeWidth={1.9} />
        </span>
        <div className="vault-hero-copy">
          <h3 className="vault-hero-title">端到端加密账户同步</h3>
          <p className="vault-hero-desc">
            将本机账户配置与授权码在本地加密后上传至坚果云等 WebDAV 服务，换设备时输入同一主密码即可一键恢复。
          </p>
        </div>
      </section>

      <form className="settings-stack" onSubmit={(e) => e.preventDefault()}>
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
                  placeholder="xremail"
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
                主密码不上传、不保存——遗忘后密文无法解开；服务端只能看到密文，本机已有同邮箱账户不会被覆盖。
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
    </div>
  );
}
