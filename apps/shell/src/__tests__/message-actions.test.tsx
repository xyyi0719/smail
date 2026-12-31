/**
 * 本轮 P0 新接线能力与回归保障测试：
 * - 归档 / 移动到文件夹 / 删除（单封与多选批量）
 * - 桌面回复 / 回复全部 / 转发（含引用原邮件正文）
 * - 列表筛选（全部 / 未读 / 星标）
 * - 新增快捷键（r / a / f / e / # / u / x / ?）
 * - 0 账户首启欢迎页
 * - 删除账户二次确认弹窗
 * - 桌面搜索键盘导航（ArrowDown / Enter）
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import HeaderSearch, { type SearchHit } from "../components/HeaderSearch";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import { setInvokeImpl } from "../test/tauriState";
import { FLAG_FLAGGED, FLAG_SEEN } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

function richBackend() {
  return createBackend({
    accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    folders: [
      makeFolder({ id: "f-inbox", name: "收件箱", rawName: "INBOX" }),
      makeFolder({ id: "f-archive", name: "归档", rawName: "Archive" }),
      makeFolder({ id: "f-work", name: "工作", rawName: "Work" }),
    ],
    messages: [
      makeMessage({
        id: "m-2",
        accountId: "acc-1",
        folderId: "f-inbox",
        uid: 202,
        subject: "Q4 预算评审",
        from: [{ name: "陈静", email: "chen@example.com" }],
        to: [{ name: "我", email: ACCOUNT_EMAIL }, { name: "李维", email: "li@example.com" }],
        cc: [{ name: "王敏", email: "wang@example.com" }],
        flags: 0, // 未读
      }),
      makeMessage({
        id: "m-1",
        accountId: "acc-1",
        folderId: "f-inbox",
        uid: 201,
        subject: "上周周报",
        from: [{ name: "报告", email: "reports@example.com" }],
        to: [{ name: "我", email: ACCOUNT_EMAIL }],
        flags: FLAG_SEEN | FLAG_FLAGGED, // 已读 + 星标
      }),
    ],
    messageBody: {
      messageId: "m-2",
      textPlain: "评审定在周三下午两点。",
      htmlSafe: null,
      charset: null,
    },
  });
}

describe("阅读区归档 / 移动 / 删除接线", () => {
  it("点击归档会直接把邮件移动到归档文件夹", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.click(screen.getAllByTestId("message-item")[0]!);
    await settle();
    await user.click(within(screen.getByLabelText("邮件正文")).getByRole("button", { name: "归档" }));
    await settle();

    const moves = backend.callsTo("move_messages");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.args).toEqual({
      accountId: "acc-1",
      folderId: "f-inbox",
      uids: [202],
      destinationFolderId: "f-archive",
    });
  });

  it("点击移动到弹出文件夹菜单并调用 move_messages", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.click(screen.getAllByTestId("message-item")[0]!);
    await settle();
    await user.click(screen.getByRole("button", { name: "移动到" }));
    await settle();
    const menu = screen.getByTestId("move-folder-menu");
    await user.click(within(menu).getByRole("menuitem", { name: "工作" }));
    await settle();

    expect(backend.callsTo("move_messages")[0]!.args).toMatchObject({
      uids: [202],
      destinationFolderId: "f-work",
    });
  });

  it("点击删除调用 delete_messages", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.click(screen.getAllByTestId("message-item")[0]!);
    await settle();
    await user.click(screen.getByRole("button", { name: "删除" }));
    await settle();

    expect(backend.callsTo("delete_messages")).toHaveLength(1);
    expect(backend.callsTo("delete_messages")[0]!.args).toEqual({
      accountId: "acc-1",
      folderId: "f-inbox",
      uids: [202],
    });
  });
});

describe("桌面端回复 / 回复全部 / 转发与引用正文", () => {
  it("回复全部过滤自己邮箱、保留抄送并引用原正文", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.click(screen.getAllByTestId("message-item")[0]!);
    await settle();
    await user.click(screen.getByRole("button", { name: "回复全部" }));
    await settle();

    expect(screen.getByLabelText("收件人")).toHaveValue("chen@example.com, li@example.com");
    expect(screen.getByLabelText("抄送")).toHaveValue("wang@example.com");
    expect(screen.getByLabelText("主题")).toHaveValue("Re: Q4 预算评审");
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toContain(
      "> 评审定在周三下午两点。",
    );
  });

  it("转发带 Fwd: 前缀和转发头", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.click(screen.getAllByTestId("message-item")[0]!);
    await settle();
    await user.click(screen.getByRole("button", { name: "转发" }));
    await settle();

    expect(screen.getByLabelText("主题")).toHaveValue("Fwd: Q4 预算评审");
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toContain(
      "---------- 转发邮件 ----------",
    );
  });
});

describe("列表筛选、多选批量操作与快捷键", () => {
  it("桌面筛选 CAPSULE 支持全部 / 未读 / 星标过滤", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    expect(screen.getAllByTestId("message-item")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "未读" }));
    await settle();
    expect(screen.getAllByTestId("message-item")).toHaveLength(1);
    expect(screen.getAllByTestId("message-item")[0]).toHaveTextContent("Q4 预算评审");

    await user.click(screen.getByRole("button", { name: "星标" }));
    await settle();
    expect(screen.getAllByTestId("message-item")).toHaveLength(1);
    expect(screen.getAllByTestId("message-item")[0]).toHaveTextContent("上周周报");
  });

  it("勾选多封邮件出现批量操作条并可批量删除", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    const checkboxes = screen.getAllByRole("button", { name: "勾选此邮件" });
    await user.click(checkboxes[0]!);
    await user.click(checkboxes[1]!);
    await settle();

    const toolbar = screen.getByTestId("batch-toolbar");
    expect(toolbar).toHaveTextContent("已选 2 封");
    await user.click(within(toolbar).getByRole("button", { name: "批量删除" }));
    await settle();

    expect(backend.callsTo("delete_messages")).toHaveLength(1);
    expect(backend.callsTo("delete_messages")[0]!.args.uids).toEqual([202, 201]);
  });

  it("快捷键 u 切换已读、? 打开快捷键速查、e 归档", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    await user.keyboard("j");
    await settle();
    await user.keyboard("u");
    await settle();
    expect(backend.callsTo("set_message_flag")[0]!.args).toMatchObject({
      uid: 202,
      flag: "seen",
      value: true,
    });

    await user.keyboard("?");
    await settle();
    expect(screen.getByTestId("shortcuts-dialog")).toBeVisible();
    await user.keyboard("{Escape}");
    await settle();

    await user.keyboard("e");
    await settle();
    expect(backend.callsTo("move_messages")[0]!.args).toMatchObject({
      uids: [202],
      destinationFolderId: "f-archive",
    });
  });

  it("右键单封邮件弹出上下文菜单并支持展开移动到文件夹", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    const firstRow = screen.getAllByTestId("message-item")[0]!;
    await user.pointer({ keys: "[MouseRight]", target: firstRow });
    await settle();

    const menu = screen.getByTestId("message-context-menu");
    expect(menu).toBeVisible();
    expect(within(menu).getByRole("menuitem", { name: /标为已读/ })).toBeVisible();
    expect(within(menu).getByRole("menuitem", { name: /回复全部/ })).toBeVisible();

    await user.click(within(menu).getByRole("menuitem", { name: "移动到" }));
    await user.click(within(menu).getByRole("menuitem", { name: "工作" }));
    await settle();

    expect(backend.callsTo("move_messages")).toHaveLength(1);
    expect(backend.callsTo("move_messages")[0]!.args).toMatchObject({
      uids: [202],
      destinationFolderId: "f-work",
    });
    expect(screen.queryByTestId("message-context-menu")).toBeNull();
  });

  it("多选态右键已勾选行弹出批量菜单并执行批量标已读", async () => {
    const backend = richBackend();
    const { user, openFolder } = await renderApp(backend);
    await openFolder();

    const checkboxes = screen.getAllByRole("button", { name: "勾选此邮件" });
    await user.click(checkboxes[0]!);
    await user.click(checkboxes[1]!);
    await settle();

    const firstRow = screen.getAllByTestId("message-item")[0]!;
    await user.pointer({ keys: "[MouseRight]", target: firstRow });
    await settle();

    const menu = screen.getByTestId("message-context-menu");
    expect(menu).toHaveTextContent("已选 2 封邮件");
    await user.click(within(menu).getByRole("menuitem", { name: "标为已读" }));
    await settle();

    expect(backend.callsTo("set_message_flag")).toHaveLength(2);
    expect(backend.callsTo("set_message_flag").map((c) => c.args.uid)).toEqual([202, 201]);
  });
});

describe("0 账户欢迎页、删除确认与搜索键盘导航", () => {
  it("无账户时显示首启欢迎页并可直达备份恢复", async () => {
    const backend = createBackend({ accounts: [] });
    const { user } = await renderApp(backend);

    expect(screen.getByTestId("welcome-screen")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "从 WebDAV 备份恢复" }));
    await settle();
    expect(screen.getByTestId("vault-sync-panel")).toBeVisible();
  });

  it("删除账户必须经过二次确认弹窗", async () => {
    const backend = richBackend();
    const { user, openSettings } = await renderApp(backend);
    await openSettings();
    await user.click(screen.getByRole("button", { name: ACCOUNT_EMAIL }));
    await settle();

    await user.click(screen.getByRole("button", { name: "删除账户" }));
    await settle();
    expect(screen.getByTestId("delete-account-confirm")).toBeVisible();
    expect(backend.callsTo("delete_account")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "取消" }));
    await settle();
    expect(backend.callsTo("delete_account")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "删除账户" }));
    await settle();
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await settle();
    expect(backend.callsTo("delete_account")).toHaveLength(1);
    expect(backend.callsTo("delete_account")[0]!.args).toEqual({ id: "acc-1" });
  });

  it("桌面搜索下拉支持 ArrowDown + Enter 打开命中", async () => {
    const hits: SearchHit[] = [
      {
        messageId: "m1",
        accountId: "acc-1",
        folderId: "f-inbox",
        uid: 101,
        subject: "第一条结果",
        from: "a@example.com",
        dateSent: 1_700_000_000_000,
        snippet: "关键词",
      },
      {
        messageId: "m2",
        accountId: "acc-1",
        folderId: "f-inbox",
        uid: 102,
        subject: "第二条结果",
        from: "b@example.com",
        dateSent: 1_700_000_000_000,
        snippet: "关键词",
      },
    ];
    const backend = createBackend({ searchHits: hits });
    setInvokeImpl(backend.impl);
    const opened: SearchHit[] = [];
    const user = userEvent.setup();
    render(<HeaderSearch onOpen={(item) => opened.push(item)} onError={() => {}} />);

    const input = screen.getByRole("searchbox");
    await user.type(input, "关键词");
    await waitFor(() => expect(screen.getByTestId("search-dropdown")).toBeInTheDocument());

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(opened).toHaveLength(1);
    expect(opened[0]!.uid).toBe(102);
  });

  it("跨文件夹星标视图中同 UID 邮件只勾选一封时，批量已读仅作用于勾选的那一封（Issue #24）", async () => {
    const backend = createBackend({
      accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
      folders: [
        makeFolder({ id: "f-inbox", name: "INBOX" }),
        makeFolder({ id: "f-work", name: "工作" }),
      ],
      messages: [
        makeMessage({
          id: "m-inbox-202",
          accountId: "acc-1",
          folderId: "f-inbox",
          uid: 202,
          subject: "收件箱同UID星标信",
          flags: FLAG_FLAGGED,
          internalDate: 1_700_000_200_000,
        }),
        makeMessage({
          id: "m-work-202",
          accountId: "acc-1",
          folderId: "f-work",
          uid: 202,
          subject: "工作夹同UID星标信",
          flags: FLAG_FLAGGED,
          internalDate: 1_700_000_100_000,
        }),
      ],
    });
    const { user } = await renderApp(backend);
    await settle();

    // 切换到侧栏「星标邮件」视图。
    await user.click(screen.getByRole("button", { name: /星标邮件/ }));
    await settle();

    const checkboxes = screen.getAllByRole("button", { name: "勾选此邮件" });
    expect(checkboxes).toHaveLength(2);

    // 仅勾选第一封（f-inbox 的 uid=202）。
    await user.click(checkboxes[0]!);
    await settle();
    expect(screen.getByText("已选 1 封")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "批量标为已读" }));
    await settle();

    const flagCalls = backend.callsTo("set_message_flag");
    expect(flagCalls).toHaveLength(1);
    expect(flagCalls[0]!.args).toMatchObject({
      accountId: "acc-1",
      folderId: "f-inbox",
      uid: 202,
      flag: "seen",
      value: true,
    });
  });
});
