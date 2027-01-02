// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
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
    expect(inboxBtn).toHaveAttribute("title", "收件箱（128 未读，点击刷新，按住拖动可调整顺序）");
    const inboxBadge = inboxBtn?.querySelector(".folder-link-count");
    expect(inboxBadge).toHaveAttribute("data-badge-tone", "inbox");
    expect(inboxBadge).toHaveAttribute("aria-label", "128 未读");
    expect(inboxBadge).toHaveTextContent("99+ 未读");

    expect(starredBtn).toHaveAttribute("data-badge-tone", "starred");
    const starredBadge = starredBtn?.querySelector(".folder-link-count");
    expect(starredBadge).toHaveAttribute("data-badge-tone", "starred");
    expect(starredBadge).toHaveTextContent("3 未读");

    expect(outboxBtn).toHaveAttribute("data-badge-tone", "alert");
    const outboxBadge = outboxBtn?.querySelector(".folder-link-count");
    expect(outboxBadge).toHaveAttribute("data-badge-tone", "alert");
    expect(outboxBadge).toHaveTextContent("1 未读");

    expect(draftBtn).toHaveAttribute("data-badge-tone", "neutral");
    const draftBadge = draftBtn?.querySelector(".folder-link-count");
    expect(draftBadge).toHaveAttribute("data-badge-tone", "neutral");
    expect(draftBadge).toHaveTextContent("4 未读");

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

  it("Apple Mail 极简中性侧栏样式契约：告别蓝底、浅深色 Token 齐全且兼容 WebView 83", () => {
    const tokensCss: string = readFileSync("src/styles/tokens.css", "utf8");
    const shellCss: string = readFileSync("src/styles/shell.css", "utf8");
    const tokensClean = tokensCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const shellClean = shellCss.replace(/\/\*[\s\S]*?\*\//g, "");

    const navTokens = [
      "--nav-active-bg",
      "--nav-active-ink",
      "--nav-active-icon",
      "--nav-count-emphasis",
      "--nav-count-muted",
      "--nav-count-alert",
    ];
    const lightRootMatch = tokensClean.match(/:root\s*\{([\s\S]*?)\}/);
    const darkAttrMatch = tokensClean.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/);
    const darkMediaMatch = tokensClean.match(
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}\s*\}/,
    );

    expect(lightRootMatch).not.toBeNull();
    expect(darkAttrMatch).not.toBeNull();
    expect(darkMediaMatch).not.toBeNull();
    for (const token of navTokens) {
      expect(lightRootMatch?.[1]).toContain(`${token}:`);
      expect(darkAttrMatch?.[1]).toContain(`${token}:`);
      expect(darkMediaMatch?.[1]).toContain(`${token}:`);
    }

    // 确认浅/深色彻底告别刺眼蓝色选中底
    expect(tokensClean.toLowerCase()).not.toContain("#d3e3fd");
    expect(tokensClean.toLowerCase()).not.toContain("#041e49");
    expect(lightRootMatch?.[1]).toContain("--nav-active-bg: rgb(15 23 42 / 7.5%)");
    expect(darkAttrMatch?.[1]).toContain("--nav-active-bg: rgb(255 255 255 / 10%)");
    expect(darkMediaMatch?.[1]).toContain("--nav-active-bg: rgb(255 255 255 / 10%)");

    const extractBlock = (selector: RegExp): string => {
      const m = shellClean.match(selector);
      expect(m, `未找到样式规则 ${selector}`).not.toBeNull();
      return m?.[1] ?? "";
    };

    const folderLinkBlock = extractBlock(/(?:^|\n)\.folder-link\s*\{([^}]*)\}/);
    expect(folderLinkBlock).toContain("border-radius: 8px");
    expect(folderLinkBlock).toContain("padding: 0 12px");

    const collapsedLinkBlock = extractBlock(/\.sidebar-collapsed\s+\.folder-link\s*\{([^}]*)\}/);
    expect(collapsedLinkBlock).toContain("border-radius: 10px");

    const folderActiveBlock = extractBlock(
      /\.folder-link-active,\s*\.folder-link-active:hover\s*\{([^}]*)\}/,
    );
    expect(folderActiveBlock).toContain("background: var(--nav-active-bg)");
    expect(folderActiveBlock).toContain("color: var(--nav-active-ink)");
    expect(folderActiveBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgb\(/);

    const folderCountBlock = extractBlock(/(?:^|\n)\.folder-link-count\s*\{([^}]*)\}/);
    expect(folderCountBlock).toContain("background: transparent");
    expect(folderCountBlock).toContain("border: 0");
    expect(folderCountBlock).toContain("padding: 0");
    expect(folderCountBlock).toContain("min-width: 0");
    expect(folderCountBlock).toContain("height: auto");
    expect(folderCountBlock).toContain("font-variant-numeric: tabular-nums");
    expect(folderCountBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgb\(/);

    const folderActiveCountBlock = extractBlock(
      /\.folder-link-active\s+\.folder-link-count\s*\{([^}]*)\}/,
    );
    expect(folderActiveCountBlock).toContain("color: var(--nav-active-ink)");
    expect(folderActiveCountBlock).toContain("background: transparent");

    for (const tone of ["inbox", "starred", "alert", "neutral"]) {
      const toneBlock = extractBlock(
        new RegExp(`\\.folder-link-count-${tone}\\s*\\{([^}]*)\\}`),
      );
      expect(toneBlock).not.toContain("background:");
      expect(toneBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgb\(/);
    }

    const mobActiveBlock = extractBlock(/\.mob-sheet-item-active\s*\{([^}]*)\}/);
    expect(mobActiveBlock).toContain("background: var(--nav-active-bg)");
    expect(mobActiveBlock).toContain("color: var(--nav-active-ink)");
    expect(mobActiveBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgb\(/);

    const mobCountBlock = extractBlock(/\.mob-sheet-item-count\s*\{([^}]*)\}/);
    expect(mobCountBlock).toContain("background: transparent");
    expect(mobCountBlock).toContain("border: 0");
    expect(mobCountBlock).toContain("font-variant-numeric: tabular-nums");

    const mobActiveCountBlock = extractBlock(
      /\.mob-sheet-item-active\s+\.mob-sheet-item-count,\s*\.mob-sheet-item-active\s+\.folder-link-count\s*\{([^}]*)\}/,
    );
    expect(mobActiveCountBlock).toContain("color: var(--nav-active-ink)");
    expect(mobActiveCountBlock).toContain("background: transparent");

    const mobUnreadBadgeBlock = extractBlock(/\.mob-unread-badge\s*\{([^}]*)\}/);
    expect(mobUnreadBadgeBlock).toContain("background: var(--nav-active-bg)");
    expect(mobUnreadBadgeBlock).toContain("color: var(--nav-active-ink)");

    const forcedColorsBlock = extractBlock(
      /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?\n)\}/,
    );
    expect(forcedColorsBlock).toContain(".folder-link-active");
    expect(forcedColorsBlock).toContain(".mob-sheet-item-active");
    expect(forcedColorsBlock).toContain("outline: 1px solid Highlight");
    expect(forcedColorsBlock).toContain(".folder-link-dot");
    expect(forcedColorsBlock).toContain("border: 1px solid CanvasText");

    for (const css of [tokensClean, shellClean]) {
      expect(css).not.toContain("color-mix(");
      expect(css).not.toContain(":has(");
      expect(css).not.toMatch(/\binset\s*:/);
    }
  });
});
