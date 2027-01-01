import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AiSidebar from "../components/AiSidebar";
import GeneralPanel from "../components/GeneralPanel";
import {
  isSafeMarkdownUrl,
  markdownToPlainReply,
  markdownToSafeReplyHtml,
  renderMarkdownNodes,
} from "../markdown";
import {
  defaultHoldShortcutEnabled,
  HOLD_SHORTCUT_ENABLED_KEY,
  loadHoldShortcutEnabled,
  saveHoldShortcutEnabled,
} from "../shortcutsPlatform";
import { makeMessage } from "../test/fixtures";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  "platform",
);

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, "platform", {
    value: platform,
    configurable: true,
  });
}

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (originalPlatformDescriptor) {
    Object.defineProperty(window.navigator, "platform", originalPlatformDescriptor);
  }
});

describe("Issue #90：安全 Markdown 渲染与「放入回复」格式转换", () => {
  it("固定样例 **今天要做的事**\\n\\n- 确认会议时间\\n- 回复报价 渲染出 <strong> 与 <ul><li>", () => {
    const sample = "**今天要做的事**\n\n- 确认会议时间\n- 回复报价";
    const { container } = render(<div>{renderMarkdownNodes(sample)}</div>);

    const strong = container.querySelector("strong");
    expect(strong).not.toBeNull();
    expect(strong).toHaveTextContent("今天要做的事");

    const ul = container.querySelector("ul");
    expect(ul).not.toBeNull();
    const items = Array.from(ul?.querySelectorAll("li") ?? []).map((li) => li.textContent);
    expect(items).toEqual(["确认会议时间", "回复报价"]);

    expect(container.textContent).not.toContain("**");
  });

  it("支持标题、粗斜体、行内代码、有序列表、引用块、代码块与表格", () => {
    const md = [
      "## 摘要",
      "",
      "使用 __加粗__、*斜体* 和 `code_val`。",
      "",
      "1. 第一步",
      "2. 第二步",
      "",
      "> 引用说明",
      "",
      "```ts",
      "const msg = '**不要解析** <script>alert(1)</script>';",
      "```",
      "",
      "| 项目 | 状态 |",
      "| --- | --- |",
      "| 报价 | 已确认 |",
    ].join("\n");

    const { container } = render(<div>{renderMarkdownNodes(md)}</div>);
    expect(container.querySelector("h2")).toHaveTextContent("摘要");
    expect(container.querySelector("strong")).toHaveTextContent("加粗");
    expect(container.querySelector("em")).toHaveTextContent("斜体");
    expect(container.querySelector(".ai-md-inline-code")).toHaveTextContent("code_val");
    expect(container.querySelector("ol")?.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector("blockquote")).toHaveTextContent("引用说明");
    // 代码块原文保留，不解析 ** 也不执行脚本
    const preCode = container.querySelector("pre code");
    expect(preCode?.textContent).toBe("const msg = '**不要解析** <script>alert(1)</script>';");
    expect(container.querySelector("script")).toBeNull();
    // 表格结构与横向滚动容器
    expect(container.querySelector(".ai-md-table-wrap table")).not.toBeNull();
    expect(container.querySelector("td")).toHaveTextContent("报价");
  });

  it("严格拦截 XSS、原始 HTML 标签、外部图片与危险协议链接", () => {
    expect(isSafeMarkdownUrl("https://example.com")).toBe("https://example.com");
    expect(isSafeMarkdownUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(isSafeMarkdownUrl("mailto:test@example.com")).toBe("mailto:test@example.com");
    expect(isSafeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(isSafeMarkdownUrl("java\tscript:alert(1)")).toBeNull();
    expect(isSafeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(isSafeMarkdownUrl("vbscript:msgbox(1)")).toBeNull();

    const hostile = [
      "<script>window.__xss = 1</script>",
      "<img src=x onerror=alert(1)>",
      "<iframe src='https://evil.test'></iframe>",
      "[安全](https://example.com) [邮箱](mailto:hi@example.com)",
      "[坏链](javascript:alert(1)) [数据链](data:text/html,hi) ![外图](https://evil.test/a.png)",
    ].join("\n\n");

    const { container } = render(<div>{renderMarkdownNodes(hostile)}</div>);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toContain("<script>window.__xss = 1</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.textContent).toContain("坏链");
    expect(container.textContent).toContain("[图片：外图]");

    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "https://example.com");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(links[1]).toHaveAttribute("href", "mailto:hi@example.com");
  });

  it("markdownToPlainReply 剥离源码标记且不含成对 **，markdownToSafeReplyHtml 仅输出白名单标签", () => {
    const sample =
      "**今天要做的事**\n\n- 确认会议时间\n- 回复报价\n\n> 备注\n\n```\nline **raw**\n```";
    const plain = markdownToPlainReply(sample);
    expect(plain).toContain("今天要做的事");
    expect(plain).toContain("- 确认会议时间");
    expect(plain).toContain("- 回复报价");
    expect(plain).toContain("备注");
    expect(plain).toContain("line **raw**");
    // 标题外的成对 ** 已完全剥离
    expect(plain.startsWith("**")).toBe(false);
    expect(plain).not.toContain("**今天要做的事**");

    const safeHtml = markdownToSafeReplyHtml(
      "**标题**\n\n- 一\n- 二\n\n<script>alert(1)</script>",
    );
    expect(safeHtml).toContain("<strong>标题</strong>");
    expect(safeHtml).toContain("<ul><li>一</li><li>二</li></ul>");
    expect(safeHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(safeHtml).not.toContain("<script>");
  });
});

describe("Issue #98：AI 助手对话层次、状态记录、权限提示与停止生成", () => {
  const sampleMsg = makeMessage({
    id: "m-98",
    uid: 98,
    subject: "报价确认",
    from: [{ name: "Client", email: "client@corp.com" }],
  });

  it("用户消息右气泡、助手回复左无外框，普通问答「放入回复」不误高亮且传递纯文本不含 **", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return { enabled: true, provider: "local_cli", cliCommand: "codex" };
      }
      return {
        output: "**今天要做的事**\n\n- 确认会议时间\n- 回复报价",
        modelOrCli: "codex",
      };
    });

    const onInsert = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={sampleMsg}
        body={null}
        onInsertReply={onInsert}
        onOpenAiSettings={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ai-model-status")).toHaveTextContent("CLI · codex");
    });

    const input = screen.getByTestId("ai-chat-input");
    fireEvent.change(input, { target: { value: "你好" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    await waitFor(() => {
      expect(screen.getByTestId("ai-turn-assistant")).toBeInTheDocument();
    });

    // 用户消息使用右对齐气泡容器
    const userTurn = screen.getByTestId("ai-turn-user");
    expect(userTurn).toHaveClass("ai-msg-row-user");
    expect(userTurn.querySelector(".ai-msg-user")).toHaveTextContent("你好");

    // 助手消息直接落在左对齐无外框容器
    const assistantTurn = screen.getByTestId("ai-turn-assistant");
    expect(assistantTurn).toHaveClass("ai-msg-row-assistant");
    expect(assistantTurn.querySelector("strong")).toHaveTextContent("今天要做的事");
    expect(assistantTurn.querySelectorAll("ul li")).toHaveLength(2);

    // 可折叠记录默认收起
    const traceToggle = screen.getByTestId("ai-trace-toggle");
    expect(traceToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(traceToggle);
    expect(traceToggle).toHaveAttribute("aria-expanded", "true");

    // 普通问答的「放入回复」为次要按钮
    const insertBtn = screen.getByTestId("ai-insert-reply-btn");
    expect(insertBtn).toHaveAttribute("data-primary-hint", "false");
    fireEvent.click(insertBtn);
    expect(onInsert).toHaveBeenCalledTimes(1);
    const inserted = onInsert.mock.calls[0]?.[0] as string;
    expect(inserted).toContain("今天要做的事");
    expect(inserted).not.toContain("**");
  });

  it("权限错误显示轻量行内提示 + 「去授权」按钮", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return { enabled: true, provider: "local_cli", cliCommand: "codex" };
      }
      throw new Error("当前邮箱账号未在「设置 → AI → 安全」中授权访问。");
    });

    const onOpenSettings = vi.fn();
    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={sampleMsg}
        body={null}
        onInsertReply={() => {}}
        onOpenAiSettings={onOpenSettings}
      />,
    );

    fireEvent.click(screen.getByTestId("ai-quick-summarize"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-turn-error")).toBeInTheDocument();
    });

    const cta = screen.getByTestId("ai-error-cta");
    expect(cta).toHaveTextContent("去授权");
    fireEvent.click(cta);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("生成中显示耗时与「停止」按钮，点击停止后忽略迟到返回", async () => {
    let resolveTask: ((val: { output: string; modelOrCli: string }) => void) | null = null;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_ai_settings") {
        return Promise.resolve({ enabled: true, provider: "local_cli", cliCommand: "codex" });
      }
      return new Promise<{ output: string; modelOrCli: string }>((resolve) => {
        resolveTask = resolve;
      });
    });

    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={sampleMsg}
        body={null}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ai-model-status")).toHaveTextContent("CLI · codex");
    });

    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("ai-quick-draft-reply"));

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByTestId("ai-status-row")).toHaveTextContent("思考中");
    expect(screen.getByTestId("ai-status-row")).toHaveTextContent("1.2s");

    const stopBtn = screen.getByTestId("ai-chat-stop");
    expect(stopBtn).toHaveTextContent("停止");
    fireEvent.click(stopBtn);

    expect(screen.queryByTestId("ai-status-row")).toBeNull();
    expect(screen.getByTestId("ai-turn-assistant")).toHaveTextContent("已停止生成");

    // 迟到响应必须被忽略
    await act(async () => {
      resolveTask?.({ output: "迟到的内容", modelOrCli: "codex" });
      await Promise.resolve();
    });
    expect(screen.queryByText("迟到的内容")).toBeNull();
  });

  it("支持「新对话」清空并切回历史会话列表", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_ai_settings") {
        return { enabled: true, provider: "local_cli", cliCommand: "codex" };
      }
      return { output: "收到，我会处理。", modelOrCli: "codex" };
    });

    render(
      <AiSidebar
        open
        onClose={() => {}}
        accountId="acc-1"
        message={sampleMsg}
        body={null}
        onInsertReply={() => {}}
        onOpenAiSettings={() => {}}
      />,
    );

    const input = screen.getByTestId("ai-chat-input");
    fireEvent.change(input, { target: { value: "帮我查报价" } });
    fireEvent.click(screen.getByTestId("ai-chat-send"));

    await waitFor(() => {
      expect(screen.getByTestId("ai-turn-assistant")).toHaveTextContent("收到，我会处理。");
    });

    fireEvent.click(screen.getByTestId("ai-new-session-btn"));
    expect(screen.queryByTestId("ai-turn-assistant")).toBeNull();

    fireEvent.click(screen.getByTestId("ai-history-toggle-btn"));
    expect(screen.getByTestId("ai-history-panel")).toHaveTextContent("帮我查报价");

    fireEvent.click(screen.getByText("帮我查报价"));
    expect(screen.getByTestId("ai-turn-assistant")).toHaveTextContent("收到，我会处理。");
  });
});

describe("Issue #102：设置 → 通用中的长按修饰键速查开关", () => {
  it("macOS 默认关闭且展示避免系统浮层重叠说明；切换后持久化；Windows 默认开启", () => {
    setPlatform("MacIntel");
    expect(defaultHoldShortcutEnabled(true)).toBe(false);
    expect(loadHoldShortcutEnabled(true)).toBe(false);

    const { unmount } = render(<GeneralPanel />);
    const macSwitch = screen.getByTestId("hold-shortcut-switch");
    expect(macSwitch).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/避免与 macOS 系统长按 ⌘ 快捷键浮层重叠/)).toBeInTheDocument();

    fireEvent.click(macSwitch);
    expect(macSwitch).toHaveAttribute("aria-checked", "true");
    expect(window.localStorage.getItem(HOLD_SHORTCUT_ENABLED_KEY)).toBe("true");
    unmount();

    // 清除显式设置后切换到 Windows，默认应为开启
    window.localStorage.clear();
    setPlatform("Win32");
    expect(defaultHoldShortcutEnabled(false)).toBe(true);
    expect(loadHoldShortcutEnabled(false)).toBe(true);

    render(<GeneralPanel />);
    const winSwitch = screen.getByTestId("hold-shortcut-switch");
    expect(winSwitch).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/长按左 Alt 键/)).toBeInTheDocument();

    // 显式关闭后保持关闭
    act(() => {
      saveHoldShortcutEnabled(false);
    });
    expect(loadHoldShortcutEnabled(false)).toBe(false);
  });
});
