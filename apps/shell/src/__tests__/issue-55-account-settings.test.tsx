// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AccountList from "../components/AccountList";
import SettingsModal from "../components/SettingsModal";
import {
  compactSyncError,
  formatRelativeSyncTime,
  getAccountDisplayText,
  LAST_SYNC_AT_KEY,
  resolveAccountSyncStatus,
} from "../accountStatus";
import { createBackend } from "../test/backend";
import { makeAccount } from "../test/fixtures";
import { resetInvokeImpl, resetListenMock, setInvokeImpl } from "../test/tauriState";
import type { SyncState } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(() => Promise.resolve()),
}));

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("Issue #55：accountStatus 纯函数", () => {
  it("displayName 为空或与 email 相同时不重复显示地址", () => {
    const emptyName = makeAccount({ email: "alice@163.com", displayName: null });
    expect(getAccountDisplayText(emptyName)).toEqual({
      primary: "alice@163.com",
      secondary: null,
    });

    const sameName = makeAccount({ email: "alice@163.com", displayName: "ALICE@163.COM" });
    expect(getAccountDisplayText(sameName)).toEqual({
      primary: "alice@163.com",
      secondary: null,
    });

    const diffName = makeAccount({ email: "alice@163.com", displayName: "Alice 工作" });
    expect(getAccountDisplayText(diffName)).toEqual({
      primary: "Alice 工作",
      secondary: "alice@163.com",
    });
  });

  it("真实同步状态区分未登录、重新登录、异常、同步中、相对时间与未同步", () => {
    const now = 1_700_000_000_000;
    const saved = makeAccount({ id: "a1", email: "a@163.com", secretRef: "keyring:a1" });
    const unsaved = makeAccount({ id: "a2", email: "b@qq.com", secretRef: null });

    expect(formatRelativeSyncTime(now - 20_000, now)).toBe("刚刚同步");
    expect(formatRelativeSyncTime(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(formatRelativeSyncTime(now - 3 * 3_600_000, now)).toBe("3 小时前");

    expect(
      resolveAccountSyncStatus({ account: unsaved, nowMs: now }).label,
    ).toBe("需要登录 / 缺少授权码");

    expect(
      resolveAccountSyncStatus({
        account: saved,
        syncState: "reauth_required",
        nowMs: now,
      }).label,
    ).toBe("需要重新登录");

    expect(
      resolveAccountSyncStatus({
        account: saved,
        syncState: "failed",
        syncError: "同步失败：连接超时",
        nowMs: now,
      }),
    ).toMatchObject({
      tone: "danger",
      label: "同步异常",
      detail: "连接超时",
    });

    expect(
      resolveAccountSyncStatus({
        account: saved,
        syncState: "syncing",
        nowMs: now,
      }).label,
    ).toBe("正在同步…");

    expect(
      resolveAccountSyncStatus({
        account: saved,
        lastSyncAt: now - 10 * 60_000,
        nowMs: now,
      }).label,
    ).toBe("10 分钟前");

    expect(resolveAccountSyncStatus({ account: saved, nowMs: now }).label).toBe("尚未同步");
    expect(compactSyncError("操作失败：TLS 握手失败")).toBe("TLS 握手失败");
  });
});

describe("Issue #55：账户设置 Master → Detail 精简重构", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetInvokeImpl();
    resetListenMock();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("无账号时展示清晰空态与「添加账户」主按钮", async () => {
    const user = userEvent.setup();
    const onAddAccount = vi.fn();

    render(
      <AccountList
        accounts={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={onAddAccount}
      />,
    );

    expect(screen.getByTestId("account-empty-state")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "添加账户" }));
    expect(onAddAccount).toHaveBeenCalledTimes(1);
  });

  it("单账号首屏进入 Master 列表，显示真实同步状态并支持点击进入详情与返回", async () => {
    const user = userEvent.setup();
    const acc = makeAccount({
      id: "acc-1",
      email: "solo@163.com",
      displayName: "solo@163.com",
      secretRef: "keyring:acc-1",
    });
    const backend = createBackend({ accounts: [acc] });
    setInvokeImpl(backend.impl);

    render(
      <AccountList
        accounts={[acc]}
        selectedId="acc-1"
        lastSyncAtByAccount={{ "acc-1": Date.now() - 2 * 60_000 }}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    expect(screen.getByTestId("account-master-list")).toBeVisible();
    const row = screen.getByTestId("account-item");
    // displayName 与 email 相同：绝不重复显示两次地址
    expect(within(row).getAllByText("solo@163.com")).toHaveLength(1);
    expect(screen.getByTestId("account-status-acc-1")).toHaveTextContent("2 分钟前");

    await user.click(within(row).getByRole("button", { name: "solo@163.com" }));
    expect(screen.getByTestId("account-detail")).toBeVisible();
    expect(screen.getByTestId("account-detail-back")).toHaveTextContent("返回账户列表");

    await user.click(screen.getByTestId("account-detail-back"));
    expect(screen.getByTestId("account-master-list")).toBeVisible();
  });

  it("多账号（3 账号）列表清晰展示各自真实状态且不重复地址", () => {
    const now = Date.now();
    const acc1 = makeAccount({
      id: "acc-1",
      email: "work@163.com",
      displayName: null,
      secretRef: "keyring:acc-1",
    });
    const acc2 = makeAccount({
      id: "acc-2",
      email: "personal@qq.com",
      displayName: "个人邮箱",
      secretRef: "keyring:acc-2",
    });
    const acc3 = makeAccount({
      id: "acc-3",
      email: "very-long-address-for-truncation-check@company.example.com",
      displayName: "very-long-address-for-truncation-check@company.example.com",
      secretRef: null,
    });

    const syncStates: Record<string, SyncState> = { "acc-1": "online" };
    render(
      <AccountList
        accounts={[acc1, acc2, acc3]}
        selectedId="acc-1"
        syncStates={syncStates}
        lastSyncAtByAccount={{ "acc-1": now }}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    const items = screen.getAllByTestId("account-item");
    expect(items).toHaveLength(3);

    // 账号 1：刚刚同步，且地址仅一次
    expect(within(items[0]!).getAllByText("work@163.com")).toHaveLength(1);
    expect(screen.getByTestId("account-status-acc-1")).toHaveTextContent("刚刚同步");

    // 账号 2：已存授权码但从未同步过，如实显示「尚未同步」
    expect(within(items[1]!).getByText("个人邮箱")).toBeVisible();
    expect(within(items[1]!).getByText("personal@qq.com")).toBeVisible();
    expect(screen.getByTestId("account-status-acc-2")).toHaveTextContent("尚未同步");
    expect(items[1]!.textContent).not.toContain("钥匙串已保存");

    // 账号 3：无授权码，突出提示「需要登录 / 缺少授权码」，且地址不重复
    expect(
      within(items[2]!).getAllByText(
        "very-long-address-for-truncation-check@company.example.com",
      ),
    ).toHaveLength(1);
    expect(screen.getByTestId("account-status-acc-3")).toHaveTextContent(
      "需要登录 / 缺少授权码",
    );
  });

  it("reauth_required 与网络异常高亮原因与下一步操作按钮，且 reauth 直接展开授权码输入框", async () => {
    const user = userEvent.setup();
    const reauthAcc = makeAccount({
      id: "acc-reauth",
      email: "reauth@163.com",
      secretRef: "keyring:reauth",
    });
    const failedAcc = makeAccount({
      id: "acc-failed",
      email: "failed@qq.com",
      secretRef: "keyring:failed",
    });
    const backend = createBackend({ accounts: [reauthAcc, failedAcc] });
    setInvokeImpl(backend.impl);

    render(
      <AccountList
        accounts={[reauthAcc, failedAcc]}
        selectedId="acc-reauth"
        syncStates={{ "acc-reauth": "reauth_required", "acc-failed": "failed" }}
        syncErrors={{ "acc-failed": "连接超时，请检查网络" }}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    expect(screen.getByTestId("account-status-acc-reauth")).toHaveTextContent("需要重新登录");
    expect(screen.getByTestId("account-status-acc-failed")).toHaveTextContent("同步异常");

    // 进入 reauth_required 账号：高亮原因 + 直接展开授权码输入框
    await user.click(screen.getByRole("button", { name: "reauth@163.com" }));
    expect(screen.getByTestId("account-attention-bar")).toHaveTextContent("授权码");
    expect(screen.getByRole("button", { name: "重新登录" })).toBeVisible();
    expect(screen.getByLabelText(/IMAP 授权码/)).toBeVisible();

    // 返回并进入网络异常账号：高亮错误原因与「重试同步」按钮
    await user.click(screen.getByTestId("account-detail-back"));
    await user.click(screen.getByRole("button", { name: "failed@qq.com" }));
    expect(screen.getByTestId("account-attention-bar")).toHaveTextContent("连接超时");
    await user.click(screen.getByRole("button", { name: "重试同步" }));
    await waitFor(() => {
      expect(backend.callsTo("sync_account")).toHaveLength(1);
    });
  });

  it("手动同步失败后若后台同步恢复为 online，不再残留旧的 localErrors", async () => {
    const user = userEvent.setup();
    const acc = makeAccount({
      id: "acc-recover",
      email: "recover@163.com",
      secretRef: "keyring:recover",
    });
    const backend = createBackend({ accounts: [acc] });
    backend.syncError = new Error("网络暂时断开");
    setInvokeImpl(backend.impl);

    const { rerender } = render(
      <AccountList
        accounts={[acc]}
        selectedId="acc-recover"
        initialDetailId="acc-recover"
        syncStates={{ "acc-recover": "failed" }}
        syncErrors={{}}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("account-sync-now"));
    await waitFor(() => {
      expect(screen.getByTestId("account-detail-status")).toHaveTextContent("同步异常");
    });

    rerender(
      <AccountList
        accounts={[acc]}
        selectedId="acc-recover"
        initialDetailId="acc-recover"
        syncStates={{ "acc-recover": "online" }}
        syncErrors={{}}
        lastSyncAtByAccount={{ "acc-recover": Date.now() }}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    expect(screen.getByTestId("account-detail-status")).toHaveTextContent("刚刚同步");
    expect(screen.queryByTestId("account-attention-bar")).toBeNull();
  });

  it("已有凭据且状态正常时不常驻输入框，点击「更换授权码」才展开；取消后收起", async () => {
    const user = userEvent.setup();
    const acc = makeAccount({
      id: "acc-1",
      email: "normal@163.com",
      secretRef: "keyring:acc-1",
    });
    const backend = createBackend({ accounts: [acc] });
    setInvokeImpl(backend.impl);

    render(
      <AccountList
        accounts={[acc]}
        selectedId="acc-1"
        initialDetailId="acc-1"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    // 不常驻密码框，只显示一次简洁钥匙串说明
    expect(screen.queryByLabelText(/IMAP 授权码/)).toBeNull();
    expect(screen.getByTestId("account-credential-summary")).toHaveTextContent(
      "授权码已保存在系统钥匙串",
    );
    expect(screen.getByTestId("account-detail").textContent).not.toContain(
      "系统钥匙串已托管授权码",
    );

    // 点击「更换授权码」后按需展开
    await user.click(screen.getByTestId("account-change-credential-btn"));
    expect(screen.getByLabelText(/IMAP 授权码/)).toBeVisible();

    // 取消后收起
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText(/IMAP 授权码/)).toBeNull();
  });

  it("服务器参数、用户名与 DKIM 默认收进「高级设置」折叠区", async () => {
    const user = userEvent.setup();
    const acc = makeAccount({
      id: "acc-1",
      email: "adv@163.com",
      username: "adv_user",
    });
    const backend = createBackend({ accounts: [acc] });
    setInvokeImpl(backend.impl);

    render(
      <AccountList
        accounts={[acc]}
        selectedId="acc-1"
        initialDetailId="acc-1"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    const toggle = screen.getByTestId("account-advanced-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("account-advanced-panel")).toBeNull();
    expect(screen.queryByText(/收件服务器/)).toBeNull();
    expect(screen.queryByTestId("dkim-status")).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("account-advanced-panel")).toBeVisible();
    expect(screen.getByText("adv_user")).toBeVisible();
    expect(screen.getByText(/收件服务器 \(IMAP\)/)).toBeVisible();
    expect(screen.getByText(/发件服务器 \(SMTP\)/)).toBeVisible();
    expect(await screen.findByTestId("dkim-status")).toBeVisible();
  });

  it("支持键盘 Enter 进入详情、Escape 返回列表并恢复滚动位置；危险操作二次确认", async () => {
    const user = userEvent.setup();
    const acc1 = makeAccount({ id: "acc-1", email: "one@163.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "two@qq.com" });
    const backend = createBackend({ accounts: [acc1, acc2] });
    setInvokeImpl(backend.impl);
    const onOpenChange = vi.fn();

    render(
      <SettingsModal
        open={true}
        onOpenChange={onOpenChange}
        accounts={[acc1, acc2]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onDeleteAccount={vi.fn()}
        onSynced={vi.fn()}
        onError={vi.fn()}
        onNotice={vi.fn()}
        onChanged={vi.fn()}
        onAddAccount={vi.fn()}
      />,
    );

    const scrollContainer = document.querySelector(".settings-body") as HTMLDivElement;
    expect(scrollContainer).not.toBeNull();
    scrollContainer.scrollTop = 120;

    // Enter 进入第二个账户详情
    const secondRow = screen.getByRole("button", { name: "two@qq.com" });
    secondRow.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("account-detail")).toBeVisible();

    // 底部危险操作区「忘记凭据」带二次确认
    await user.click(screen.getByRole("button", { name: "忘记凭据" }));
    expect(screen.getByTestId("forget-credential-confirm")).toBeVisible();
    await user.keyboard("{Escape}");
    // 关闭弹窗后仍在详情页
    expect(screen.getByTestId("account-detail")).toBeVisible();
    expect(backend.callsTo("forget_credential")).toHaveLength(0);

    // 再次按 Escape 从详情返回列表（不关闭整个 SettingsModal）
    await user.keyboard("{Escape}");
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("account-master-list")).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(scrollContainer.scrollTop).toBe(120);
    expect(screen.getByRole("button", { name: "two@qq.com" })).toHaveFocus();
  });

  it("CSS 契约：新增样式零硬编码色值且严格兼容 WebView 83", () => {
    const settingsCss = stripComments(
      readFileSync("src/components/SettingsModal.css", "utf8"),
    );
    const dkimCss = stripComments(readFileSync("src/components/DkimPanel.css", "utf8"));

    for (const css of [settingsCss, dkimCss]) {
      expect(css).not.toMatch(/color-mix\s*\(/i);
      expect(css).not.toMatch(/:has\s*\(/i);
      expect(css).not.toMatch(/\binset\s*:/i);
    }

    // 校验所有新增的 .acct-* 与 .storage-* 块均无硬编码色值与 flex gap
    const newBlocks = settingsCss.match(/\.(?:acct|storage)-[\w-]+[^{]*\{[^}]*\}/g) ?? [];
    expect(newBlocks.length).toBeGreaterThan(10);
    for (const block of newBlocks) {
      expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i);
      if (/display\s*:\s*(?:inline-)?flex\b/i.test(block)) {
        expect(block).not.toMatch(/\bgap\s*:/i);
      }
    }
    expect(LAST_SYNC_AT_KEY).toBe("smail.lastSyncAtByAccount");
  });
});
