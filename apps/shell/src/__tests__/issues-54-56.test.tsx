import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import AttachmentCenterModal from "../components/AttachmentCenterModal";
import ContactsPanel from "../components/ContactsPanel";
import GeneralPanel from "../components/GeneralPanel";
import MobileSearch from "../components/MobileSearch";
import SettingsModal from "../components/SettingsModal";
import { getSendDelaySeconds } from "../composeGuards";
import { makeAccount } from "../test/fixtures";
import { upsertContact } from "../todoAndContacts";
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

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

/** 去掉 CSS 块注释与 SVG data URI，避免干扰静态契约正则断言。 */
function stripCommentsAndDataUris(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\(["']?data:image\/svg\+xml[^"')]*["']?\)/gi, "url(svg-data-uri)");
}

/** 提取指定选择器对应的声明块文本（支持精确片段匹配）。 */
function extractRuleBlock(css: string, selectorSnippet: string): string {
  const idx = css.indexOf(selectorSnippet);
  expect(idx, `未找到 CSS 规则：${selectorSnippet}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", idx);
  expect(open, `选择器缺少 { ：${selectorSnippet}`).toBeGreaterThan(idx);
  const close = css.indexOf("}", open);
  expect(close, `选择器缺少 } ：${selectorSnippet}`).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

describe("Issue #54：复合搜索框单层焦点与无双层边框", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setInvokeImpl(async (cmd) => {
      if (cmd === "get_proxy_settings") {
        return {
          mode: "off",
          scheme: "socks5",
          host: "",
          port: 7890,
          username: null,
          password: null,
          providers: [],
        };
      }
      if (cmd === "list_all_attachments") return [];
      if (cmd === "search_messages") return [];
      return null;
    });
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.readerFont;
    delete document.documentElement.dataset.density;
  });

  it("SettingsModal 导航搜索框聚焦、筛选与清空交互正常", async () => {
    const user = userEvent.setup();
    render(
      <SettingsModal
        open={true}
        onOpenChange={vi.fn()}
        accounts={[makeAccount({ id: "acc-1", email: "alice@example.com" })]}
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

    const input = screen.getByRole("textbox", { name: "搜索设置项" });
    expect(input.closest(".settings-nav-search")).not.toBeNull();

    await user.click(input);
    expect(input).toHaveFocus();

    await user.type(input, "代理");
    expect(screen.getByRole("button", { name: "网络与代理" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通用" })).toBeNull();

    await user.clear(input);
    expect(screen.getByRole("button", { name: "通用" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "通讯录" })).toBeInTheDocument();
  });

  it("AttachmentCenterModal 搜索框聚焦、输入与清空会触发查询", async () => {
    const calls: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];
    setInvokeImpl(async (cmd, args) => {
      calls.push({ cmd, args });
      return [];
    });
    const user = userEvent.setup();
    render(
      <AttachmentCenterModal
        open={true}
        onOpenChange={vi.fn()}
        accounts={[makeAccount({ id: "acc-1", email: "alice@example.com" })]}
        onJumpToMessage={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const input = screen.getByRole("textbox", { name: "搜索附件文件名、主题或发件人" });
    expect(input.closest(".att-center-search")).not.toBeNull();

    await user.click(input);
    expect(input).toHaveFocus();
    await user.type(input, "合同");

    await waitFor(() => {
      const last = [...calls].reverse().find((c) => c.cmd === "list_all_attachments");
      expect(last?.args?.query).toBe("合同");
    });

    await user.clear(input);
    await waitFor(() => {
      const last = [...calls].reverse().find((c) => c.cmd === "list_all_attachments");
      expect(last?.args?.query).toBeNull();
    });
  });

  it("ContactsPanel 搜索框聚焦、筛选与清空交互正常", async () => {
    upsertContact({ name: "张三", email: "zhangsan@example.com", group: "同事" });
    upsertContact({ name: "李四", email: "lisi@example.com", group: "客户" });
    const user = userEvent.setup();
    render(<ContactsPanel />);

    const input = screen.getByRole("textbox", { name: "搜索联系人" });
    expect(input.closest(".contacts-search-row")).not.toBeNull();

    await user.click(input);
    expect(input).toHaveFocus();

    await user.type(input, "张三");
    expect(screen.getByText("zhangsan@example.com")).toBeInTheDocument();
    expect(screen.queryByText("lisi@example.com")).toBeNull();

    await user.clear(input);
    expect(screen.getByText("lisi@example.com")).toBeInTheDocument();
  });

  it("MobileSearch 搜索框聚焦、输入与点击清空按钮正常", async () => {
    const user = userEvent.setup();
    render(<MobileSearch onOpen={vi.fn()} onClose={vi.fn()} onError={vi.fn()} />);

    const input = screen.getByRole("searchbox", { name: "搜索邮件" });
    expect(input.closest(".mob-searchbar")).not.toBeNull();
    expect(input).toHaveFocus();

    await user.type(input, "周报");
    expect(input).toHaveValue("周报");

    await user.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(input).toHaveValue("");
  });

  it("CSS 契约：复合搜索框清除内层 input 阴影/边框，并由外层容器 :focus-within 单层高亮", () => {
    const cleanSettings = stripCommentsAndDataUris(settingsModalCss);
    const cleanShell = stripCommentsAndDataUris(shellCss);

    const searchSpecs: Array<{
      css: string;
      containerFocus: string;
      inputBase: string;
      inputStates: string;
      borderToken: string;
    }> = [
      {
        css: cleanSettings,
        containerFocus: ".settings-nav-search:focus-within",
        inputBase: ".settings-nav-search input",
        inputStates: ".settings-nav-search input:focus-visible",
        borderToken: "border-color: var(--brand)",
      },
      {
        css: cleanSettings,
        containerFocus: ".att-center-search:focus-within",
        inputBase: ".att-center-search input",
        inputStates: ".att-center-search input:focus-visible",
        borderToken: "border-color: var(--brand)",
      },
      {
        css: cleanSettings,
        containerFocus: ".contacts-search-row:focus-within",
        inputBase: ".contacts-search-row input",
        inputStates: ".contacts-search-row input:focus-visible",
        borderToken: "border-bottom-color: var(--brand)",
      },
      {
        css: cleanShell,
        containerFocus: ".mob-searchbar:focus-within",
        inputBase: ".mob-searchbar input",
        inputStates: ".mob-searchbar input:focus-visible",
        borderToken: "border-color: var(--brand)",
      },
    ];

    for (const spec of searchSpecs) {
      const containerBlock = extractRuleBlock(spec.css, spec.containerFocus);
      expect(containerBlock).toContain(spec.borderToken);
      expect(containerBlock).toContain("box-shadow:");

      const baseBlock = extractRuleBlock(spec.css, spec.inputBase);
      expect(baseBlock).toContain("border: 0");
      expect(baseBlock).toContain("padding: 0");
      expect(baseBlock).toContain("box-shadow: none");
      expect(baseBlock).toContain("background: transparent");

      const statesBlock = extractRuleBlock(spec.css, spec.inputStates);
      expect(statesBlock).toContain("border: 0");
      expect(statesBlock).toContain("outline: none");
      expect(statesBlock).toContain("box-shadow: none");
      expect(statesBlock).toContain("background: transparent");
    }

    // 保留高对比度模式（forced-colors: active）焦点可辨识性
    expect(cleanSettings).toContain("@media (forced-colors: active)");
    expect(cleanSettings).toContain(".settings-nav-search:focus-within");
    expect(cleanSettings).toContain(".att-center-search:focus-within");
    expect(cleanSettings).toContain(".contacts-search-row:focus-within");
    expect(cleanShell).toContain(".mob-searchbar:focus-within");
  });
});

describe("Issue #56：通用设置页下拉框字号与宽度统一", () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.readerFont;
    delete document.documentElement.dataset.density;
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.readerFont;
    delete document.documentElement.dataset.density;
  });

  it("四个下拉框均挂载 settings-select 类名、无内联固定宽度，且选项切换正常", async () => {
    const user = userEvent.setup();
    render(<GeneralPanel />);

    const themeSelect = screen.getByTestId("theme-mode-select") as HTMLSelectElement;
    const fontSelect = screen.getByTestId("reader-font-select") as HTMLSelectElement;
    const densitySelect = screen.getByTestId("list-density-select") as HTMLSelectElement;
    const delaySelect = screen.getByTestId("send-delay-select") as HTMLSelectElement;

    for (const el of [themeSelect, fontSelect, densitySelect, delaySelect]) {
      expect(el).toHaveClass("settings-select");
      expect(el.style.width).toBe("");
      expect(el.style.flex).toBe("");
    }

    await user.selectOptions(themeSelect, "dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    await user.selectOptions(fontSelect, "sm");
    expect(document.documentElement.dataset.readerFont).toBe("sm");
    await user.selectOptions(fontSelect, "lg");
    expect(document.documentElement.dataset.readerFont).toBe("lg");

    await user.selectOptions(densitySelect, "compact");
    expect(document.documentElement.dataset.density).toBe("compact");

    await user.selectOptions(delaySelect, "10");
    expect(getSendDelaySeconds()).toBe(10);
  });

  it("CSS 契约：.settings-select 作用域限定在设置页，字号 13px 且统一宽度，且不含 WebView 83 禁用语法", () => {
    const cleanSettings = stripCommentsAndDataUris(settingsModalCss);
    const cleanShell = stripCommentsAndDataUris(shellCss);

    const selectBlock = extractRuleBlock(cleanSettings, ".settings-action-row select,");
    expect(selectBlock).toContain("font-size: 13px");
    expect(selectBlock).toContain("font-weight: 400");
    expect(selectBlock).toContain("height: 32px");
    expect(selectBlock).toContain("width: 128px");
    expect(selectBlock).toContain("min-width: 120px");
    expect(selectBlock).toContain("flex: none");
    expect(selectBlock).toContain("padding: 0 28px 0 10px");
    expect(selectBlock).toContain("background-position: right 9px center");

    // 移动端适配保持良好触控高度
    expect(cleanSettings).toContain("min-height: 36px;");

    // WebView 83 兼容红线：严禁 color-mix( / :has( / inset 属性
    for (const css of [cleanSettings, cleanShell]) {
      expect(css).not.toMatch(/color-mix\s*\(/i);
      expect(css).not.toMatch(/:has\s*\(/i);
      expect(css).not.toMatch(/\binset\s*:/i);
    }

    // 本次新增/修改的关键样式块严禁硬编码色值
    const addedBlocks = [
      extractRuleBlock(cleanSettings, ".settings-action-row select,"),
      extractRuleBlock(cleanSettings, ".settings-select:focus-visible"),
      extractRuleBlock(cleanSettings, ".settings-nav-search:focus-within"),
      extractRuleBlock(cleanSettings, ".att-center-search:focus-within"),
      extractRuleBlock(cleanSettings, ".contacts-search-row:focus-within"),
      extractRuleBlock(cleanShell, ".mob-searchbar:focus-within"),
    ];
    for (const block of addedBlocks) {
      expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(block).not.toMatch(/\brgba?\s*\(/i);
      expect(block).not.toMatch(/\bhsla?\s*\(/i);
    }
  });
});
