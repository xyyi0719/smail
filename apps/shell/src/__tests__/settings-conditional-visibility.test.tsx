import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProxyPanel from "../components/ProxyPanel";
import NotificationsPanel from "../components/NotificationsPanel";
import GeneralPanel from "../components/GeneralPanel";
import { setInvokeImpl } from "../test/tauriState";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("设置页条件显隐（关闭/不使用时隐藏冗余下级配置）", () => {
  it("代理设置：选择「不使用代理」时隐藏代理服务器参数与操作条，切到后两项再显示", async () => {
    setInvokeImpl(async (cmd: string) => {
      if (cmd === "get_proxy_settings") {
        return {
          mode: "off",
          scheme: "socks5",
          host: "",
          port: 7890,
          username: null,
          password: null,
          providers: ["google"],
        };
      }
      return null;
    });

    render(<ProxyPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("proxy-status-pill")).toHaveTextContent("直连");
    });

    // 「不使用代理」时不显示服务器配置区与操作条
    expect(screen.queryByTestId("proxy-server-section")).toBeNull();
    expect(screen.queryByTestId("proxy-actions")).toBeNull();

    // 切到「按邮箱类型代理」显示邮箱选择 + 代理服务器 + 操作条
    fireEvent.click(screen.getByRole("radio", { name: /按邮箱类型代理/ }));
    expect(screen.getByTestId("proxy-provider-picker")).toBeInTheDocument();
    expect(screen.getByTestId("proxy-server-section")).toBeInTheDocument();
    expect(screen.getByTestId("proxy-actions")).toBeInTheDocument();

    // 切到「全部邮箱走代理」隐藏邮箱类型选择但保留代理服务器
    fireEvent.click(screen.getByRole("radio", { name: /全部邮箱走代理/ }));
    expect(screen.queryByTestId("proxy-provider-picker")).toBeNull();
    expect(screen.getByTestId("proxy-server-section")).toBeInTheDocument();

    // 切回「不使用代理」重新隐藏
    fireEvent.click(screen.getByRole("radio", { name: /不使用代理/ }));
    expect(screen.queryByTestId("proxy-server-section")).toBeNull();
  });

  it("通知管理：总开关关闭时隐藏全部下级配置；开启后关闭勿扰时段时隐藏勿扰时间范围与 VIP 例外", async () => {
    setInvokeImpl(async (cmd: string) => {
      if (cmd === "get_notification_permission_status") return "granted";
      return null;
    });

    render(<NotificationsPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("notifications-master-switch")).toBeInTheDocument();
      expect(screen.getByTestId("dnd-toggle-switch")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("dnd-time-range-row")).toBeNull();
    expect(screen.queryByTestId("dnd-vip-exception-row")).toBeNull();

    fireEvent.click(screen.getByTestId("dnd-toggle-switch"));
    expect(screen.getByTestId("dnd-time-range-row")).toBeInTheDocument();
    expect(screen.getByTestId("dnd-vip-exception-row")).toBeInTheDocument();

    // 关闭通知总开关后隐藏下方全部通知子配置
    fireEvent.click(screen.getByTestId("notifications-master-switch"));
    expect(screen.queryByTestId("dnd-toggle-switch")).toBeNull();
    expect(screen.queryByTestId("notify-sim-result")).toBeNull();
  });

  it("通用设置：未启用应用锁时隐藏时长与口令配置；关闭域名头像时隐藏清理缓存行", async () => {
    setInvokeImpl(async () => false);
    const onLockNow = vi.fn();

    render(<GeneralPanel onLockNow={onLockNow} />);
    await waitFor(() => {
      expect(screen.getByTestId("app-lock-switch")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("app-lock-idle-row")).toBeNull();
    expect(screen.queryByTestId("app-lock-passcode-row")).toBeNull();

    fireEvent.click(screen.getByTestId("app-lock-switch"));
    expect(screen.getByTestId("app-lock-idle-row")).toBeInTheDocument();
    expect(screen.getByTestId("app-lock-passcode-row")).toBeInTheDocument();

    // 发件人域名 Logo 头像默认开启，关闭后隐藏本地缓存清理行
    expect(screen.getByTestId("avatar-cache-row")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("domain-avatar-switch"));
    expect(screen.queryByTestId("avatar-cache-row")).toBeNull();
  });
});
