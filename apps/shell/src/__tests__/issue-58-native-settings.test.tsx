// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeAccount } from "../test/fixtures";
import SettingsModal, { detectPlatform } from "../components/SettingsModal";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "get_proxy_settings") {
      return Promise.resolve({
        mode: "off",
        scheme: "socks5",
        host: "",
        port: 7890,
        username: "",
        password: "",
        providers: [],
      });
    }
    if (cmd === "app_info") {
      return Promise.resolve({
        name: "Smail",
        version: "0.4.2",
        platform: "macos",
        dataDir: "/tmp/smail",
      });
    }
    if (cmd === "get_dkim_config") {
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(() => Promise.resolve()),
}));

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function setMockPlatform(platform: string, userAgentDataPlatform?: string) {
  Object.defineProperty(navigator, "platform", {
    value: platform,
    configurable: true,
  });
  Object.defineProperty(navigator, "userAgentData", {
    value: userAgentDataPlatform ? { platform: userAgentDataPlatform } : undefined,
    configurable: true,
  });
}

function renderSettings(onOpenChange = vi.fn()) {
  return render(
    <SettingsModal
      open={true}
      onOpenChange={onOpenChange}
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
}

describe("Issue #58：跨端原生设置界面与 Apple 中性冷灰配色契约", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const originalUserAgentData = Object.getOwnPropertyDescriptor(
    navigator,
    "userAgentData",
  );

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    if (originalPlatform) {
      Object.defineProperty(navigator, "platform", originalPlatform);
    }
    if (originalUserAgentData) {
      Object.defineProperty(navigator, "userAgentData", originalUserAgentData);
    } else {
      delete (navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  it("macOS 平台渲染左上角原生关闭圆钮、无右上角重复关闭按钮且无冗余品牌标题块", async () => {
    setMockPlatform("MacIntel");
    expect(detectPlatform()).toBe("macos");

    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderSettings(onOpenChange);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-platform", "macos");

    const macClose = screen.getByTestId("settings-mac-close");
    expect(macClose).toHaveAttribute("aria-label", "关闭设置");
    expect(macClose.closest(".settings-nav")).not.toBeNull();
    expect(screen.queryByTestId("settings-close")).toBeNull();
    expect(screen.getAllByRole("button", { name: "关闭设置" })).toHaveLength(1);
    expect(document.querySelector(".settings-brand")).toBeNull();
    expect(document.querySelector(".settings-subtitle")).toBeNull();

    await user.click(macClose);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Windows 平台渲染右上角关闭按钮、不渲染 macOS 圆钮且无冗余品牌标题块", async () => {
    setMockPlatform("Win32");
    expect(detectPlatform()).toBe("windows");

    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderSettings(onOpenChange);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-platform", "windows");

    const winClose = screen.getByTestId("settings-close");
    expect(winClose).toHaveAttribute("aria-label", "关闭设置");
    expect(winClose.closest(".settings-head")).not.toBeNull();
    expect(screen.queryByTestId("settings-mac-close")).toBeNull();
    expect(screen.getAllByRole("button", { name: "关闭设置" })).toHaveLength(1);
    expect(document.querySelector(".settings-brand")).toBeNull();
    expect(document.querySelector(".settings-subtitle")).toBeNull();

    await user.click(winClose);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Linux 平台正确识别并挂载 data-platform=\"linux\"", async () => {
    setMockPlatform("Linux x86_64");
    expect(detectPlatform()).toBe("linux");

    renderSettings();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog")).toHaveAttribute("data-platform", "linux");
    expect(screen.getByTestId("settings-close")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-mac-close")).toBeNull();
  });

  it("支持导航搜索过滤、点击切换分组与键盘方向键/Enter 切换", async () => {
    setMockPlatform("MacIntel");
    const user = userEvent.setup();
    renderSettings();

    const searchInput = screen.getByLabelText("搜索设置项");
    await user.type(searchInput, "代理");
    expect(screen.getByRole("button", { name: "网络与代理" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通用" })).toBeNull();

    await user.clear(searchInput);
    const accountsBtn = screen.getByRole("button", { name: "账户" });
    const contactsBtn = screen.getByRole("button", { name: "通讯录" });
    const generalBtn = screen.getByRole("button", { name: "通用" });

    accountsBtn.focus();
    expect(accountsBtn).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(contactsBtn).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(generalBtn).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(generalBtn).toHaveAttribute("aria-current", "page");
    expect(document.querySelector(".settings-title")?.textContent).toBe("通用");

    await user.click(contactsBtn);
    expect(contactsBtn).toHaveAttribute("aria-current", "page");
    expect(document.querySelector(".settings-title")?.textContent).toBe("通讯录");
  });

  it("CSS 契约：彻底去除刺眼蓝底色、零硬编码色值、兼容 WebView 83 与高对比度模式", () => {
    const tokensCss: string = readFileSync("src/styles/tokens.css", "utf8");
    const settingsCss: string = readFileSync("src/components/SettingsModal.css", "utf8");
    const tokensClean = stripComments(tokensCss);
    const settingsClean = stripComments(settingsCss);

    // 浅/深色彻底告别 #d3e3fd 与旧蓝色选中底
    expect(tokensClean.toLowerCase()).not.toContain("#d3e3fd");
    expect(tokensClean.toLowerCase()).not.toContain("#041e49");
    expect(tokensClean).not.toContain("rgb(79 141 249 / 22%)");

    const lightRootMatch = tokensClean.match(/:root\s*\{([\s\S]*?)\}/);
    const darkAttrMatch = tokensClean.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/);
    const darkMediaMatch = tokensClean.match(
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}\s*\}/,
    );
    for (const token of [
      "--nav-active-bg",
      "--nav-active-ink",
      "--nav-active-icon",
      "--mac-close-bg",
      "--mac-close-bg-hover",
      "--mac-close-border",
      "--mac-close-ink",
    ]) {
      expect(lightRootMatch?.[1]).toContain(`${token}:`);
      expect(darkAttrMatch?.[1]).toContain(`${token}:`);
      expect(darkMediaMatch?.[1]).toContain(`${token}:`);
    }

    const extractBlock = (selector: RegExp): string => {
      const m = settingsClean.match(selector);
      expect(m, `未找到样式规则 ${selector}`).not.toBeNull();
      return m?.[1] ?? "";
    };

    const navActiveBlock = extractBlock(
      /\.settings-nav-item-active,\s*\.settings-nav-item-active:hover\s*\{([^}]*)\}/,
    );
    expect(navActiveBlock).toContain("background: var(--nav-active-bg)");
    expect(navActiveBlock).toContain("color: var(--nav-active-ink)");
    expect(navActiveBlock).toContain("box-shadow: none");
    expect(navActiveBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i);

    const macCloseBlock = extractBlock(/(?:^|\n)\.settings-mac-close\s*\{([^}]*)\}/);
    expect(macCloseBlock).toContain("background: var(--mac-close-bg)");
    expect(macCloseBlock).toContain("color: var(--mac-close-ink)");
    expect(macCloseBlock).toContain("border: 0.5px solid var(--mac-close-border)");
    expect(macCloseBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i);

    const winBarBlock = extractBlock(
      /\.settings-modal\[data-platform="windows"\]\s+\.settings-nav-item-active::before,\s*\.settings-modal\[data-platform="linux"\]\s+\.settings-nav-item-active::before\s*\{([^}]*)\}/,
    );
    expect(winBarBlock).toContain("width: 3px");
    expect(winBarBlock).toContain("background: var(--brand)");
    expect(winBarBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/i);

    const forcedColorsBlock = extractBlock(
      /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?\n)\}/,
    );
    expect(forcedColorsBlock).toContain(".settings-nav-item-active");
    expect(forcedColorsBlock).toContain(".settings-mac-close");
    expect(forcedColorsBlock).toContain(".settings-close");

    // WebView 83 兼容红线
    for (const css of [tokensClean, settingsClean]) {
      expect(css).not.toMatch(/color-mix\s*\(/i);
      expect(css).not.toMatch(/:has\s*\(/i);
      expect(css).not.toMatch(/\binset\s*:/i);
    }
  });
});
