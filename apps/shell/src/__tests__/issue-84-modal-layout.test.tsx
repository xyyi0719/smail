import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import AttachmentCenterModal, {
  type GlobalAttachmentDto,
} from "../components/AttachmentCenterModal";
import TodoModal from "../components/TodoModal";
import { makeAccount } from "../test/fixtures";
import { setInvokeImpl } from "../test/tauriState";

const settingsModalCss: string = readFileSync(
  "src/components/SettingsModal.css",
  "utf8",
);

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractRuleBlock(css: string, selectorSnippet: string): string {
  const idx = css.indexOf(selectorSnippet);
  expect(idx, `未找到 CSS 规则：${selectorSnippet}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", idx);
  expect(open, `选择器缺少 { ：${selectorSnippet}`).toBeGreaterThan(idx);
  const close = css.indexOf("}", open);
  expect(close, `选择器缺少 } ：${selectorSnippet}`).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

describe("Issue #84：「全部附件」与「待办事项」弹窗单列全宽布局", () => {
  afterEach(() => {
    cleanup();
  });

  it("CSS 契约：两个弹窗桌面与移动端均为单列单行，且保留偏好设置双栏布局", () => {
    const clean = stripComments(settingsModalCss);

    const settingsModalRule = extractRuleBlock(clean, ".settings-modal {");
    expect(settingsModalRule).toContain("grid-template-columns: 214px minmax(0, 1fr);");

    const singleColSelector = ".att-center-modal,\n.todo-modal {";
    const desktopBlock = extractRuleBlock(clean, singleColSelector);
    expect(desktopBlock).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(desktopBlock).toContain("grid-template-rows: minmax(0, 1fr);");

    const mobileMarker = "@media (max-width: 760px) {\n  .att-center-modal,\n  .todo-modal {";
    const mobileIdx = clean.indexOf(mobileMarker);
    expect(mobileIdx, "缺少移动端单列单行覆写").toBeGreaterThanOrEqual(0);
    const mobileBlock = extractRuleBlock(clean.slice(mobileIdx), ".att-center-modal,");
    expect(mobileBlock).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(mobileBlock).toContain("grid-template-rows: minmax(0, 1fr);");

    const toolbarBlock = extractRuleBlock(clean, ".att-center-toolbar {");
    expect(toolbarBlock).toContain("flex: none;");

    const metaBlock = extractRuleBlock(clean, ".att-center-meta {");
    expect(metaBlock).toContain("flex-wrap: nowrap;");

    const metaSubjectBlock = extractRuleBlock(clean, ".att-meta-subject {");
    expect(metaSubjectBlock).toContain("text-overflow: ellipsis;");

    const actionBtnBlock = extractRuleBlock(
      clean,
      ".att-center-actions .vault-secondary-btn {",
    );
    expect(actionBtnBlock).toContain("white-space: nowrap;");
  });

  it("AttachmentCenterModal 渲染单主栏结构并展示长中文附件信息与操作按钮", async () => {
    const longAttachment: GlobalAttachmentDto = {
      attachmentId: "att-1",
      messageId: "msg-1",
      accountId: "acc-1",
      accountEmail: "alice@example.com",
      folderId: "INBOX",
      uid: 101,
      filename: "2026年第四季度华南大区客户续约商务方案与补充协议最终定稿版.pdf",
      contentType: "application/pdf",
      size: 2048576,
      downloaded: false,
      localPath: null,
      subject: "请于本周五前核对并确认季度续约协议明细条款",
      sender: "王小明 <wangxiaoming@example.com>",
      dateMs: Date.UTC(2026, 11, 31, 8, 0),
    };
    setInvokeImpl(async (cmd) => (cmd === "list_all_attachments" ? [longAttachment] : null));

    render(
      <AttachmentCenterModal
        open={true}
        onOpenChange={vi.fn()}
        accounts={[makeAccount({ id: "acc-1", email: "alice@example.com" })]}
        onJumpToMessage={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const dialog = screen.getByTestId("attachment-center-modal");
    expect(dialog).not.toHaveAttribute("data-platform");
    expect(dialog.querySelector(".settings-nav")).toBeNull();
    expect(dialog.children).toHaveLength(1);
    expect(dialog.children[0]).toHaveClass("settings-main");

    expect(
      await screen.findByText(longAttachment.filename),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载并打开" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "原信" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭附件中心" })).toBeInTheDocument();
  });

  it("TodoModal 渲染单主栏结构并支持空列表与长待办标题", () => {
    const { rerender } = render(
      <TodoModal
        open={true}
        onOpenChange={vi.fn()}
        todos={[]}
        onToggleDone={vi.fn()}
        onRemove={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    const dialog = screen.getByTestId("todo-modal");
    expect(dialog).not.toHaveAttribute("data-platform");
    expect(dialog.querySelector(".settings-nav")).toBeNull();
    expect(dialog.children).toHaveLength(1);
    expect(dialog.children[0]).toHaveClass("settings-main");
    expect(screen.getByText("暂无邮件待办")).toBeInTheDocument();

    const longTitle = "跟进2026年年度预算审批会议纪要并在下周一之前回复财务部门确认明细";
    rerender(
      <TodoModal
        open={true}
        onOpenChange={vi.fn()}
        todos={[
          {
            id: "todo-1",
            messageId: "msg-2",
            title: longTitle,
            sender: "李财务 <finance@example.com>",
            accountId: "acc-1",
            folderId: "INBOX",
            uid: 202,
            done: false,
            createdAt: Date.UTC(2026, 11, 31, 8, 0),
          },
        ]}
        onToggleDone={vi.fn()}
        onRemove={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    expect(screen.getByText(longTitle)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "原信" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭待办" })).toBeInTheDocument();
  });
});
