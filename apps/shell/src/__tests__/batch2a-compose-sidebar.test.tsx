import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { detectMissingAttachment, setSendDelaySeconds } from "../composeGuards";
import { sanitizeHtml } from "../components/RichTextEditor";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

describe("第二批A：富文本格式（#3）、发送前防护与延迟取消（#23）、侧栏收起（#31）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("#3：sanitizeHtml 保留字号、颜色与段落对齐并拦截危险样式；点击「格式 Aa」切入富文本工具栏", async () => {
    const clean = sanitizeHtml(
      '<p style="text-align:right"><font color="#dc2626" size="5">重要日期</font></p><p style="position:fixed;color:url(javascript:1)">安全</p>',
    );
    expect(clean).toContain('text-align:right');
    expect(clean).toContain('color:#dc2626');
    expect(clean).toContain('font-size:18px');
    expect(clean).not.toContain("position");
    expect(clean).not.toContain("javascript:");

    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    await user.click(screen.getByRole("button", { name: "格式 Aa" }));
    await settle();

    expect(screen.getByRole("toolbar", { name: "富文本工具栏" })).toBeInTheDocument();
    expect(screen.getByLabelText("字号")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "红色文字" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "右对齐" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除格式" })).toBeInTheDocument();
  });

  it("#23：正文提到附件但未添加时弹出确认（忽略引用原文），延迟发送可在倒计时内取消且不触发发信", async () => {
    expect(detectMissingAttachment("报价", "请查收附件", 0)).toBe("附件");
    expect(detectMissingAttachment("报价", "请查收附件", 1)).toBeNull();
    expect(
      detectMissingAttachment("回复", "好的收到\n\n> 上一封提到附件见下", 0),
    ).toBeNull();

    setSendDelaySeconds(10);
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    await user.type(screen.getByLabelText("收件人"), "to@example.com");
    await user.type(screen.getByLabelText("正文"), "附件见下");
    await user.click(screen.getByRole("button", { name: "发送" }));
    await settle();

    // 先触发附件遗漏确认
    expect(screen.getByTestId("compose-missing-attachment-confirm")).toBeInTheDocument();
    expect(backend.callsTo("send_message")).toHaveLength(0);

    // 确认后进入 10 秒延迟倒计时，点「取消发送」回到草稿且从未调用后端 send_message
    await user.click(screen.getByRole("button", { name: "仍然发送" }));
    await settle();
    expect(screen.getByTestId("compose-delay-bar")).toHaveTextContent("等待发送（10 秒）");
    expect(backend.callsTo("send_message")).toHaveLength(0);

    await user.click(screen.getByTestId("cancel-delayed-send"));
    await settle();
    expect(screen.queryByTestId("compose-delay-bar")).toBeNull();
    expect(screen.getByLabelText("正文")).toHaveValue("附件见下");
    expect(backend.callsTo("send_message")).toHaveLength(0);
  });

  it("#31：点击「收起侧栏」进入图标态并持久化偏好，再点恢复展开", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
    });
    const { user } = await renderApp(backend);
    await settle();

    const btn = screen.getByTestId("sidebar-collapse-btn");
    expect(btn).toHaveAttribute("aria-label", "收起侧栏");

    await user.click(btn);
    await settle();
    expect(screen.getByTestId("mail-layout")).toHaveClass("workspace-sidebar-collapsed");
    expect(window.localStorage.getItem("smail.sidebarCollapsed")).toBe("true");

    await user.click(screen.getByTestId("sidebar-collapse-btn"));
    await settle();
    expect(screen.getByTestId("mail-layout")).not.toHaveClass("workspace-sidebar-collapsed");
    expect(window.localStorage.getItem("smail.sidebarCollapsed")).toBe("false");
  });

  it("#21：在通用设置切换深色主题、大字号与紧凑密度立即写入 documentElement 并持久化", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "账户与设置" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "通用" }));
    await settle();

    await user.selectOptions(screen.getByTestId("theme-mode-select"), "dark");
    await user.selectOptions(screen.getByTestId("reader-font-select"), "lg");
    await user.selectOptions(screen.getByTestId("list-density-select"), "compact");

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.readerFont).toBe("lg");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(window.localStorage.getItem("smail.appearance")).toContain('"theme":"dark"');
  });
});
