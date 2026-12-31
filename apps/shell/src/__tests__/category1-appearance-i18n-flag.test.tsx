import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APPEARANCE_PREFS,
  applyAppearance,
  loadAppearance,
} from "../appearance";
import FolderNav from "../components/FolderNav";
import GeneralPanel from "../components/GeneralPanel";
import MessageList from "../components/MessageList";
import ShortcutsDialog from "../components/ShortcutsDialog";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { FLAG_FLAGGED } from "../types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue("zh-CN");
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  applyAppearance(DEFAULT_APPEARANCE_PREFS);
});

describe("第1类验收：个性化主题、多语言、平台快捷键与红旗标记（#21 / #67 / #28）", () => {
  it("#21：强调色、行距、摘要行数、自动已读时机可即时生效、持久化并一键恢复默认", () => {
    render(<GeneralPanel />);

    fireEvent.change(screen.getByTestId("accent-preset-select"), {
      target: { value: "emerald" },
    });
    fireEvent.change(screen.getByTestId("reader-line-height-select"), {
      target: { value: "relaxed" },
    });
    fireEvent.change(screen.getByTestId("snippet-lines-select"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByTestId("mark-read-delay-select"), {
      target: { value: "-1" },
    });

    expect(document.documentElement.dataset.accent).toBe("emerald");
    expect(document.documentElement.dataset.readerLh).toBe("relaxed");
    expect(document.documentElement.dataset.snippetLines).toBe("2");
    expect(loadAppearance().markReadDelayMs).toBe(-1);
    expect(screen.getByTestId("appearance-preview")).toBeInTheDocument();

    // 恢复默认
    fireEvent.click(screen.getByTestId("reset-appearance-btn"));
    expect(document.documentElement.dataset.accent).toBeUndefined();
    expect(document.documentElement.dataset.readerLh).toBe("normal");
    expect(document.documentElement.dataset.snippetLines).toBe("1");
    expect(loadAppearance().markReadDelayMs).toBe(1000);
  });

  it("#67：切换界面语言联动原生菜单命令 set_app_locale，并同步更新快捷键面板语言与平台键帽", () => {
    const { rerender } = render(
      <>
        <GeneralPanel />
        <ShortcutsDialog open onOpenChange={() => {}} mac />
      </>,
    );

    expect(screen.getByText("键盘快捷键")).toBeInTheDocument();
    expect(screen.getByText("⌘K")).toBeInTheDocument();
    expect(screen.getByTestId("shortcuts-legend")).toHaveTextContent("⌘ Command");

    // 切换英文
    fireEvent.change(screen.getByTestId("locale-select"), {
      target: { value: "en" },
    });
    expect(invokeMock).toHaveBeenCalledWith("set_app_locale", { locale: "en" });
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByText("Keyboard Shortcuts")).toBeInTheDocument();
    expect(screen.getByText("Search mail")).toBeInTheDocument();

    // Windows / Linux 平台切回 Ctrl+K 且不显示 Mac 键帽说明
    rerender(
      <>
        <GeneralPanel />
        <ShortcutsDialog open onOpenChange={() => {}} mac={false} />
      </>,
    );
    expect(screen.getByText("Ctrl+K")).toBeInTheDocument();
    expect(screen.queryByTestId("shortcuts-legend")).not.toBeInTheDocument();
  });

  it("#28：切换为红旗样式后，侧栏与邮件列表文案与标记高亮一致联动", () => {
    const account = makeAccount({ id: "a1", email: "demo@example.com" });
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
    ];
    const msg = makeMessage({
      id: "m1",
      uid: 1,
      subject: "重点跟进",
      flags: FLAG_FLAGGED,
    });

    const { container } = render(
      <>
        <GeneralPanel />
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
        />
        <MessageList
          ordered={[msg]}
          selectedUid={null}
          filter="all"
          onSelect={() => {}}
          onToggleStar={() => {}}
        />
      </>,
    );

    expect(screen.getAllByText("星标邮件").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "取消星标" })).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("flag-style-select"), {
      target: { value: "flag" },
    });

    expect(screen.getAllByText("红旗邮件").length).toBeGreaterThanOrEqual(2);
    const flagBtn = screen.getByRole("button", { name: "取消红旗" });
    expect(flagBtn).toBeInTheDocument();
    expect(container.querySelector(".row-flag-on")).not.toBeNull();
  });
});
