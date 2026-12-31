import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import {
  AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY,
  isAutoCloseOnAccountSwitchEnabled,
  READING_PREFS_CHANGED_EVENT,
  setAutoCloseOnAccountSwitchEnabled,
} from "../readingPrefs";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { renderApp, settle } from "../test/harness";
import type { SearchHit } from "../components/HeaderSearch";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

const ACCOUNT_A = "a@example.com";
const ACCOUNT_B = "b@example.com";

function createTwoAccountBackend(searchHits: SearchHit[] = []) {
  const foldersA = [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })];
  const foldersB = [
    makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" }),
    makeFolder({ id: "f-b-sent", name: "已发送", rawName: "Sent" }),
  ];

  const backend = createBackend({
    accounts: [
      makeAccount({ id: "acc-a", email: ACCOUNT_A }),
      makeAccount({ id: "acc-b", email: ACCOUNT_B }),
    ],
    folders: [...foldersA, ...foldersB],
    messages: [
      makeMessage({
        id: "m-a-1",
        accountId: "acc-a",
        folderId: "f-a-inbox",
        uid: 101,
        subject: "账号 A 的机密邮件",
      }),
      makeMessage({
        id: "m-b-1",
        accountId: "acc-b",
        folderId: "f-b-inbox",
        uid: 201,
        subject: "账号 B 的收件邮件",
      }),
      makeMessage({
        id: "m-b-sent",
        accountId: "acc-b",
        folderId: "f-b-sent",
        uid: 202,
        subject: "账号 B 的已发送命中",
      }),
    ],
    searchHits,
  });

  // 模拟真实后端按 accountId 隔离返回文件夹列表，覆盖跨账号跳转时的旧文件夹竞态。
  const baseImpl = backend.impl;
  backend.impl = async (cmd, args) => {
    if (cmd === "list_folders") {
      const targetId = String(args?.accountId ?? "");
      backend.calls.push({ cmd, args: args ?? {} });
      return (targetId === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
    }
    return baseImpl(cmd, args);
  };

  return backend;
}

describe("切换账号自动关闭已打开邮件（#43）", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("readingPrefs 默认开启，写入会持久化并派发自定义事件，异常时兜底开启", () => {
    expect(isAutoCloseOnAccountSwitchEnabled()).toBe(true);

    const events: string[] = [];
    const onChanged = () => events.push(READING_PREFS_CHANGED_EVENT);
    window.addEventListener(READING_PREFS_CHANGED_EVENT, onChanged);

    setAutoCloseOnAccountSwitchEnabled(false);
    expect(window.localStorage.getItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY)).toBe("false");
    expect(isAutoCloseOnAccountSwitchEnabled()).toBe(false);
    expect(events).toHaveLength(1);

    setAutoCloseOnAccountSwitchEnabled(true);
    expect(window.localStorage.getItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY)).toBe("true");
    expect(isAutoCloseOnAccountSwitchEnabled()).toBe(true);
    expect(events).toHaveLength(2);

    window.removeEventListener(READING_PREFS_CHANGED_EVENT, onChanged);

    const getItemSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage unavailable");
      });
    try {
      expect(isAutoCloseOnAccountSwitchEnabled()).toBe(true);
    } finally {
      getItemSpy.mockRestore();
    }
  });

  it("默认开启：桌面端在 A 邮箱打开邮件后切到 B 邮箱，阅读区立即清空", async () => {
    const backend = createTwoAccountBackend();
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByText("账号 A 的机密邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "账号 A 的机密邮件" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: `切换到 ${ACCOUNT_B}` }));
    await settle();

    expect(screen.queryByRole("heading", { name: "账号 A 的机密邮件" })).toBeNull();
    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();
  });

  it("开关关闭并持久化：从 A 邮箱切到 B 邮箱时保留 A 邮箱已打开的正文", async () => {
    const backend = createTwoAccountBackend();
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "账户与设置" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "通用" }));
    await settle();

    const toggle = screen.getByTestId("auto-close-account-switch");
    expect(toggle).toHaveAttribute("role", "switch");
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(toggle);
    await settle();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(window.localStorage.getItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY)).toBe("false");

    await user.keyboard("{Escape}");
    await settle();

    await user.click(screen.getByText("账号 A 的机密邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "账号 A 的机密邮件" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: `切换到 ${ACCOUNT_B}` }));
    await settle();

    expect(screen.getByRole("heading", { name: "账号 A 的机密邮件" })).toBeInTheDocument();
    expect(screen.queryByTestId("reading-empty")).toBeNull();
  });

  it("跨账号搜索跳转：默认开启时点击 B 邮箱非收件箱命中能正常切账号并打开目标邮件", async () => {
    const backend = createTwoAccountBackend([
      {
        messageId: "m-b-sent",
        accountId: "acc-b",
        folderId: "f-b-sent",
        uid: 202,
        subject: "账号 B 的已发送命中",
        from: "b@example.com",
        dateSent: 1_700_000_000_000,
        snippet: "这是一封**跨账号**命中的邮件",
      },
    ]);
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByText("账号 A 的机密邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "账号 A 的机密邮件" })).toBeInTheDocument();

    await user.type(screen.getByRole("searchbox"), "跨账号");
    await waitFor(
      () => expect(screen.getByTestId("search-dropdown")).toBeInTheDocument(),
      { timeout: 2500 },
    );
    await user.click(screen.getByTestId("search-result"));
    await settle();

    expect(screen.getByRole("heading", { name: "账号 B 的已发送命中" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "账号 A 的机密邮件" })).toBeNull();
    expect(backend.lastCallTo("list_messages")?.args).toMatchObject({
      accountId: "acc-b",
      folderId: "f-b-sent",
    });
  });

  it("移动端窄屏模式：切换账号后关闭已打开正文并回到列表态（data-mobile-view='list'）", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("760px"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })),
    });

    const backend = createTwoAccountBackend();
    const { user } = await renderApp(backend);
    await settle();

    const layout = screen.getByTestId("mail-layout");
    expect(layout).toHaveAttribute("data-mobile-view", "list");

    await user.click(screen.getByText("账号 A 的机密邮件"));
    await settle();
    expect(layout).toHaveAttribute("data-mobile-view", "detail");
    expect(screen.getByRole("heading", { name: "账号 A 的机密邮件" })).toBeInTheDocument();

    // 窄屏详情态下通过底部 Dock「设置」切换账号
    await user.click(screen.getByRole("button", { name: "设置" }));
    await settle();
    await user.click(screen.getByRole("button", { name: ACCOUNT_B }));
    await settle();
    // 第一次 Escape 从账户详情返回列表，第二次 Escape 关闭设置模态
    await user.keyboard("{Escape}");
    await settle();
    await user.keyboard("{Escape}");
    await settle();

    expect(layout).toHaveAttribute("data-mobile-view", "list");
    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();

    // 回到列表态后确认移动端邮箱切换弹层同样可正常切回账号 A
    await user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    expect(screen.getByTestId("mailbox-sheet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: ACCOUNT_A }));
    await settle();
    expect(screen.queryByTestId("mailbox-sheet")).toBeNull();
    expect(screen.getByText("账号 A 的机密邮件")).toBeInTheDocument();
  });
});
