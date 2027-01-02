import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Lock, ShieldCheck } from "./icons";

interface SystemAuthResultDto {
  supported: boolean;
  authenticated: boolean;
  method: string;
  status?: string;
  message: string;
}

type SystemAuthFeedbackState = "idle" | "cancelled" | "unavailable" | "failed";

interface Props {
  locked: boolean;
  onUnlocked: () => void;
}

/**
 * 全窗口应用锁遮罩（#37 / #93）：
 * - 同时覆盖主窗口、独立阅读/写信窗口、附件预览与 AI 侧栏，避免切回时闪出原文；
 * - macOS 优先触发 Touch ID，不可用时平滑回退系统密码，其余平台使用本机口令（加盐 SHA-256 校验）；
 * - 验证失败或取消始终保持锁定，提供清晰的再次验证与本地口令兜底入口。
 */
export default function AppLockOverlay({ locked, onUnlocked }: Props) {
  const [passcode, setPasscode] = useState("");
  const [hasPasscode, setHasPasscode] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authFeedback, setAuthFeedback] = useState<SystemAuthFeedbackState>("idle");

  useEffect(() => {
    if (!locked) return;
    setPasscode("");
    setHasPasscode(null);
    setError(null);
    setAuthFeedback("idle");
    void invoke<boolean>("has_app_lock_passcode")
      .then((v) => setHasPasscode(Boolean(v)))
      .catch(() => {
        setHasPasscode(true);
        setError("无法读取口令配置，请使用系统验证或输入本机解锁口令。");
      });
  }, [locked]);

  if (!locked) return null;

  const handleSystemAuth = async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await invoke<SystemAuthResultDto>("authenticate_system_user", {
        reason: "验证身份以解锁 Smail 邮件视图",
      });
      if (res.authenticated) {
        setAuthFeedback("idle");
        onUnlocked();
        return;
      }

      if (res.status === "cancelled") {
        setAuthFeedback("cancelled");
        setError(
          res.message ||
            "已取消 Touch ID 验证，可再次使用指纹或输入本机解锁口令解锁。",
        );
      } else if (!res.supported || res.status === "unavailable") {
        setAuthFeedback("unavailable");
        setError(
          res.message ||
            "当前系统环境不可用 Touch ID 或系统密码验证，请使用本机解锁口令。",
        );
      } else {
        setAuthFeedback("failed");
        setError(
          res.message ||
            "系统身份验证未通过，可再次使用 Touch ID 或输入本机解锁口令解锁。",
        );
      }
    } catch (e) {
      setAuthFeedback("failed");
      setError(`系统验证调用失败：${String(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleVerifyPasscode = async () => {
    if (hasPasscode === false) {
      onUnlocked();
      return;
    }
    if (hasPasscode === null) {
      return;
    }
    if (!passcode.trim()) {
      setError("请输入解锁口令。");
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const ok = await invoke<boolean>("verify_app_lock_passcode", {
        passcode,
      });
      if (ok) {
        setPasscode("");
        setAuthFeedback("idle");
        onUnlocked();
      } else {
        setError("解锁口令不正确，Smail 保持锁定状态。");
      }
    } catch (e) {
      setError(`校验失败：${String(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const systemAuthLabel =
    authFeedback === "cancelled" || authFeedback === "failed"
      ? "再次使用 Touch ID / 系统身份验证"
      : "使用 Touch ID / 系统身份验证";

  return (
    <div
      className="app-lock-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Smail 已锁定"
      data-testid="app-lock-overlay"
    >
      <div className="app-lock-card">
        <div className="app-lock-icon" aria-hidden="true">
          <Lock size={28} strokeWidth={1.9} />
        </div>
        <h2 className="app-lock-title">Smail 已锁定</h2>
        <p className="app-lock-desc">
          所有邮件窗口、附件与 AI 侧栏已遮挡，外部 MCP 读写已暂停（不撤销授权）。应用锁保护的是界面视图，不代表本机数据库已全盘加密。
        </p>

        {hasPasscode === true && (
          <form
            className="app-lock-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleVerifyPasscode();
            }}
          >
            <input
              type="password"
              className="settings-input"
              aria-label="输入本机解锁口令"
              data-testid="app-lock-unlock-input"
              placeholder="输入本机解锁口令…"
              autoFocus
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
            <button
              type="submit"
              className="btn-primary"
              data-testid="app-lock-unlock-submit"
              disabled={checking}
            >
              {checking ? "验证中…" : "验证口令解锁"}
            </button>
          </form>
        )}

        <div className="app-lock-actions">
          <button
            type="button"
            className="vault-secondary-btn"
            data-testid="app-lock-system-auth-btn"
            disabled={checking}
            onClick={() => void handleSystemAuth()}
          >
            <ShieldCheck size={15} aria-hidden="true" />
            {systemAuthLabel}
          </button>
          {hasPasscode === false && (
            <button
              type="button"
              className="btn-primary"
              data-testid="app-lock-quick-unlock-btn"
              disabled={checking}
              onClick={onUnlocked}
            >
              解除锁定（建议在设置中配置解锁口令）
            </button>
          )}
        </div>

        {error && (
          <p
            className="app-lock-error"
            role="alert"
            data-testid="app-lock-error"
            data-auth-status={authFeedback}
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
