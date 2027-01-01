import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AiSettingsPanel from "../components/AiSettingsPanel";
import AiSidebar from "../components/AiSidebar";
import HomeBriefingModal from "../components/HomeBriefingModal";
import {
  addSenderCategoryRule,
  classifyMessage,
  setManualCategoryOverride,
} from "../mailClassifier";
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

describe("第2类验收：AI 服务来源、本地 MCP、AI 侧栏、简报与智能分类（#14 #10 #11 #15 #16）", () => {
  it("#16：同域名下的订单、验证码与促销准确分开，且手动纠错永不被覆盖", () => {
    const order = makeMessage({
      id: "m-order",
      uid: 1,
      from: [{ name: null, email: "service@shop.com" }],
      subject: "您的订单 #88412 电子发票已开具",
      snippet: "如需退订通知请点击底部链接",
    });
    const otp = makeMessage({
      id: "m-otp",
      uid: 2,
      from: [{ name: null, email: "service@shop.com" }],
      subject: "安全提醒：您的登录验证码 394812",
      snippet: "5 分钟内有效",
    });
    const promo = makeMessage({
      id: "m-promo",
      uid: 3,
      from: [{ name: null, email: "service@shop.com" }],
      subject: "限时折扣：满减优惠券立减 200",
      snippet: "点击领取",
    });
    const plainWithUnsub = makeMessage({
      id: "m-personal",
      uid: 4,
      from: [{ name: "Alice", email: "alice@partner.com" }],
      subject: "Re: 周五方案确认",
      snippet: "收到，下午详聊。若不想再收到抄送可退订。",
    });

    expect(classifyMessage(order).category).toBe("transaction");
    expect(classifyMessage(otp).category).toBe("notification");
    expect(classifyMessage(promo).category).toBe("promotion");
    // 绝不因仅含退订字样就判为推广
    expect(classifyMessage(plainWithUnsub).category).toBe("personal");

    // 自定义发件人规则 + 手动覆盖优先级高于规则与启发式
    addSenderCategoryRule("service@shop.com", "subscription");
    expect(classifyMessage(promo).category).toBe("subscription");
    setManualCategoryOverride(promo.id, "personal");
    expect(classifyMessage(promo).category).toBe("personal");
    expect(classifyMessage(promo).source).toBe("manual");
  });

  it("#14 & #10：设置 → AI 支持切换来源、启动本地 MCP 服务并生成一次性客户端令牌", async () => {
    const acc = makeAccount({ id: "acc-1", email: "work@example.com" });
    const baseView = {
      enabled: false,
      provider: "local_cli",
      cliCommand: "codex",
      apiBaseUrl: "https://api.openai.com/v1",
      apiModel: "gpt-4o-mini",
      allowedAccountIds: ["acc-1"],
      includeAttachments: false,
      consentAcknowledged: false,
      mcpEnabled: false,
      mcpPort: 0,
      mcpClients: [],
      hasApiKey: false,
      mcpRunning: false,
      mcpEndpoint: null as string | null,
    };

    let currentView = { ...baseView };

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") return currentView;
      if (cmd === "detect_local_ai_clis") {
        return [
          {
            id: "codex",
            label: "Codex CLI",
            command: "codex",
            available: true,
            version: "codex 0.1.0",
          },
        ];
      }
      if (cmd === "start_mcp_server") {
        currentView = {
          ...currentView,
          mcpRunning: true,
          mcpEndpoint: "http://127.0.0.1:41234/mcp",
        };
        return "http://127.0.0.1:41234/mcp";
      }
      if (cmd === "create_mcp_client") {
        return {
          client: {
            id: "c1",
            name: "Codex",
            tokenHash: "abc",
            readonly: true,
            allowedAccountIds: ["acc-1"],
            createdAt: 1,
          },
          token: "smail_mcp_secret_once",
          endpoint: "http://127.0.0.1:41234/mcp",
          configSnippet: '{"mcpServers":{"smail":{"url":"http://127.0.0.1:41234/mcp"}}}',
          testCommand: "curl ...",
        };
      }
      if (cmd === "save_ai_settings") {
        currentView = { ...currentView, enabled: true };
        return currentView;
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-enabled-switch")).toBeInTheDocument();
      expect(screen.getByTestId("mcp-toggle-switch")).toBeInTheDocument();
    });
    // MCP 独立于 AI 总开关且位于前面；两者关闭状态下均隐藏各自子配置
    expect(screen.queryByTestId("mcp-subsettings")).toBeNull();
    expect(screen.queryByTestId("ai-provider-select")).toBeNull();
    expect(screen.queryByTestId("ai-section-auto-briefing")).toBeNull();

    // 可在不开启 AI 总开关的前提下独立开启本地 MCP 服务
    fireEvent.click(screen.getByTestId("mcp-toggle-switch"));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("start_mcp_server");
      expect(screen.getByTestId("mcp-create-client-btn")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("mcp-create-client-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("mcp-grant-box")).toBeInTheDocument();
    });

    // 再开启 AI 总开关后展示 AI 来源与今日简报配置
    fireEvent.click(screen.getByTestId("ai-enabled-switch"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-agent-card-codex")).toHaveTextContent(
        "已启用（当前默认）",
      );
      expect(screen.getByTestId("ai-section-auto-briefing")).toBeInTheDocument();
    });
  });

  it("#11：AI 侧栏显式展示引用邮件、调用总结并一键「放入回复」不自动发送", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return {
          enabled: true,
          provider: "local_cli",
          cliCommand: "codex",
        };
      }
      if (cmd === "detect_local_ai_clis") {
        return [];
      }
      return {
        output: "好的，周五下午 3 点参会没有问题，届时准时参加。",
        provider: "local_cli",
        modelOrCli: "codex",
      };
    });
    const onInsert = vi.fn();
    const msg = makeMessage({
      id: "m-1",
      uid: 10,
      subject: "周五项目同步会确认",
      from: [{ name: "Boss", email: "boss@example.com" }],
    });

    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={msg}
        body={{
          messageId: "m-1",
          textPlain: "请确认周五下午 3 点是否方便参会。",
          htmlSafe: null,
          charset: "utf-8",
          blockedRemoteImages: 0,
        }}
        onInsertReply={onInsert}
        onOpenAiSettings={() => {}}
      />,
    );

    expect(screen.getByTestId("ai-context-chip")).toHaveTextContent("周五项目同步会确认");
    fireEvent.click(screen.getByTestId("ai-quick-draft-reply"));

    await waitFor(() => {
      expect(screen.getByTestId("ai-insert-reply-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("ai-insert-reply-btn"));
    expect(onInsert).toHaveBeenCalledWith(
      "好的，周五下午 3 点参会没有问题，届时准时参加。",
    );
  });

  it("#15：今日简报汇总待回复与分类卡片，AI 已读不改服务器状态，点结论可定位原信", async () => {
    const onOpen = vi.fn();
    const onTodo = vi.fn();
    const msgs = [
      makeMessage({
        id: "m1",
        uid: 1,
        from: [{ name: "Client", email: "client@corp.com" }],
        subject: "请周五前确认报价",
        flags: 0,
      }),
      makeMessage({
        id: "m2",
        uid: 2,
        from: [{ name: "Mall", email: "store@mall.com" }],
        subject: "您的订单已发货",
        flags: 0,
      }),
    ];

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        messages={msgs}
        onOpenMessage={onOpen}
        onAddTodo={onTodo}
      />,
    );
    fireEvent.click(screen.getByTestId("briefing-range-all"));

    await waitFor(() => {
      expect(screen.getByTestId("briefing-count-reply")).toHaveTextContent("1");
    });
    expect(screen.getByTestId("briefing-count-important")).toHaveTextContent("1");

    // 切到「智能分类」页签操作 AI 已读标记（#99 双页签分工）
    fireEvent.click(screen.getByTestId("briefing-tab-classify"));
    fireEvent.click(screen.getByTestId("briefing-mark-ai-read-btn"));
    expect(screen.getByTestId("briefing-notice")).toHaveTextContent(
      "未改动服务器未读状态",
    );
    expect(screen.getByTestId("briefing-ai-read-filter")).toHaveTextContent(
      "AI 已读但我未看（2）",
    );

    // 回到「今日重点」直接点整行即可定位原信
    fireEvent.click(screen.getByTestId("briefing-tab-focus"));
    fireEvent.click(screen.getByText("请周五前确认报价"));
    expect(onOpen).toHaveBeenCalledWith(msgs[0]);
  });

  it("#15 & #99：传入 onNotice 时，简报 AI 已读提醒外抛给全局气泡且不渲染内部横条", async () => {
    const onNotice = vi.fn();
    const msgs = [
      makeMessage({
        id: "m1",
        uid: 1,
        from: [{ name: "Client", email: "client@corp.com" }],
        subject: "请周五前确认报价",
        flags: 0,
      }),
    ];

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        messages={msgs}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
        onNotice={onNotice}
      />,
    );
    fireEvent.click(screen.getByTestId("briefing-range-all"));

    fireEvent.click(screen.getByTestId("briefing-tab-classify"));
    fireEvent.click(screen.getByTestId("briefing-mark-ai-read-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("briefing-notice")).toBeNull();
    });
    expect(onNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "ok",
        text: expect.stringContaining("未改动服务器未读状态"),
      }),
    );
  });
});
