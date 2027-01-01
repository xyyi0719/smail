import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { clearClientAvatarCache, isDomainAvatarEnabled } from "../avatar";
import SenderAvatar from "../components/SenderAvatar";
import GeneralPanel from "../components/GeneralPanel";
import ToastViewport from "../components/ToastViewport";

describe("品牌域名 Logo 头像与开关", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.localStorage.clear();
    clearClientAvatarCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("默认开启时按域名获取图标并渲染，关闭开关后立即回退为首字母", async () => {
    invokeMock.mockResolvedValueOnce("data:image/png;base64,iVBORw0KGgo=");

    const user = userEvent.setup();
    render(
      <div>
        <SenderAvatar email="notice@acme-mail.io" name="Acme" />
        <GeneralPanel />
      </div>,
    );

    await waitFor(() => {
      const img = document.querySelector("img.row-avatar-logo");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    });
    expect(invokeMock).toHaveBeenCalledWith("get_domain_avatar", { domain: "acme-mail.io" });

    // 关闭开关：持久化并立刻回退为首字母 A
    const sw = screen.getByTestId("domain-avatar-switch");
    expect(sw).toHaveAttribute("aria-checked", "true");
    await user.click(sw);

    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(isDomainAvatarEnabled()).toBe(false);
    expect(document.querySelector("img.row-avatar-logo")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();
  });

  it("获取失败或返回 null 时静默回退首字母，支持清除本地图标缓存", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_domain_avatar") return null;
      if (cmd === "clear_avatar_cache") return 4;
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const user = userEvent.setup();
    render(
      <div>
        <SenderAvatar email="noicon@unknown-brand.io" name="测试品牌" />
        <GeneralPanel />
        <ToastViewport />
      </div>,
    );

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("get_domain_avatar", {
        domain: "unknown-brand.io",
      });
    });
    expect(document.querySelector("img.row-avatar-logo")).toBeNull();
    expect(screen.getByText("测")).toBeTruthy();

    await user.click(screen.getByTestId("clear-avatar-cache-btn"));
    expect(await screen.findByTestId("general-feedback")).toHaveTextContent(
      "已清除 4 个本地缓存的品牌图标。",
    );
  });
});
