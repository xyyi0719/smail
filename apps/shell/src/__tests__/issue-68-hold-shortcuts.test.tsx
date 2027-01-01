import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultHoldShortcutEnabled,
  getShortcutGroups,
  HOLD_SHORTCUT_DELAY_MS,
  HOLD_SHORTCUT_ENABLED_KEY,
  isHoldShortcutTriggerKey,
  isMacPlatform,
  loadHoldShortcutEnabled,
  saveHoldShortcutEnabled,
} from "../shortcutsPlatform";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  "platform",
);
const originalMatchMedia = window.matchMedia;

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, "platform", {
    value: platform,
    configurable: true,
  });
}

function makeSimpleBackend() {
  return createBackend({
    accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    folders: [makeFolder({ id: "f1", name: "收件箱" })],
    messages: [
      makeMessage({
        id: "m-1",
        accountId: "acc-1",
        folderId: "f1",
        uid: 101,
        subject: "测试邮件",
      }),
    ],
  });
}

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  if (originalPlatformDescriptor) {
    Object.defineProperty(window.navigator, "platform", originalPlatformDescriptor);
  }
  window.matchMedia = originalMatchMedia;
});

describe("shortcutsPlatform 纯函数", () => {
  it("按 platform 准确识别 Mac 与非 Mac", () => {
    expect(isMacPlatform("MacIntel", "")).toBe(true);
    expect(isMacPlatform("MacARM64", "")).toBe(true);
    expect(isMacPlatform("Win32", "Mozilla/5.0 (Macintosh; Intel Mac OS X)")).toBe(
      false,
    );
    expect(isMacPlatform("Linux x86_64", "")).toBe(false);
    expect(isMacPlatform("", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(
      true,
    );
    expect(isMacPlatform("", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe(
      false,
    );
  });

  it("Mac 仅识别单独 Meta，Win/Linux 仅识别左 Alt（location === 1）", () => {
    expect(
      isHoldShortcutTriggerKey(
        {
          key: "Meta",
          location: 1,
          ctrlKey: false,
          altKey: false,
          metaKey: true,
          shiftKey: false,
        },
        true,
      ),
    ).toBe(true);
    expect(
      isHoldShortcutTriggerKey(
        {
          key: "Meta",
          location: 1,
          ctrlKey: false,
          altKey: false,
          metaKey: true,
          shiftKey: true,
        },
        true,
      ),
    ).toBe(false);
    expect(
      isHoldShortcutTriggerKey(
        {
          key: "Alt",
          location: 1,
          ctrlKey: false,
          altKey: true,
          metaKey: false,
          shiftKey: false,
        },
        false,
      ),
    ).toBe(true);
    expect(
      isHoldShortcutTriggerKey(
        {
          key: "Alt",
          location: 2,
          ctrlKey: false,
          altKey: true,
          metaKey: false,
          shiftKey: false,
        },
        false,
      ),
    ).toBe(false);
  });

  it("getShortcutGroups 只返回当前平台键帽", () => {
    const macKeys = getShortcutGroups(true).flatMap((g) => g.items.map((i) => i.keys));
    expect(macKeys).toContain("Shift+R");
    expect(macKeys).toContain("⌘K");
    expect(macKeys).toContain("⌘\\");
    expect(macKeys).toContain("# / ⌫");
    expect(macKeys).toContain("长按 ⌘");
    expect(macKeys).not.toContain("Ctrl+K");
    expect(macKeys).not.toContain("# / Del");

    const winKeys = getShortcutGroups(false).flatMap((g) => g.items.map((i) => i.keys));
    expect(winKeys).toContain("Shift+R");
    expect(winKeys).toContain("Ctrl+K");
    expect(winKeys).toContain("Ctrl+\\");
    expect(winKeys).toContain("# / Del");
    expect(winKeys).toContain("长按左 Alt");
    expect(winKeys).not.toContain("⌘K");
    expect(winKeys).not.toContain("# / ⌫");
  });
});

describe("Issue #68 / #102 长按修饰键临时呼出快捷键速查", () => {
  it("Mac 平台默认关闭：长按 Meta 450ms 不弹出双弹窗，且 ? 常驻速查表始终可用", async () => {
    setPlatform("MacIntel");
    expect(defaultHoldShortcutEnabled(true)).toBe(false);
    expect(loadHoldShortcutEnabled(true)).toBe(false);
    const { user, openFolder } = await renderApp(makeSimpleBackend());
    await openFolder();

    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS + 100);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
    fireEvent.keyUp(window, { key: "Meta", metaKey: false, location: 1 });

    // 切回真实定时器后验证 ? 常驻速查表不受开关影响
    vi.useRealTimers();
    await user.keyboard("?");
    await settle();
    const dialog = screen.getByTestId("shortcuts-dialog");
    expect(dialog).toBeVisible();
    expect(dialog).not.toHaveAttribute("data-temporary");
  });

  it("Mac 平台主动开启开关后：长按 Meta 450ms 弹出临时速查表，松开 Meta 立即关闭", async () => {
    setPlatform("MacIntel");
    saveHoldShortcutEnabled(true);
    expect(window.localStorage.getItem(HOLD_SHORTCUT_ENABLED_KEY)).toBe("true");
    const { openFolder } = await renderApp(makeSimpleBackend());
    await openFolder();

    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });

    // 未到 450ms 不弹出
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS - 1);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();

    // 满 450ms 自动弹出临时态
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const dialog = screen.getByTestId("shortcuts-dialog");
    expect(dialog).toBeVisible();
    expect(dialog).toHaveAttribute("data-temporary", "true");
    expect(dialog).toHaveTextContent("松开 ⌘ 即可关闭");
    expect(dialog).toHaveTextContent("⌘K");
    expect(dialog).not.toHaveTextContent("Ctrl+K");

    // 重复 keydown（repeat: true）不会关闭弹窗
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1, repeat: true });
    expect(screen.getByTestId("shortcuts-dialog")).toBeVisible();

    // 松开 Meta 立即关闭
    fireEvent.keyUp(window, { key: "Meta", metaKey: false, location: 1 });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
  });

  it("Mac 防误触：组合键取消、输入框聚焦不触发、blur 立即取消与关闭、pointerdown 立即关闭", async () => {
    setPlatform("MacIntel");
    saveHoldShortcutEnabled(true);
    const { openFolder } = await renderApp(makeSimpleBackend());
    await openFolder();

    vi.useFakeTimers();

    // 1. 按下 Meta 200ms 后再按 c/k（组合键）→ 取消定时器
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();

    // 2. 输入框聚焦时长按 Meta → 不弹出
    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.keyDown(search, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS + 100);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
    search.blur();

    // 3. 弹出后 window.blur → 立即关闭
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS);
    });
    expect(screen.getByTestId("shortcuts-dialog")).toBeVisible();
    fireEvent.blur(window);
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();

    // 4. 等待期间 window.blur → 取消定时器
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    fireEvent.blur(window);
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();

    // 5. 弹出后 pointerdown → 立即关闭
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS);
    });
    expect(screen.getByTestId("shortcuts-dialog")).toBeVisible();
    fireEvent.pointerDown(window);
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
  });

  it("Windows 平台默认开启：长按左 Alt 450ms 弹出并在松开时关闭；长按右 Alt 不触发", async () => {
    setPlatform("Win32");
    expect(defaultHoldShortcutEnabled(false)).toBe(true);
    expect(loadHoldShortcutEnabled(false)).toBe(true);
    const { openFolder } = await renderApp(makeSimpleBackend());
    await openFolder();

    vi.useFakeTimers();

    // 右 Alt（location: 2）→ 不触发
    fireEvent.keyDown(window, { key: "Alt", altKey: true, location: 2 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS + 100);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
    fireEvent.keyUp(window, { key: "Alt", altKey: false, location: 2 });

    // 左 Alt（location: 1）→ 450ms 后弹出
    fireEvent.keyDown(window, { key: "Alt", altKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS);
    });
    const dialog = screen.getByTestId("shortcuts-dialog");
    expect(dialog).toBeVisible();
    expect(dialog).toHaveAttribute("data-temporary", "true");
    expect(dialog).toHaveTextContent("松开左 Alt 即可关闭");
    expect(dialog).toHaveTextContent("Ctrl+K");
    expect(dialog).not.toHaveTextContent("⌘K");

    // 松开 Alt 立即关闭
    fireEvent.keyUp(window, { key: "Alt", altKey: false, location: 1 });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
  });

  it("常驻模式互不干扰：按 ? 打开常驻速查表后，按放 Meta/Alt 不会误关", async () => {
    setPlatform("MacIntel");
    const { user, openFolder } = await renderApp(makeSimpleBackend());
    await openFolder();

    await user.keyboard("?");
    await settle();
    const dialog = screen.getByTestId("shortcuts-dialog");
    expect(dialog).toBeVisible();
    expect(dialog).not.toHaveAttribute("data-temporary");
    expect(screen.queryByTestId("shortcuts-hold-hint")).toBeNull();

    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS + 100);
    });
    fireEvent.keyUp(window, { key: "Meta", metaKey: false, location: 1 });

    // 依然保持常驻打开，且没有变成 temporary
    const stillOpen = screen.getByTestId("shortcuts-dialog");
    expect(stillOpen).toBeVisible();
    expect(stillOpen).not.toHaveAttribute("data-temporary");
  });

  it("移动端窄屏不触发长按修饰键速查", async () => {
    setPlatform("MacIntel");
    saveHoldShortcutEnabled(true);
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 760px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    await renderApp(makeSimpleBackend());

    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: "Meta", metaKey: true, location: 1 });
    act(() => {
      vi.advanceTimersByTime(HOLD_SHORTCUT_DELAY_MS + 100);
    });
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
  });
});
