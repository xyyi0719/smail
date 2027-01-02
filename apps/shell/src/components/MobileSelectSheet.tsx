import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "./icons";

interface SelectOptionItem {
  value: string;
  label: string;
  disabled: boolean;
}

interface PopoverAnchor {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: "bottom" | "top";
}

interface ActiveSelectState {
  element: HTMLSelectElement;
  title: string;
  value: string;
  options: SelectOptionItem[];
  anchor: PopoverAnchor;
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

function computeAnchor(select: HTMLSelectElement, optionCount: number): PopoverAnchor {
  const rect = select.getBoundingClientRect();
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const edgePad = 10;
  const gap = 5;

  const estimatedItemHeight = vw <= 760 ? 40 : 34;
  const estimatedMenuHeight = Math.min(300, optionCount * estimatedItemHeight + 12);

  const width = Math.min(
    Math.max(rect.width || 168, 160),
    Math.max(160, vw - edgePad * 2),
  );
  const rawLeft = rect.left || edgePad;
  const left = Math.max(edgePad, Math.min(rawLeft, vw - width - edgePad));

  const spaceBelow = vh - rect.bottom - gap - edgePad;
  const spaceAbove = rect.top - gap - edgePad;
  const openAbove = spaceBelow < Math.min(estimatedMenuHeight, 160) && spaceAbove > spaceBelow;

  if (openAbove) {
    const maxHeight = Math.max(120, Math.min(300, spaceAbove));
    const renderedH = Math.min(estimatedMenuHeight, maxHeight);
    return {
      left,
      top: Math.max(edgePad, rect.top - gap - renderedH),
      width,
      maxHeight,
      placement: "top",
    };
  }

  const maxHeight = Math.max(120, Math.min(300, spaceBelow > 80 ? spaceBelow : vh - edgePad * 2));
  const top =
    rect.height > 0
      ? Math.min(rect.bottom + gap, Math.max(edgePad, vh - maxHeight - edgePad))
      : edgePad;
  return {
    left,
    top,
    width,
    maxHeight,
    placement: "bottom",
  };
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
 * 全端统一自定义原地锚定下拉菜单（覆盖桌面端与移动端）：
 * 拦截原生 `<select>` 弹出，在控件正下方/上方原地展开贴合 Smail 视觉规范的圆角浮层菜单，
 * 移动端不再跳出二级底部抽屉，桌面端不再弹出风格割裂的系统原生下拉框；
 * 选中后通过原生 setter + change 事件无缝同步 React 状态。
 */
export default function MobileSelectSheet() {
  const [active, setActive] = useState<ActiveSelectState | null>(null);
  const activeElementRef = useRef<HTMLSelectElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeElementRef.current = active?.element ?? null;
  }, [active]);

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

  // 打开后将当前选中项平滑滚入视野
  useEffect(() => {
    if (!active || !listRef.current) return;
    const selectedEl = listRef.current.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    selectedEl?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  useEffect(() => {
    const openForSelect = (select: HTMLSelectElement) => {
      if (activeElementRef.current === select) {
        setActive(null);
        return;
      }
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
        anchor: computeAnchor(select, options.length),
      });
    };

    const onMouseDownCapture = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) || target.disabled) return;
      if (target.multiple || target.size > 1) return;
      event.preventDefault();
      target.blur();
    };

    const onClickCapture = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) || target.disabled) return;
      if (target.multiple || target.size > 1) return;
      event.preventDefault();
      event.stopPropagation();
      openForSelect(target);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActive((prev) => (prev ? null : prev));
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLSelectElement &&
        !target.disabled &&
        !target.multiple &&
        target.size <= 1 &&
        (event.key === "Enter" || event.key === " " || event.key === "ArrowDown")
      ) {
        event.preventDefault();
        openForSelect(target);
      }
    };

    const onViewportChange = () => {
      setActive((prev) => {
        if (!prev || !prev.element.isConnected) return null;
        return {
          ...prev,
          anchor: computeAnchor(prev.element, prev.options.length),
        };
      });
    };

    document.addEventListener("mousedown", onMouseDownCapture, true);
    document.addEventListener("click", onClickCapture, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("mousedown", onMouseDownCapture, true);
      document.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
    };
  }, []);

  if (!active || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="mob-select-backdrop"
      data-testid="mobile-select-sheet"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          setActive(null);
        }
      }}
      onClick={() => setActive(null)}
    >
      <div
        className={
          active.anchor.placement === "top"
            ? "mob-select-popover mob-select-popover-top"
            : "mob-select-popover"
        }
        role="listbox"
        aria-label={active.title}
        style={{
          left: `${active.anchor.left}px`,
          top: `${active.anchor.top}px`,
          width: `${active.anchor.width}px`,
          maxHeight: `${active.anchor.maxHeight}px`,
        }}
        onClick={(event) => event.stopPropagation()}
        ref={listRef}
      >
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
                  size={15}
                  strokeWidth={2.4}
                  className="mob-select-option-check"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
