import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeAccount, makeFolder } from "../test/fixtures";
import {
  buildFolderLayout,
  displayFolderName,
  loadFolderOrder,
  moveNavItem,
  saveFolderOrder,
  VIRTUAL_STARRED_ID,
} from "../folderOrder";
import FolderNav from "../components/FolderNav";

describe("文件夹顺序、INBOX 中文名与折叠分组", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  const sampleFolders = () => [
    makeFolder({ id: "f-sent", name: "已发送", rawName: "&XfJT0ZAB-" }),
    makeFolder({ id: "f-junk", name: "垃圾邮件", rawName: "&V4NXPpCuTvY-" }),
    makeFolder({ id: "f-sub", name: "订阅邮件", rawName: "&i6KWBZCuTvY-" }),
    makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
    makeFolder({ id: "f-virus", name: "病毒文件夹", rawName: "&dcVr0mWHTvZZOQ-" }),
    makeFolder({ id: "f-trash", name: "已删除", rawName: "&XfJSIJZk-" }),
    makeFolder({ id: "f-draft", name: "草稿箱", rawName: "&g0l6P3ux-" }),
  ];

  it("INBOX 显示为「收件箱」，默认排序为 收件箱→星标邮件→草稿箱→已删除→订阅邮件→其他 N 个文件夹", () => {
    const folders = sampleFolders();
    expect(displayFolderName(folders.find((f) => f.id === "f-inbox")!)).toBe("收件箱");

    const layout = buildFolderLayout(folders, null);
    expect(layout.primary.map((i) => i.label)).toEqual([
      "收件箱",
      "星标邮件",
      "草稿箱",
      "已删除",
      "订阅邮件",
    ]);
    expect(layout.other.map((i) => i.label)).toEqual([
      "已发送",
      "垃圾邮件",
      "病毒文件夹",
    ]);
  });

  it("支持自定义顺序并在分组间移动与持久化", () => {
    const folders = sampleFolders();
    const initial = buildFolderLayout(folders, null);
    // 把「已发送」移到「收件箱」前面
    const updated = moveNavItem(initial, "f-sent", "primary", "f-inbox");
    saveFolderOrder("acc-1", updated);

    const reloaded = buildFolderLayout(folders, loadFolderOrder("acc-1"));
    expect(reloaded.primary.map((i) => i.label).slice(0, 3)).toEqual([
      "已发送",
      "收件箱",
      "星标邮件",
    ]);
    expect(reloaded.other.map((i) => i.label)).toEqual(["垃圾邮件", "病毒文件夹"]);

    // 把「星标邮件」移进「其他」
    const updated2 = moveNavItem(reloaded, VIRTUAL_STARRED_ID, "other");
    const reloaded2 = buildFolderLayout(folders, updated2);
    expect(reloaded2.primary.some((i) => i.id === VIRTUAL_STARRED_ID)).toBe(false);
    expect(reloaded2.other.some((i) => i.id === VIRTUAL_STARRED_ID)).toBe(true);
  });

  it("侧栏渲染「写信」「收信」双按钮与可折叠「其他 N 个文件夹」", async () => {
    const user = userEvent.setup();
    const onCompose = vi.fn();
    const onSync = vi.fn();
    const onSelectStarred = vi.fn();
    const folders = sampleFolders();

    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 0 未读"
        folders={folders}
        selectedId="f-inbox"
        onSelect={vi.fn()}
        onSelectStarred={onSelectStarred}
        onCompose={onCompose}
        composeDisabled={false}
        onSync={onSync}
        accounts={[makeAccount({ id: "acc-1" })]}
        accountId="acc-1"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "写信" }));
    expect(onCompose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "收信" }));
    expect(onSync).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "星标邮件" }));
    expect(onSelectStarred).toHaveBeenCalledTimes(1);

    // 默认折叠「其他 3 个文件夹」
    expect(screen.queryByRole("button", { name: "病毒文件夹" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "其他 3 个文件夹" });
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "病毒文件夹" })).toBeTruthy();
  });
});
