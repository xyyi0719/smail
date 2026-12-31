import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import AttachmentCenterModal from "../components/AttachmentCenterModal";
import FolderNav from "../components/FolderNav";
import TodoModal from "../components/TodoModal";
import { makeAccount, makeFolder } from "../test/fixtures";
import { setInvokeImpl } from "../test/tauriState";

const settingsModalCss: string = readFileSync(
  "src/components/SettingsModal.css",
  "utf8",
);
const shellCss: string = readFileSync("src/styles/shell.css", "utf8");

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

describe("Issue #85：侧栏工具入口整行对齐与悬停提示去重", () => {
  afterEach(() => {
    cleanup();
  });

  it("CSS 契约：.sidebar-tools-group 为纵向 flex 容器并兼容 WebView 83", () => {
    const clean = stripComments(shellCss);
    const toolsBlock = extractRuleBlock(clean, "\n.sidebar-tools-group {");
    expect(toolsBlock).toContain("display: flex;");
    expect(toolsBlock).toContain("flex-direction: column;");
    expect(toolsBlock).toContain("flex: none;");
    expect(toolsBlock).not.toMatch(/\bgap\s*:/i);

    const collapsedToolsBlock = extractRuleBlock(
      clean,
      ".sidebar-collapsed .sidebar-tools-group {",
    );
    expect(collapsedToolsBlock).toContain("width: 100%;");
    expect(collapsedToolsBlock).toContain("align-items: center;");

    expect(clean).not.toMatch(/color-mix\s*\(/i);
    expect(clean).not.toMatch(/:has\s*\(/i);
    expect(clean).not.toMatch(/\binset\s*:/i);
  });

  it("展开态移除重复悬停提示、折叠态保留名称提示，且打开/关闭弹窗不影响文件夹选中态", async () => {
    const user = userEvent.setup();
    const folders = [makeFolder({ id: "f-inbox", name: "INBOX" })];
    const accounts = [makeAccount({ id: "acc-1", email: "alice@example.com" })];

    const renderNav = (collapsed: boolean, todoCount: number) => (
      <FolderNav
        title="Smail"
        subtitle="1 账号"
        folders={folders}
        selectedId="f-inbox"
        counts={{ "f-inbox": 2 }}
        todoCount={todoCount}
        collapsed={collapsed}
        onSelect={vi.fn()}
        onOpenAttachments={vi.fn()}
        onOpenTodos={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        accounts={accounts}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    const { rerender } = render(renderNav(false, 0));
    const attBtn = screen.getByTestId("attachment-center-btn");
    const todoBtn = screen.getByTestId("todo-center-btn");
    expect(attBtn.closest(".sidebar-tools-group")).not.toBeNull();
    expect(todoBtn.closest(".sidebar-tools-group")).not.toBeNull();
    expect(attBtn).not.toHaveAttribute("title");
    expect(todoBtn).not.toHaveAttribute("title");
    expect(attBtn).toHaveClass("folder-link");
    expect(todoBtn).toHaveClass("folder-link");

    // 有待办数量时展开态仍不显示冗余 title，避免遮挡相邻行
    rerender(renderNav(false, 3));
    expect(screen.getByTestId("todo-center-btn")).not.toHaveAttribute("title");
    expect(screen.getByTestId("todo-center-btn")).toHaveTextContent("3");

    // 折叠态保留精简名称提示
    rerender(renderNav(true, 3));
    expect(screen.getByTestId("attachment-center-btn")).toHaveAttribute("title", "全部附件");
    expect(screen.getByTestId("todo-center-btn")).toHaveAttribute("title", "待办事项（3）");

    rerender(renderNav(true, 0));
    expect(screen.getByTestId("todo-center-btn")).toHaveAttribute("title", "待办事项");

    // 打开/关闭待办后原邮箱文件夹仍保持 aria-current="page"
    rerender(renderNav(false, 1));
    await user.click(screen.getByTestId("todo-center-btn"));
    const inboxBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-inbox"]');
    expect(inboxBtn).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("attachment-center-btn")).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("todo-center-btn")).not.toHaveAttribute("aria-current");
  });
});

describe("Issue #86：macOS 下「全部附件」与「待办事项」关闭按钮左上角统一与焦点返回", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    "platform",
  );
  const originalUserAgentData = Object.getOwnPropertyDescriptor(
    navigator,
    "userAgentData",
  );

  function setMockPlatform(platform: string) {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      get: () => platform,
    });
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: () => undefined,
    });
  }

  beforeEach(() => {
    setInvokeImpl(async (cmd) => (cmd === "list_all_attachments" ? [] : null));
  });

  afterEach(() => {
    cleanup();
    if (originalPlatformDescriptor) {
      Object.defineProperty(navigator, "platform", originalPlatformDescriptor);
    }
    if (originalUserAgentData) {
      Object.defineProperty(navigator, "userAgentData", originalUserAgentData);
    } else {
      delete (navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  it("macOS 下两个弹窗仅在左上角渲染圆钮且保持单列无 data-platform，关闭/Esc 后焦点回到入口", async () => {
    setMockPlatform("MacIntel");
    const user = userEvent.setup();

    function Harness() {
      const [attOpen, setAttOpen] = useState(false);
      const [todoOpen, setTodoOpen] = useState(false);
      return (
        <div>
          <button
            type="button"
            data-testid="trigger-att"
            onClick={() => setAttOpen(true)}
          >
            全部附件
          </button>
          <button
            type="button"
            data-testid="trigger-todo"
            onClick={() => setTodoOpen(true)}
          >
            待办事项
          </button>
          <AttachmentCenterModal
            open={attOpen}
            onOpenChange={setAttOpen}
            accounts={[makeAccount({ id: "acc-1", email: "alice@example.com" })]}
            onJumpToMessage={vi.fn()}
            onError={vi.fn()}
          />
          <TodoModal
            open={todoOpen}
            onOpenChange={setTodoOpen}
            todos={[]}
            onToggleDone={vi.fn()}
            onRemove={vi.fn()}
            onJumpToMessage={vi.fn()}
          />
        </div>
      );
    }

    render(<Harness />);

    const attTrigger = screen.getByTestId("trigger-att");
    await user.click(attTrigger);
    const attDialog = screen.getByTestId("attachment-center-modal");
    expect(attDialog).not.toHaveAttribute("data-platform");
    expect(attDialog.querySelector(".settings-nav")).toBeNull();
    const attHead = attDialog.querySelector(".settings-head");
    expect(attHead).toHaveClass("settings-head-mac-close");
    const attMacClose = screen.getByTestId("attachment-center-mac-close");
    expect(attHead?.firstElementChild).toBe(attMacClose);
    expect(screen.queryByTestId("attachment-center-close")).toBeNull();
    expect(screen.getAllByRole("button", { name: "关闭附件中心" })).toHaveLength(1);

    await user.click(attMacClose);
    expect(screen.queryByTestId("attachment-center-modal")).toBeNull();
    await waitFor(() => expect(attTrigger).toHaveFocus());

    // 按 Esc 关闭也回到原入口
    await user.click(attTrigger);
    expect(screen.getByTestId("attachment-center-modal")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("attachment-center-modal")).toBeNull();
    await waitFor(() => expect(attTrigger).toHaveFocus());

    // 待办弹窗验证
    const todoTrigger = screen.getByTestId("trigger-todo");
    await user.click(todoTrigger);
    const todoDialog = screen.getByTestId("todo-modal");
    expect(todoDialog).not.toHaveAttribute("data-platform");
    expect(todoDialog.querySelector(".settings-nav")).toBeNull();
    const todoHead = todoDialog.querySelector(".settings-head");
    expect(todoHead).toHaveClass("settings-head-mac-close");
    const todoMacClose = screen.getByTestId("todo-mac-close");
    expect(todoHead?.firstElementChild).toBe(todoMacClose);
    expect(screen.queryByTestId("todo-close")).toBeNull();
    expect(screen.getAllByRole("button", { name: "关闭待办" })).toHaveLength(1);

    await user.click(todoMacClose);
    expect(screen.queryByTestId("todo-modal")).toBeNull();
    await waitFor(() => expect(todoTrigger).toHaveFocus());

    await user.click(todoTrigger);
    expect(screen.getByTestId("todo-modal")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("todo-modal")).toBeNull();
    await waitFor(() => expect(todoTrigger).toHaveFocus());
  });

  it("Windows 与 Linux 平台保持右上角关闭按钮且不渲染 macOS 圆钮", () => {
    for (const plat of ["Win32", "Linux x86_64"]) {
      setMockPlatform(plat);
      const { unmount } = render(
        <>
          <AttachmentCenterModal
            open={true}
            onOpenChange={vi.fn()}
            accounts={[makeAccount({ id: "acc-1", email: "alice@example.com" })]}
            onJumpToMessage={vi.fn()}
            onError={vi.fn()}
          />
          <TodoModal
            open={true}
            onOpenChange={vi.fn()}
            todos={[]}
            onToggleDone={vi.fn()}
            onRemove={vi.fn()}
            onJumpToMessage={vi.fn()}
          />
        </>,
      );

      expect(screen.getByTestId("attachment-center-close")).toBeInTheDocument();
      expect(screen.queryByTestId("attachment-center-mac-close")).toBeNull();
      expect(screen.getByTestId("todo-close")).toBeInTheDocument();
      expect(screen.queryByTestId("todo-mac-close")).toBeNull();
      unmount();
    }
  });
});

describe("Issue #87：全部附件工具栏下拉框复用 settings-select 统一样式", () => {
  afterEach(() => {
    cleanup();
  });

  it("两个下拉框挂载 settings-select、无内联宽高覆写，并支持长邮箱与排序切换", async () => {
    const user = userEvent.setup();
    const longEmail = "alice.wonderland.operations@very-long-company-domain.example.com";
    const calls: Array<{ accountId: unknown }> = [];
    setInvokeImpl(async (cmd, args) => {
      if (cmd === "list_all_attachments") {
        calls.push({ accountId: args?.accountId });
        return [];
      }
      return null;
    });

    render(
      <AttachmentCenterModal
        open={true}
        onOpenChange={vi.fn()}
        accounts={[
          makeAccount({ id: "acc-1", email: longEmail }),
          makeAccount({ id: "acc-2", email: "bob@example.com" }),
        ]}
        onJumpToMessage={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const accountSelect = screen.getByRole("combobox", {
      name: "按账号筛选附件",
    }) as HTMLSelectElement;
    const sortSelect = screen.getByRole("combobox", {
      name: "附件排序方式",
    }) as HTMLSelectElement;

    for (const sel of [accountSelect, sortSelect]) {
      expect(sel).toHaveClass("settings-select");
      expect(sel.style.width).toBe("");
      expect(sel.style.flex).toBe("");
    }
    expect(accountSelect).toHaveClass("att-center-select-account");
    expect(sortSelect).toHaveClass("att-center-select-sort");

    await user.selectOptions(accountSelect, "acc-1");
    expect(accountSelect).toHaveValue("acc-1");
    expect(accountSelect).toHaveAttribute("title", longEmail);
    expect(calls[calls.length - 1]?.accountId).toBe("acc-1");

    await user.selectOptions(sortSelect, "size");
    expect(sortSelect).toHaveValue("size");

    const checkboxLabel = screen.getByText("仅已下载").closest("label");
    expect(checkboxLabel).toHaveClass("about-auto-check");
    expect(checkboxLabel?.getAttribute("style")).toBeNull();
  });

  it("CSS 契约：标题 macOS 左上角预留空间、工具栏高度对齐与零硬编码色值", () => {
    const clean = stripComments(settingsModalCss);

    const macHeadBlock = extractRuleBlock(clean, ".settings-head-mac-close {");
    expect(macHeadBlock).toContain("justify-content: flex-start;");
    expect(macHeadBlock).toContain("align-items: flex-start;");

    const macHeadCloseBlock = extractRuleBlock(
      clean,
      ".settings-head-mac-close > .settings-mac-close {",
    );
    expect(macHeadCloseBlock).toContain("margin: 4px 14px 0 0;");

    const macHeadCopyBlock = extractRuleBlock(
      clean,
      ".settings-head-mac-close > .settings-head-copy {",
    );
    expect(macHeadCopyBlock).toContain("flex: 1 1 auto;");
    expect(macHeadCopyBlock).toContain("min-width: 0;");

    const accSelBlock = extractRuleBlock(
      clean,
      ".att-center-toolbar .att-center-select-account {",
    );
    expect(accSelBlock).toContain("max-width: 220px;");

    const sortSelBlock = extractRuleBlock(
      clean,
      ".att-center-toolbar .att-center-select-sort {",
    );
    expect(sortSelBlock).toContain("width: 104px;");

    const checkBlock = extractRuleBlock(clean, ".att-center-toolbar .about-auto-check {");
    expect(checkBlock).toContain("white-space: nowrap;");
    expect(checkBlock).toContain("min-height: 32px;");

    const mobileIdx = clean.indexOf("@media (max-width: 760px) {\n  .att-center-modal,");
    const mobileSlice = clean.slice(mobileIdx);
    const mobSearchBlock = extractRuleBlock(
      mobileSlice,
      ".att-center-toolbar .att-center-search {",
    );
    expect(mobSearchBlock).toContain("height: 36px;");

    for (const block of [
      macHeadBlock,
      macHeadCloseBlock,
      macHeadCopyBlock,
      accSelBlock,
      sortSelBlock,
      checkBlock,
      mobSearchBlock,
    ]) {
      expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i);
    }

    expect(clean).not.toMatch(/color-mix\s*\(/i);
    expect(clean).not.toMatch(/:has\s*\(/i);
    expect(clean).not.toMatch(/\binset\s*:/i);
  });
});
