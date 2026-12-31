import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "./icons";

interface SelectOptionItem {
  value: string;
  label: string;
  disabled: boolean;
}

interface ActiveSelectState {
  element: HTMLSelectElement;
  title: string;
  value: string;
  options: SelectOptionItem[];
}

function resolveSelectTitle(select: HTMLSelectElement): string {
  const aria = select.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  const container = select.closest(
    ".settings-action-row, .settings-field, .vault-field, .acct-form-field",
  );
  const labelText = container
    ?.querySelector(".settings-row-title, .field-label, label")
    ?.textContent?.trim();
  if (labelText) return labelText;
  return "请选择";
}

function applySelectValue(select: HTMLSelectElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )?.set;
  if (setter) {
    setter.call(select, nextValue);
  } else {
    select.value = nextValue;
  }
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * 移动端自定义底部选择器 Sheet：
 * 拦截窄屏（≤ 760px）下的原生 `<select>` 弹出，改用贴合 Smail 设计语言的圆角底部抽屉，
 * 避免 Android WebView 弹出丑陋的系统原生单选弹窗；选择后通过原生 setter + change 事件无缝同步 React 状态。
 */
export default function MobileSelectSheet() {
  const [active, setActive] = useState<ActiveSelectState | null>(null);

  useEffect(() => {
    const win = window as Window & { __smailCloseSelectSheet?: () => boolean };
    win.__smailCloseSelectSheet = () => {
      if (!active) return false;
      setActive(null);
      return true;
    };
    return () => {
      delete win.__smailCloseSelectSheet;
    };
  }, [active]);

  useEffect(() => {
    const isMobileViewport = () =>
      typeof window !== "undefined" && window.innerWidth <= 760;

    const openForSelect = (select: HTMLSelectElement) => {
      const options: SelectOptionItem[] = Array.from(select.options).map((opt) => ({
        value: opt.value,
        label: (opt.label || opt.textContent || opt.value).trim(),
        disabled: opt.disabled,
      }));
      if (options.length === 0) return;
      select.blur();
      setActive({
        element: select,
        title: resolveSelectTitle(select),
        value: select.value,
        options,
      });
    };

    const onMouseDownCapture = (event: MouseEvent) => {
      if (!isMobileViewport()) return;
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) || target.disabled) return;
      event.preventDefault();
      target.blur();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!isMobileViewport()) return;
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) || target.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      openForSelect(target);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActive((prev) => (prev ? null : prev));
      }
    };

    document.addEventListener("mousedown", onMouseDownCapture, true);
    document.addEventListener("click", onClickCapture, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDownCapture, true);
      document.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (!active || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="mob-select-backdrop"
      data-testid="mobile-select-sheet"
      role="presentation"
      onClick={() => setActive(null)}
    >
      <div
        className="mob-select-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={active.title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mob-select-handle" aria-hidden="true" />
        <div className="mob-select-head">
          <h3 className="mob-select-title">{active.title}</h3>
          <button
            type="button"
            className="mob-select-close"
            aria-label="关闭选择"
            onClick={() => setActive(null)}
          >
            <X size={16} strokeWidth={2.1} aria-hidden="true" />
          </button>
        </div>
        <div className="mob-select-list" role="listbox" aria-label={active.title}>
          {active.options.map((opt) => {
            const selected = opt.value === active.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={opt.disabled}
                className={
                  selected
                    ? "mob-select-option mob-select-option-active"
                    : "mob-select-option"
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!opt.disabled) {
                    applySelectValue(active.element, opt.value);
                    setActive(null);
                  }
                }}
              >
                <span className="mob-select-option-label">{opt.label}</span>
                {selected && (
                  <Check
                    size={17}
                    strokeWidth={2.4}
                    className="mob-select-option-check"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
