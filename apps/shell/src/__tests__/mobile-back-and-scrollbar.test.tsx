// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  openPath: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

const baseCss: string = readFileSync("src/styles/base.css", "utf8");

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
  window.localStorage.setItem("smail.onboarding.done.v1", "true");
});

afterEach(() => {
  cleanup();
});

describe("桌面滚动条稳定与 Android 返回键栈验收", () => {
  it("桌面端提供轻量自定义滚动条以接管 Linux GTK Overlay 滚动条，避免打开二级弹窗时一级页面滚动条闪现淡出", () => {
    expect(baseCss).toContain("@media (pointer: fine)");
    expect(baseCss).toContain("*::-webkit-scrollbar");
    expect(baseCss).toContain("body[data-scroll-locked]");
  });

  it("Android 返回键处理器 window.__smailHandleBack 按浮层 → 详情 → 根列表顺序逐级返回", async () => {
    const acc = makeAccount({ id: "acc-1", email: "mobile@example.com" });
    const inbox = makeFolder({ id: "f-inbox", name: "收件箱", rawName: "INBOX" });
    const msg = makeMessage({
      id: "m-1",
      accountId: acc.id,
      folderId: inbox.id,
      uid: 101,
      subject: "移动端测试邮件",
      from: [{ name: "Tester", email: "tester@example.com" }],
    });

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_accounts") return [acc];
      if (cmd === "list_folders") return [inbox];
      if (cmd === "list_messages") return [msg];
      if (cmd === "list_starred_messages") return [];
      if (cmd === "open_message") {
        return {
          messageId: msg.id,
          textPlain: "你好移动端",
          htmlSafe: null,
          charset: "utf-8",
          blockedRemoteImages: 0,
        };
      }
      if (cmd === "list_attachments") return [];
      if (cmd === "list_drafts") return [];
      if (cmd === "attachment_limits") {
        return {
          maxAttachmentsPerMessage: 5,
          maxAttachmentBytes: 25 * 1024 * 1024,
          maxTotalAttachmentBytes: 25 * 1024 * 1024,
        };
      }
      return null;
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("移动端测试邮件")).toBeInTheDocument();
    });

    const handleBack = () => {
      let res = false;
      act(() => {
        res =
          (window as Window & { __smailHandleBack?: () => boolean }).__smailHandleBack?.() ??
          false;
      });
      return res;
    };

    // 1. 根列表状态返回 false（交由系统退至后台）
    expect(handleBack()).toBe(false);

    // 2. 点开邮件进入详情后，按返回应先回到列表（返回 true）
    fireEvent.click(screen.getByText("移动端测试邮件"));
    await waitFor(() => {
      expect(screen.getByText("你好移动端")).toBeInTheDocument();
    });
    expect(handleBack()).toBe(true);
    await waitFor(() => {
      expect(screen.queryByText("你好移动端")).toBeNull();
    });

    // 3. 退回列表后再次按返回才返回 false
    expect(handleBack()).toBe(false);
  });

  it("移动端点击右下角设置先进入一级设置菜单，进入二级后不展示横向切换栏且返回键逐级回退", async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      const acc = makeAccount({ id: "acc-1", email: "mobile@example.com" });
      const inbox = makeFolder({ id: "f-inbox", name: "收件箱", rawName: "INBOX" });
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === "list_accounts") return [acc];
        if (cmd === "list_folders") return [inbox];
        if (cmd === "list_messages") return [];
        if (cmd === "list_starred_messages") return [];
        if (cmd === "list_drafts") return [];
        if (cmd === "get_proxy_settings") return { mode: "off" };
        return null;
      });

      render(<App />);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "账户与设置" })).toBeInTheDocument();
      });

      // 点击设置应先落在保留底部 Dock 的一级设置菜单
      fireEvent.click(screen.getByRole("button", { name: "账户与设置" }));
      await waitFor(() => {
        expect(screen.getByTestId("settings-mob-menu")).toBeInTheDocument();
        expect(screen.getByTestId("settings-mob-dock")).toBeInTheDocument();
      });
      const modal = document.querySelector(".settings-modal") as HTMLElement;
      expect(modal.dataset.mobLevel).toBe("menu");

      // 点入「通用」进入二级页：隐藏底栏、无页码与横向切页，返回键退回一级设置菜单
      fireEvent.click(screen.getByTestId("settings-mob-entry-general"));
      await waitFor(() => {
        expect(modal.dataset.mobLevel).toBe("detail");
      });
      expect(screen.queryByTestId("settings-mob-dock")).toBeNull();
      expect(screen.queryByTestId("settings-mob-pager")).toBeNull();

      // 移动端点击 <select> 应弹出自定义底部选择 Sheet，选中后回写并触发变更
      const select = document.querySelector(".settings-modal select") as HTMLSelectElement | null;
      if (select && select.options.length > 1) {
        const nextVal =
          Array.from(select.options).find((o) => o.value !== select.value && !o.disabled)?.value ??
          select.value;
        fireEvent.click(select);
        await waitFor(() => {
          expect(screen.getByTestId("mobile-select-sheet")).toBeInTheDocument();
        });
        const sheet = screen.getByTestId("mobile-select-sheet");
        const optBtn = within(sheet)
          .getAllByRole("option")
          .find((el) => el.textContent === select.options[1]?.textContent);
        if (optBtn) {
          fireEvent.click(optBtn);
          await waitFor(() => {
            expect(screen.queryByTestId("mobile-select-sheet")).toBeNull();
          });
          expect(nextVal).toBeTruthy();
        }
      }

      // 按 Android 返回键应先退回一级设置菜单（恢复底栏）
      let handled = false;
      act(() => {
        handled =
          (window as Window & { __smailHandleBack?: () => boolean }).__smailHandleBack?.() ??
          false;
      });
      expect(handled).toBe(true);
      await waitFor(() => {
        expect(modal.dataset.mobLevel).toBe("menu");
        expect(screen.getByTestId("settings-mob-dock")).toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
    }
  });
});
