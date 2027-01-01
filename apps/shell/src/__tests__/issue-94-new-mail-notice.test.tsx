import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../App";
import NotificationsPanel from "../components/NotificationsPanel";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  saveNotificationSettings,
} from "../efficiency";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { resetInvokeImpl, resetListenMock, setInvokeImpl } from "../test/tauriState";
import type { NewMailEventPayload } from "../types";

type EventHandler = (event: { payload: unknown }) => void;

const eventHandlers = new Map<string, EventHandler[]>();

function emitTauriEvent(name: string, payload: unknown): void {
  const list = eventHandlers.get(name) ?? [];
  for (const handler of list) {
    handler({ payload });
  }
}

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: EventHandler) => {
    const existing = eventHandlers.get(event) ?? [];
    existing.push(handler);
    eventHandlers.set(event, existing);
    return () => {
      const current = eventHandlers.get(event) ?? [];
      eventHandlers.set(
        event,
        current.filter((h) => h !== handler),
      );
    };
  },
}));

describe("Issue #94：新邮件提醒气泡、前后台分流与通知测试面板", () => {
  beforeEach(() => {
    window.localStorage.clear();
    eventHandlers.clear();
    resetInvokeImpl();
    resetListenMock();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    eventHandlers.clear();
  });

  it("前台 sync://new-mail 展示气泡，短窗口内多账号到信合并为一条", async () => {
    const acc1 = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "bob@qq.com" });
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const backend = createBackend({
      accounts: [acc1, acc2],
      folders: [inbox],
      messages: [],
    });
    setInvokeImpl(backend.impl);

    render(<App />);
    await screen.findByTestId("unified-inbox-btn");
    await waitFor(() => {
      expect(eventHandlers.has("sync://new-mail")).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const e1: NewMailEventPayload = {
      accountId: "acc-1",
      email: "alice@163.com",
      added: 2,
      source: "poll",
      focused: true,
      systemNotified: false,
    };
    const e2: NewMailEventPayload = {
      accountId: "acc-2",
      email: "bob@qq.com",
      added: 3,
      source: "poll",
      focused: true,
      systemNotified: false,
    };

    act(() => {
      emitTauriEvent("sync://new-mail", e1);
    });
    expect(screen.getByTestId("app-notice")).toHaveTextContent("收到 2 封新邮件");

    act(() => {
      emitTauriEvent("sync://new-mail", e2);
    });
    const notices = screen.getAllByTestId("app-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent("收到 5 封新邮件");
    expect(notices[0]).not.toHaveTextContent("alice@163.com");
    expect(notices[0]).not.toHaveTextContent("bob@qq.com");
  });

  it("后台已弹系统横幅时不重复弹应用内气泡", async () => {
    const acc1 = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const backend = createBackend({
      accounts: [acc1],
      folders: [inbox],
      messages: [],
    });
    setInvokeImpl(backend.impl);

    render(<App />);
    await screen.findByRole("button", { name: /^收件箱/ });
    await waitFor(() => {
      expect(eventHandlers.has("sync://new-mail")).toBe(true);
    });

    const backgroundEvent: NewMailEventPayload = {
      accountId: "acc-1",
      email: "alice@163.com",
      added: 4,
      source: "poll",
      focused: false,
      systemNotified: true,
    };

    act(() => {
      emitTauriEvent("sync://new-mail", backgroundEvent);
    });

    expect(screen.queryByTestId("app-notice")).toBeNull();
  });

  it("账号关闭提醒或处于勿扰时段时保持静音", async () => {
    const acc1 = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "bob@qq.com" });
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const backend = createBackend({
      accounts: [acc1, acc2],
      folders: [inbox],
      messages: [],
    });
    setInvokeImpl(backend.impl);

    saveNotificationSettings({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      perAccount: {
        "acc-1": { mode: "muted", badge: "all_unread" },
      },
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("unified-inbox-btn")).toBeTruthy();
      expect(eventHandlers.has("sync://new-mail")).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitTauriEvent("sync://new-mail", {
        accountId: "acc-1",
        email: "alice@163.com",
        added: 2,
        source: "poll",
        focused: true,
        systemNotified: false,
      } satisfies NewMailEventPayload);
    });
    expect(screen.queryByTestId("app-notice")).toBeNull();

    // 开启全天覆盖当前小时的勿扰时段（0..23 跨当前小时）
    const nowHour = new Date().getHours();
    saveNotificationSettings({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      dndEnabled: true,
      dndStartHour: nowHour,
      dndEndHour: (nowHour + 1) % 24,
    });

    act(() => {
      emitTauriEvent("sync://new-mail", {
        accountId: "acc-2",
        email: "bob@qq.com",
        added: 1,
        source: "poll",
        focused: true,
        systemNotified: false,
      } satisfies NewMailEventPayload);
    });
    expect(screen.queryByTestId("app-notice")).toBeNull();
  });

  it("手动刷新收件箱无新信安静结束，多账号全部刷新有新信时聚合为一条气泡", async () => {
    const user = userEvent.setup();
    const acc1 = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "bob@qq.com" });
    const inbox1 = makeFolder({ id: "f-inbox-1", name: "INBOX", rawName: "INBOX" });
    const inbox2 = makeFolder({ id: "f-inbox-2", name: "INBOX", rawName: "INBOX" });
    const msg = makeMessage({
      id: "m-1",
      accountId: "acc-1",
      folderId: "f-inbox-1",
      uid: 1,
    });
    const backend = createBackend({
      accounts: [acc1, acc2],
      folders: [inbox1, inbox2],
      messages: [msg],
    });

    let inboxAddedByAccount: Record<string, number> = { "acc-1": 0, "acc-2": 0 };
    setInvokeImpl(async (cmd, args) => {
      if (cmd === "sync_account") {
        backend.calls.push({ cmd, args: args ?? {} });
        const accId = String(args?.accountId ?? "");
        const inboxAdded = inboxAddedByAccount[accId] ?? 0;
        return { folders: 1, added: inboxAdded, removed: 0, inboxAdded };
      }
      return backend.impl(cmd, args);
    });

    const { container } = render(<App />);
    const inboxBtn = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-folder-id="f-inbox-1"]');
      if (!el) throw new Error("inbox button not rendered");
      return el;
    });
    await user.click(inboxBtn);
    await waitFor(() => {
      expect(backend.callsTo("sync_account")).toHaveLength(1);
    });
    expect(screen.queryByTestId("app-notice")).toBeNull();

    // 多账号点击「所有收件箱」并各收到新邮件 -> 聚合为一条
    inboxAddedByAccount = { "acc-1": 2, "acc-2": 3 };
    const unifiedBtn = await screen.findByTestId("unified-inbox-btn");
    await user.click(unifiedBtn);

    await waitFor(() => {
      expect(screen.getByTestId("app-notice")).toHaveTextContent("收到 5 封新邮件");
    });
    expect(screen.getAllByTestId("app-notice")).toHaveLength(1);
  });

  it("NotificationsPanel 展示系统通知权限状态并支持刷新与两项测试按钮", async () => {
    const onNotice = vi.fn();
    let status: "granted" | "denied" = "denied";
    let sentCount = 0;

    setInvokeImpl(async (cmd) => {
      if (cmd === "get_notification_permission_status") {
        return status;
      }
      if (cmd === "send_test_notification") {
        sentCount += 1;
        return {
          permission: status,
          sent: status === "granted",
          message:
            status === "granted"
              ? "测试系统通知横幅已发送。"
              : "系统通知权限尚未开启，请前往系统设置允许 Smail 发送通知。",
        };
      }
      return null;
    });

    render(
      <NotificationsPanel
        accounts={[makeAccount({ id: "acc-1", email: "alice@163.com" })]}
        onNotice={onNotice}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("notification-permission-status")).toHaveTextContent(
        "未授权",
      );
    });

    // 测试应用内气泡
    fireEvent.click(screen.getByTestId("notification-test-inapp-btn"));
    expect(onNotice).toHaveBeenCalledWith({
      kind: "ok",
      text: "收到 1 封新邮件（测试）",
    });

    // 未授权时点击测试系统通知横幅 -> 给出明确引导
    fireEvent.click(screen.getByTestId("notification-test-system-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("notification-test-feedback")).toHaveTextContent(
        "系统通知权限尚未开启",
      );
    });
    expect(sentCount).toBe(1);

    // 刷新状态变为已开启，再次测试发送成功
    status = "granted";
    fireEvent.click(screen.getByTestId("notification-refresh-status-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("notification-permission-status")).toHaveTextContent(
        "已开启",
      );
    });

    fireEvent.click(screen.getByTestId("notification-test-system-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("notification-test-feedback")).toHaveTextContent(
        "测试系统通知横幅已发送",
      );
    });
    expect(sentCount).toBe(2);
  });
});
