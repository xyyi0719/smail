import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Lock, ShieldCheck } from "./icons";

interface SystemAuthResultDto {
  supported: boolean;
  authenticated: boolean;
  method: string;
  message: string;
}

interface Props {
  locked: boolean;
  onUnlocked: () => void;
}

/**
 * 全窗口应用锁遮罩（#37）：
 * - 同时覆盖主窗口、独立阅读/写信窗口、附件预览与 AI 侧栏，避免切回时闪出原文；
 * - macOS 优先触发 Touch ID / 系统身份验证，其余平台使用本机口令（加盐 SHA-256 校验）；
 * - 验证失败或取消始终保持锁定，解锁后完整恢复阅读位置与未发草稿。
 */
export default function AppLockOverlay({ locked, onUnlocked }: Props) {
  const [passcode, setPasscode] = useState("");
  const [hasPasscode, setHasPasscode] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!locked) return;
    setPasscode("");
    setError(null);
    void invoke<boolean>("has_app_lock_passcode")
      .then((v) => setHasPasscode(Boolean(v)))
      .catch(() => setHasPasscode(false));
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
        onUnlocked();
      } else {
        setError(res.message || "系统身份验证未通过，保持锁定。");
      }
    } catch (e) {
      setError(`系统验证调用失败：${String(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleVerifyPasscode = async () => {
    if (!hasPasscode) {
      onUnlocked();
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

        {hasPasscode && (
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
            使用 Touch ID / 系统身份验证
          </button>
          {!hasPasscode && (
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
          <p className="app-lock-error" role="alert" data-testid="app-lock-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
