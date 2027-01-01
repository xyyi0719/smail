import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import ProxyPanel from "../components/ProxyPanel";
import AddAccountModal from "../components/AddAccountModal";
import ToastViewport from "../components/ToastViewport";

describe("ProxyPanel 网络与代理设置", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("支持按邮箱类型分流保存与连通性测试", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_proxy_settings") {
        return {
          mode: "off",
          scheme: "socks5",
          host: "",
          port: 7890,
          username: null,
          password: null,
          providers: ["google", "exchange"],
        };
      }
      if (cmd === "save_proxy_settings") {
        return args?.settings;
      }
      if (cmd === "test_proxy_connection") {
        return {
          ok: true,
          latencyMs: 88,
          target: "imap.gmail.com:993",
          message: "代理可用：经 HTTP 127.0.0.1:7890 成功连通 imap.gmail.com:993（耗时 88 ms）",
        };
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(
      <>
        <ProxyPanel />
        <ToastViewport />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("proxy-status-pill")).toHaveTextContent("直连（未启用）");
    });

    await user.click(screen.getByRole("radio", { name: /按邮箱类型代理/ }));
    expect(screen.getByTestId("proxy-provider-picker")).toBeVisible();

    // 取消 Exchange，仅保留 Gmail，并选择 HTTPS 代理
    await user.click(screen.getByRole("button", { name: "Exchange" }));
    await user.selectOptions(screen.getByLabelText("代理协议"), "https");
    await user.type(screen.getByLabelText("服务器地址"), " proxy.example.com ");

    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() => {
      expect(screen.getByTestId("proxy-message")).toHaveTextContent("耗时 88 ms");
    });

    await user.click(screen.getByRole("button", { name: "保存代理设置" }));
    await waitFor(() => {
      expect(screen.getByTestId("proxy-message")).toHaveTextContent("Gmail");
    });

    expect(invokeMock).toHaveBeenCalledWith("save_proxy_settings", {
      settings: {
        mode: "selected_providers",
        scheme: "https",
        host: "proxy.example.com",
        port: 7890,
        username: null,
        password: null,
        providers: ["google"],
      },
    });
    expect(screen.getByTestId("proxy-status-pill")).toHaveTextContent("按类型代理（1 类）");
  });

  it("Gmail 添加账户自动预填官方参数并去除 4×4 应用专用密码里的空格", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "create_account") {
        return { id: "acc-gmail", email: "me@gmail.com", provider: "google" };
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(
      <AddAccountModal open onOpenChange={() => {}} onCreated={() => {}} onError={() => {}} />,
    );

    await user.click(screen.getByRole("button", { name: "Gmail" }));
    expect(screen.getByTestId("gmail-app-password-hint")).toBeVisible();

    await user.type(screen.getByLabelText("邮箱"), "me@gmail.com");
    await user.type(screen.getByLabelText("应用专用密码"), "abcd efgh ijkl mnop");
    await user.click(screen.getByRole("button", { name: "添加账户" }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("save_credential", {
        accountId: "acc-gmail",
        credential: "abcdefghijklmnop",
      });
    });
  });
});
