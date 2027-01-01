import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AiSettingsPanel, {
  type AiSettingsView,
  type DetectedAiCli,
} from "../components/AiSettingsPanel";
import { makeAccount } from "../test/fixtures";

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

function makeSettings(overrides: Partial<AiSettingsView> = {}): AiSettingsView {
  return {
    enabled: true,
    provider: "local_cli",
    cliCommand: "claude",
    apiBaseUrl: "https://api.openai.com/v1",
    apiModel: "gpt-4o-mini",
    allowedAccountIds: ["acc-1"],
    includeAttachments: false,
    consentAcknowledged: true,
    mcpEnabled: false,
    mcpPort: 0,
    mcpClients: [],
    hasApiKey: false,
    mcpRunning: false,
    mcpEndpoint: null,
    ...overrides,
  };
}

const SAMPLE_CLIS: DetectedAiCli[] = [
  {
    id: "codex",
    label: "Codex CLI",
    command: "codex",
    available: true,
    version: "codex 0.10.0",
    resolvedPath: "/opt/homebrew/bin/codex",
    defaultModel: "o3-mini",
  },
  {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    available: true,
    version: "claude 1.2.3",
    resolvedPath: "/usr/local/bin/claude",
    defaultModel: "claude-sonnet-4",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    available: false,
    version: null,
  },
];

describe("Issue #92：AI 设置分组、逐个状态区分与按钮旁就地测试反馈", () => {
  it("首屏摘要展示当前来源/模型/状态，且关闭总开关时隐藏 4 大分组", async () => {
    const acc = makeAccount({ id: "acc-1", email: "alice@example.com" });
    let current = makeSettings({ enabled: false });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") return current;
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      if (cmd === "save_ai_settings") {
        const next = (args?.settings ?? {}) as Partial<AiSettingsView>;
        current = { ...current, ...next };
        return current;
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-master-toggle")).toBeInTheDocument();
      expect(screen.getByTestId("mcp-master-toggle")).toBeInTheDocument();
    });

    // MCP 独立排在 AI 前面，默认关闭时隐藏 MCP 子配置
    const mcpBlock = screen.getByTestId("ai-section-mcp");
    const aiToggle = screen.getByTestId("ai-master-toggle");
    expect(
      mcpBlock.compareDocumentPosition(aiToggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByTestId("mcp-subsettings")).toBeNull();

    // AI 关闭时隐藏首屏摘要、今日简报、本机 Agent、自定义 API 与安全权限
    expect(screen.queryByTestId("ai-overview-summary")).toBeNull();
    expect(screen.queryByTestId("ai-section-auto-briefing")).toBeNull();
    expect(screen.queryByTestId("ai-section-agents")).toBeNull();
    expect(screen.queryByTestId("ai-section-provider")).toBeNull();
    expect(screen.queryByTestId("ai-section-security")).toBeNull();

    // 开启 AI 总开关后展示摘要、今日简报与各 AI 分组
    fireEvent.click(screen.getByTestId("ai-enabled-switch"));

    await waitFor(() => {
      expect(screen.getByTestId("ai-overview-summary")).toBeInTheDocument();
    });
    expect(screen.getByTestId("ai-overview-source")).toHaveTextContent(
      "本机 Agent · Claude Code",
    );
    expect(screen.getByTestId("ai-overview-model")).toHaveTextContent("claude");
    expect(screen.getByTestId("ai-overview-status")).toHaveTextContent(
      "已保存 · 未测试",
    );

    expect(screen.getByTestId("ai-section-auto-briefing")).toBeInTheDocument();
    expect(screen.getByTestId("ai-section-agents")).toBeInTheDocument();
    expect(screen.getByTestId("ai-section-provider")).toBeInTheDocument();
    expect(screen.getByTestId("ai-section-security")).toBeInTheDocument();
  });

  it("每个本机 Agent 独立卡片明确区分已启用、已检测到（未启用）与未安装，且自定义 CLI 默认折叠", async () => {
    const acc = makeAccount({ id: "acc-1", email: "alice@example.com" });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") return makeSettings({ cliCommand: "claude" });
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-agent-card-claude")).toBeInTheDocument();
    });

    const claudeCard = screen.getByTestId("ai-agent-card-claude");
    expect(claudeCard).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("ai-agent-badge-claude")).toHaveTextContent(
      "已启用（当前默认）",
    );
    expect(claudeCard).toHaveTextContent("claude 1.2.3");
    expect(claudeCard).toHaveTextContent("/usr/local/bin/claude");
    expect(claudeCard).toHaveTextContent("claude-sonnet-4");

    const codexCard = screen.getByTestId("ai-agent-card-codex");
    expect(codexCard).toHaveAttribute("data-active", "false");
    expect(screen.getByTestId("ai-agent-badge-codex")).toHaveTextContent(
      "已检测到（未启用）",
    );

    const geminiCard = screen.getByTestId("ai-agent-card-gemini");
    expect(geminiCard).toHaveAttribute("data-active", "false");
    expect(screen.getByTestId("ai-agent-badge-gemini")).toHaveTextContent("未安装");
    expect(screen.getByTestId("ai-agent-use-gemini")).toBeDisabled();
    expect(screen.getByTestId("ai-agent-test-gemini")).toBeDisabled();

    // 自定义 CLI 路径默认折叠
    const toggle = screen.getByTestId("ai-custom-cli-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("ai-cli-command-input")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("ai-cli-command-input")).toBeInTheDocument();
  });

  it("在 Agent 卡片内点击测试，结果直接就地渲染在该卡片按钮旁而非页面底部", async () => {
    const acc = makeAccount({ id: "acc-1", email: "alice@example.com" });
    let current = makeSettings({ cliCommand: "claude" });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") return current;
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      if (cmd === "save_ai_settings") {
        const next = (args?.settings ?? {}) as Partial<AiSettingsView>;
        current = { ...current, ...next };
        return current;
      }
      if (cmd === "test_ai_connection") {
        return {
          output: "响应正常",
          provider: current.provider,
          modelOrCli: current.cliCommand,
        };
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-agent-test-claude")).toBeInTheDocument();
    });

    // 测试当前默认 Claude Code
    fireEvent.click(screen.getByTestId("ai-agent-test-claude"));

    await waitFor(() => {
      const inlineResult = screen.getByTestId("ai-agent-test-result-claude");
      expect(inlineResult).toHaveTextContent("连接正常");
      expect(inlineResult).toHaveTextContent("ms");
    });
    // 确认结果在 claude 卡片内部，而不在整页底部 feedback 中
    expect(
      within(screen.getByTestId("ai-agent-card-claude")).getByTestId(
        "ai-agent-test-result-claude",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("ai-settings-feedback")).toBeNull();
    expect(screen.getByTestId("ai-overview-status")).toHaveTextContent("测试通过");

    // 测试非默认但已检测到的 Codex CLI，不改变当前默认显示
    fireEvent.click(screen.getByTestId("ai-agent-test-codex"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-agent-test-result-codex")).toHaveTextContent(
        "连接正常",
      );
    });
    expect(screen.getByTestId("ai-agent-card-claude")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByTestId("ai-agent-card-codex")).toHaveAttribute(
      "data-active",
      "false",
    );

    // 点击「设为默认」切换至 Codex CLI
    fireEvent.click(screen.getByTestId("ai-agent-use-codex"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-agent-card-codex")).toHaveAttribute(
        "data-active",
        "true",
      );
    });
    expect(screen.getByTestId("ai-overview-source")).toHaveTextContent(
      "本机 Agent · Codex CLI",
    );
  });

  it("自定义 API 仅显示密钥配置状态不回显明文，保存清空输入，并就地显示测试结果", async () => {
    const acc = makeAccount({ id: "acc-1", email: "alice@example.com" });
    let current = makeSettings({
      provider: "local_cli",
      cliCommand: "claude",
      hasApiKey: false,
    });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") return current;
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      if (cmd === "fetch_ai_models") return ["gpt-4o-mini", "gpt-4.1"];
      if (cmd === "save_ai_settings") {
        const next = (args?.settings ?? {}) as Partial<AiSettingsView>;
        const newKey = args?.newApiKey as string | null | undefined;
        const clearKey = Boolean(args?.clearApiKey);
        current = {
          ...current,
          ...next,
          hasApiKey: clearKey ? false : newKey ? true : current.hasApiKey,
        };
        return current;
      }
      if (cmd === "test_ai_connection") {
        throw new Error("401 Unauthorized");
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-section-provider")).toBeInTheDocument();
    });

    expect(screen.getByTestId("ai-api-key-status")).toHaveTextContent("未配置");

    // 输入新密钥，有未保存修改时点测试给出就地提示
    const keyInput = screen.getByTestId("ai-api-key-input");
    fireEvent.change(keyInput, { target: { value: "sk-test-secret-123" } });
    fireEvent.click(screen.getByTestId("ai-test-btn"));
    expect(screen.getByTestId("ai-api-test-result")).toHaveTextContent(
      "有未保存修改",
    );

    // 拉取模型后可从下拉选择
    fireEvent.click(screen.getByTestId("ai-fetch-models-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-model-select")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId("ai-model-select"), {
      target: { value: "gpt-4.1" },
    });
    expect(screen.getByTestId("ai-model-input")).toHaveValue("gpt-4.1");

    // 保存并设为默认：输入框收起且不回显明文，仅显示钥匙串状态
    fireEvent.click(screen.getByTestId("ai-save-api-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-api-key-status")).toHaveTextContent(
        "已存入系统钥匙串",
      );
    });
    expect(screen.queryByTestId("ai-api-key-input")).toBeNull();
    expect(screen.getByTestId("ai-section-provider")).not.toHaveTextContent(
      "sk-test-secret-123",
    );
    expect(screen.getByTestId("ai-overview-source")).toHaveTextContent("自定义 API");
    expect(screen.getByTestId("ai-overview-model")).toHaveTextContent("gpt-4.1");

    // 测试失败结果就地显示在自定义 API 分区按钮旁
    fireEvent.click(screen.getByTestId("ai-test-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-api-test-result")).toHaveTextContent(
        "401 Unauthorized",
      );
    });
    expect(screen.getByTestId("ai-overview-status")).toHaveTextContent("测试失败");

    // 清除密钥后状态回到未配置
    fireEvent.click(screen.getByTestId("ai-clear-api-key-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-api-key-status")).toHaveTextContent("未配置");
    });
    expect(screen.getByTestId("ai-overview-status")).toHaveTextContent("未配置");
  });

  it("安全与邮箱权限支持逐个勾选邮箱并显示已授权数量与附件开关", async () => {
    const acc1 = makeAccount({ id: "acc-1", email: "work@example.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "personal@example.com" });
    let current = makeSettings({
      allowedAccountIds: ["acc-1"],
      includeAttachments: false,
    });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") return current;
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      if (cmd === "save_ai_settings") {
        const next = (args?.settings ?? {}) as Partial<AiSettingsView>;
        current = { ...current, ...next };
        return current;
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc1, acc2]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-section-security")).toBeInTheDocument();
    });

    const security = screen.getByTestId("ai-section-security");
    expect(security).toHaveTextContent("已授权 1 / 2 个邮箱");

    const checkboxes = within(security).getAllByRole("checkbox");
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).not.toBeChecked();

    fireEvent.click(checkboxes[1]!);
    await waitFor(() => {
      expect(security).toHaveTextContent("已授权 2 / 2 个邮箱");
    });

    const attachSwitch = screen.getByTestId("ai-include-attachments-switch");
    expect(attachSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(attachSwitch);
    await waitFor(() => {
      expect(attachSwitch).toHaveAttribute("aria-checked", "true");
    });
  });
});
