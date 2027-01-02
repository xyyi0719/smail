// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ToastViewport from "../components/ToastViewport";
import ComposePanel from "../components/ComposePanel";
import DetachedWindowApp from "../DetachedWindowApp";
import {
  TOAST_CONFIG,
  clearAllToasts,
  dismissToast,
  getToastsSnapshot,
  showToast,
} from "../toast";
import { createBackend } from "../test/backend";
import { makeAccount } from "../test/fixtures";
import { ACCOUNT_EMAIL, settle } from "../test/harness";
import { setInvokeImpl } from "../test/tauriState";

const eventListeners = new Map<string, Set<(ev: { payload: unknown }) => void>>();
const emittedEvents: Array<{ event: string; payload: unknown }> = [];

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (ev: { payload: unknown }) => void) => {
    let set = eventListeners.get(event);
    if (!set) {
      set = new Set();
      eventListeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }),
  emit: vi.fn(async (event: string, payload: unknown) => {
    emittedEvents.push({ event, payload });
    const set = eventListeners.get(event);
    if (set) {
      for (const fn of Array.from(set)) {
        fn({ payload });
      }
    }
  }),
}));

const mockCloseWindow = vi.fn(async () => undefined);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ close: mockCloseWindow }),
}));

describe("全局右上角气泡（Toast）与独立窗口放回右栏修复", () => {
  beforeEach(() => {
    clearAllToasts();
    eventListeners.clear();
    emittedEvents.length = 0;
    mockCloseWindow.mockClear();
  });

  afterEach(() => {
    cleanup();
    clearAllToasts();
    vi.useRealTimers();
  });

  it("TOAST_CONFIG 集中导出所有配置字段且 toast.css 遵循顶部居中与 WebView 83 规范", () => {
    expect(TOAST_CONFIG.position).toBe("top-center");
    expect(TOAST_CONFIG.defaultDurationMs).toBeGreaterThan(0);
    expect(TOAST_CONFIG.errorDurationMs).toBeGreaterThanOrEqual(TOAST_CONFIG.defaultDurationMs);
    expect(TOAST_CONFIG.fadeOutMs).toBeGreaterThan(0);
    expect(TOAST_CONFIG.maxVisible).toBeGreaterThanOrEqual(2);
    expect(TOAST_CONFIG.pauseOnHover).toBe(true);

    const toastCss = readFileSync("src/styles/toast.css", "utf8");
    const stripped = toastCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped).toContain("top: var(--toast-top, 16px);");
    expect(stripped).toContain("left: var(--toast-center-x, 50%);");
    expect(stripped).toContain("z-index: 200;");
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgb\s*\(/i);
    expect(stripped).not.toMatch(/color-mix\s*\(/i);
    expect(stripped).not.toMatch(/\binset\s*:/i);
    expect(stripped).not.toMatch(/:has\s*\(/i);
    expect(stripped).not.toMatch(/\bgap\s*:/i);

    const baseCss = readFileSync("src/styles/base.css", "utf8");
    const baseStripped = baseCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(baseStripped).not.toContain("left: 16px;\n  bottom: 16px;");
  });

  it("自动淡入淡出：停留后进入 leaving 态，fadeOutMs 后移除，且鼠标悬停可暂停倒计时", () => {
    vi.useFakeTimers();
    render(<ToastViewport />);

    act(() => {
      showToast({ kind: "ok", text: "已保存配置", testId: "sample-toast" });
    });

    const node = screen.getByTestId("sample-toast");
    expect(node).toHaveAttribute("data-leaving", "false");
    expect(screen.getByTestId("toast-viewport")).toHaveAttribute("data-position", "top-center");

    // 悬停暂停：推进超过 defaultDurationMs 仍保持展示
    fireEvent.mouseEnter(node);
    act(() => {
      vi.advanceTimersByTime(TOAST_CONFIG.defaultDurationMs + 1000);
    });
    expect(screen.getByTestId("sample-toast")).toHaveAttribute("data-leaving", "false");

    // 移开后先推进 1000ms 仍在显示；再推进到恰好触发自动关闭，进入 leaving 淡出态
    fireEvent.mouseLeave(node);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("sample-toast")).toHaveAttribute("data-leaving", "false");
    act(() => {
      vi.advanceTimersByTime(TOAST_CONFIG.defaultDurationMs - 1000);
    });
    expect(screen.getByTestId("sample-toast")).toHaveAttribute("data-leaving", "true");

    // 等待淡出过渡结束后从 DOM 移除
    act(() => {
      vi.advanceTimersByTime(TOAST_CONFIG.fadeOutMs + 50);
    });
    expect(screen.queryByTestId("sample-toast")).toBeNull();
  });

  it("最大堆叠条数淘汰最早气泡，相邻重复文案自动去重", () => {
    showToast({ kind: "info", text: "重复提醒" });
    showToast({ kind: "info", text: "重复提醒" });
    expect(getToastsSnapshot()).toHaveLength(1);

    for (let i = 1; i <= TOAST_CONFIG.maxVisible + 2; i += 1) {
      showToast({ kind: "ok", text: `第 ${i} 条` });
    }
    const snap = getToastsSnapshot();
    expect(snap).toHaveLength(TOAST_CONFIG.maxVisible);
    expect(snap[snap.length - 1]?.text).toBe(`第 ${TOAST_CONFIG.maxVisible + 2} 条`);

    vi.useFakeTimers();
    const id = snap[0]!.id;
    dismissToast(id);
    expect(getToastsSnapshot().find((t) => t.id === id)?.leaving).toBe(true);
    vi.advanceTimersByTime(TOAST_CONFIG.fadeOutMs + 20);
    expect(getToastsSnapshot().find((t) => t.id === id)).toBeUndefined();
  });

  it("ComposePanel 报错不再渲染底部内联红条，改走全局右上角气泡", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    setInvokeImpl(backend.impl);

    render(
      <>
        <ComposePanel accountId="acc-1" accountEmail={ACCOUNT_EMAIL} docked onClose={vi.fn()} />
        <ToastViewport />
      </>,
    );
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await settle();

    const errToast = screen.getByTestId("compose-error");
    expect(errToast).toHaveTextContent("至少要一个收件人");
    expect(errToast.closest(".compose-panel")).toBeNull();
    expect(errToast.closest(".toast-stack")).toBeInTheDocument();
  });

  it("capabilities/default.json 放行 compose-* 与 reader-* 独立窗口及跨窗/关闭权限", () => {
    const cap = JSON.parse(readFileSync("src-tauri/capabilities/default.json", "utf8")) as {
      windows: string[];
      permissions: string[];
    };
    expect(cap.windows).toContain("main");
    expect(cap.windows).toContain("compose-*");
    expect(cap.windows).toContain("reader-*");
    expect(cap.permissions).toContain("core:event:default");
    expect(cap.permissions).toContain("core:window:allow-close");
    expect(cap.permissions).toContain("core:window:allow-show");
    expect(cap.permissions).toContain("core:window:allow-unminimize");
    expect(cap.permissions).toContain("core:window:allow-set-focus");
  });

  it("DetachedWindowApp 放回右栏优先调用 Rust 命令 redock_compose_to_main，收到 accepted 后关闭独立窗", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const baseImpl = backend.impl;
    let rustRedockPayload: unknown = null;
    setInvokeImpl(async (cmd, args) => {
      if (cmd === "redock_compose_to_main") {
        rustRedockPayload = (args as { payload?: unknown })?.payload ?? null;
        const reqId = (rustRedockPayload as { requestId?: string })?.requestId;
        setTimeout(() => {
          for (const fn of Array.from(eventListeners.get("app://redock-compose-result") ?? [])) {
            fn({ payload: { requestId: reqId, accepted: true } });
          }
        }, 0);
        return undefined;
      }
      return baseImpl(cmd, args);
    });

    const params = new URLSearchParams({ window: "compose", accountId: "acc-1" });
    render(<DetachedWindowApp mode="compose" params={params} />);
    await settle();

    fireEvent.click(screen.getByTestId("compose-redock-btn"));

    await waitFor(() => {
      expect(rustRedockPayload).not.toBeNull();
      expect(mockCloseWindow).toHaveBeenCalledTimes(1);
    });
    expect(emittedEvents.some((e) => e.event === "app://redock-compose")).toBe(false);
  });
});
