import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ComposePanel from "../components/ComposePanel";
import { setAutoCloseOnAccountSwitchEnabled } from "../readingPrefs";
import { addTodoFromMessage } from "../todoAndContacts";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { renderApp, settle } from "../test/harness";
import { setInvokeImpl } from "../test/tauriState";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

describe("Issues #41 / #48 / #49 回归与体验验证", () => {
  const originalMatchMedia = window.matchMedia;
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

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
    if (originalPlatform) {
      Object.defineProperty(navigator, "platform", originalPlatform);
    }
  });

  it("#48：关闭切账号自动关闭后，跨账号保留打开正文时「移动到」菜单只列原账号文件夹且快切账号防竞态", async () => {
    setAutoCloseOnAccountSwitchEnabled(false);

    const foldersA = [
      makeFolder({ id: "f-a-inbox", name: "收件箱", rawName: "INBOX" }),
      makeFolder({ id: "f-a-work", name: "账号A工作箱", rawName: "WorkA" }),
    ];
    const foldersB = [
      makeFolder({ id: "f-b-inbox", name: "收件箱", rawName: "INBOX" }),
      makeFolder({ id: "f-b-priv", name: "账号B私人箱", rawName: "PrivB" }),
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
          subject: "留在右侧的 A 邮件",
        }),
        makeMessage({
          id: "m-b-1",
          accountId: "acc-b",
          folderId: "f-b-inbox",
          uid: 201,
          subject: "B 账号收件箱邮件",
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

    // 在 A 账号打开邮件，再切换到 B 账号（因开关已关，A 邮件继续留在右侧）
    await user.click(screen.getByText("留在右侧的 A 邮件"));
    await settle();
    await user.click(screen.getByRole("button", { name: "切换到 b@example.com" }));
    await settle();

    expect(screen.getByRole("heading", { name: "留在右侧的 A 邮件" })).toBeInTheDocument();

    // 点击正文顶部「移动到」，只能看到账号 A 的文件夹，绝不能出现账号 B 的文件夹
    await user.click(screen.getByRole("button", { name: "移动到" }));
    await settle();

    expect(screen.getByText("账号A工作箱")).toBeInTheDocument();
    expect(screen.queryByText("账号B私人箱")).toBeNull();

    // 移动到账号 A 的工作箱应正常提交给 acc-a
    await user.click(screen.getByText("账号A工作箱"));
    await settle();
    expect(backend.lastCallTo("move_messages")?.args).toMatchObject({
      accountId: "acc-a",
      folderId: "f-a-inbox",
      destinationFolderId: "f-a-work",
    });
  });

  it("#41：macOS 写信浮窗默认居中，按住标题栏可拖动并保持位置（最小化/放大还原不丢失）", async () => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: "mac@example.com" })],
    });
    setInvokeImpl(backend.impl);

    render(
      <ComposePanel
        accountId="acc-1"
        accountEmail="mac@example.com"
        onClose={vi.fn()}
      />,
    );
    await settle();

    const panel = screen.getByRole("region", { name: "写信面板" });
    expect(panel).toHaveAttribute("data-compose-position", "centered");

    const head = screen.getByTestId("compose-head");
    fireEvent.pointerDown(head, { button: 0, clientX: 500, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 360, clientY: 160 });
    fireEvent.pointerUp(window);

    expect(panel).toHaveAttribute("data-compose-position", "custom");
    const leftAfterDrag = panel.style.left;
    expect(leftAfterDrag).not.toBe("");

    // 最小化再展开后恢复到拖动后的自定义位置
    fireEvent.click(screen.getByRole("button", { name: "最小化" }));
    fireEvent.click(screen.getByRole("button", { name: "展开写信窗口" }));
    expect(panel).toHaveAttribute("data-compose-position", "custom");
    expect(panel.style.left).toBe(leftAfterDrag);
  });

  it("#49：移动端 MobileMailboxSheet 提供「所有收件箱」「全部附件」「待办事项」入口并可正常切换", async () => {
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

    addTodoFromMessage({
      messageId: "m-a-1",
      accountId: "acc-a",
      folderId: "f-a-inbox",
      uid: 101,
      title: "移动端待办测试",
      sender: "张三",
    });

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "a@example.com" }),
        makeAccount({ id: "acc-b", email: "b@example.com" }),
      ],
      folders: [makeFolder({ id: "f-a-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "m-a-1", accountId: "acc-a", folderId: "f-a-inbox", uid: 101, subject: "A的信" }),
        makeMessage({ id: "m-b-1", accountId: "acc-b", folderId: "f-a-inbox", uid: 201, subject: "B的信" }),
      ],
    });

    const { user } = await renderApp(backend);
    await settle();

    // 打开移动端弹层，切换「所有收件箱」
    await user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    const sheet = screen.getByTestId("mailbox-sheet");
    expect(within(sheet).getByTestId("mob-unified-inbox-btn")).toBeInTheDocument();
    expect(within(sheet).getByTestId("mob-attachment-center-btn")).toBeInTheDocument();
    expect(within(sheet).getByTestId("mob-todo-center-btn")).toHaveTextContent("1");

    await user.click(within(sheet).getByTestId("mob-unified-inbox-btn"));
    await settle();
    expect(screen.getByRole("button", { name: "切换邮箱与文件夹" })).toHaveTextContent("所有收件箱");
    expect(screen.getByText("B的信")).toBeInTheDocument();

    // 再次打开弹层，点击「全部附件」呼出附件中心弹层
    await user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    await user.click(screen.getByTestId("mob-attachment-center-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("attachment-center-modal")).toBeInTheDocument();
    });
    await user.keyboard("{Escape}");
    await settle();

    // 打开「待办事项」呼出待办弹层
    await user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();
    await user.click(screen.getByTestId("mob-todo-center-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-modal")).toBeInTheDocument();
    });
    expect(screen.getByText("移动端待办测试")).toBeInTheDocument();
  });
});
