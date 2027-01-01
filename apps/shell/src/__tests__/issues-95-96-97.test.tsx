// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ComposePanel, { type RedockComposePayload } from "../components/ComposePanel";
import DetachedWindowApp from "../DetachedWindowApp";
import { saveAliasesForAccount } from "../preferences";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import { setInvokeImpl } from "../test/tauriState";
import type { DraftDto, DraftInput } from "../types";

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

async function waitForAutosave(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 900);
    });
  });
  await settle();
}

describe("Issues #95 / #96 / #97：写信编辑器重构三连", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const originalMatchMedia = window.matchMedia;
  const originalResizeObserver = window.ResizeObserver;

  beforeEach(() => {
    window.localStorage.clear();
    eventListeners.clear();
    emittedEvents.length = 0;
    mockCloseWindow.mockClear();
  });

  afterEach(() => {
    window.localStorage.clear();
    if (originalPlatform) {
      Object.defineProperty(navigator, "platform", originalPlatform);
    }
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    window.ResizeObserver = originalResizeObserver;
  });

  it("#95：ComposePanel.css 零硬编码色值、兼容 WebView 83，且底栏防换行不使用死高度", () => {
    const css = readFileSync("src/components/ComposePanel.css", "utf8");
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");

    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgb\s*\(/i);
    expect(stripped).not.toMatch(/color-mix\s*\(/i);
    expect(stripped).not.toMatch(/\binset\s*:/i);
    expect(stripped).not.toMatch(/:has\s*\(/i);
    // 禁止 flex gap（允许 grid 或无 gap）
    expect(stripped).not.toMatch(/\bgap\s*:/i);

    const actionsBlock = stripped.match(/\.compose-actions\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(actionsBlock).toContain("min-height: 52px");
    expect(actionsBlock).toContain("height: auto");
    expect(actionsBlock).not.toMatch(/(?:^|;)\s*height:\s*52px/);

    const sendBlock = stripped.match(/\.compose-send\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(sendBlock).toContain("white-space: nowrap");
    expect(sendBlock).toContain("flex-shrink: 0");

    const attachBlock = stripped.match(/\.compose-attach-button\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(attachBlock).toContain("white-space: nowrap");
    expect(attachBlock).toContain("flex-shrink: 0");
  });

  it("#95：定时发送收进「发送」右侧下拉菜单并保持完整可用；窄宽自动收敛工具文案与简写保存状态", async () => {
    let roCallback: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null;
    window.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = (entries) => cb(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();
    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    // 默认「发送」按钮独立唯一可点，定时发送收进右侧下拉菜单
    expect(screen.getByRole("button", { name: "发送" })).toBeInTheDocument();
    expect(screen.queryByTestId("compose-schedule-btn")).toBeNull();

    await user.type(screen.getByLabelText("收件人"), "to@example.com");
    await user.click(screen.getByTestId("compose-schedule-trigger"));
    await settle();
    expect(screen.getByTestId("compose-schedule-menu")).toBeInTheDocument();
    await user.click(screen.getByTestId("compose-schedule-btn"));
    await settle();
    expect(screen.getByTestId("compose-send-result")).toHaveTextContent("已加入定时发送计划");

    // 等待自动保存后模拟窄宽度：低频工具收敛为紧凑态，保存文案简写为「已保存」
    await waitForAutosave();
    expect(screen.getByTestId("compose-saved")).toHaveTextContent(/草稿已保存 \d{2}:\d{2}:\d{2}/);

    await act(async () => {
      roCallback?.([{ contentRect: { width: 380 } }]);
    });
    await settle();
    expect(screen.getByTestId("compose-actions")).toHaveAttribute("data-compact", "true");
    expect(screen.getByTestId("compose-saved")).toHaveTextContent("已保存");
    expect(screen.getByRole("button", { name: "格式 Aa" })).toHaveAttribute("title");
    expect(screen.getByRole("button", { name: "添加附件" })).toHaveAttribute("title");
  });

  it("#95：macOS 应用内编辑器显示红黄绿圆点交通灯；macOS 独立窗口不重复画窗口控件且仅保留「放回右栏」", async () => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    setInvokeImpl(backend.impl);

    const { unmount } = render(
      <ComposePanel accountId="acc-1" accountEmail={ACCOUNT_EMAIL} docked onClose={vi.fn()} />,
    );
    await settle();

    const controls = screen.getByTestId("compose-mac-controls");
    const dots = Array.from(controls.querySelectorAll("button"));
    expect(dots).toHaveLength(3);
    expect(dots[0]).toHaveClass("compose-mac-dot", "compose-mac-close");
    expect(dots[1]).toHaveClass("compose-mac-dot", "compose-mac-min");
    expect(dots[2]).toHaveClass("compose-mac-dot", "compose-mac-max");
    unmount();

    // 独立窗口模式下不渲染自定义红黄绿或 ×/横线/放大按钮，仅保留「放回右栏」
    render(
      <ComposePanel
        accountId="acc-1"
        accountEmail={ACCOUNT_EMAIL}
        standalone
        onRedock={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await settle();
    expect(screen.queryByTestId("compose-mac-controls")).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
    expect(screen.queryByRole("button", { name: "最小化" })).toBeNull();
    expect(screen.queryByRole("button", { name: "放大" })).toBeNull();
    expect(screen.getByTestId("compose-redock-btn")).toHaveTextContent("放回右栏");
    expect(screen.queryByText("放回主窗口")).toBeNull();
  });

  it("#96：桌面三栏主窗口写信直接接替最右栏（无重复浮窗），关闭后自动恢复原邮件正文", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({
          id: "m-1",
          accountId: "acc-1",
          folderId: "f-inbox",
          uid: 1,
          subject: "原来的重要邮件",
        }),
      ],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByText("原来的重要邮件"));
    await settle();
    expect(screen.getByRole("heading", { name: "原来的重要邮件" })).toBeInTheDocument();

    const listPane = document.querySelector(".list");
    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    // 写信面板直接挂载在 reader-pane 内，侧栏与列表保持原位
    const readerPane = document.querySelector(".reader-pane") as HTMLElement;
    const composePanel = within(readerPane).getByRole("region", { name: "写信面板" });
    expect(composePanel).toHaveAttribute("data-compose-mode", "docked");
    expect(composePanel).toHaveClass("compose-panel-docked");
    expect(document.querySelector(".list")).toBe(listPane);
    expect(screen.getByTestId("compose-popout-btn")).toHaveTextContent("独立窗口");
    expect(screen.queryByTestId("compose-redock-btn")).toBeNull();

    // 空白关闭后立即恢复原来的邮件正文
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();
    expect(screen.getByRole("heading", { name: "原来的重要邮件" })).toBeInTheDocument();
  });

  it("#96：独立窗口「放回右栏」保留发件身份/收件人/正文/选区，且主窗口有未保存草稿时弹保护确认", async () => {
    saveAliasesForAccount("acc-1", [
      {
        id: "alias-1",
        accountId: "acc-1",
        email: "work@example.com",
        displayName: "工作身份",
        status: "send_receive",
        isDefault: false,
        signature: "",
      },
    ]);
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({
          id: "m-b",
          accountId: "acc-1",
          folderId: "f-inbox",
          uid: 2,
          subject: "主窗口正在看的邮件 B",
        }),
      ],
    });
    const { user } = await renderApp(backend);
    await settle();

    // 主窗口打开邮件 B
    await user.click(screen.getByText("主窗口正在看的邮件 B"));
    await settle();

    // 模拟独立窗口发来「放回右栏」事件（草稿 A 带替身身份和正文引用）
    const payloadA: RedockComposePayload = {
      accountId: "acc-1",
      draftId: "draft-a",
      fromAlias: "work@example.com",
      mode: "plain",
      form: {
        to: "alice@example.com",
        cc: "boss@example.com",
        bcc: "",
        subject: "Re: 项目评审 A",
        bodyText: "回复内容\n> 原邮件 A 引用",
        bodyHtml: "",
        attachments: [],
      },
      focusField: "body",
      selectionStart: 4,
      selectionEnd: 4,
      requestId: "req-a",
    };

    await act(async () => {
      for (const fn of Array.from(eventListeners.get("app://redock-compose") ?? [])) {
        fn({ payload: payloadA });
      }
    });
    await settle();

    // 右栏直接接管显示草稿 A（替换掉邮件 B），所有字段完整保留
    expect(screen.queryByRole("heading", { name: "主窗口正在看的邮件 B" })).toBeNull();
    expect(screen.getByTestId("compose-from-select")).toHaveValue("work@example.com");
    expect(screen.getByLabelText("收件人")).toHaveValue("alice@example.com");
    expect(screen.getByLabelText("抄送")).toHaveValue("boss@example.com");
    expect(screen.getByLabelText("主题")).toHaveValue("Re: 项目评审 A");
    expect(screen.getByLabelText("正文")).toHaveValue("回复内容\n> 原邮件 A 引用");
    expect(
      emittedEvents.some(
        (e) =>
          e.event === "app://redock-compose-result" &&
          (e.payload as { requestId?: string; accepted?: boolean }).requestId === "req-a" &&
          (e.payload as { accepted?: boolean }).accepted === true,
      ),
    ).toBe(true);

    // 现在主窗口右栏草稿 A 已有未保存改动，再模拟另一份独立窗草稿 C 请求放回
    const payloadC: RedockComposePayload = {
      accountId: "acc-1",
      draftId: "draft-c",
      mode: "plain",
      form: {
        to: "charlie@example.com",
        cc: "",
        bcc: "",
        subject: "草稿 C",
        bodyText: "来自另一个独立窗口",
        bodyHtml: "",
        attachments: [],
      },
      requestId: "req-c",
    };

    await act(async () => {
      for (const fn of Array.from(eventListeners.get("app://redock-compose") ?? [])) {
        fn({ payload: payloadC });
      }
    });
    await settle();

    // 必须弹保护确认框；点「保留当前草稿」则回执 accepted=false 且右栏仍为草稿 A
    expect(screen.getByTestId("redock-conflict-confirm")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保留当前草稿" }));
    await settle();
    expect(screen.getByLabelText("主题")).toHaveValue("Re: 项目评审 A");
    expect(
      emittedEvents.some(
        (e) =>
          e.event === "app://redock-compose-result" &&
          (e.payload as { requestId?: string; accepted?: boolean }).requestId === "req-c" &&
          (e.payload as { accepted?: boolean }).accepted === false,
      ),
    ).toBe(true);

    // 再次请求并选择「保存原草稿并放回」：保存 A 后替换为 C
    await act(async () => {
      for (const fn of Array.from(eventListeners.get("app://redock-compose") ?? [])) {
        fn({ payload: { ...payloadC, requestId: "req-c-2" } });
      }
    });
    await settle();
    await user.click(screen.getByRole("button", { name: "保存原草稿并放回" }));
    await settle();
    expect(backend.callsTo("save_draft").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("主题")).toHaveValue("草稿 C");
  });

  it("#96：DetachedWindowApp 放回被主窗口拒绝时保留独立窗口不关闭", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    setInvokeImpl(backend.impl);

    const params = new URLSearchParams({ window: "compose", accountId: "acc-1" });
    render(<DetachedWindowApp mode="compose" params={params} />);
    await settle();

    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "别把我关掉" } });
    fireEvent.click(screen.getByTestId("compose-redock-btn"));

    await waitFor(() => {
      expect(emittedEvents.some((e) => e.event === "app://redock-compose")).toBe(true);
    });
    const redockEvent = emittedEvents.find((e) => e.event === "app://redock-compose")!;
    const reqId = (redockEvent.payload as { requestId: string }).requestId;

    await act(async () => {
      for (const fn of Array.from(eventListeners.get("app://redock-compose-result") ?? [])) {
        fn({ payload: { requestId: reqId, accepted: false } });
      }
    });
    await settle();
    expect(mockCloseWindow).not.toHaveBeenCalled();
    expect(screen.getByTestId("compose-error")).toHaveTextContent("当前独立窗口已保留");
  });

  it("#96：移动端窄屏保留全屏弹层写信体验（非右栏内嵌）", async () => {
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

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
    });
    const { user } = await renderApp(backend);
    await settle();
    await user.click(screen.getByRole("button", { name: "写邮件" }));
    await settle();

    const composePanel = screen.getByRole("region", { name: "写信面板" });
    expect(composePanel).toHaveAttribute("data-compose-mode", "floating");
    expect(composePanel).not.toHaveClass("compose-panel-docked");
  });

  it("#97：空白写信直接关闭不弹窗不建草稿；有改动弹窗左侧红色「丢弃草稿」默认聚焦「继续编辑」", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();
    expect(screen.queryByTestId("compose-close-confirm")).toBeNull();
    expect(backend.callsTo("save_draft")).toHaveLength(0);
    expect(backend.callsTo("delete_draft")).toHaveLength(0);

    // 重新打开并输入内容
    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();
    await user.type(screen.getByLabelText("主题"), "临时改动");
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();

    const dialog = screen.getByTestId("compose-close-confirm");
    expect(dialog).toHaveTextContent("要保留这封草稿吗？");
    const discardBtn = within(dialog).getByTestId("compose-discard-btn");
    expect(discardBtn).toHaveTextContent("丢弃草稿");
    expect(discardBtn).toHaveClass("btn-danger-ghost");
    expect(within(dialog).getByRole("button", { name: "继续编辑" })).toHaveFocus();

    // 按 Enter 绝不能触发丢弃（会点到当前聚焦的「继续编辑」回到编辑器）
    await user.keyboard("{Enter}");
    await settle();
    expect(screen.queryByTestId("compose-close-confirm")).toBeNull();
    expect(screen.getByLabelText("主题")).toHaveValue("临时改动");
    expect(backend.callsTo("delete_draft")).toHaveLength(0);

    // 再按 Esc 回到原编辑状态
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();
    expect(screen.getByTestId("compose-close-confirm")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await settle();
    expect(screen.queryByTestId("compose-close-confirm")).toBeNull();
    expect(screen.getByLabelText("主题")).toHaveValue("临时改动");
  });

  it("#97：丢弃草稿删除已自动保存草稿而不影响其他草稿；防在途 save_draft 竞态复活；删除失败保留现场", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    // 预先种入另一份草稿，丢弃当前草稿绝不能影响它
    const otherDraft = (await backend.impl("save_draft", {
      draft: {
        accountId: "acc-1",
        to: ["keep@example.com"],
        cc: [],
        bcc: [],
        subject: "要保留的其他草稿",
        bodyText: "不要删我",
        bodyHtml: null,
        attachments: [],
      } satisfies DraftInput,
    })) as DraftDto;

    const { user } = await renderApp(backend);
    await settle();
    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    await user.type(screen.getByLabelText("主题"), "会自动保存的草稿");
    await waitForAutosave();
    expect(backend.drafts).toHaveLength(2);

    // 模拟删除失败：编辑器与编辑内容必须保留，给出明确重试提示
    backend.deleteDraftError = new Error("磁盘只读");
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();
    await user.click(screen.getByTestId("compose-discard-btn"));
    await settle();
    expect(screen.getByTestId("compose-close-confirm-error")).toHaveTextContent("磁盘只读");
    expect(screen.getByLabelText("主题")).toHaveValue("会自动保存的草稿");
    expect(backend.drafts).toHaveLength(2);

    // 恢复正常后重试丢弃：只删当前草稿，保留其他草稿
    backend.deleteDraftError = null;
    await user.click(screen.getByTestId("compose-discard-btn"));
    await settle();
    expect(screen.queryByRole("region", { name: "写信面板" })).toBeNull();
    expect(backend.drafts.map((d) => d.id)).toEqual([otherDraft.id]);
  });

  it("#97：save_draft 请求在途期间点「丢弃草稿」，回执返回后立即清理绝不复活残留草稿", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const baseImpl = backend.impl;
    let resolveSave!: (val: unknown) => void;
    let saveStarted = false;
    backend.impl = (cmd, args) => {
      if (cmd === "save_draft" && !saveStarted) {
        saveStarted = true;
        backend.calls.push({ cmd, args: args ?? {} });
        return new Promise((resolve) => {
          resolveSave = (val) => {
            resolve(val);
          };
        });
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();
    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();
    await user.type(screen.getByLabelText("主题"), "竞态测试");

    // 等待自动保存触发但挂起在途
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 860));
    });
    expect(saveStarted).toBe(true);

    // 在途期间点击关闭 -> 丢弃草稿
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await settle();
    await user.click(screen.getByTestId("compose-discard-btn"));

    // 现在让在途 save_draft 返回新建 id
    await act(async () => {
      const dto = (await baseImpl("save_draft", {
        draft: {
          accountId: "acc-1",
          to: [],
          cc: [],
          bcc: [],
          subject: "竞态测试",
          bodyText: "",
          bodyHtml: null,
          attachments: [],
        },
      })) as DraftDto;
      resolveSave(dto);
    });
    await settle();

    // 残留草稿被清理，编辑器已关闭
    expect(screen.queryByRole("region", { name: "写信面板" })).toBeNull();
    expect(backend.callsTo("delete_draft").length).toBeGreaterThanOrEqual(1);
    expect(backend.drafts).toHaveLength(0);
  });
});
