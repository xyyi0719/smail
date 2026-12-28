import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";

const AUTO_CHECK_KEY = "smail:auto-check-update";

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  publishedAt: string | null;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  assetSha256: string | null;
  supportsSilentUpdate: boolean;
}

export interface UpdateInstallResult {
  status: "launched" | "downloaded" | string;
  path: string;
  sha256: string;
  verified: boolean;
}

export function isAutoCheckUpdateEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CHECK_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setAutoCheckUpdateEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CHECK_KEY, enabled ? "true" : "false");
  } catch {
    // 忽略存储不可用
  }
}

function formatSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 关于页里的「软件更新」分组：检查 GitHub 最新 Release、核对 SHA-256，
 * 并在 Windows 下支持一键下载并静默/自动进度条覆盖更新后自动重启。
 */
export default function UpdatePanel({ currentVersion }: { currentVersion?: string | null }) {
  const [autoCheck, setAutoCheck] = useState<boolean>(() => isAutoCheckUpdateEnabled());
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const handleToggleAutoCheck = () => {
    const next = !autoCheck;
    setAutoCheck(next);
    setAutoCheckUpdateEnabled(next);
  };

  const handleCheck = async () => {
    setChecking(true);
    setFeedback(null);
    try {
      const res = await invoke<UpdateCheckResult>("check_for_update");
      setResult(res);
      if (!res.hasUpdate) {
        setFeedback({ kind: "ok", text: `当前已是最新版本 v${res.currentVersion}。` });
      }
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async (silent: boolean) => {
    if (!result?.assetUrl || !result.assetName) return;
    setInstalling(true);
    setFeedback(null);
    try {
      const installed = await invoke<UpdateInstallResult>("install_update", {
        assetUrl: result.assetUrl,
        assetName: result.assetName,
        expectedSha256: result.assetSha256,
        silent,
      });
      if (installed.status === "launched") {
        setFeedback({
          kind: "ok",
          text: installed.verified
            ? "已通过 SHA-256 校验，正在静默更新并自动重启…"
            : "已启动自动更新，即将退出并完成覆盖安装…",
        });
      } else {
        setFeedback({
          kind: "ok",
          text: `更新包已校验并下载到：${installed.path}`,
        });
      }
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="settings-block" data-testid="update-panel">
      <h4 className="settings-group-label">软件更新</h4>
      <section className="settings-group">
        <div className="settings-action-row">
          <span
            className={
              result?.hasUpdate
                ? "settings-row-icon settings-row-icon-brand"
                : "settings-row-icon settings-row-icon-neutral"
            }
            aria-hidden="true"
          >
            {result?.hasUpdate ? (
              <ArrowUpCircle size={15} strokeWidth={1.9} />
            ) : (
              <RefreshCw size={15} strokeWidth={1.9} />
            )}
          </span>
          <div className="settings-row-copy">
            <div className="settings-row-title">
              检查 GitHub 更新
              {result?.hasUpdate && (
                <span className="settings-pill settings-pill-ok tabular" style={{ marginLeft: 8 }}>
                  v{result.latestVersion}
                </span>
              )}
            </div>
            <div className="settings-row-desc">
              当前版本 v{result?.currentVersion ?? currentVersion ?? "—"} · 从 GitHub Releases
              检测并自动校验 SHA-256。
            </div>
          </div>
          <button
            type="button"
            className="vault-secondary-btn"
            data-testid="check-update-btn"
            disabled={checking || installing}
            onClick={() => void handleCheck()}
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            {checking ? "检查中…" : "检查更新"}
          </button>
        </div>

        <div className="settings-switch-row">
          <div className="settings-row-copy">
            <div className="settings-row-title">启动时自动检查新版本</div>
            <div className="settings-row-desc">
              仅向 GitHub 发起只读版本查询，不上传任何邮件或账户信息。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoCheck}
            aria-label="启动时自动检查新版本"
            data-testid="auto-check-update-switch"
            className={autoCheck ? "settings-switch settings-switch-on" : "settings-switch"}
            onClick={handleToggleAutoCheck}
          >
            <span className="settings-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        {result?.hasUpdate && (
          <div className="update-detail-box" data-testid="update-available">
            <div className="update-detail-meta">
              发现新版本 <strong>v{result.latestVersion}</strong>
              {result.assetName && (
                <span>
                  {" "}
                  · {result.assetName}
                  {result.assetSize ? `（${formatSize(result.assetSize)}）` : ""}
                </span>
              )}
              {result.assetSha256 && <span> · 含 SHA-256 校验</span>}
            </div>
            {result.notes && (
              <pre className="update-notes">{result.notes.slice(0, 600)}</pre>
            )}
            <div className="update-actions">
              {result.assetUrl && result.assetName && (
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="install-update-btn"
                  disabled={installing}
                  onClick={() => void handleInstall(result.supportsSilentUpdate)}
                >
                  <Download size={14} strokeWidth={1.9} aria-hidden="true" />
                  {installing
                    ? "下载校验中…"
                    : result.supportsSilentUpdate
                      ? "下载并静默更新"
                      : "下载更新包"}
                </button>
              )}
              <button
                type="button"
                className="vault-secondary-btn"
                onClick={() => void openUrl(result.releaseUrl).catch(() => undefined)}
              >
                <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
                查看发布页
              </button>
            </div>
          </div>
        )}
      </section>

      {feedback && (
        <p
          className={feedback.kind === "ok" ? "vault-message vault-ok" : "vault-message vault-err"}
          data-testid="update-feedback"
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </p>
      )}
    </div>
  );
}
