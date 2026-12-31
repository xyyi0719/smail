import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import {
  buildFolderLayout,
  buildMyFolderTree,
  findJunkFolder,
  findTrashFolder,
  folderFullPath,
  folderShortName,
  isJunkFolder,
  isTrashFolder,
  loadMyFoldersOpen,
  saveFolderRoleOverride,
} from "../folderOrder";
import FolderNav, { iconForFolderItem } from "../components/FolderNav";
import MobileMailboxSheet from "../components/MobileMailboxSheet";
import { ShieldAlert, Trash2 } from "../components/icons";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

describe("Issue #64 & #65：「我的文件夹」真实层级与垃圾箱分流治理", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    if (originalMatchMedia) {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    } else {
      Reflect.deleteProperty(window, "matchMedia");
    }
  });

  it("#64：纯容器型空「其他文件夹」自动折叠去重，有邮件的父文件夹仍保留可点击", () => {
    const emptyWrapperFolders = [
      makeFolder({ id: "f-other", name: "其他文件夹", rawName: "Other", delimiter: "/" }),
      makeFolder({
        id: "f-qqsub",
        name: "其他文件夹/QQ邮件订阅",
        rawName: "Other/QQSub",
        delimiter: "/",
      }),
      makeFolder({
        id: "f-backup",
        name: "其他文件夹/备份",
        rawName: "Other/Backup",
        delimiter: "/",
      }),
    ];

    const layout = buildFolderLayout(emptyWrapperFolders, null);
    const deduped = buildMyFolderTree(layout.other, { "f-other": 0, "f-qqsub": 5 });
    expect(deduped.folderCount).toBe(2);
    expect(deduped.roots.map((n) => n.label)).toEqual(["QQ邮件订阅", "备份"]);
    expect(deduped.roots.every((n) => n.depth === 0)).toBe(true);

    // 若父容器自身有邮件，绝不能隐藏丢信
    const nonEmpty = buildMyFolderTree(layout.other, { "f-other": 3, "f-qqsub": 5 });
    expect(nonEmpty.folderCount).toBe(3);
    expect(nonEmpty.roots.map((n) => n.label)).toEqual(["其他文件夹"]);
    expect(nonEmpty.roots[0]?.folder?.id).toBe("f-other");
    expect(nonEmpty.roots[0]?.children.map((c) => c.label)).toEqual(["QQ邮件订阅", "备份"]);
  });

  it("#64：不同父级下的同名子文件夹保持独立层级，短名展示且保留完整路径", () => {
    const folders = [
      makeFolder({ id: "f-work-arch", name: "Work/归档", rawName: "Work/Archive", delimiter: "/" }),
      makeFolder({
        id: "f-personal-arch",
        name: "Personal/归档",
        rawName: "Personal/Archive",
        delimiter: "/",
      }),
    ];
    expect(folderShortName(folders[0]!)).toBe("归档");
    expect(folderFullPath(folders[0]!)).toBe("Work/归档");
    expect(folderShortName(folders[1]!)).toBe("归档");
    expect(folderFullPath(folders[1]!)).toBe("Personal/归档");

    const layout = buildFolderLayout(folders, null);
    const tree = buildMyFolderTree(layout.other);
    expect(tree.folderCount).toBe(2);
    expect(tree.roots.map((r) => r.label)).toEqual(["Work", "Personal"]);
    expect(tree.roots[0]?.children[0]?.folder?.id).toBe("f-work-arch");
    expect(tree.roots[0]?.children[0]?.fullPath).toBe("Work/归档");
    expect(tree.roots[1]?.children[0]?.folder?.id).toBe("f-personal-arch");
    expect(tree.roots[1]?.children[0]?.fullPath).toBe("Personal/归档");
  });

  it("#64：展开/折叠状态按账号持久化，选中子项不置顶主栏且列表顶栏悬停显示全路径", async () => {
    const foldersA = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-other", name: "其他文件夹", rawName: "Other", delimiter: "/" }),
      makeFolder({
        id: "f-qqsub",
        name: "其他文件夹/QQ邮件订阅",
        rawName: "Other/QQSub",
        delimiter: "/",
      }),
    ];
    const foldersB = [
      makeFolder({ id: "f-2-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-2-work", name: "工作", rawName: "Work", delimiter: "/" }),
    ];
    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL }),
        makeAccount({ id: "acc-2", email: "second@example.com" }),
      ],
      folders: [...foldersA, ...foldersB],
      messages: [
        makeMessage({
          id: "m-sub-1",
          accountId: "acc-1",
          folderId: "f-qqsub",
          uid: 1,
          subject: "订阅周刊",
        }),
      ],
    });
    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        return args?.accountId === "acc-2" ? foldersB.map((f) => ({ ...f })) : foldersA.map((f) => ({ ...f }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    const nav = screen.getByRole("navigation", { name: "文件夹" });
    expect(loadMyFoldersOpen("acc-1")).toBe(false);
    await user.click(within(nav).getByTestId("my-folders-toggle"));
    await settle();
    expect(loadMyFoldersOpen("acc-1")).toBe(true);
    expect(loadMyFoldersOpen("acc-2")).toBe(false);

    // 应已去掉空容器「其他文件夹」，只显示短名「QQ邮件订阅」
    const body = within(nav).getByTestId("my-folders-body");
    expect(within(body).queryByRole("button", { name: "其他文件夹" })).toBeNull();
    const subBtn = within(body).getByRole("button", { name: /QQ邮件订阅/ });
    expect(subBtn.getAttribute("title")).toContain("其他文件夹/QQ邮件订阅");

    // 选中子项后仍留在「我的文件夹」内高亮，不重复置顶到主栏
    await user.click(subBtn);
    await settle();
    expect(within(body).getByRole("button", { name: /QQ邮件订阅/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getAllByRole("button", { name: /QQ邮件订阅/ })).toHaveLength(1);

    // 列表顶栏显示短名，title 悬停显示完整路径
    const captionTitle = document.querySelector(".list-count-title");
    expect(captionTitle?.textContent).toBe("QQ邮件订阅");
    expect(captionTitle?.getAttribute("title")).toBe("其他文件夹/QQ邮件订阅");

    // 切换到 acc-2，「我的文件夹」应保持 acc-2 独立的折叠态
    await user.click(screen.getByRole("button", { name: "切换到 second@example.com" }));
    await settle();
    expect(within(nav).queryByTestId("my-folders-body")).toBeNull();
    expect(loadMyFoldersOpen("acc-1")).toBe(true);
    expect(loadMyFoldersOpen("acc-2")).toBe(false);
  });

  it("#65：Trash 与 Junk 图标语义严格区分，支持按账号手动指定角色", async () => {
    const trash = makeFolder({ id: "f-trash", name: "已删除", rawName: "Deleted Messages" });
    const junk = makeFolder({ id: "f-junk", name: "垃圾邮件", rawName: "Junk" });
    const customSpam = makeFolder({ id: "f-custom-spam", name: "可疑信件", rawName: "Suspect" });

    expect(isTrashFolder(trash)).toBe(true);
    expect(isJunkFolder(trash)).toBe(false);
    expect(isJunkFolder(junk)).toBe(true);
    expect(isTrashFolder(junk)).toBe(false);

    expect(iconForFolderItem({ kind: "folder", id: trash.id, folder: trash, label: "已删除" })).toBe(
      Trash2,
    );
    expect(iconForFolderItem({ kind: "folder", id: junk.id, folder: junk, label: "垃圾箱" })).toBe(
      ShieldAlert,
    );

    // 手动将自定义目录指定为垃圾箱，按账号隔离
    saveFolderRoleOverride("acc-x", "junk", customSpam.id);
    expect(findJunkFolder([customSpam], "acc-x")?.id).toBe(customSpam.id);
    expect(findJunkFolder([customSpam], "acc-y")).toBeNull();
    expect(findTrashFolder([customSpam], "acc-x")).toBeNull();

    // 验证桌面侧栏右键菜单可直接设为垃圾箱 / 已删除
    const onFolderRolesChange = vi.fn();
    render(
      <FolderNav
        title="Smail"
        subtitle="1 账号 · 0 未读"
        folders={[makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }), customSpam]}
        selectedId="f-inbox"
        onSelect={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        accounts={[makeAccount({ id: "acc-z" })]}
        accountId="acc-z"
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
        onFolderRolesChange={onFolderRolesChange}
      />,
    );

    fireEvent.click(screen.getByTestId("my-folders-toggle"));
    fireEvent.contextMenu(screen.getByRole("button", { name: "可疑信件" }));
    const menu = screen.getByTestId("folder-context-menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "设为垃圾箱" }));
    expect(onFolderRolesChange).toHaveBeenCalledWith({ junk: "f-custom-spam" });
  });

  it("#65：单封/批量移到垃圾箱、垃圾箱内「不是垃圾邮件」恢复误判+撤销、清空垃圾箱二次确认", async () => {
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-trash", name: "已删除", rawName: "Trash" }),
      makeFolder({ id: "f-junk", name: "垃圾邮件", rawName: "Junk" }),
    ];
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders,
      messages: [
        makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 1, subject: "广告邮件" }),
        makeMessage({ id: "m-2", accountId: "acc-1", folderId: "f-junk", uid: 2, subject: "误判邮件" }),
        makeMessage({ id: "m-3", accountId: "acc-1", folderId: "f-junk", uid: 3, subject: "真垃圾" }),
      ],
    });

    const { user } = await renderApp(backend);
    await settle();

    // 1. 打开收件箱邮件，点击工具栏「移到垃圾箱」，文案不含「举报」
    await user.click(screen.getByText("广告邮件"));
    await settle();
    await user.click(screen.getByRole("button", { name: "移到垃圾箱" }));
    await settle();
    const noticeAfterJunk = screen.getByTestId("app-notice");
    expect(noticeAfterJunk).toHaveTextContent("已移到垃圾箱");
    expect(noticeAfterJunk.textContent).not.toContain("举报");

    // 2. 切到垃圾箱，打开「误判邮件」，验证顶部提示条「不是垃圾邮件」+ 撤销
    const nav = screen.getByRole("navigation", { name: "文件夹" });
    await user.click(within(nav).getByRole("button", { name: /^垃圾箱/ }));
    await settle();
    await user.click(screen.getByText("误判邮件"));
    await settle();

    const banner = screen.getByTestId("junk-notice-banner");
    expect(banner).toHaveTextContent("此邮件位于垃圾箱中");
    await user.click(within(banner).getByRole("button", { name: "不是垃圾邮件" }));
    await settle();
    expect(screen.getByTestId("app-notice")).toHaveTextContent("已移回收件箱");

    // 点击撤销，恢复回垃圾箱
    await user.click(screen.getByRole("button", { name: "撤销" }));
    await settle();
    const moveCalls = backend.callsTo("move_messages");
    expect(moveCalls[moveCalls.length - 1]?.args.destinationFolderId).toBe("f-junk");

    // 3. 点击列表顶栏「清空垃圾箱」，弹窗必须展示账号邮箱、文件夹名称、数量和永久删除提示
    await user.click(screen.getByTestId("empty-folder-btn"));
    await settle();
    const dialog = screen.getByTestId("empty-folder-dialog");
    expect(dialog).toHaveTextContent("清空垃圾箱");
    expect(dialog).toHaveTextContent(ACCOUNT_EMAIL);
    expect(dialog).toHaveTextContent("垃圾箱");
    expect(dialog).toHaveTextContent("3 封邮件");
    expect(dialog).toHaveTextContent("永久删除");
    expect(dialog).toHaveTextContent("无法撤销");

    await user.click(within(dialog).getByRole("button", { name: "确认永久清空" }));
    await settle();
    const deleteCalls = backend.callsTo("delete_messages");
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.args.folderId).toBe("f-junk");
    expect((deleteCalls[0]?.args.uids as number[]).sort()).toEqual([1, 2, 3]);
    expect(screen.getByTestId("empty-folder-btn")).toBeDisabled();
  });

  it("#65：未识别到垃圾箱时点击「移到垃圾箱」给出清晰引导提示，不静默失败", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 1, subject: "普通邮件" }),
      ],
    });

    const { user } = await renderApp(backend);
    await settle();
    await user.click(screen.getByText("普通邮件"));
    await settle();
    await user.click(screen.getByRole("button", { name: "移到垃圾箱" }));
    await settle();

    expect(screen.getByTestId("app-notice")).toHaveTextContent("设为垃圾箱");
    expect(backend.callsTo("move_messages")).toHaveLength(0);
  });

  it("#64 & #65：移动端 MobileMailboxSheet 区分垃圾箱与已删除并在「我的文件夹」展示去重层级短名", () => {
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-trash", name: "Deleted", rawName: "Deleted" }),
      makeFolder({ id: "f-junk", name: "Junk", rawName: "Junk" }),
      makeFolder({ id: "f-other", name: "其他文件夹", rawName: "Other", delimiter: "/" }),
      makeFolder({
        id: "f-qqsub",
        name: "其他文件夹/QQ邮件订阅",
        rawName: "Other/QQSub",
        delimiter: "/",
      }),
    ];

    render(
      <MobileMailboxSheet
        accounts={[makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })]}
        folders={folders}
        accountId="acc-1"
        folderId="f-inbox"
        counts={{ "f-other": 0, "f-qqsub": 4, "f-junk": 2 }}
        onSelectAccount={vi.fn()}
        onSelectFolder={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "已删除" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /垃圾箱/ })).toBeInTheDocument();

    const mySection = screen.getByTestId("mob-my-folders-section");
    expect(within(mySection).getByText("我的文件夹")).toBeInTheDocument();
    expect(within(mySection).queryByRole("button", { name: "其他文件夹" })).toBeNull();
    const subBtn = within(mySection).getByRole("button", { name: /QQ邮件订阅/ });
    expect(subBtn).toHaveAttribute("title", "其他文件夹/QQ邮件订阅");
  });

  it("#65：所有收件箱跨账号批量「移到垃圾箱」按各自账号垃圾箱投递，缺映射时跳过并提示", async () => {
    const foldersA = [
      makeFolder({ id: "a-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "a-junk", name: "垃圾邮件", rawName: "Junk" }),
    ];
    const foldersB = [
      makeFolder({ id: "b-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "b-junk", name: "Spam", rawName: "Spam" }),
    ];
    const foldersC = [makeFolder({ id: "c-inbox", name: "INBOX", rawName: "INBOX" })];
    const backend = createBackend({
      accounts: [
        makeAccount({ id: "acc-a", email: "a@example.com" }),
        makeAccount({ id: "acc-b", email: "b@example.com" }),
        makeAccount({ id: "acc-c", email: "c@example.com" }),
      ],
      folders: [...foldersA, ...foldersB, ...foldersC],
      messages: [
        makeMessage({ id: "m-a", accountId: "acc-a", folderId: "a-inbox", uid: 1, subject: "A信" }),
        makeMessage({ id: "m-b", accountId: "acc-b", folderId: "b-inbox", uid: 2, subject: "B信" }),
        makeMessage({ id: "m-c", accountId: "acc-c", folderId: "c-inbox", uid: 3, subject: "C信" }),
      ],
    });
    const baseImpl = backend.impl;
    backend.impl = async (cmd, args) => {
      if (cmd === "list_folders") {
        backend.calls.push({ cmd, args: args ?? {} });
        if (args?.accountId === "acc-b") return foldersB.map((f) => ({ ...f }));
        if (args?.accountId === "acc-c") return foldersC.map((f) => ({ ...f }));
        return foldersA.map((f) => ({ ...f }));
      }
      if (cmd === "list_unified_inbox") {
        backend.calls.push({ cmd, args: args ?? {} });
        return backend.messages.map((m) => ({ ...m }));
      }
      return baseImpl(cmd, args);
    };

    const { user } = await renderApp(backend);
    await settle();

    // 预切换一次 acc-b 与 acc-c 让前端缓存各自文件夹映射，再回到「所有收件箱」批量移到垃圾箱。
    await user.click(screen.getByRole("button", { name: "切换到 b@example.com" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "切换到 c@example.com" }));
    await settle();
    await user.click(screen.getByRole("button", { name: /所有收件箱/ }));
    await settle();

    await user.click(screen.getByRole("button", { name: "进入批量选择" }));
    for (const subject of ["A信", "B信", "C信"]) {
      const row = screen.getByText(subject).closest(".message-row") as HTMLElement;
      await user.click(within(row).getByRole("button", { name: "勾选此邮件" }));
    }
    await user.click(screen.getByRole("button", { name: "移到垃圾箱" }));
    await settle();

    const moveCalls = backend.callsTo("move_messages");
    expect(moveCalls).toHaveLength(2);
    expect(moveCalls.find((c) => c.args.accountId === "acc-a")?.args.destinationFolderId).toBe(
      "a-junk",
    );
    expect(moveCalls.find((c) => c.args.accountId === "acc-b")?.args.destinationFolderId).toBe(
      "b-junk",
    );
    expect(screen.getByTestId("app-notice")).toHaveTextContent("另有 1 封因未设置垃圾箱跳过");
  });
});
