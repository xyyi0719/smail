// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});
