import { useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "./icons";
import {
  TOAST_CONFIG,
  dismissToast,
  getToastsSnapshot,
  pauseToast,
  resumeToast,
  subscribeToasts,
  type ToastKind,
} from "../toast";
import "../styles/toast.css";

function renderKindIcon(kind: ToastKind) {
  switch (kind) {
    case "ok":
      return <CheckCircle2 size={16} strokeWidth={2} className="app-notice-icon" aria-hidden="true" />;
    case "warn":
    case "unknown":
      return <AlertTriangle size={16} strokeWidth={2} className="app-notice-icon" aria-hidden="true" />;
    case "error":
      return <AlertCircle size={16} strokeWidth={2} className="app-notice-icon" aria-hidden="true" />;
    case "info":
    default:
      return <Info size={16} strokeWidth={2} className="app-notice-icon" aria-hidden="true" />;
  }
}

/**
 * 全局右上角淡入淡出浮层气泡宿主。
 *
 * 挂载约定：
 * - 在 `App.tsx`（主窗口）与 `DetachedWindowApp.tsx`（独立阅读/写信子窗口）各挂载一次；
 * - 外层容器保留 `.toast-stack` 类名，确保 Radix Dialog 的 `onInteractOutside` 豁免继续生效，
 *   点击气泡按钮（「撤销」「×」）不会误关当前打开的弹窗；
 * - 所有视觉与停留参数来源于 `toast.ts` 的 `TOAST_CONFIG`。
 */
export default function ToastViewport() {
  const toasts = useSyncExternalStore(
    subscribeToasts,
    getToastsSnapshot,
    getToastsSnapshot,
  );
  const [anchor, setAnchor] = useState<{
    centerX: number;
    top: number;
    maxWidth: number;
  } | null>(null);

  const hasToasts = toasts.length > 0;
  useEffect(() => {
    if (!hasToasts || typeof window === "undefined") {
      setAnchor(null);
      return;
    }
    const updateAnchor = () => {
      if (window.innerWidth <= 760) {
        setAnchor(null);
        return;
      }
      const reader =
        document.querySelector<HTMLElement>(".reader-pane") ??
        document.querySelector<HTMLElement>(".detached-reader-pane");
      if (!reader) {
        setAnchor(null);
        return;
      }
      const rect = reader.getBoundingClientRect();
      if (rect.width < 240 || rect.height < 120) {
        setAnchor(null);
        return;
      }
      setAnchor({
        centerX: Math.round(rect.left + rect.width / 2),
        top: Math.round(Math.max(16, rect.top + 66)),
        maxWidth: Math.min(440, Math.max(240, Math.round(rect.width - 32))),
      });
    };
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    return () => window.removeEventListener("resize", updateAnchor);
  }, [hasToasts, toasts.length]);

  if (toasts.length === 0) {
    return null;
  }

  const stackStyle: CSSProperties = {
    ["--toast-fade-ms" as string]: `${TOAST_CONFIG.fadeOutMs}ms`,
    ...(anchor
      ? {
          ["--toast-center-x" as string]: `${anchor.centerX}px`,
          ["--toast-top" as string]: `${anchor.top}px`,
          ["--toast-max-width" as string]: `${anchor.maxWidth}px`,
        }
      : {}),
  };

  return (
    <div
      className="toast-stack"
      data-position={TOAST_CONFIG.position}
      data-testid="toast-viewport"
      style={stackStyle}
    >
      {toasts.map((item) => {
        const isAlert = item.kind === "error";
        return (
          <div
            key={`${item.id}-${item.seq}`}
            className={`toast-item app-notice app-notice-${item.kind}`}
            role={isAlert ? "alert" : "status"}
            aria-live={isAlert ? "assertive" : "polite"}
            data-testid={item.testId}
            data-toast-id={item.id}
            data-toast-kind={item.kind}
            data-leaving={item.leaving ? "true" : "false"}
            onMouseEnter={() => pauseToast(item.id)}
            onMouseLeave={() => resumeToast(item.id)}
          >
            {renderKindIcon(item.kind)}
            <span className="app-notice-text">{item.text}</span>
            {item.action && (
              <button
                type="button"
                className="app-notice-action"
                onClick={() => {
                  item.action?.onClick();
                  dismissToast(item.id);
                }}
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              className="app-notice-close"
              aria-label={isAlert ? "关闭错误" : "关闭提示"}
              onClick={() => dismissToast(item.id)}
            >
              <X size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
