// @ts-expect-error Vitest Node 环境内置模块，项目未安装 @types/node
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAppearance, loadAppearance } from "../appearance";
import FolderNav from "../components/FolderNav";
import GeneralPanel from "../components/GeneralPanel";
import { makeAccount, makeFolder } from "../test/fixtures";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const TOKENS_CSS = stripCssComments(
  readFileSync("src/styles/tokens.css", "utf8"),
);
const SHELL_CSS = stripCssComments(
  readFileSync("src/styles/shell.css", "utf8"),
);

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  applyAppearance({
    theme: "system",
    readerFont: "md",
    density: "comfortable",
    glass: false,
  });
});

describe("液态玻璃材质开关与原生桥接", () => {
  it("切换液态玻璃开关会更新 data-glass、持久化并调用后端原生窗口材质命令", () => {
    render(<GeneralPanel />);

    const toggle = screen.getByTestId("liquid-glass-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.documentElement.dataset.glass).toBeUndefined();

    // 开启液态玻璃
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.glass).toBe("true");
    expect(loadAppearance().glass).toBe(true);
    expect(invokeMock).toHaveBeenLastCalledWith("set_window_glass_effect", {
      enabled: true,
      theme: "system",
    });

    // 开启状态下切换深色主题，应同步通知原生窗口切换材质主题
    fireEvent.change(screen.getByTestId("theme-mode-select"), {
      target: { value: "dark" },
    });
    expect(invokeMock).toHaveBeenLastCalledWith("set_window_glass_effect", {
      enabled: true,
      theme: "dark",
    });

    // 关闭液态玻璃
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.documentElement.dataset.glass).toBeUndefined();
    expect(loadAppearance().glass).toBe(false);
    expect(invokeMock).toHaveBeenLastCalledWith("set_window_glass_effect", {
      enabled: false,
      theme: "dark",
    });
  });

  it("液态玻璃 CSS 保持正文纸面不透明、兼容 WebView 83 且提供减弱透明降级", () => {
    expect(TOKENS_CSS).toContain("--glass-sidebar-bg:");
    expect(TOKENS_CSS).toContain("--glass-specular:");
    expect(SHELL_CSS).toContain(':root[data-glass="true"] .sidebar');
    expect(SHELL_CSS).toContain(':root[data-glass="true"] .reader-pane');
    expect(SHELL_CSS).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(SHELL_CSS).not.toMatch(/color-mix\(/);
    expect(SHELL_CSS).not.toMatch(/:has\(/);
    expect(SHELL_CSS).not.toMatch(/\binset\s*:/);
    expect(TOKENS_CSS).not.toMatch(/color-mix\(/);
  });
});

describe("图标对齐与层级统一（#57）", () => {
  it("通用设置页不再散落装饰性左侧图标方块，所有设置项标题左对齐", () => {
    const { container } = render(<GeneralPanel />);
    expect(container.querySelectorAll(".settings-row-icon").length).toBe(0);
  });

  it("侧栏文件夹图标已切换 Phosphor 体系：未选中 regular、展开激活 duotone、收起激活 fill", () => {
    const account = makeAccount({ id: "a1", email: "demo@example.com" });
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-sent", name: "Sent", rawName: "Sent" }),
    ];
    const { container, rerender } = render(
      <FolderNav
        title="Smail"
        subtitle="demo@example.com"
        accountId={account.id}
        accounts={[account]}
        folders={folders}
        selectedId="f-inbox"
        composeDisabled={false}
        onSelect={() => {}}
        onSelectAccount={() => {}}
        onOpenSettings={() => {}}
        onCompose={() => {}}
      />,
    );

    const inboxSvg = container.querySelector(
      'button[data-folder-id="f-inbox"] svg',
    );
    const sentSvg = container.querySelector(
      'button[data-folder-id="f-sent"] svg',
    );
    expect(inboxSvg?.getAttribute("data-icon-weight")).toBe("duotone");
    expect(sentSvg?.getAttribute("data-icon-weight")).toBe("regular");

    rerender(
      <FolderNav
        title="Smail"
        subtitle="demo@example.com"
        accountId={account.id}
        accounts={[account]}
        folders={folders}
        selectedId="f-inbox"
        collapsed
        composeDisabled={false}
        onSelect={() => {}}
        onSelectAccount={() => {}}
        onOpenSettings={() => {}}
        onCompose={() => {}}
      />,
    );
    const collapsedInboxSvg = container.querySelector(
      'button[data-folder-id="f-inbox"] svg',
    );
    expect(collapsedInboxSvg?.getAttribute("data-icon-weight")).toBe("fill");
  });
});
