import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import { FLAG_FLAGGED } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

function getStarredNavButton() {
  const nav = screen.getByRole("navigation", { name: "文件夹" });
  return within(nav).getByRole("button", { name: /星标邮件/ });
}

function getStarredBadgeText(): string | null {
  const btn = getStarredNavButton();
  const badge = btn.querySelector(".folder-link-count");
  return badge?.textContent ?? null;
}

describe("星标邮件实时计数更新（Issue #44）", () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    cleanup();
    if (originalMatchMedia) {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    } else {
      Reflect.deleteProperty(window, "matchMedia");
    }
  });

  it("收件箱加星/取消星标时左侧『星标邮件』计数气泡实时更新且为 0 时隐藏", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f1", name: "收件箱" })],
      messages: [
        makeMessage({ id: "m1", accountId: "acc-1", folderId: "f1", uid: 101, subject: "第一封", flags: 0 }),
        makeMessage({ id: "m2", accountId: "acc-1", folderId: "f1", uid: 102, subject: "第二封", flags: 0 }),
      ],
    });
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    // 初始 0 星标不显示计数气泡
    expect(getStarredBadgeText()).toBeNull();

    // 给第 1 封加星标 → 立即显示 1
    await user.click(screen.getAllByRole("button", { name: "加星标" })[0]!);
    await settle();
    expect(getStarredBadgeText()).toBe("1");

    // 再给第 2 封加星标 → 显示 2
    await user.click(screen.getByRole("button", { name: "加星标" }));
    await settle();
    expect(getStarredBadgeText()).toBe("2");

    // 逐一取消全部星标 → 计数气泡消失（不显示 0）
    await user.click(screen.getAllByRole("button", { name: "取消星标" })[0]!);
    await settle();
    expect(getStarredBadgeText()).toBe("1");

    await user.click(screen.getByRole("button", { name: "取消星标" }));
    await settle();
    expect(getStarredBadgeText()).toBeNull();
  });

  it("set_message_flag 失败时左侧星标计数保持不变", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f1", name: "收件箱" })],
      messages: [
        makeMessage({ id: "m1", accountId: "acc-1", folderId: "f1", uid: 101, flags: 0 }),
      ],
    });
    backend.flagError = new Error("网络断开");
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    expect(getStarredBadgeText()).toBeNull();
    await user.click(screen.getByRole("button", { name: "加星标" }));
    await settle();

    expect(getStarredBadgeText()).toBeNull();
    expect(screen.getByTestId("app-error")).toHaveTextContent("网络断开");
  });

  it("批量加星标后左侧星标数立即更新", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f1", name: "收件箱" })],
      messages: [
        makeMessage({ id: "m1", accountId: "acc-1", folderId: "f1", uid: 101, subject: "A", flags: 0 }),
        makeMessage({ id: "m2", accountId: "acc-1", folderId: "f1", uid: 102, subject: "B", flags: 0 }),
      ],
    });
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    expect(getStarredBadgeText()).toBeNull();

    await user.click(screen.getByRole("button", { name: "进入批量选择" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "全选" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "批量加星标" }));
    await settle();

    expect(getStarredBadgeText()).toBe("2");
  });

  it("删除已星标邮件后左侧星标数立即减少", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f1", name: "收件箱" })],
      messages: [
        makeMessage({ id: "m1", accountId: "acc-1", folderId: "f1", uid: 101, subject: "星标1", flags: FLAG_FLAGGED }),
        makeMessage({ id: "m2", accountId: "acc-1", folderId: "f1", uid: 102, subject: "星标2", flags: FLAG_FLAGGED }),
      ],
    });
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    expect(getStarredBadgeText()).toBe("2");

    await user.click(screen.getAllByRole("button", { name: "删除此邮件" })[0]!);
    await settle();

    expect(getStarredBadgeText()).toBe("1");
  });

  it("切换账号时星标数即时隔离不串号，切回后恢复准确计数", async () => {
    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "alice@example.com" }),
        makeAccount({ id: "acc-b", email: "bob@example.com" }),
      ],
      folders: [makeFolder({ id: "f1", name: "收件箱" })],
      messages: [
        makeMessage({ id: "a1", accountId: "acc-a", folderId: "f1", uid: 101, flags: FLAG_FLAGGED }),
        makeMessage({ id: "a2", accountId: "acc-a", folderId: "f1", uid: 102, flags: FLAG_FLAGGED }),
        makeMessage({ id: "b1", accountId: "acc-b", folderId: "f1", uid: 101, flags: 0 }),
      ],
    });
    const { user } = await renderApp(backend);

    // 初始自动选中账号 A：显示 2 封星标
    expect(getStarredBadgeText()).toBe("2");

    // 切换到账号 B：气泡消失
    await user.click(screen.getByRole("button", { name: "切换到 bob@example.com" }));
    await settle();
    expect(getStarredBadgeText()).toBeNull();

    // 切回账号 A：恢复 2
    await user.click(screen.getByRole("button", { name: "切换到 alice@example.com" }));
    await settle();
    expect(getStarredBadgeText()).toBe("2");
  });

  it("窄屏/移动端打开 MobileMailboxSheet 可见『星标邮件』及实时计数并可切入星标视图", async () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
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

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f1", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "m1", accountId: "acc-1", folderId: "f1", uid: 101, subject: "移动测试", flags: 0 }),
      ],
    });
    const { user } = await renderApp(backend);

    // 收件箱中给邮件加星标
    await user.click(screen.getByRole("button", { name: "加星标" }));
    await settle();

    // 打开移动端「邮箱与文件夹」底部弹层
    await user.click(screen.getByRole("button", { name: "切换邮箱与文件夹" }));
    await settle();

    const sheet = screen.getByTestId("mailbox-sheet");
    expect(within(sheet).getByRole("button", { name: /收件箱/ })).toBeInTheDocument();
    const starredBtn = within(sheet).getByRole("button", { name: /星标邮件/ });
    expect(starredBtn.querySelector(".mob-sheet-item-count")?.textContent).toBe("1");

    // 点击「星标邮件」切入星标视图并关闭弹层
    await user.click(starredBtn);
    await settle();

    expect(screen.queryByTestId("mailbox-sheet")).toBeNull();
    expect(screen.getByRole("button", { name: "切换邮箱与文件夹" })).toHaveTextContent("星标邮件");
    expect(screen.getByText("移动测试")).toBeInTheDocument();
  });
});
