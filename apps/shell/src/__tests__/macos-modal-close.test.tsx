import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AddAccountModal from "../components/AddAccountModal";
import ShortcutsDialog from "../components/ShortcutsDialog";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

describe("macOS 弹窗左上角关闭按钮一致性", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

  afterEach(() => {
    cleanup();
    if (originalPlatform) {
      Object.defineProperty(navigator, "platform", originalPlatform);
    }
  });

  it("AddAccountModal 在 macOS 渲染左上角原生红圆钮关闭，非 macOS 渲染右上角关闭", () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    render(
      <AddAccountModal
        open={true}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        onError={vi.fn()}
      />,
    );
    const macClose = screen.getByTestId("add-account-mac-close");
    expect(macClose).toHaveClass("settings-mac-close");
    expect(macClose.parentElement).toHaveClass("add-head-mac");
    expect(macClose.parentElement?.firstElementChild).toBe(macClose);
    expect(screen.queryByTestId("add-account-close")).toBeNull();

    cleanup();

    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    render(
      <AddAccountModal
        open={true}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        onError={vi.fn()}
      />,
    );
    const winClose = screen.getByTestId("add-account-close");
    expect(winClose).toHaveClass("settings-close");
    expect(winClose.parentElement?.lastElementChild).toBe(winClose);
    expect(screen.queryByTestId("add-account-mac-close")).toBeNull();
  });

  it("ShortcutsDialog 在 macOS 渲染左上角原生红圆钮关闭，非 macOS 渲染右上角关闭", () => {
    render(<ShortcutsDialog open={true} onOpenChange={vi.fn()} mac={true} />);
    const macClose = screen.getByTestId("shortcuts-mac-close");
    expect(macClose).toHaveClass("settings-mac-close");
    expect(macClose.parentElement).toHaveClass("shortcuts-head-mac");
    expect(macClose.parentElement?.firstElementChild).toBe(macClose);
    expect(screen.queryByTestId("shortcuts-close")).toBeNull();

    cleanup();

    render(<ShortcutsDialog open={true} onOpenChange={vi.fn()} mac={false} />);
    const winClose = screen.getByTestId("shortcuts-close");
    expect(winClose).toHaveClass("settings-close");
    expect(winClose.parentElement?.lastElementChild).toBe(winClose);
    expect(screen.queryByTestId("shortcuts-mac-close")).toBeNull();
  });
});
