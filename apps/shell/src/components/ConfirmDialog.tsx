import { useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";

export interface ConfirmLeftAction {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void | Promise<void>;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  testId?: string;
  /** 左侧独立危险操作（例如关闭写信窗口时的「丢弃草稿」），与右侧主操作物理分离。 */
  leftAction?: ConfirmLeftAction;
  /** 打开时聚焦「取消/继续编辑」，避免按 Enter 误触发主操作或危险操作。 */
  autoFocusCancel?: boolean;
  /** 若操作失败且需留在弹窗内提示重试，可传入错误信息。 */
  error?: string | null;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
}

/** 通用二级确认对话框（Radix Dialog，z-index 80/81）。 */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "取消",
  danger = false,
  testId,
  leftAction,
  autoFocusCancel = false,
  error = null,
  confirmDisabled = false,
  onConfirm,
}: Props) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="confirm-dialog"
          data-testid={testId}
          onOpenAutoFocus={(event) => {
            if (autoFocusCancel && cancelBtnRef.current) {
              event.preventDefault();
              cancelBtnRef.current.focus();
            }
          }}
        >
          <Dialog.Title className="confirm-title">{title}</Dialog.Title>
          <Dialog.Description className="confirm-desc">{description}</Dialog.Description>
          {error && (
            <p className="confirm-error" role="alert" data-testid={testId ? `${testId}-error` : undefined}>
              {error}
            </p>
          )}
          {leftAction ? (
            <div className="confirm-actions confirm-actions-split">
              <button
                type="button"
                className={leftAction.danger ? "btn-danger-ghost" : "btn-ghost"}
                data-testid={leftAction.testId}
                disabled={leftAction.disabled}
                onClick={() => void leftAction.onClick()}
              >
                {leftAction.label}
              </button>
              <div className="confirm-actions-group">
                <button
                  ref={cancelBtnRef}
                  type="button"
                  className="btn-ghost"
                  onClick={() => onOpenChange(false)}
                >
                  {cancelLabel}
                </button>
                <button
                  type="button"
                  className={danger ? "btn-danger-solid" : "btn-primary"}
                  disabled={confirmDisabled}
                  onClick={() => {
                    onOpenChange(false);
                    void onConfirm();
                  }}
                >
                  {confirmLabel}
                </button>
              </div>
            </div>
          ) : (
            <div className="confirm-actions">
              <button
                ref={cancelBtnRef}
                type="button"
                className="btn-ghost"
                onClick={() => onOpenChange(false)}
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                className={danger ? "btn-danger-solid" : "btn-primary"}
                disabled={confirmDisabled}
                onClick={() => {
                  onOpenChange(false);
                  void onConfirm();
                }}
              >
                {confirmLabel}
              </button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
