import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAutoCloseOnAccountSwitchEnabled } from "../readingPrefs";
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

function getFolderBadge(name: RegExp): string | null {
  const nav = screen.getByRole("navigation", { name: "文件夹" });
  const btn = within(nav).getByRole("button", { name });
  const text = btn.querySelector(".folder-link-count")?.textContent ?? null;
  return text ? text.replace(/\s*未读$/, "") : null;
}

describe("Issue #53 与 #66：侧栏数量气泡保留与同账号切空文件夹清空阅读区", () => {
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

  it("#53：收件箱 2 封（1 封星标）切到星标/草稿/已发送/所有收件箱后，收件箱与星标计数稳定保留且不串数", async () => {
    const foldersA = [
      makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-a-draft", name: "Drafts", rawName: "Drafts" }),
      makeFolder({ id: "f-a-sent", name: "Sent", rawName: "Sent" }),
    ];
    const foldersB = [
      makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-b-sent", name: "Sent", rawName: "Sent" }),
    ];

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({
          id: "a-1",
          accountId: "acc-a",
          folderId: "f-a-inbox",
          uid: 101,
          subject: "A收件1(星标)",
          flags: FLAG_FLAGGED,
        }),
        makeMessage({
          id: "a-2",
          accountId: "acc-a",
          folderId: "f-a-inbox",
          uid: 102,
          subject: "A收件2",
          flags: 0,
        }),
        makeMessage({
          id: "a-sent-1",
          accountId: "acc-a",
          folderId: "f-a-sent",
          uid: 201,
          subject: "A已发送1",
          flags: 0,
        }),
        makeMessage({
          id: "b-1",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 301,
          subject: "B收件1",
          flags: 0,
        }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folders") {
        const id = String(args?.accountId ?? "");
        backend.calls.push({ cmd, args: args ?? {} });
        return (id === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 初始收件箱：收件箱 2、星标邮件 1
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");

    // 切到「星标邮件」：同时保留收件箱 2 与星标邮件 1，绝不把收件箱串成 1
    await user.click(screen.getByRole("button", { name: /^星标邮件/ }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");
    expect(screen.getByText("A收件1(星标)")).toBeInTheDocument();
    expect(screen.queryByText("A收件2")).toBeNull();

    // 切到「草稿箱」（空文件夹）：收件箱 2 与星标邮件 1 仍保留，草稿箱 0 值隐藏
    await user.click(screen.getByRole("button", { name: /^草稿箱/ }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");
    expect(getFolderBadge(/^草稿箱/)).toBeNull();

    // 切到「已发送」（1 封）：收件箱 2、星标邮件 1、已发送 1
    await user.click(screen.getByRole("button", { name: /^已发送/ }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");
    expect(getFolderBadge(/^已发送/)).toBe("1");

    // 切到「所有收件箱」：收件箱仍保留 2（不串成聚合总数 3）
    await user.click(screen.getByTestId("unified-inbox-btn"));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");

    // 切换到账号 B：立即清掉账号 A 的计数，只显示账号 B 真实数量（1，星标 0 隐藏）
    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("1");
    expect(getFolderBadge(/^星标邮件/)).toBeNull();
  });

  it("#53：切账号期间旧账号计数立即清零，不沿用上一账号数字", async () => {
    const foldersA = [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })];
    const foldersB = [makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" })];
    const bListDeferred = createDeferred<Message[]>();

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({ id: "a-1", accountId: "acc-a", folderId: "f-a-inbox", uid: 1, flags: FLAG_FLAGGED }),
        makeMessage({ id: "a-2", accountId: "acc-a", folderId: "f-a-inbox", uid: 2, flags: 0 }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folders") {
        const id = String(args?.accountId ?? "");
        backend.calls.push({ cmd, args: args ?? {} });
        return (id === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      if (cmd === "list_folder_counts" && args?.accountId === "acc-b") {
        throw new Error("defer via list_messages");
      }
      if (cmd === "list_messages" && args?.accountId === "acc-b") {
        backend.calls.push({ cmd, args: args ?? {} });
        return bListDeferred.promise;
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");

    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();

    // 账号 B 列表未返回前，不应残留账号 A 的 2 / 1
    expect(getFolderBadge(/^收件箱/)).toBeNull();
    expect(getFolderBadge(/^星标邮件/)).toBeNull();

    await act(async () => {
      bListDeferred.resolve([
        makeMessage({ id: "b-1", accountId: "acc-b", folderId: "f-b-inbox", uid: 10, flags: 0 }),
        makeMessage({ id: "b-2", accountId: "acc-b", folderId: "f-b-inbox", uid: 11, flags: 0 }),
        makeMessage({ id: "b-3", accountId: "acc-b", folderId: "f-b-inbox", uid: 12, flags: 0 }),
      ]);
    });
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("3");
  });

  it("#53：收件箱删除或移动邮件后计数实时同步；移动端在星标页打开弹层仍可见收件箱与星标计数", async () => {
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-archive", name: "归档", rawName: "Archive" }),
    ];
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: "me@example.com" })],
      folders,
      messages: [
        makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 1, subject: "邮件1", flags: FLAG_FLAGGED }),
        makeMessage({ id: "m-2", accountId: "acc-1", folderId: "f-inbox", uid: 2, subject: "邮件2", flags: 0 }),
        makeMessage({ id: "m-3", accountId: "acc-1", folderId: "f-inbox", uid: 3, subject: "邮件3", flags: 0 }),
      ],
    });

    const { user } = await renderApp(backend);
    await settle();
    const nav = screen.getByRole("navigation", { name: "文件夹" });
    expect(getFolderBadge(/^收件箱/)).toBe("3");
    expect(getFolderBadge(/^星标邮件/)).toBe("1");

    // 删除 1 封邮件后，收件箱计数立即变为 2
    fireEvent.contextMenu(screen.getAllByTestId("message-item")[0]!.closest(".message-row")!);
    await settle();
    await user.click(screen.getByRole("menuitem", { name: /^删除/ }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("2");

    // 展开「我的文件夹」并打开一次「归档」记录其计数（0）
    await user.click(within(nav).getByRole("button", { name: "我的文件夹" }));
    await settle();
    await user.click(within(nav).getByRole("button", { name: /^归档/ }));
    await settle();
    expect(getFolderBadge(/^归档/)).toBeNull();
    expect(getFolderBadge(/^收件箱/)).toBe("2");

    // 切回收件箱并移动 1 封邮件到归档，收件箱减为 1，归档增为 1
    await user.click(within(nav).getByRole("button", { name: /^收件箱/ }));
    await settle();
    await user.click(screen.getByText("邮件2"));
    await settle();
    await user.click(screen.getByRole("button", { name: "移动到" }));
    await settle();
    const moveMenu = screen.getByRole("menu");
    await user.click(within(moveMenu).getByRole("menuitem", { name: "归档" }));
    await settle();
    expect(getFolderBadge(/^收件箱/)).toBe("1");
    expect(getFolderBadge(/^归档/)).toBe("1");

    cleanup();

    // 移动端验证：切到星标页后打开 MobileMailboxSheet 仍可见收件箱 2 与星标邮件 1
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("760px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const mobileBackend = createBackend({
      accounts: [makeAccount({ id: "acc-m", email: "mob@example.com" })],
      folders: [makeFolder({ id: "f-m-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "mm-1", accountId: "acc-m", folderId: "f-m-inbox", uid: 1, subject: "移动星标", flags: FLAG_FLAGGED }),
        makeMessage({ id: "mm-2", accountId: "acc-m", folderId: "f-m-inbox", uid: 2, subject: "移动普通", flags: 0 }),
      ],
    });

    const mobileHarness = await renderApp(mobileBackend);
    await settle();

    await mobileHarness.user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    let sheet = screen.getByTestId("mailbox-sheet");
    await mobileHarness.user.click(within(sheet).getByRole("button", { name: /星标邮件/ }));
    await settle();
    expect(screen.getByRole("button", { name: "切换邮箱与文件夹" })).toHaveTextContent("星标邮件");

    await mobileHarness.user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    sheet = screen.getByTestId("mailbox-sheet");
    const inboxBadge = within(sheet)
      .getByRole("button", { name: /收件箱/ })
      .querySelector(".mob-sheet-item-count");
    const starredBadge = within(sheet)
      .getByRole("button", { name: /星标邮件/ })
      .querySelector(".mob-sheet-item-count");
    expect(inboxBadge?.textContent).toBe("2 未读");
    expect(starredBadge?.textContent).toBe("1 未读");
  });

  it("#66：同账号下打开邮件后切到空文件夹，右侧立即回到空态且操作按钮全部消失，切回可正常选信", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: "me@example.com" })],
      folders: [
        makeFolder({ id: "f-inbox", name: "收件箱", rawName: "INBOX" }),
        makeFolder({ id: "f-sub", name: "QQ邮件订阅", rawName: "QQ邮件订阅" }),
      ],
      messages: [
        makeMessage({
          id: "m-1",
          accountId: "acc-1",
          folderId: "f-inbox",
          uid: 101,
          subject: "收件箱里的旧邮件",
        }),
      ],
      messageBody: {
        messageId: "<m-1@example.com>",
        textPlain: "这是旧邮件的正文内容",
        htmlSafe: null,
        charset: null,
      },
    });

    const { user } = await renderApp(backend);
    await settle();

    // 打开收件箱里的邮件
    await user.click(screen.getByText("收件箱里的旧邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "收件箱里的旧邮件" })).toBeInTheDocument();
    expect(screen.getByText("这是旧邮件的正文内容")).toBeInTheDocument();
    const readerPane = screen.getByRole("region", { name: "邮件正文" });
    expect(within(readerPane).getByRole("button", { name: "回复" })).toBeInTheDocument();
    expect(within(readerPane).getByRole("button", { name: "删除" })).toBeInTheDocument();

    // 切换到空的「QQ邮件订阅」文件夹（先展开「我的文件夹」）
    await user.click(screen.getByRole("button", { name: "我的文件夹" }));
    await settle();
    await user.click(screen.getByRole("button", { name: /QQ邮件订阅/ }));
    await settle();

    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "收件箱里的旧邮件" })).toBeNull();
    expect(screen.queryByText("这是旧邮件的正文内容")).toBeNull();
    expect(within(readerPane).queryByRole("button", { name: "回复" })).toBeNull();
    expect(within(readerPane).queryByRole("button", { name: "删除" })).toBeNull();

    // 切回收件箱后可正常重新选信打开
    await user.click(screen.getByRole("button", { name: /收件箱/ }));
    await settle();
    await user.click(screen.getByText("收件箱里的旧邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "收件箱里的旧邮件" })).toBeInTheDocument();
  });

  it("#66 慢网竞态：快速在收件箱 → 空文件夹 → 有信文件夹间切换，旧请求晚返回不会写回旧邮件", async () => {
    const emptyDeferred = createDeferred<Message[]>();
    const inboxLateDeferred = createDeferred<Message[]>();
    let inboxCalls = 0;

    const inboxMsg = makeMessage({
      id: "m-inbox",
      accountId: "acc-1",
      folderId: "f-inbox",
      uid: 101,
      subject: "收件箱旧信",
    });
    const sentMsg = makeMessage({
      id: "m-sent",
      accountId: "acc-1",
      folderId: "f-sent",
      uid: 201,
      subject: "已发送目标信",
    });

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: "me@example.com" })],
      folders: [
        makeFolder({ id: "f-inbox", name: "收件箱", rawName: "INBOX" }),
        makeFolder({ id: "f-empty", name: "QQ邮件订阅", rawName: "QQ邮件订阅" }),
        makeFolder({ id: "f-sent", name: "已发送", rawName: "Sent" }),
      ],
      messages: [inboxMsg, sentMsg],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_messages") {
        backend.calls.push({ cmd, args: args ?? {} });
        if (args?.folderId === "f-inbox") {
          inboxCalls += 1;
          if (inboxCalls === 1) return [inboxMsg];
          return inboxLateDeferred.promise;
        }
        if (args?.folderId === "f-empty") {
          return emptyDeferred.promise;
        }
        if (args?.folderId === "f-sent") {
          return [sentMsg];
        }
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 在收件箱打开邮件
    await user.click(screen.getByText("收件箱旧信"));
    await settle();
    expect(screen.getByRole("heading", { name: "收件箱旧信" })).toBeInTheDocument();

    // 切到空文件夹（慢请求尚未返回）：先展开「我的文件夹」，右侧应立即清空，不残留旧信
    await user.click(screen.getByRole("button", { name: "我的文件夹" }));
    await settle();
    await user.click(screen.getByRole("button", { name: /QQ邮件订阅/ }));
    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "收件箱旧信" })).toBeNull();

    // 再快切到有信的「已发送」
    await user.click(screen.getByRole("button", { name: /已发送/ }));
    await settle();
    expect(screen.getByText("已发送目标信")).toBeInTheDocument();
    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();

    // 模拟早先空文件夹请求与晚到的收件箱请求依次返回
    await act(async () => {
      emptyDeferred.resolve([]);
      inboxLateDeferred.resolve([inboxMsg]);
    });
    await settle();

    // 当前列表与右侧阅读区仍属于「已发送」，未被旧请求覆盖
    expect(screen.getByText("已发送目标信")).toBeInTheDocument();
    expect(screen.queryByText("收件箱旧信")).toBeNull();
    expect(screen.getByTestId("reading-empty")).toBeInTheDocument();
  });

  it("#66 与 #43 正交：关闭 #43 后跨账号仍保留 A 邮箱邮件，但同账号内切空文件夹仍清空旧邮件", async () => {
    setAutoCloseOnAccountSwitchEnabled(false);

    const foldersA = [
      makeFolder({ id: "f-a-inbox", name: "收件箱", rawName: "INBOX" }),
      makeFolder({ id: "f-a-empty", name: "QQ邮件订阅", rawName: "QQ邮件订阅" }),
    ];
    const foldersB = [
      makeFolder({ id: "f-b-inbox", name: "收件箱", rawName: "INBOX" }),
      makeFolder({ id: "f-b-empty", name: "B空文件夹", rawName: "BEmpty" }),
    ];

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "a@example.com" }),
        makeAccount({ id: "acc-b", email: "b@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({
          id: "m-a-1",
          accountId: "acc-a",
          folderId: "f-a-inbox",
          uid: 101,
          subject: "账号A保留邮件",
        }),
        makeMessage({
          id: "m-b-1",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 201,
          subject: "账号B普通邮件",
        }),
      ],
    });

    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folders") {
        const id = String(args?.accountId ?? "");
        backend.calls.push({ cmd, args: args ?? {} });
        return (id === "acc-b" ? foldersB : foldersA).map((f) => ({ ...f }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 1. 账号 A 打开邮件 → 跨账号切到账号 B（#43 关闭）→ A 邮件仍保留
    await user.click(screen.getByText("账号A保留邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "账号A保留邮件" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "切换到 b@example.com" }));
    await settle();
    expect(screen.getByRole("heading", { name: "账号A保留邮件" })).toBeInTheDocument();

    // 2. 在账号 B 中切到 B 的空文件夹：因为打开的是 A 账号跨账号保留的邮件，依然保留
    const nav = screen.getByRole("navigation", { name: "文件夹" });
    await user.click(within(nav).getByRole("button", { name: "我的文件夹" }));
    await settle();
    await user.click(within(nav).getByRole("button", { name: /^B空文件夹/ }));
    await settle();
    expect(screen.getByRole("heading", { name: "账号A保留邮件" })).toBeInTheDocument();

    // 3. 切回 B 收件箱并打开 B 自己的邮件 → 再切到 B 空文件夹 → 同账号立即清空
    await user.click(within(nav).getByRole("button", { name: /^收件箱/ }));
    await settle();
    await user.click(screen.getByText("账号B普通邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "账号B普通邮件" })).toBeInTheDocument();

    await user.click(within(nav).getByRole("button", { name: /^B空文件夹/ }));
    await settle();
    await waitFor(() => {
      expect(screen.getByTestId("reading-empty")).toBeInTheDocument();
    });
    expect(screen.queryByRole("heading", { name: "账号B普通邮件" })).toBeNull();
  });
});
