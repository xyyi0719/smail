import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../App";
import AccountList from "../components/AccountList";
import GeneralPanel from "../components/GeneralPanel";
import FolderNav from "../components/FolderNav";
import {
  formatSyncInterval,
  getDefaultSyncIntervalSecs,
  isAccountFollowDefaultInterval,
  setAccountFollowDefaultInterval,
  setDefaultSyncIntervalSecs,
} from "../syncInterval";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { resetInvokeImpl, resetListenMock, setInvokeImpl } from "../test/tauriState";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

describe("Issue #62：点击收件箱增量刷新与移除收信大按钮", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetInvokeImpl();
    resetListenMock();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("侧栏不再渲染「收信」大按钮，仅保留「写信」；点击「收件箱」触发 sync_account，再次点击仍可刷新，并发请求会被合并", async () => {
    const user = userEvent.setup();
    const account = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const sent = makeFolder({ id: "f-sent", name: "已发送", rawName: "&XfJT0ZAB-" });
    const msg = makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 101 });
    const backend = createBackend({
      accounts: [account],
      folders: [inbox, sent],
      messages: [msg],
    });

    const resolvers: Array<() => void> = [];
    setInvokeImpl(async (cmd, args) => {
      if (cmd === "sync_account") {
        backend.calls.push({ cmd, args: args ?? {} });
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return { folders: 2, added: 0, removed: 0 };
      }
      return backend.impl(cmd, args);
    });

    render(<App />);

    // 等收件箱加载出来
    const inboxBtn = await screen.findByRole("button", { name: /收件箱/ });
    expect(screen.getByRole("button", { name: "写信" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^收信/ })).toBeNull();

    // 选中一封邮件，验证刷新后保留选中态与阅读区
    const messageRow = await screen.findByTestId("message-item");
    await user.click(messageRow);
    expect(await screen.findByRole("heading", { name: msg.subject! })).toBeTruthy();

    // 先看到数字 1
    expect(within(inboxBtn).getByLabelText("1 封")).toBeTruthy();

    // 第一次点击收件箱：发起同步，行尾显示旋转图标替代数字
    await user.click(inboxBtn);
    await waitFor(() => {
      expect(backend.callsTo("sync_account")).toHaveLength(1);
    });
    expect(within(inboxBtn).getByLabelText("同步中")).toBeTruthy();
    expect(within(inboxBtn).queryByLabelText("1 封")).toBeNull();

    // 同步中再次点击收件箱：应被合并，不重复发起 sync_account
    await user.click(inboxBtn);
    expect(backend.callsTo("sync_account")).toHaveLength(1);

    // 结束第一次同步：恢复数量显示，且阅读区邮件仍保持选中
    await act(async () => {
      resolvers.shift()?.();
    });
    await waitFor(() => {
      expect(within(inboxBtn).queryByLabelText("同步中")).toBeNull();
      expect(within(inboxBtn).getByLabelText("1 封")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: msg.subject! })).toBeTruthy();

    // 已在收件箱时再次点击：可以发起第二次增量刷新
    await user.click(inboxBtn);
    await waitFor(() => {
      expect(backend.callsTo("sync_account")).toHaveLength(2);
    });
    await act(async () => {
      resolvers.shift()?.();
    });
    await waitFor(() => {
      expect(within(inboxBtn).queryByLabelText("同步中")).toBeNull();
    });
  });

  it("多账号点击「所有收件箱」触发各账号同步，且行尾显示同步图标", async () => {
    const user = userEvent.setup();
    const acc1 = makeAccount({ id: "acc-1", email: "alice@163.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "bob@qq.com" });
    const inbox1 = makeFolder({ id: "f-inbox-1", name: "INBOX", rawName: "INBOX" });
    const inbox2 = makeFolder({ id: "f-inbox-2", name: "INBOX", rawName: "INBOX" });
    const msg1 = makeMessage({
      id: "m-1",
      accountId: "acc-1",
      folderId: "f-inbox-1",
      uid: 1,
      subject: "账号一邮件",
    });
    const msg2 = makeMessage({
      id: "m-2",
      accountId: "acc-2",
      folderId: "f-inbox-2",
      uid: 2,
      subject: "账号二邮件",
    });
    const backend = createBackend({
      accounts: [acc1, acc2],
      folders: [inbox1, inbox2],
      messages: [msg1, msg2],
    });

    const syncedAccounts: string[] = [];
    const resolvers: Array<() => void> = [];
    setInvokeImpl(async (cmd, args) => {
      if (cmd === "sync_account") {
        syncedAccounts.push(String(args?.accountId ?? ""));
        backend.calls.push({ cmd, args: args ?? {} });
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return { folders: 1, added: 0, removed: 0 };
      }
      return backend.impl(cmd, args);
    });

    render(<App />);

    const unifiedBtn = await screen.findByTestId("unified-inbox-btn");
    await user.click(unifiedBtn);

    await waitFor(() => {
      expect(syncedAccounts.sort()).toEqual(["acc-1", "acc-2"]);
    });
    expect(within(unifiedBtn).getByLabelText("同步中")).toBeTruthy();

    await act(async () => {
      while (resolvers.length > 0) resolvers.shift()?.();
    });
    await waitFor(() => {
      expect(within(unifiedBtn).queryByLabelText("同步中")).toBeNull();
    });
    // 防止切到「所有收件箱」同时触发同步时被旧闭包刷回单账号列表
    expect(screen.getByText("账号一邮件")).toBeTruthy();
    expect(screen.getByText("账号二邮件")).toBeTruthy();
  });

  it("右键普通文件夹弹出「刷新此文件夹」菜单，点击可触发同步", async () => {
    const user = userEvent.setup();
    const onSync = vi.fn();
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const sent = makeFolder({ id: "f-sent", name: "已发送", rawName: "&XfJT0ZAB-" });

    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 0 未读"
        folders={[inbox, sent]}
        selectedId="f-inbox"
        onSelect={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        onSync={onSync}
        accounts={[makeAccount({ id: "acc-1" })]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const sentBtn = screen.getByRole("button", { name: "已发送" });
    fireEvent.contextMenu(sentBtn, { clientX: 80, clientY: 160 });

    const menu = await screen.findByTestId("folder-context-menu");
    expect(menu).toBeTruthy();
    await user.click(within(menu).getByRole("menuitem", { name: "刷新此文件夹" }));
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("folder-context-menu")).toBeNull();
  });

  it("右键普通文件夹菜单按 Esc 关闭", async () => {
    const user = userEvent.setup();
    const inbox = makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" });
    const sent = makeFolder({ id: "f-sent", name: "已发送", rawName: "&XfJT0ZAB-" });

    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 0 未读"
        folders={[inbox, sent]}
        selectedId="f-inbox"
        onSelect={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        onSync={vi.fn()}
        accounts={[makeAccount({ id: "acc-1" })]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "已发送" }), {
      clientX: 80,
      clientY: 160,
    });
    expect(await screen.findByTestId("folder-context-menu")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("folder-context-menu")).toBeNull();
  });
});

describe("Issue #63：自动收信间隔配置与文案清晰化", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetInvokeImpl();
    resetListenMock();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("formatSyncInterval 按日常中文文案格式化", () => {
    expect(formatSyncInterval(0)).toBe("手动");
    expect(formatSyncInterval(60)).toBe("每 1 分钟");
    expect(formatSyncInterval(300)).toBe("每 5 分钟");
    expect(formatSyncInterval(900)).toBe("每 15 分钟");
    expect(formatSyncInterval(1800)).toBe("每 30 分钟");
    expect(formatSyncInterval(3600)).toBe("每 1 小时");
    expect(formatSyncInterval(120)).toBe("每 2 分钟");
    expect(formatSyncInterval(7200)).toBe("每 2 小时");
    expect(formatSyncInterval(90)).toBe("每 1 分 30 秒");
    expect(formatSyncInterval(45)).toBe("每 45 秒");
  });

  it("通用页切换默认收信间隔持久化，并同步至已标记「跟随通用」的邮箱", async () => {
    const user = userEvent.setup();
    const followAcc = makeAccount({ id: "acc-follow", email: "follow@163.com", pollIntervalSecs: 300 });
    const customAcc = makeAccount({ id: "acc-custom", email: "custom@qq.com", pollIntervalSecs: 1800 });
    setAccountFollowDefaultInterval("acc-follow", true);

    const backend = createBackend({ accounts: [followAcc, customAcc] });
    setInvokeImpl(backend.impl);
    const onChanged = vi.fn();

    render(<GeneralPanel accounts={[followAcc, customAcc]} onChanged={onChanged} />);

    const select = screen.getByTestId("default-sync-interval-select") as HTMLSelectElement;
    expect(select.value).toBe("300");

    await user.selectOptions(select, "900");
    expect(getDefaultSyncIntervalSecs()).toBe(900);

    await waitFor(() => {
      expect(backend.callsTo("update_account_sync_interval")).toHaveLength(1);
    });
    expect(backend.lastCallTo("update_account_sync_interval")?.args).toEqual({
      id: "acc-follow",
      pollIntervalSecs: 900,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("账户页区分「实时推送（IDLE）」与「定时轮询」，调整间隔调用 update_account_sync_interval（含手动 0 与 15 分钟 900）", async () => {
    const user = userEvent.setup();
    const pollAcc = makeAccount({
      id: "acc-poll",
      email: "poll@163.com",
      syncMode: "poll",
      pollIntervalSecs: 300,
    });
    const idleAcc = makeAccount({
      id: "acc-idle",
      email: "idle@gmail.com",
      provider: "google",
      syncMode: "idle",
      pollIntervalSecs: 300,
    });

    const backend = createBackend({ accounts: [pollAcc, idleAcc] });
    setInvokeImpl(backend.impl);
    const onChanged = vi.fn();
    const onNotice = vi.fn();
    setDefaultSyncIntervalSecs(300);

    const { rerender } = render(
      <AccountList
        accounts={backend.accounts}
        selectedId="acc-poll"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={onNotice}
        onChanged={onChanged}
        onAddAccount={vi.fn()}
      />,
    );

    expect(screen.getByTestId("account-sync-mode").textContent).toBe("定时轮询");
    const select = screen.getByTestId("account-sync-interval-select") as HTMLSelectElement;

    // 切到手动（0）
    await user.selectOptions(select, "0");
    await waitFor(() => {
      expect(backend.lastCallTo("update_account_sync_interval")?.args).toEqual({
        id: "acc-poll",
        pollIntervalSecs: 0,
      });
    });
    expect(isAccountFollowDefaultInterval("acc-poll")).toBe(false);

    // 切到每 15 分钟（900）
    await user.selectOptions(select, "900");
    await waitFor(() => {
      expect(backend.lastCallTo("update_account_sync_interval")?.args).toEqual({
        id: "acc-poll",
        pollIntervalSecs: 900,
      });
    });
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(onNotice).toHaveBeenCalled();

    // 切到 IDLE 账户时显示「实时推送（IDLE）」
    rerender(
      <AccountList
        accounts={backend.accounts}
        selectedId="acc-idle"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={onNotice}
        onChanged={onChanged}
        onAddAccount={vi.fn()}
      />,
    );
    expect(screen.getByTestId("account-sync-mode").textContent).toBe("实时推送（IDLE）");
    await waitFor(() => {
      expect(backend.callsTo("get_dkim_config").some((c) => c.args.accountId === "acc-idle")).toBe(
        true,
      );
    });
    // 等待 DkimPanel 状态更新落定，避免未包裹 act() 警告。
    await act(async () => {
      await Promise.resolve();
    });
  });
});
