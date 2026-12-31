import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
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
  signedUpdater?: boolean;
}

export interface UpdateProgressEvent {
  downloaded: number;
  total: number | null;
  percent: number | null;
  stage: "downloading" | "verifying" | "installing" | string;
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
 * 精简版「检查更新」控件（#9）：
 * 单一「检查更新」动作与「自动检查更新」并排，发现新版本时展开更新说明与一键更新按钮。
 */
export default function UpdatePanel({ currentVersion }: { currentVersion?: string | null }) {
  const [autoCheck, setAutoCheck] = useState<boolean>(() => isAutoCheckUpdateEnabled());
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "err";
    text: string;
    detail?: string;
  } | null>(null);
  const [errorExpanded, setErrorExpanded] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<UpdateProgressEvent>("update://progress", (event) => {
      setProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      unlisten?.();
    };
  }, []);

  const handleToggleAutoCheck = () => {
    const next = !autoCheck;
    setAutoCheck(next);
    setAutoCheckUpdateEnabled(next);
  };

  const handleCheck = async () => {
    setChecking(true);
    setFeedback(null);
    setErrorExpanded(false);
    try {
      const res = await invoke<UpdateCheckResult>("check_for_update");
      setResult(res);
      if (!res.hasUpdate) {
        setFeedback({ kind: "ok", text: `当前已是最新版本 v${res.currentVersion}` });
      }
    } catch (e) {
      setFeedback({
        kind: "err",
        text: "暂时无法连接 GitHub 检查更新，请检查网络或代理设置后重试。",
        detail: String(e),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async (silent: boolean) => {
    if (!result?.assetUrl || !result.assetName) return;
    setInstalling(true);
    setProgress({ downloaded: 0, total: result.assetSize, percent: 0, stage: "downloading" });
    setFeedback(null);
    setErrorExpanded(false);
    try {
      const installed = await invoke<UpdateInstallResult>("install_update", {
        assetUrl: result.assetUrl,
        assetName: result.assetName,
        expectedSha256: result.assetSha256,
        silent,
        useSignedUpdater: result.signedUpdater === true,
      });
      if (installed.status === "launched") {
        setFeedback({
          kind: "ok",
          text: installed.verified
            ? "已通过校验，正在更新并重新打开…"
            : "已启动更新，即将退出并完成安装…",
        });
      } else {
        setFeedback({
          kind: "ok",
          text: `更新包已下载到：${installed.path}`,
        });
      }
    } catch (e) {
      setProgress(null);
      setFeedback({
        kind: "err",
        text: "下载或校验更新包失败，可稍后重试或前往发布页手动下载。",
        detail: String(e),
      });
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="about-update-block" data-testid="update-panel">
      <div className="about-update-bar">
        <button
          type="button"
          className="btn-primary about-check-btn"
          data-testid="check-update-btn"
          disabled={checking || installing}
          onClick={() => void handleCheck()}
        >
          <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
          <span>{checking ? "检查中…" : "检查更新"}</span>
        </button>

        <label className="about-auto-check">
          <input
            type="checkbox"
            checked={autoCheck}
            data-testid="auto-check-update-switch"
            aria-label="自动检查更新"
            onChange={handleToggleAutoCheck}
          />
          <span>自动检查更新</span>
        </label>
      </div>

      {result?.hasUpdate && (
        <div className="update-detail-box about-update-available" data-testid="update-available">
          <div className="update-detail-meta">
            发现新版本 <strong>v{result.latestVersion}</strong>
            {result.assetName && (
              <span>
                {" "}
                · {result.assetName}
                {result.assetSize ? `（${formatSize(result.assetSize)}）` : ""}
              </span>
            )}
          </div>
          {result.notes && <pre className="update-notes">{result.notes.slice(0, 600)}</pre>}
          {(installing || progress) && (
            <div className="update-progress-wrap" data-testid="update-progress">
              <div className="update-progress-head">
                <span>
                  {progress?.stage === "installing"
                    ? "正在安装并准备重启…"
                    : progress?.stage === "verifying"
                      ? "正在校验签名与完整性…"
                      : "正在下载更新包…"}
                </span>
                <span className="tabular">
                  {progress?.downloaded
                    ? `${formatSize(progress.downloaded)}${progress.total ? ` / ${formatSize(progress.total)}` : ""}`
                    : ""}
                  {progress?.percent != null ? ` · ${progress.percent}%` : ""}
                </span>
              </div>
              <div
                className="update-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress?.percent ?? 0}
              >
                <div
                  className="update-progress-fill"
                  style={{ width: `${Math.min(100, Math.max(4, progress?.percent ?? 8))}%` }}
                />
              </div>
            </div>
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
                  ? "下载中…"
                  : result.supportsSilentUpdate
                    ? "更新并重新打开"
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

      {feedback && (
        <div
          className={
            feedback.kind === "ok"
              ? "vault-message vault-ok about-update-feedback"
              : "vault-message vault-err about-update-feedback"
          }
          data-testid="update-feedback"
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />
          )}
          <div className="about-feedback-body">
            <span>{feedback.text}</span>
            {feedback.detail && (
              <button
                type="button"
                className="about-inline-link"
                onClick={() => setErrorExpanded((v) => !v)}
              >
                {errorExpanded ? "收起详情" : "查看详情"}
              </button>
            )}
            {feedback.detail && errorExpanded && (
              <pre className="about-error-detail">{feedback.detail}</pre>
            )}
          </div>
        </div>
      )}

      {currentVersion && !result && !feedback && (
        <span className="sr-only">当前版本 {currentVersion}</span>
      )}
    </div>
  );
}
