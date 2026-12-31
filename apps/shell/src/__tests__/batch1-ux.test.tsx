import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { buildFolderLayout, displayFolderName } from "../folderOrder";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import { FLAG_SEEN } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

describe("第一批体验优化（#4 #5 #6 #9 #25 #30）", () => {
  it("#6 / #30：系统文件夹统一中文化且首屏主列表直接显示草稿箱、发件箱与已发送", () => {
    const folders = [
      makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" }),
      makeFolder({ id: "f-drafts", name: "Drafts", rawName: "Drafts" }),
      makeFolder({ id: "f-sent", name: "Sent Messages", rawName: "Sent Messages" }),
      makeFolder({ id: "f-outbox", name: "Outbox", rawName: "Outbox" }),
      makeFolder({ id: "f-trash", name: "Deleted Messages", rawName: "Deleted Messages" }),
      makeFolder({ id: "f-junk", name: "Junk", rawName: "Junk" }),
      makeFolder({ id: "f-custom", name: "Projects/Drafts", rawName: "Projects/Drafts" }),
    ];

    expect(displayFolderName(folders[1]!)).toBe("草稿箱");
    expect(displayFolderName(folders[2]!)).toBe("已发送");
    expect(displayFolderName(folders[3]!)).toBe("发件箱");
    expect(displayFolderName(folders[4]!)).toBe("已删除");
    expect(displayFolderName(folders[5]!)).toBe("垃圾箱");
    // 不误伤用户自建子目录
    expect(displayFolderName(folders[6]!)).toBe("Projects/Drafts");

    const layout = buildFolderLayout(folders, null);
    const primaryLabels = layout.primary.map((item) => item.label);
    expect(primaryLabels).toEqual([
      "收件箱",
      "星标邮件",
      "草稿箱",
      "发件箱",
      "已发送",
      "已删除",
      "垃圾箱",
    ]);
    expect(layout.other.map((item) => item.label)).toEqual(["Projects/Drafts"]);
  });

  it("#5：密送提示仅在展开密送栏时就近显示且不再出现误导文案", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "写信" }));
    await settle();

    expect(screen.queryByTestId("compose-bcc-hint")).toBeNull();
    expect(screen.queryByText(/只有邮件头里能看到/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "显示密送" }));
    await settle();

    expect(screen.getByTestId("compose-bcc-hint")).toHaveTextContent("其他收件人看不到密送地址。");
  });

  it("#4：macOS 下写信浮窗控制按钮位于左上角（关闭 → 最小化 → 放大）", async () => {
    const platformSpy = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    try {
      const backend = createBackend({
        accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      });
      const { user } = await renderApp(backend);
      await settle();

      await user.click(screen.getByRole("button", { name: "写信" }));
      await settle();

      const macControls = screen.getByTestId("compose-mac-controls");
      const labels = Array.from(macControls.querySelectorAll("button")).map((btn) =>
        btn.getAttribute("aria-label"),
      );
      expect(labels).toEqual(["关闭", "最小化", "放大"]);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("#9：关于页顶部居中展示单一版本、检查更新与更新日志，诊断信息默认收起", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    });
    const { user } = await renderApp(backend);
    await settle();

    await user.click(screen.getByRole("button", { name: "账户与设置" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "关于" }));
    await settle();

    expect(screen.getByTestId("about-version")).toHaveTextContent("版本 0.1.0");
    expect(screen.getByTestId("check-update-btn")).toHaveTextContent("检查更新");
    expect(screen.getByRole("region", { name: "更新日志" })).toBeInTheDocument();
    // 诊断信息与隐私说明默认不平铺露出
    expect(screen.queryByTestId("about-diagnostics-drawer")).toBeNull();

    await user.click(screen.getByRole("button", { name: "诊断信息" }));
    await settle();
    expect(screen.getByTestId("about-diagnostics-drawer")).toBeInTheDocument();
  });

  it("#25：列表头常驻「选择」与「全部已读」，支持一键标已读并撤销", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [makeFolder({ id: "f-inbox", name: "INBOX", rawName: "INBOX" })],
      messages: [
        makeMessage({ id: "m-1", accountId: "acc-1", folderId: "f-inbox", uid: 1, flags: 0 }),
        makeMessage({ id: "m-2", accountId: "acc-1", folderId: "f-inbox", uid: 2, flags: 0 }),
        makeMessage({ id: "m-3", accountId: "acc-1", folderId: "f-inbox", uid: 3, flags: FLAG_SEEN }),
      ],
    });
    const { user } = await renderApp(backend);
    await settle();

    // 常驻「选择」可不依赖悬停直接进入批量选择模式
    await user.click(screen.getByRole("button", { name: "进入批量选择" }));
    await settle();
    expect(screen.getByTestId("batch-toolbar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await settle();

    // 常驻「全部已读」带准确未读数（2 封）并支持撤销
    const markAllBtn = screen.getByTestId("mark-all-read-btn");
    expect(markAllBtn).toHaveTextContent("全部已读2");
    await user.click(markAllBtn);
    await settle();

    const readCalls = backend
      .callsTo("set_message_flag")
      .filter((c) => c.args.flag === "seen" && c.args.value === true);
    expect(readCalls).toHaveLength(2);
    expect(screen.getByTestId("app-notice")).toHaveTextContent("全部 2 封未读标为已读");

    await user.click(screen.getByRole("button", { name: "撤销" }));
    await settle();
    const undoCalls = backend
      .callsTo("set_message_flag")
      .filter((c) => c.args.flag === "seen" && c.args.value === false);
    expect(undoCalls).toHaveLength(2);
  });
});
