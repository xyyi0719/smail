import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { makeAccount, makeFolder } from "../test/fixtures";
import { VIRTUAL_STARRED_ID } from "../folderOrder";
import FolderNav, { badgeToneForItem, formatBadgeCount } from "../components/FolderNav";
import MobileMailboxSheet from "../components/MobileMailboxSheet";

describe("侧栏语义气泡与移动端文件夹本地化（#45）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  const sampleFolders = () => [
    makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
    makeFolder({ id: "f-draft", name: "Drafts", rawName: "Drafts" }),
    makeFolder({ id: "f-outbox", name: "Outbox", rawName: "Outbox" }),
    makeFolder({ id: "f-sent", name: "Sent", rawName: "Sent" }),
    makeFolder({ id: "f-custom", name: "工作", rawName: "work" }),
  ];

  it("badgeToneForItem 与 formatBadgeCount 正确映射语义色调与上限文案", () => {
    const [inbox, draft, outbox, sent, custom] = sampleFolders();

    expect(
      badgeToneForItem({ kind: "folder", id: inbox.id, folder: inbox, label: "收件箱" }),
    ).toBe("inbox");
    expect(
      badgeToneForItem({ kind: "starred", id: VIRTUAL_STARRED_ID, label: "星标邮件" }),
    ).toBe("starred");
    expect(
      badgeToneForItem({
        kind: "folder",
        id: "f-starred",
        folder: makeFolder({ id: "f-starred", name: "Starred", rawName: "Starred" }),
        label: "星标邮件",
      }),
    ).toBe("starred");
    expect(
      badgeToneForItem({ kind: "folder", id: outbox.id, folder: outbox, label: "发件箱" }),
    ).toBe("alert");
    expect(
      badgeToneForItem({ kind: "folder", id: draft.id, folder: draft, label: "草稿箱" }),
    ).toBe("neutral");
    expect(
      badgeToneForItem({ kind: "folder", id: sent.id, folder: sent, label: "已发送" }),
    ).toBe("neutral");
    expect(
      badgeToneForItem({ kind: "folder", id: custom.id, folder: custom, label: "工作" }),
    ).toBe("neutral");

    expect(formatBadgeCount(0)).toBe("0");
    expect(formatBadgeCount(1)).toBe("1");
    expect(formatBadgeCount(99)).toBe("99");
    expect(formatBadgeCount(100)).toBe("99+");
    expect(formatBadgeCount(1234)).toBe("99+");
  });

  it("FolderNav 按语义渲染数量气泡、隐藏 0 值并收敛 128 为 99+", () => {
    const folders = sampleFolders();

    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 128 未读"
        folders={folders}
        selectedId="f-inbox"
        counts={{
          "f-inbox": 128,
          [VIRTUAL_STARRED_ID]: 3,
          "f-outbox": 1,
          "f-draft": 4,
          "f-sent": 0,
        }}
        todoCount={105}
        onSelect={vi.fn()}
        onSelectStarred={vi.fn()}
        onOpenTodos={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        accounts={[makeAccount({ id: "acc-1" })]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const inboxBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-inbox"]');
    const starredBtn = document.querySelector<HTMLButtonElement>(
      `[data-folder-id="${VIRTUAL_STARRED_ID}"]`,
    );
    const outboxBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-outbox"]');
    const draftBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-draft"]');
    const sentBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-sent"]');

    expect(inboxBtn).toHaveAttribute("data-badge-tone", "inbox");
    expect(inboxBtn).toHaveAttribute("data-has-count", "true");
    expect(inboxBtn).toHaveAttribute("title", "收件箱（128，按住拖动可调整顺序）");
    const inboxBadge = inboxBtn?.querySelector(".folder-link-count");
    expect(inboxBadge).toHaveAttribute("data-badge-tone", "inbox");
    expect(inboxBadge).toHaveAttribute("aria-label", "128 封");
    expect(inboxBadge).toHaveTextContent("99+");

    expect(starredBtn).toHaveAttribute("data-badge-tone", "starred");
    const starredBadge = starredBtn?.querySelector(".folder-link-count");
    expect(starredBadge).toHaveAttribute("data-badge-tone", "starred");
    expect(starredBadge).toHaveTextContent("3");

    expect(outboxBtn).toHaveAttribute("data-badge-tone", "alert");
    const outboxBadge = outboxBtn?.querySelector(".folder-link-count");
    expect(outboxBadge).toHaveAttribute("data-badge-tone", "alert");
    expect(outboxBadge).toHaveTextContent("1");

    expect(draftBtn).toHaveAttribute("data-badge-tone", "neutral");
    const draftBadge = draftBtn?.querySelector(".folder-link-count");
    expect(draftBadge).toHaveAttribute("data-badge-tone", "neutral");
    expect(draftBadge).toHaveTextContent("4");

    expect(sentBtn).toHaveAttribute("data-badge-tone", "neutral");
    expect(sentBtn).not.toHaveAttribute("data-has-count");
    expect(sentBtn?.querySelector(".folder-link-count")).toBeNull();

    const todoBtn = screen.getByTestId("todo-center-btn");
    const todoBadge = todoBtn.querySelector(".folder-link-count");
    expect(todoBadge).toHaveClass("folder-link-count-neutral");
    expect(todoBadge).toHaveAttribute("aria-label", "105 项");
    expect(todoBadge).toHaveTextContent("99+");
  });

  it("折叠态 FolderNav 对含计数的项标记 data-has-count 并渲染语义小圆点", () => {
    const folders = sampleFolders();

    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 5 未读"
        folders={folders}
        selectedId="f-inbox"
        collapsed={true}
        counts={{
          "f-inbox": 5,
          [VIRTUAL_STARRED_ID]: 2,
          "f-outbox": 1,
          "f-draft": 0,
        }}
        todoCount={2}
        onSelect={vi.fn()}
        onSelectStarred={vi.fn()}
        onOpenTodos={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        accounts={[makeAccount({ id: "acc-1" })]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const inboxBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-inbox"]');
    const starredBtn = document.querySelector<HTMLButtonElement>(
      `[data-folder-id="${VIRTUAL_STARRED_ID}"]`,
    );
    const outboxBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-outbox"]');
    const draftBtn = document.querySelector<HTMLButtonElement>('[data-folder-id="f-draft"]');

    expect(inboxBtn).toHaveAttribute("data-has-count", "true");
    const inboxDot = inboxBtn?.querySelector(".folder-link-dot-inbox");
    expect(inboxDot).toBeInTheDocument();
    expect(inboxDot).toHaveAttribute("aria-hidden", "true");

    expect(starredBtn).toHaveAttribute("data-has-count", "true");
    expect(starredBtn?.querySelector(".folder-link-dot-starred")).toBeInTheDocument();

    expect(outboxBtn).toHaveAttribute("data-has-count", "true");
    expect(outboxBtn?.querySelector(".folder-link-dot-alert")).toBeInTheDocument();

    expect(draftBtn).not.toHaveAttribute("data-has-count");
    expect(draftBtn?.querySelector(".folder-link-dot")).toBeNull();

    const todoBtn = screen.getByTestId("todo-center-btn");
    expect(todoBtn).toHaveAttribute("data-has-count", "true");
    expect(todoBtn.querySelector(".folder-link-dot-neutral")).toBeInTheDocument();
  });

  it("MobileMailboxSheet 将系统英文文件夹名显示为本地化中文", () => {
    const folders = sampleFolders();

    render(
      <MobileMailboxSheet
        accounts={[makeAccount({ id: "acc-1" })]}
        folders={folders}
        accountId="acc-1"
        folderId="f-inbox"
        onSelectAccount={vi.fn()}
        onSelectFolder={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "收件箱" })).toHaveAttribute(
      "data-badge-tone",
      "inbox",
    );
    expect(screen.getByRole("button", { name: "草稿箱" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发件箱" })).toHaveAttribute(
      "data-badge-tone",
      "alert",
    );
    expect(screen.getByRole("button", { name: "已发送" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "工作" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "INBOX" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Drafts" })).toBeNull();
  });
});
