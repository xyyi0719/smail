import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FolderNav from "../components/FolderNav";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { renderApp, settle } from "../test/harness";
import type { Message } from "../types";
import { FLAG_FLAGGED } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function getNavBadge(pattern: RegExp): string | null {
  const nav = screen.getByRole("navigation", { name: "文件夹" });
  const btn = within(nav).getByRole("button", { name: pattern });
  const text = btn.querySelector(".folder-link-count")?.textContent ?? null;
  return text ? text.replace(/\s*未读$/, "") : null;
}

function mockNarrowViewport(narrow: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: narrow && query.includes("760px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("Issue #74：自动加载计数、所有收件箱计数与星标切号竞态修复", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("在账号 A 的星标页切到账号 B 后，账号 B 星标数自动显示 2 且不归零", async () => {
    const foldersA = [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })];
    const foldersB = [makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" })];

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({
          id: "a-star-1",
          accountId: "acc-a",
          folderId: "f-a-inbox",
          uid: 1,
          subject: "A星标1",
          flags: FLAG_FLAGGED,
        }),
        makeMessage({
          id: "b-star-1",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 1,
          subject: "B星标1",
          flags: FLAG_FLAGGED,
        }),
        makeMessage({
          id: "b-star-2",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 2,
          subject: "B星标2",
          flags: FLAG_FLAGGED,
        }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        const id = String(args?.accountId ?? "");
        return (id === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();
    expect(getNavBadge(/^星标邮件/)).toBe("1");

    // 在账号 A 进入「星标邮件」视图
    await user.click(screen.getByRole("button", { name: /^星标邮件/ }));
    await settle();
    expect(screen.getByText("A星标1")).toBeInTheDocument();

    // 直接切换到账号 B → 账号 B 星标气泡必须自动显示 2（不能竞态归零）
    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();
    expect(getNavBadge(/^星标邮件/)).toBe("2");
    expect(getNavBadge(/^收件箱/)).toBe("2");
  });

  it("在星标页直接删号触发自动回退到账号 B 时，星标计数仍不发生竞态归零", async () => {
    const foldersA = [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })];
    const foldersB = [makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" })];

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({
          id: "a-star-1",
          accountId: "acc-a",
          folderId: "f-a-inbox",
          uid: 1,
          flags: FLAG_FLAGGED,
        }),
        makeMessage({
          id: "b-star-1",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 1,
          flags: FLAG_FLAGGED,
        }),
        makeMessage({
          id: "b-star-2",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 2,
          flags: FLAG_FLAGGED,
        }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        const id = String(args?.accountId ?? "");
        return (id === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      if (cmd === "delete_account") {
        backend.calls.push({ cmd, args: args ?? {} });
        backend.accounts = backend.accounts.filter((a) => a.id !== args?.id);
        return true;
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 先在账号 A 进入星标视图
    await user.click(screen.getByRole("button", { name: /^星标邮件/ }));
    await settle();
    expect(getNavBadge(/^星标邮件/)).toBe("1");

    // 打开设置并进入账号 A 详情删除（含二次确认弹窗），触发 App 的自动回退 setAccountId("acc-b")（绕过 handleSelectAccount）
    await user.click(screen.getByTestId("settings-toggle"));
    await settle();
    await user.click(screen.getByRole("button", { name: "alice@example.com" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "删除账户" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "关闭设置" }));
    await settle();

    expect(getNavBadge(/^星标邮件/)).toBe("2");
    expect(screen.queryByTestId("unified-inbox-btn")).toBeNull();
  });

  it("桌面端与移动端无需点击即自动展示「所有收件箱」总数 5，删除 1 封后实时降为 4", async () => {
    const foldersA = [
      makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-a-sent", name: "Sent", rawName: "Sent" }),
    ];
    const foldersB = [makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" })];

    const makeTwoAccountBackend = () =>
      createBackend({
        accounts: [
          makeAccount({ id: "acc-a", email: "alice@example.com" }),
          makeAccount({ id: "acc-b", email: "bob@example.com" }),
        ],
        folders: [...foldersA, ...foldersB],
        messages: [
          makeMessage({ id: "a-1", accountId: "acc-a", folderId: "f-a-inbox", uid: 1, subject: "A1" }),
          makeMessage({ id: "a-2", accountId: "acc-a", folderId: "f-a-inbox", uid: 2, subject: "A2" }),
          makeMessage({ id: "a-sent", accountId: "acc-a", folderId: "f-a-sent", uid: 3, subject: "Asent" }),
          makeMessage({ id: "b-1", accountId: "acc-b", folderId: "f-b-inbox", uid: 1, subject: "B1" }),
          makeMessage({ id: "b-2", accountId: "acc-b", folderId: "f-b-inbox", uid: 2, subject: "B2" }),
          makeMessage({ id: "b-3", accountId: "acc-b", folderId: "f-b-inbox", uid: 3, subject: "B3" }),
        ],
      });

    // 桌面端：初始直接显示 5，删除 1 封后降为 4
    const desktopBackend = makeTwoAccountBackend();
    const baseDesktopImpl = desktopBackend.impl;
    desktopBackend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        desktopBackend.calls.push({ cmd, args: args ?? {} });
        return (args?.accountId === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseDesktopImpl(cmd, args);
    };

    const { user } = await renderApp(desktopBackend);
    await settle();

    const unifiedBtn = screen.getByTestId("unified-inbox-btn");
    expect(unifiedBtn).toHaveAttribute("data-badge-tone", "inbox");
    expect(unifiedBtn).toHaveAttribute("data-has-count", "true");
    expect(unifiedBtn).toHaveAttribute("title", "所有账号的收件箱汇总（5 未读，点击刷新）");
    expect(unifiedBtn.querySelector(".folder-link-count-inbox")?.textContent).toBe("5 未读");
    expect(unifiedBtn.querySelector(".folder-link-count-inbox")).toHaveAttribute("aria-label", "5 未读");

    fireEvent.contextMenu(screen.getAllByTestId("message-item")[0]!.closest(".message-row")!);
    await settle();
    await user.click(screen.getByRole("menuitem", { name: /^删除/ }));
    await settle();
    expect(unifiedBtn.querySelector(".folder-link-count-inbox")?.textContent).toBe("4 未读");
    expect(unifiedBtn).toHaveAttribute("title", "所有账号的收件箱汇总（4 未读，点击刷新）");

    cleanup();

    // 移动端：打开弹层即显示 5，无需先点击「所有收件箱」
    mockNarrowViewport(true);
    const mobileBackend = makeTwoAccountBackend();
    const baseMobileImpl = mobileBackend.impl;
    mobileBackend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        mobileBackend.calls.push({ cmd, args: args ?? {} });
        return (args?.accountId === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseMobileImpl(cmd, args);
    };

    const mobileHarness = await renderApp(mobileBackend);
    await settle();
    await mobileHarness.user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();

    const sheet = screen.getByTestId("mailbox-sheet");
    const mobUnifiedBtn = within(sheet).getByTestId("mob-unified-inbox-btn");
    expect(mobUnifiedBtn).toHaveAttribute("data-badge-tone", "inbox");
    expect(mobUnifiedBtn).toHaveAttribute("data-has-count", "true");
    expect(mobUnifiedBtn.querySelector(".mob-sheet-item-count")?.textContent).toBe("5 未读");
  });

  it("折叠态 FolderNav 的「所有收件箱」在有计数时渲染语义小圆点", () => {
    render(
      <FolderNav
        title="Smail"
        subtitle="2 账号 · 5 未读"
        folders={[makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })]}
        selectedId="f-inbox"
        collapsed={true}
        unifiedInboxCount={5}
        onSelect={vi.fn()}
        onSelectUnifiedInbox={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        accounts={[
          makeAccount({ id: "acc-a", email: "a@example.com" }),
          makeAccount({ id: "acc-b", email: "b@example.com" }),
        ]}
        accountId="acc-a"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const unifiedBtn = screen.getByTestId("unified-inbox-btn");
    expect(unifiedBtn).toHaveAttribute("data-badge-tone", "inbox");
    expect(unifiedBtn).toHaveAttribute("data-has-count", "true");
    expect(unifiedBtn.querySelector(".folder-link-dot-inbox")).toBeInTheDocument();
  });

  it("切到账号 B 后无需逐个点击，左侧自动显示收件箱 2、草稿箱 1、已发送 3，已删除 0 隐藏", async () => {
    const foldersA = [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })];
    const foldersB = [
      makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-b-draft", name: "Drafts", rawName: "Drafts" }),
      makeFolder({ id: "f-b-sent", name: "Sent", rawName: "Sent" }),
      makeFolder({ id: "f-b-trash", name: "Trash", rawName: "Trash" }),
    ];

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({ id: "a-1", accountId: "acc-a", folderId: "f-a-inbox", uid: 1 }),
        makeMessage({ id: "b-in-1", accountId: "acc-b", folderId: "f-b-inbox", uid: 1 }),
        makeMessage({ id: "b-in-2", accountId: "acc-b", folderId: "f-b-inbox", uid: 2 }),
        makeMessage({ id: "b-dr-1", accountId: "acc-b", folderId: "f-b-draft", uid: 1 }),
        makeMessage({ id: "b-se-1", accountId: "acc-b", folderId: "f-b-sent", uid: 1 }),
        makeMessage({ id: "b-se-2", accountId: "acc-b", folderId: "f-b-sent", uid: 2 }),
        makeMessage({ id: "b-se-3", accountId: "acc-b", folderId: "f-b-sent", uid: 3 }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        return (args?.accountId === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();

    expect(getNavBadge(/^收件箱/)).toBe("2");
    expect(getNavBadge(/^草稿箱/)).toBe("1");
    expect(getNavBadge(/^已发送/)).toBe("3");
    expect(getNavBadge(/^已删除/)).toBeNull();
  });

  it("快速 A → B → A 切换时，晚返回的旧请求不污染当前账号 A 的星标数与文件夹计数", async () => {
    const foldersA = [
      makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-a-draft", name: "Drafts", rawName: "Drafts" }),
    ];
    const foldersB = [makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" })];

    const staleStarA = createDeferred<Message[]>();
    const freshStarA = createDeferred<Message[]>();
    const staleDraftA = createDeferred<Message[]>();
    const freshDraftA = createDeferred<Message[]>();
    let aStarCalls = 0;
    let aDraftCalls = 0;

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({ id: "a-1", accountId: "acc-a", folderId: "f-a-inbox", uid: 1, flags: FLAG_FLAGGED }),
        makeMessage({ id: "b-1", accountId: "acc-b", folderId: "f-b-inbox", uid: 1, flags: 0 }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folder_counts") {
        throw new Error("fallback to per-folder list_messages");
      }
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        return (args?.accountId === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      if (cmd === "list_starred_messages" && args?.accountId === "acc-a") {
        backend.calls.push({ cmd, args: args ?? {} });
        aStarCalls += 1;
        return aStarCalls === 1 ? staleStarA.promise : freshStarA.promise;
      }
      if (cmd === "list_messages" && args?.accountId === "acc-a" && args?.folderId === "f-a-draft") {
        backend.calls.push({ cmd, args: args ?? {} });
        aDraftCalls += 1;
        return aDraftCalls === 1 ? staleDraftA.promise : freshDraftA.promise;
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 快速切换到 B，再立即切回 A
    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "切换到 alice@example.com" }));
    await settle();

    // 最新一次 A 请求先返回（星标 3，草稿 4）
    await act(async () => {
      freshStarA.resolve([
        makeMessage({ id: "fs1", accountId: "acc-a", folderId: "f-a-inbox", uid: 11, flags: FLAG_FLAGGED }),
        makeMessage({ id: "fs2", accountId: "acc-a", folderId: "f-a-inbox", uid: 12, flags: FLAG_FLAGGED }),
        makeMessage({ id: "fs3", accountId: "acc-a", folderId: "f-a-inbox", uid: 13, flags: FLAG_FLAGGED }),
      ]);
      freshDraftA.resolve([
        makeMessage({ id: "fd1", accountId: "acc-a", folderId: "f-a-draft", uid: 21 }),
        makeMessage({ id: "fd2", accountId: "acc-a", folderId: "f-a-draft", uid: 22 }),
        makeMessage({ id: "fd3", accountId: "acc-a", folderId: "f-a-draft", uid: 23 }),
        makeMessage({ id: "fd4", accountId: "acc-a", folderId: "f-a-draft", uid: 24 }),
      ]);
    });
    await settle();
    expect(getNavBadge(/^星标邮件/)).toBe("3");
    expect(getNavBadge(/^草稿箱/)).toBe("4");

    // 第一次访问 A 的旧请求晚返回（星标 1，草稿 1）→ 绝不能覆盖当前 3 / 4
    await act(async () => {
      staleStarA.resolve([
        makeMessage({ id: "ss1", accountId: "acc-a", folderId: "f-a-inbox", uid: 1, flags: FLAG_FLAGGED }),
      ]);
      staleDraftA.resolve([
        makeMessage({ id: "sd1", accountId: "acc-a", folderId: "f-a-draft", uid: 2 }),
      ]);
    });
    await settle();
    expect(getNavBadge(/^星标邮件/)).toBe("3");
    expect(getNavBadge(/^草稿箱/)).toBe("4");
  });
});
