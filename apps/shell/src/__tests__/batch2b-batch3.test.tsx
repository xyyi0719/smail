import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { save } from "@tauri-apps/plugin-dialog";
import App from "../App";
import StoragePanel from "../components/StoragePanel";
import ContactsPanel from "../components/ContactsPanel";
import { groupMessagesIntoThreads, normalizeThreadSubject } from "../threading";
import {
  addTodoFromMessage,
  deleteContact,
  loadContacts,
  loadTodos,
  removeTodo,
  toggleTodoDone,
  upsertContact,
} from "../todoAndContacts";
import { createBackend } from "../test/backend";
import { setInvokeImpl } from "../test/tauriState";
import { FLAG_SEEN } from "../types";
import type { Account, Folder, Message } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

const SERVER_A = {
  imapHost: "imap.163.com",
  imapPort: 993,
  imapTls: "implicit" as const,
  smtpHost: "smtp.163.com",
  smtpPort: 465,
  smtpTls: "implicit" as const,
  smtpAuth: "login" as const,
};

const ACC_A: Account = {
  id: "acc-a",
  email: "alice@163.com",
  displayName: "Alice",
  color: null,
  provider: "netease_163",
  authKind: "password",
  server: SERVER_A,
  username: "alice@163.com",
  secretRef: "ref-a",
  oauthClientId: null,
  syncMode: "idle",
  pollIntervalSecs: 300,
  signatureHtml: null,
  createdAt: 1,
  updatedAt: 1,
};

const ACC_B: Account = {
  ...ACC_A,
  id: "acc-b",
  email: "bob@gmail.com",
  displayName: "Bob",
  provider: "google",
  username: "bob@gmail.com",
  secretRef: "ref-b",
};

const FOLDERS: Folder[] = [
  {
    id: "f-inbox-a",
    name: "收件箱",
    rawName: "INBOX",
    delimiter: "/",
    uidvalidity: 1,
    lastUid: 20,
    lastSyncAt: 1,
  },
  {
    id: "f-inbox-b",
    name: "INBOX",
    rawName: "INBOX",
    delimiter: "/",
    uidvalidity: 1,
    lastUid: 20,
    lastSyncAt: 1,
  },
];

const MSG_A: Message = {
  id: "m-a-1",
  accountId: "acc-a",
  folderId: "f-inbox-a",
  uid: 10,
  uidvalidity: 1,
  messageId: "<m-a-1@example.com>",
  subject: "周报同步",
  from: [{ name: "张三", email: "zhang@example.com" }],
  to: [{ name: "Alice", email: "alice@163.com" }],
  cc: [],
  bcc: [],
  dateSent: 1_700_000_000_000,
  internalDate: 1_700_000_000_000,
  flags: FLAG_SEEN,
  size: 1024,
  hasAttachment: true,
  snippet: "附件见下",
  createdAt: 1,
  updatedAt: 1,
};

const MSG_B: Message = {
  ...MSG_A,
  id: "m-b-1",
  accountId: "acc-b",
  folderId: "f-inbox-b",
  uid: 20,
  messageId: "<m-b-1@example.com>",
  subject: "Re: 周报同步",
  to: [{ name: "Bob", email: "bob@gmail.com" }],
  dateSent: 1_700_003_600_000,
  internalDate: 1_700_003_600_000,
  flags: 0,
  hasAttachment: false,
  snippet: "收到，补充一点",
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("Batch 2B & Batch 3 功能验证", () => {
  it("#22 会话折叠仅合并同主题且存在共同参与人的近 30 天邮件", () => {
    expect(normalizeThreadSubject("Re: 回复：项目排期")).toBe("项目排期");

    const unrelated: Message = {
      ...MSG_B,
      id: "m-other",
      uid: 30,
      subject: "周报同步",
      from: [{ name: "系统通知", email: "noreply@other.com" }],
      to: [{ name: "Other", email: "other@other.com" }],
    };

    // MSG_B 与 MSG_A 共有 zhang@example.com，应合并为一会话；unrelated 无共同参与人不合并
    const threads = groupMessagesIntoThreads([unrelated, MSG_B, MSG_A]);
    expect(threads).toHaveLength(2);
    const merged = threads.find((t) => t.head.id === "m-b-1");
    expect(merged?.members).toHaveLength(2);
    expect(merged?.unreadCount).toBe(1);
  });

  it("#17 多账号所有收件箱汇总与回信保持原收件账号", async () => {
    const backend = createBackend({
      accounts: [ACC_A, ACC_B],
      folders: FOLDERS,
      messages: [MSG_A, MSG_B],
    });
    setInvokeImpl(backend.impl);

    render(<App />);
    const unifiedBtn = await screen.findByTestId("unified-inbox-btn");
    fireEvent.click(unifiedBtn);

    expect(await screen.findByText("Re: 周报同步")).toBeInTheDocument();
    expect(screen.getByText("周报同步")).toBeInTheDocument();

    // 打开属于 ACC_B 的邮件并点击回复，应保持使用 bob@gmail.com 回复
    fireEvent.click(screen.getByText("Re: 周报同步"));
    const replyBtn = await screen.findByRole("button", { name: "回复此邮件" });
    fireEvent.click(replyBtn);

    const compose = await screen.findByRole("region", { name: "写信面板" });
    expect(within(compose).getByText("bob@gmail.com")).toBeInTheDocument();
  });

  it("多账号汇总列表按时间倒序排列，不被跨服务商 UID 大小打乱", async () => {
    const oldHugeUid: Message = {
      ...MSG_A,
      id: "m-old-wo",
      uid: 1_657_524_170,
      subject: "2022 老邮件（大 UID）",
      dateSent: 1_657_524_165_000,
      internalDate: null,
    };
    const newSmallUid: Message = {
      ...MSG_B,
      id: "m-new-qq",
      uid: 121,
      subject: "2026 新邮件（小 UID）",
      dateSent: 1_798_008_747_000,
      internalDate: null,
    };
    const backend = createBackend({
      accounts: [ACC_A, ACC_B],
      folders: FOLDERS,
      messages: [oldHugeUid, newSmallUid],
    });
    setInvokeImpl(backend.impl);

    render(<App />);
    const unifiedBtn = await screen.findByTestId("unified-inbox-btn");
    fireEvent.click(unifiedBtn);

    const newRow = await screen.findByText("2026 新邮件（小 UID）");
    const oldRow = screen.getByText("2022 老邮件（大 UID）");
    expect(
      newRow.compareDocumentPosition(oldRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("#26 跨邮箱附件中心搜索、下载并回跳原信", async () => {
    const backend = createBackend({
      accounts: [ACC_A, ACC_B],
      folders: FOLDERS,
      messages: [MSG_A, MSG_B],
      attachments: {
        "m-a-1": [
          {
            id: "att-1",
            filename: "Q4预算表.xlsx",
            contentType: "application/vnd.ms-excel",
            size: 120_000,
            contentId: null,
            isInline: false,
            downloaded: false,
            downloadedAtMs: null,
            localPath: null,
          },
        ],
      },
    });
    setInvokeImpl(backend.impl);

    render(<App />);
    const attBtn = await screen.findByTestId("attachment-center-btn");
    fireEvent.click(attBtn);

    expect(await screen.findByText("Q4预算表.xlsx")).toBeInTheDocument();

    // 下载并打开会传递 messageId 与 attachmentId
    fireEvent.click(screen.getByRole("button", { name: "下载并打开" }));
    await waitFor(() => {
      const dl = backend.lastCallTo("download_attachment");
      expect(dl?.args.messageId).toBe("m-a-1");
      expect(dl?.args.attachmentId).toBe("att-1");
    });

    // 点击「原信」关闭弹窗并定位到原邮件
    fireEvent.click(screen.getByRole("button", { name: "原信" }));
    await waitFor(() => {
      expect(screen.queryByTestId("attachment-center-modal")).not.toBeInTheDocument();
    });
  });

  it("#19 邮件转待办 + #36 导出 .eml 原文", async () => {
    const backend = createBackend({
      accounts: [ACC_A],
      folders: [FOLDERS[0]!],
      messages: [MSG_A],
    });
    setInvokeImpl(backend.impl);
    vi.mocked(save).mockResolvedValue("/tmp/周报同步.eml");

    render(<App />);
    fireEvent.click(await screen.findByText("周报同步"));

    // 加入待办
    const addTodoBtn = await screen.findByRole("button", { name: "加入待办" });
    fireEvent.click(addTodoBtn);
    expect(loadTodos()).toHaveLength(1);

    // 打开待办弹窗并勾选完成
    fireEvent.click(screen.getByTestId("todo-center-btn"));
    expect(await screen.findByTestId("todo-modal")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "标记为已完成" }));
    expect(loadTodos()[0]?.done).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "关闭待办" }));

    // 导出 .eml
    fireEvent.click(screen.getByRole("button", { name: "导出邮件" }));
    await waitFor(() => {
      const call = backend.lastCallTo("export_message_eml");
      expect(call?.args.targetPath).toBe("/tmp/周报同步.eml");
      expect(call?.args.uid).toBe(10);
    });
  });

  it("#32 通讯录与待办存储工具 + ContactsPanel / #39 StoragePanel", async () => {
    // 工具函数 CRUD
    addTodoFromMessage({
      messageId: "m1",
      accountId: "acc-a",
      folderId: "f-inbox-a",
      uid: 1,
      title: "跟进合同",
      sender: "张三",
    });
    const tId = loadTodos()[0]!.id;
    expect(toggleTodoDone(tId)[0]?.done).toBe(true);
    expect(removeTodo(tId)).toHaveLength(0);

    upsertContact({ name: "李四", email: "lisi@example.com", group: "法务" });
    expect(loadContacts()).toHaveLength(1);
    deleteContact(loadContacts()[0]!.id);
    expect(loadContacts()).toHaveLength(0);

    // ContactsPanel 交互
    render(<ContactsPanel />);
    fireEvent.change(screen.getByLabelText("联系人姓名"), { target: { value: "王五" } });
    fireEvent.change(screen.getByLabelText("联系人邮箱"), { target: { value: "wang@example.com" } });
    fireEvent.change(screen.getByLabelText("联系人分组"), { target: { value: "产品" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("王五")).toBeInTheDocument();
    expect(screen.getByText("产品")).toBeInTheDocument();

    cleanup();

    // StoragePanel (#39) 明确区分本机空间与服务商容量
    const backend = createBackend({ accounts: [ACC_A] });
    setInvokeImpl(backend.impl);
    render(<StoragePanel accounts={[ACC_A]} />);
    expect(await screen.findByText(/本机总占用/)).toBeInTheDocument();
    expect(screen.getByText(/服务商未提供/)).toBeInTheDocument();
  });
});
