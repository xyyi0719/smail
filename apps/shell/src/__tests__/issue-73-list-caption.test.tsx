import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import { FLAG_FLAGGED, FLAG_SEEN } from "../types";

const shellCss: string = readFileSync("src/styles/shell.css", "utf8");

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

function stripCommentsAndDataUris(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\(["']?data:image\/svg\+xml[^"')]*["']?\)/gi, "url(svg-data-uri)");
}

function extractRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `未找到 CSS 规则：${selector}`).not.toBeNull();
  return match![1]!;
}

function makeUnifiedInboxMessages(count: number, unreadCount: number, starredCount: number) {
  return Array.from({ length: count }, (_, idx) => {
    const isUnread = idx < unreadCount;
    const isStarred = idx < starredCount;
    const flags = (isUnread ? 0 : FLAG_SEEN) | (isStarred ? FLAG_FLAGGED : 0);
    return makeMessage({
      id: `m-${idx + 1}`,
      accountId: "acc-1",
      folderId: "f-inbox",
      uid: idx + 1,
      subject: `测试邮件 ${idx + 1}`,
      flags,
    });
  });
}

describe("Issue #73：列表顶栏两行稳定布局与防截断契约", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    if (originalMatchMedia) {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    } else {
      Reflect.deleteProperty(window, "matchMedia");
    }
  });

  it("桌面端「所有收件箱」97 封时渲染清晰分离的两行结构，标题与数量分离且筛选独立成行", async () => {
    const msgsA = makeUnifiedInboxMessages(50, 15, 2);
    const msgsB = Array.from({ length: 47 }, (_, idx) => {
      const isUnread = idx < 10;
      const isStarred = idx < 2;
      const flags = (isUnread ? 0 : FLAG_SEEN) | (isStarred ? FLAG_FLAGGED : 0);
      return makeMessage({
        id: `m-b-${idx + 1}`,
        accountId: "acc-2",
        folderId: "f-b-inbox",
        uid: idx + 1,
        subject: `B 测试邮件 ${idx + 1}`,
        flags,
      });
    });

    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL }),
        makeAccount({ id: "acc-2", email: "bob@example.com" }),
      ],
      folders: [
        makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
        makeFolder({ id: "f-b-inbox", name: "INBOX", rawName: "INBOX" }),
      ],
      messages: [...msgsA, ...msgsB],
    });

    const { user } = await renderApp(backend);
    await settle();

    const nav = screen.getByRole("navigation", { name: "文件夹" });
    await user.click(within(nav).getByRole("button", { name: /所有收件箱/ }));
    await settle();

    const caption = document.querySelector(".list-caption");
    expect(caption).not.toBeNull();

    const row = caption!.querySelector(".list-caption-row");
    const filtersRow = caption!.querySelector(".list-caption-filters");
    expect(row).not.toBeNull();
    expect(filtersRow).not.toBeNull();
    expect(row!.parentElement).toBe(caption);
    expect(filtersRow!.parentElement).toBe(caption);
    expect(row!.contains(filtersRow)).toBe(false);
    expect(filtersRow!.contains(row)).toBe(false);

    const title = row!.querySelector(".list-count-title");
    const num = row!.querySelector(".list-count-num");
    expect(title?.textContent).toBe("所有收件箱");
    expect(num?.textContent).toBe("97 封");

    const actions = row!.querySelector(".list-caption-actions");
    expect(actions).not.toBeNull();
    expect(within(actions as HTMLElement).getByTestId("thread-mode-toggle")).toHaveTextContent("会话");
    expect(within(actions as HTMLElement).getByRole("button", { name: "进入批量选择" })).toHaveTextContent("选择");
    const markAllBtn = within(actions as HTMLElement).getByTestId("mark-all-read-btn");
    expect(markAllBtn).toHaveTextContent("全部已读25");

    const filterGroup = within(filtersRow as HTMLElement).getByRole("group", { name: "邮件筛选" });
    expect(within(filterGroup).getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    expect(within(filterGroup).getByRole("button", { name: "未读" })).toHaveAttribute("aria-pressed", "false");
    expect(within(filterGroup).getByRole("button", { name: "星标" })).toHaveAttribute("aria-pressed", "false");
    expect(row!.contains(filterGroup)).toBe(false);
    expect(actions!.contains(filterGroup)).toBe(false);
  });

  it("桌面端筛选切换、会话折叠、批量选择与全部已读交互正常", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 1, subject: "项目周报", flags: 0 }),
        makeMessage({ id: "m-2", accountId: "acc-1", folderId: "f-inbox", uid: 2, subject: "Re: 项目周报", flags: FLAG_FLAGGED }),
        makeMessage({ id: "m-3", accountId: "acc-1", folderId: "f-inbox", uid: 3, subject: "系统通知", flags: FLAG_SEEN }),
      ],
    });

    const { user, openFolder } = await renderApp(backend);
    await openFolder("收件箱");

    const filterGroup = screen.getByRole("group", { name: "邮件筛选" });
    const allBtn = within(filterGroup).getByRole("button", { name: "全部" });
    const unreadBtn = within(filterGroup).getByRole("button", { name: "未读" });
    const starredBtn = within(filterGroup).getByRole("button", { name: "星标" });

    // 切换未读筛选
    await user.click(unreadBtn);
    await settle();
    expect(unreadBtn).toHaveAttribute("aria-pressed", "true");
    expect(allBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("mark-all-read-btn")).toHaveTextContent("全部已读2");

    // 切换星标筛选
    await user.click(starredBtn);
    await settle();
    expect(starredBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("mark-all-read-btn")).toHaveTextContent("全部已读1");

    // 切回全部
    await user.click(allBtn);
    await settle();
    expect(allBtn).toHaveAttribute("aria-pressed", "true");

    // 会话折叠切换
    const threadBtn = screen.getByTestId("thread-mode-toggle");
    expect(threadBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(threadBtn);
    await settle();
    expect(threadBtn).toHaveAttribute("aria-pressed", "true");
    await user.click(threadBtn);
    await settle();
    expect(threadBtn).toHaveAttribute("aria-pressed", "false");

    // 进入批量选择并退出
    await user.click(screen.getByRole("button", { name: "进入批量选择" }));
    await settle();
    expect(screen.getByTestId("batch-toolbar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await settle();
    expect(document.querySelector(".list-caption")).not.toBeNull();

    // 全部标为已读
    await user.click(screen.getByTestId("mark-all-read-btn"));
    await settle();
    const readCalls = backend
      .callsTo("set_message_flag")
      .filter((c) => c.args.flag === "seen" && c.args.value === true);
    expect(readCalls).toHaveLength(2);
    expect(screen.getByTestId("mark-all-read-btn")).toBeDisabled();
  });

  it("窄屏（narrow）模式下不渲染 .list-caption-filters 第 2 行", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === "(max-width: 760px)",
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: makeUnifiedInboxMessages(5, 2, 1),
    });

    await renderApp(backend);
    await settle();

    const caption = document.querySelector(".list-caption");
    expect(caption).not.toBeNull();
    expect(caption!.querySelector(".list-caption-row")).not.toBeNull();
    expect(caption!.querySelector(".list-caption-actions")).not.toBeNull();
    expect(caption!.querySelector(".list-caption-filters")).toBeNull();
    expect(caption!.querySelector(".list-filters")).toBeNull();
  });

  it("无账号或未选中文件夹时均不渲染空壳 .list-caption-actions 与 .list-caption-filters", async () => {
    // 无账号：处于空态引导页，不渲染 .list-caption 及其空壳子行
    const noAccBackend = createBackend({
      accounts: [],
      folders: [],
      messages: [],
    });
    await renderApp(noAccBackend);
    await settle();
    expect(document.querySelector(".list-caption-actions")).toBeNull();
    expect(document.querySelector(".list-caption-filters")).toBeNull();
    cleanup();

    // 有账号但未选中任何文件夹且不在统一收件箱：只保留 .list-caption-row 标题，不渲染空壳操作与筛选行
    const noFolderBackend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [],
      messages: [],
    });
    await renderApp(noFolderBackend);
    await settle();

    const caption = document.querySelector(".list-caption");
    expect(caption).not.toBeNull();
    expect(caption!.querySelector(".list-caption-row")).not.toBeNull();
    expect(caption!.querySelector(".list-count-title")?.textContent).toBe("邮件");
    expect(caption!.querySelector(".list-caption-actions")).toBeNull();
    expect(caption!.querySelector(".list-caption-filters")).toBeNull();
  });

  it("CSS 静态契约：.list-count-num 防截断且修改样式符合 Android WebView 83 兼容性红线", () => {
    const clean = stripCommentsAndDataUris(shellCss);

    const captionRule = extractRuleBlock(clean, ".list-caption");
    const rowRule = extractRuleBlock(clean, ".list-caption-row");
    const countRule = extractRuleBlock(clean, ".list-count");
    const titleRule = extractRuleBlock(clean, ".list-count-title");
    const numRule = extractRuleBlock(clean, ".list-count-num");
    const actionsRule = extractRuleBlock(clean, ".list-caption-actions");
    const actionsSpacingRule = extractRuleBlock(clean, ".list-caption-actions > * + *");
    const filtersRowRule = extractRuleBlock(clean, ".list-caption-filters");
    const actionBtnRule = extractRuleBlock(clean, ".list-action-btn");
    const filtersRule = extractRuleBlock(clean, ".list-filters");
    const filterBtnRule = extractRuleBlock(clean, ".list-filter-btn");
    const filterBtnActiveRule = extractRuleBlock(clean, ".list-filter-btn-active");

    expect(captionRule).toMatch(/flex-direction:\s*column/);
    expect(rowRule).toMatch(/display:\s*flex/);
    expect(rowRule).toMatch(/justify-content:\s*space-between/);
    expect(countRule).toMatch(/min-width:\s*0/);
    expect(titleRule).toMatch(/min-width:\s*0/);
    expect(titleRule).toMatch(/overflow:\s*hidden/);
    expect(titleRule).toMatch(/text-overflow:\s*ellipsis/);
    expect(titleRule).toMatch(/white-space:\s*nowrap/);
    expect(numRule).toMatch(/flex:\s*none/);
    expect(numRule).toMatch(/white-space:\s*nowrap/);
    expect(actionsRule).toMatch(/flex:\s*none/);
    expect(actionsSpacingRule).toMatch(/margin-left:\s*6px/);
    expect(filtersRowRule).toMatch(/margin-top:\s*6px/);
    expect(filterBtnActiveRule).toMatch(/box-shadow:\s*var\(--shadow-card\)/);

    const allRules = [
      captionRule,
      rowRule,
      countRule,
      titleRule,
      numRule,
      actionsRule,
      actionsSpacingRule,
      filtersRowRule,
      actionBtnRule,
      filtersRule,
      filterBtnRule,
      filterBtnActiveRule,
    ].join("\n");

    expect(allRules).not.toMatch(/(?:^|[;\s])(?:column-|row-)?gap\s*:/);
    expect(allRules).not.toMatch(/color-mix\s*\(/i);
    expect(allRules).not.toMatch(/:has\s*\(/i);
    expect(allRules).not.toMatch(/(?:^|[;\s])inset\s*:/);
    expect(allRules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(allRules).not.toMatch(/\brgba?\s*\(/i);
    expect(allRules).not.toMatch(/\bhsla?\s*\(/i);
  });
});
