import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AiSidebar from "../components/AiSidebar";
import { makeAccount, makeMessage } from "../test/fixtures";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const acc1 = makeAccount({ id: "acc-1", email: "work@corp.com" });
const acc2 = makeAccount({ id: "acc-2", email: "finance@corp.com" });
const accUnauthorized = makeAccount({ id: "acc-3", email: "private@personal.com" });

const currentMsg = makeMessage({
  id: "m-101",
  accountId: "acc-1",
  folderId: "f-inbox",
  uid: 101,
  subject: "本月发票核对",
  from: [{ name: "财务部", email: "ap@vendor.com" }],
});

describe("Issue #88：内置 S Agent 跨邮箱查信、范围披露、分级代办与安全预览", () => {
  it("无本机 CLI 时默认启用 S Agent（内置），未配置 API 时显示快速接入卡片并调用 save_ai_settings（不存 API Key 到 localStorage）", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") {
        return {
          enabled: false,
          provider: "local_cli",
          cliCommand: "",
          apiBaseUrl: "https://api.openai.com/v1",
          apiModel: "gpt-4o-mini",
          allowedAccountIds: ["acc-1", "acc-2"],
          hasApiKey: false,
        };
      }
      if (cmd === "detect_local_ai_clis") {
        return [];
      }
      if (cmd === "save_ai_settings") {
        const settings = args?.settings as Record<string, unknown>;
        return {
          ...settings,
          hasApiKey: true,
        };
      }
      return null;
    });

    const onNotice = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={currentMsg}
        body={null}
        accounts={[acc1, acc2, accUnauthorized]}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
        onNotice={onNotice}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ai-cli-selector")).toHaveTextContent("S Agent");
      expect(screen.getByTestId("s-agent-setup-card")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId("s-agent-setup-base-url"), {
      target: { value: "https://api.deepseek.com/v1" },
    });
    fireEvent.change(screen.getByTestId("s-agent-setup-model"), {
      target: { value: "deepseek-chat" },
    });
    fireEvent.change(screen.getByTestId("s-agent-setup-api-key"), {
      target: { value: "sk-test-secret-123" },
    });
    fireEvent.click(screen.getByTestId("s-agent-setup-save"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "save_ai_settings",
        expect.objectContaining({
          newApiKey: "sk-test-secret-123",
          settings: expect.objectContaining({
            enabled: true,
            apiBaseUrl: "https://api.deepseek.com/v1",
            apiModel: "deepseek-chat",
            allowedAccountIds: ["acc-1", "acc-2"],
          }),
        }),
      );
      expect(screen.queryByTestId("s-agent-setup-card")).toBeNull();
    });

    // 确保 API Key 绝未写入 localStorage
    const dumped = JSON.stringify(window.localStorage);
    expect(dumped).not.toContain("sk-test-secret-123");
    expect(onNotice).toHaveBeenCalled();
  });

  it("查询范围选择器与实时披露文案准确联动，仅列出已授权账号，且引用原信芯片可跳转", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return {
          enabled: true,
          provider: "custom_api",
          cliCommand: "",
          apiBaseUrl: "https://api.openai.com/v1",
          apiModel: "gpt-4o-mini",
          allowedAccountIds: ["acc-1", "acc-2"],
          hasApiKey: true,
        };
      }
      if (cmd === "detect_local_ai_clis") return [];
      if (cmd === "run_s_agent_turn") {
        return {
          reply: "已找到 1 封相关发票邮件，**回复状态未知**（已发送尚未同步）。",
          modelUsed: "gpt-4o-mini",
          authorizedAccounts: [{ id: "acc-2", email: "finance@corp.com" }],
          traceSteps: ["跨 1 个已授权邮箱搜索「发票」命中 1 封"],
          referencedMessages: [
            {
              accountId: "acc-2",
              accountEmail: "finance@corp.com",
              folderId: "f-fin-inbox",
              folderName: "收件箱",
              uid: 88,
              subject: "2026-01 电子发票",
              from: "billing@cloud.com",
              dateSent: 1_700_000_000_000,
            },
          ],
          actions: [],
          approvalMode: "read_only",
          scope: "selected_accounts",
        };
      }
      return null;
    });

    const onJump = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={currentMsg}
        body={null}
        accounts={[acc1, acc2, accUnauthorized]}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
        onJumpToMessage={onJump}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("s-agent-scope-disclosure")).toHaveTextContent(
        "本次将仅查询已授权的 2 个邮箱 · 仅观察模式",
      );
    });

    // 切换当前邮件
    fireEvent.click(screen.getByTestId("s-agent-scope-current_message"));
    expect(screen.getByTestId("s-agent-scope-disclosure")).toHaveTextContent(
      "本次将仅查询当前打开邮件 · 仅观察模式",
    );

    // 切换指定账号并仅勾选 acc-2，未授权的 acc-3 不应出现
    fireEvent.click(screen.getByTestId("s-agent-scope-selected_accounts"));
    const popover = screen.getByTestId("s-agent-accounts-popover");
    expect(popover).toHaveTextContent("work@corp.com");
    expect(popover).toHaveTextContent("finance@corp.com");
    expect(popover).not.toHaveTextContent("private@personal.com");

    const checkboxes = popover.querySelectorAll("input[type='checkbox']");
    fireEvent.click(checkboxes[1]!);
    expect(screen.getByTestId("s-agent-scope-disclosure")).toHaveTextContent(
      "本次将仅查询指定的 1 个已授权邮箱 · 仅观察模式",
    );

    // 发送请求验证透传范围与 selectedAccountIds
    const input = screen.getByTestId("ai-chat-input");
    fireEvent.change(input, { target: { value: "帮我查发票邮件是否回复" } });
    fireEvent.click(screen.getByTestId("ai-chat-send"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "run_s_agent_turn",
        expect.objectContaining({
          request: expect.objectContaining({
            scope: "selected_accounts",
            selectedAccountIds: ["acc-2"],
            approvalMode: "read_only",
          }),
        }),
      );
      expect(screen.getByTestId("s-agent-ref-chip")).toBeInTheDocument();
    });

    expect(screen.getByTestId("s-agent-ref-chip")).toHaveTextContent("finance@corp.com");
    expect(screen.getByTestId("s-agent-ref-chip")).toHaveTextContent("2026-01 电子发票");

    fireEvent.click(screen.getByTestId("s-agent-open-ref-btn"));
    expect(onJump).toHaveBeenCalledWith({
      accountId: "acc-2",
      folderId: "f-fin-inbox",
      uid: 88,
    });
  });

  it("分级权限 UI：仅观察拦截并支持切到逐次确认；逐次确认点击确认后执行并支持撤销", async () => {
    window.localStorage.setItem(
      "smail.ai.composer_prefs.v1",
      JSON.stringify({ engineOverride: "s_agent", approvalMode: "read_only" }),
    );

    let callTurn = 0;
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") {
        return {
          enabled: true,
          provider: "custom_api",
          cliCommand: "",
          apiBaseUrl: "https://api.openai.com/v1",
          apiModel: "gpt-4o-mini",
          allowedAccountIds: ["acc-1"],
          hasApiKey: true,
        };
      }
      if (cmd === "detect_local_ai_clis") return [];
      if (cmd === "run_s_agent_turn") {
        callTurn += 1;
        if (callTurn === 1) {
          return {
            reply: "当前为仅观察模式，未能标记已读。",
            modelUsed: "gpt-4o-mini",
            authorizedAccounts: [{ id: "acc-1", email: "work@corp.com" }],
            traceSteps: [],
            referencedMessages: [],
            actions: [
              {
                id: "act-ro-1",
                kind: "mark_read",
                accountId: "acc-1",
                accountEmail: "work@corp.com",
                title: "标记发票邮件已读",
                summary: "将 1 封邮件标记为已读",
                highRisk: false,
                status: "blocked_read_only",
                targets: [
                  {
                    accountId: "acc-1",
                    folderId: "f-inbox",
                    uid: 101,
                    subject: "本月发票核对",
                    from: "ap@vendor.com",
                  },
                ],
              },
            ],
            approvalMode: "read_only",
            scope: "all_authorized",
          };
        }
        return {
          reply: "已生成标记已读计划，请确认。",
          modelUsed: "gpt-4o-mini",
          authorizedAccounts: [{ id: "acc-1", email: "work@corp.com" }],
          traceSteps: [],
          referencedMessages: [],
          actions: [
            {
              id: "act-ask-1",
              kind: "mark_read",
              accountId: "acc-1",
              accountEmail: "work@corp.com",
              title: "标记 2 封邮件已读",
              summary: "将选中的邮件标记为已读",
              highRisk: false,
              status: "pending_confirmation",
              targets: [
                { accountId: "acc-1", folderId: "f-inbox", uid: 101, subject: "邮件 A", from: "a@x.com" },
                { accountId: "acc-1", folderId: "f-inbox", uid: 102, subject: "邮件 B", from: "b@x.com" },
              ],
            },
          ],
          approvalMode: "ask",
          scope: "all_authorized",
        };
      }
      if (cmd === "execute_s_agent_action") {
        const req = args?.request as Record<string, unknown>;
        if (req.kind === "mark_read") {
          return {
            actionId: "act-ask-1",
            kind: "mark_read",
            succeededCount: 1,
            failedCount: 1,
            failures: [{ target: "邮件 B", reason: "本地没有 UID 102 这封邮件" }],
            summary: "标记已读：成功 1 项，失败 1 项",
            refreshRequired: true,
            undoRequest: {
              actionId: "act-ask-1-undo",
              kind: "mark_unread",
              accountId: "acc-1",
              targets: [{ accountId: "acc-1", folderId: "f-inbox", uid: 101, subject: "邮件 A", from: "a@x.com" }],
              confirmedByUser: true,
              approvalMode: "full_allow",
            },
          };
        }
        return {
          actionId: "act-ask-1-undo",
          kind: "mark_unread",
          succeededCount: 1,
          failedCount: 0,
          failures: [],
          summary: "标记未读：成功 1 项，失败 0 项",
          refreshRequired: true,
          undoRequest: null,
        };
      }
      return null;
    });

    const onMailMutated = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={currentMsg}
        body={null}
        accounts={[acc1]}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
        onMailMutated={onMailMutated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ai-approval-selector")).toHaveTextContent("仅观察");
    });

    // 第一轮：仅观察拦截
    const input = screen.getByTestId("ai-chat-input");
    fireEvent.change(input, { target: { value: "把发票标已读" } });
    fireEvent.click(screen.getByTestId("ai-chat-send"));

    await waitFor(() => {
      expect(screen.getByTestId("s-agent-action-blocked")).toBeInTheDocument();
    });
    expect(screen.getByTestId("s-agent-action-blocked")).toHaveTextContent("未产生任何修改");

    // 快捷切换到「逐次确认」
    fireEvent.click(screen.getByTestId("s-agent-switch-ask-btn"));
    expect(screen.getByTestId("ai-approval-selector")).toHaveTextContent("逐次确认");

    // 第二轮：生成待确认卡片，点击确认前不会调用 execute_s_agent_action
    fireEvent.change(input, { target: { value: "请重新生成计划" } });
    fireEvent.click(screen.getByTestId("ai-chat-send"));

    await waitFor(() => {
      expect(screen.getByTestId("s-agent-confirm-action-btn")).toHaveTextContent("确认执行");
    });
    expect(invokeMock.mock.calls.filter((c) => c[0] === "execute_s_agent_action")).toHaveLength(0);

    // 点击确认执行 -> 显示部分失败报告（成功 1 项 / 失败 1 项）+ 失败明细 + 撤销按钮
    fireEvent.click(screen.getByTestId("s-agent-confirm-action-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("s-agent-action-result")).toHaveTextContent("成功 1 项 / 失败 1 项");
      expect(screen.getByTestId("s-agent-action-result")).toHaveTextContent("本地没有 UID 102 这封邮件");
      expect(onMailMutated).toHaveBeenCalledTimes(1);
    });

    // 点击撤销 -> 再次调用 execute_s_agent_action(mark_unread) 并刷新
    fireEvent.click(screen.getByTestId("s-agent-undo-action-btn"));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "execute_s_agent_action",
        expect.objectContaining({
          request: expect.objectContaining({
            kind: "mark_unread",
            confirmedByUser: true,
          }),
        }),
      );
      expect(onMailMutated).toHaveBeenCalledTimes(2);
    });
  });

  it("完全允许模式下：低风险动作自动生效并回调刷新与创建待办，但 send_email 仍强制弹出高风险预览卡片（含发件/收件/抄送/主题/正文/附件）", async () => {
    window.localStorage.setItem(
      "smail.ai.composer_prefs.v1",
      JSON.stringify({ engineOverride: "s_agent", approvalMode: "full_allow" }),
    );

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return {
          enabled: true,
          provider: "custom_api",
          cliCommand: "",
          apiBaseUrl: "https://api.openai.com/v1",
          apiModel: "gpt-4o-mini",
          allowedAccountIds: ["acc-1"],
          hasApiKey: true,
        };
      }
      if (cmd === "detect_local_ai_clis") return [];
      if (cmd === "run_s_agent_turn") {
        return {
          reply: "已自动标记已读并添加待办；正式发信需请您核对后确认。",
          modelUsed: "gpt-4o-mini",
          authorizedAccounts: [{ id: "acc-1", email: "work@corp.com" }],
          traceSteps: ["自动执行「标记已读」"],
          referencedMessages: [],
          actions: [
            {
              id: "act-low-1",
              kind: "mark_read",
              accountId: "acc-1",
              accountEmail: "work@corp.com",
              title: "自动标记已读",
              summary: "已自动处理",
              highRisk: false,
              status: "executed",
              targets: [
                { accountId: "acc-1", folderId: "f-inbox", uid: 101, subject: "本月发票核对", from: "ap@vendor.com" },
              ],
              execution: {
                actionId: "act-low-1",
                kind: "mark_read",
                succeededCount: 1,
                failedCount: 0,
                failures: [],
                summary: "已同步至服务器",
                refreshRequired: true,
              },
            },
            {
              id: "act-todo-1",
              kind: "create_todo",
              accountId: "acc-1",
              accountEmail: "work@corp.com",
              title: "核对供应商发票",
              summary: "周五前完成",
              highRisk: false,
              status: "auto_apply_frontend",
              todoTitle: "周五前核对发票",
              todoDueAt: "2026-02-06T10:00:00Z",
              targets: [
                { accountId: "acc-1", folderId: "f-inbox", uid: 101, subject: "本月发票核对", from: "ap@vendor.com" },
              ],
            },
            {
              id: "act-send-1",
              kind: "send_email",
              accountId: "acc-1",
              accountEmail: "work@corp.com",
              title: "发送确认回复",
              summary: "向供应商发送确认邮件",
              highRisk: true,
              status: "pending_confirmation",
              targets: [],
              compose: {
                to: ["ap@vendor.com"],
                cc: ["cfo@corp.com"],
                bcc: [],
                subject: "Re: 本月发票核对",
                bodyText: "发票金额已核对无误，本周内安排付款。",
                attachments: ["invoice-signed.pdf"],
              },
            },
          ],
          approvalMode: "full_allow",
          scope: "all_authorized",
        };
      }
      if (cmd === "execute_s_agent_action") {
        return {
          actionId: "act-send-1",
          kind: "send_email",
          succeededCount: 1,
          failedCount: 0,
          failures: [],
          summary: "服务器已确认接受",
          refreshRequired: true,
          sendState: "sent",
        };
      }
      return null;
    });

    const onMailMutated = vi.fn();
    const onAddTodo = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={currentMsg}
        body={null}
        accounts={[acc1]}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
        onMailMutated={onMailMutated}
        onAddTodoFromAgent={onAddTodo}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ai-approval-selector")).toHaveTextContent("完全允许");
    });

    const input = screen.getByTestId("ai-chat-input");
    fireEvent.change(input, { target: { value: "帮我处理这封发票并回复确认" } });
    fireEvent.click(screen.getByTestId("ai-chat-send"));

    await waitFor(() => {
      expect(onMailMutated).toHaveBeenCalledTimes(1);
      expect(onAddTodo).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "周五前核对发票",
          accountId: "acc-1",
          uid: 101,
        }),
      );
      expect(screen.getByTestId("s-agent-high-risk-card")).toBeInTheDocument();
    });

    // 发信高风险预览卡片必须完整展示 6 项核对字段
    const preview = screen.getByTestId("s-agent-compose-preview");
    expect(preview).toHaveTextContent("work@corp.com");
    expect(preview).toHaveTextContent("ap@vendor.com");
    expect(preview).toHaveTextContent("cfo@corp.com");
    expect(preview).toHaveTextContent("Re: 本月发票核对");
    expect(preview).toHaveTextContent("发票金额已核对无误，本周内安排付款。");
    expect(preview).toHaveTextContent("invoice-signed.pdf");

    // 确认前绝未自动调用 send
    expect(invokeMock.mock.calls.filter((c) => c[0] === "execute_s_agent_action")).toHaveLength(0);

    const confirmBtn = screen.getByTestId("s-agent-confirm-action-btn");
    expect(confirmBtn).toHaveTextContent("核对无误，确认执行");
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "execute_s_agent_action",
        expect.objectContaining({
          request: expect.objectContaining({
            actionId: "act-send-1",
            kind: "send_email",
            confirmedByUser: true,
          }),
        }),
      );
      expect(onMailMutated).toHaveBeenCalledTimes(2);
    });
  });
});
