import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AiSettingsPanel, {
  type AiSettingsView,
  type DetectedAiCli,
} from "../components/AiSettingsPanel";
import BriefingPinnedCard from "../components/BriefingPinnedCard";
import HomeBriefingModal from "../components/HomeBriefingModal";
import TodoModal from "../components/TodoModal";
import {
  BRIEFING_CACHE_KEY,
  BRIEFING_LAST_POPUP_DATE_KEY,
  BRIEFING_PREFS_KEY,
  computeBriefingSnapshot,
  ensureDailyRollover,
  getBriefingSnapshot,
  getLocalDateKey,
  loadBriefingPrefs,
  markBriefingPopupShown,
  refreshBriefing,
  resetBriefingCacheForTests,
  scheduleDebouncedBriefingRefresh,
  setBriefingSnapshot,
  shouldAutoPopupBriefing,
  updateBriefingPrefs,
  type BriefingBackendResponse,
} from "../briefingEngine";
import {
  findMatchingBriefingTodo,
  loadTodos,
  saveTodos,
  upsertBriefingTodo,
  type MailTodo,
} from "../todoAndContacts";
import { makeAccount, makeMessage } from "../test/fixtures";
import { FLAG_SEEN } from "../types";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const SAMPLE_CLIS: DetectedAiCli[] = [
  {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    available: true,
    version: "1.0.0",
    resolvedPath: "/usr/local/bin/claude",
  },
];

function makeAiSettings(overrides: Partial<AiSettingsView> = {}): AiSettingsView {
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

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
  window.localStorage.clear();
  resetBriefingCacheForTests();
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Issue #89：自动今日简报、置顶收件箱卡片与待办双向联动", () => {
  it("设置开关独立持久化，AI 总开关关闭时禁用置灰，开启自动简报立即触发后台汇总", async () => {
    const acc = makeAccount({ id: "acc-1", email: "work@example.com" });
    let settings = makeAiSettings({ enabled: false });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_ai_settings") return settings;
      if (cmd === "detect_local_ai_clis") return SAMPLE_CLIS;
      if (cmd === "save_ai_settings") {
        const next = (args?.settings ?? {}) as Partial<AiSettingsView>;
        settings = { ...settings, ...next };
        return settings;
      }
      if (cmd === "list_briefing_messages") {
        const resp: BriefingBackendResponse = {
          messages: [
            makeMessage({
              id: "m-today",
              accountId: "acc-1",
              subject: "请确认今天下午的评审会议？",
              from: [{ name: "Alice", email: "alice@example.com" }],
              dateSent: Date.now(),
              flags: 0,
            }),
          ],
          coveredAccountIds: ["acc-1"],
          unsyncedAccountIds: [],
          excludedUnauthorizedCount: 0,
          totalScanned: 1,
          usingAllLocalAccounts: false,
        };
        return resp;
      }
      return null;
    });

    render(<AiSettingsPanel accounts={[acc]} />);
    await waitFor(() => {
      expect(screen.getByTestId("ai-enabled-switch")).toBeInTheDocument();
    });

    // AI 总开关关闭时，今日简报配置整体隐藏
    expect(screen.queryByTestId("ai-section-auto-briefing")).toBeNull();
    expect(screen.queryByTestId("ai-auto-briefing-toggle")).toBeNull();

    // 开启 AI 总开关后显示今日简报开关；未开启自动简报时隐藏「每日首次弹出」子开关
    fireEvent.click(screen.getByTestId("ai-enabled-switch"));
    await waitFor(() => {
      expect(screen.getByTestId("ai-auto-briefing-toggle")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("ai-auto-briefing-popup-toggle")).toBeNull();

    // 开启自动简报 -> 持久化到 smail.briefing.prefs.v1 并立即触发 list_briefing_messages
    fireEvent.click(screen.getByTestId("ai-auto-briefing-toggle"));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "list_briefing_messages",
        expect.objectContaining({
          request: expect.objectContaining({ limitPerAccount: 120 }),
        }),
      );
    });
    expect(loadBriefingPrefs().enabled).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(BRIEFING_PREFS_KEY) ?? "{}").enabled).toBe(
      true,
    );

    // 开启每日首次弹出子开关
    expect(screen.getByTestId("ai-auto-briefing-popup-toggle")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("ai-auto-briefing-popup-toggle"));
    expect(loadBriefingPrefs().firstOpenPopup).toBe(true);

    // 关闭自动简报开关 -> 子开关再次隐藏
    fireEvent.click(screen.getByTestId("ai-auto-briefing-toggle"));
    expect(loadBriefingPrefs().enabled).toBe(false);
    expect(screen.queryByTestId("ai-auto-briefing-popup-toggle")).toBeNull();
  });

  it("引擎支持冷启动缓存恢复、跨日滚动重置、失败保留旧结果、同步防抖与每日首次弹窗", async () => {
    const today = new Date();
    const todayKey = getLocalDateKey(today);
    const yesterday = new Date(today.getTime() - 86_400_000);
    const yesterdayKey = getLocalDateKey(yesterday);

    const acc = makeAccount({ id: "acc-1", email: "me@example.com" });
    const msg = makeMessage({
      id: "m-1",
      accountId: "acc-1",
      subject: "请回复合同确认？",
      from: [{ name: "Bob", email: "bob@partner.com" }],
      dateSent: today.getTime(),
      flags: FLAG_SEEN, // 已读仍纳入需回复
    });

    // 1. 写入今日快照，成功刷新失败时应保留旧条目并写入 lastError
    const seedSnapshot = computeBriefingSnapshot({
      messages: [msg],
      todos: [],
      accounts: [acc],
      currentAccountId: "acc-1",
      timeRange: "today",
      accountScope: "all_authorized",
      coveredAccountIds: ["acc-1"],
      now: today,
    });
    setBriefingSnapshot(seedSnapshot);
    expect(window.localStorage.getItem(BRIEFING_CACHE_KEY)).toContain(todayKey);

    invokeMock.mockRejectedValueOnce(new Error("网络暂时不可用"));
    const afterErr = await refreshBriefing({
      accounts: [acc],
      todos: [],
      currentAccountId: "acc-1",
      now: today,
    });
    expect(afterErr.lastError).toBe("网络暂时不可用");
    expect(afterErr.needReply).toHaveLength(1);
    expect(afterErr.needReply[0]?.messageId).toBe("m-1");

    // 2. 跨日滚动：昨天快照会被重置为 null
    setBriefingSnapshot({
      ...seedSnapshot,
      dateKey: yesterdayKey,
    });
    const rolled = ensureDailyRollover(today);
    expect(rolled).toBe(true);
    expect(getBriefingSnapshot(today)).toBeNull();

    // 3. 每日首次打开弹窗判定：同一本地日期最多一次
    const prefs = updateBriefingPrefs({ enabled: true, firstOpenPopup: true });
    expect(shouldAutoPopupBriefing(false, prefs, today)).toBe(false);
    expect(shouldAutoPopupBriefing(true, prefs, today)).toBe(true);
    markBriefingPopupShown(todayKey);
    expect(window.localStorage.getItem(BRIEFING_LAST_POPUP_DATE_KEY)).toBe(todayKey);
    expect(shouldAutoPopupBriefing(true, prefs, today)).toBe(false);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    expect(shouldAutoPopupBriefing(true, prefs, tomorrow)).toBe(true);

    // 4. 同步防抖合批：1200ms 内连续 3 次只触发 1 次刷新
    vi.useFakeTimers();
    const runner = vi.fn();
    scheduleDebouncedBriefingRefresh(runner, 1200);
    scheduleDebouncedBriefingRefresh(runner, 1200);
    scheduleDebouncedBriefingRefresh(runner, 1200);
    vi.advanceTimersByTime(1199);
    expect(runner).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("置顶卡片支持折叠持久化、错误重试保留旧数据、账号徽标与原信跳转", () => {
    const acc1 = makeAccount({ id: "acc-1", email: "work@corp.com", displayName: "工作" });
    const acc2 = makeAccount({ id: "acc-2", email: "life@163.com", displayName: "个人" });
    const now = Date.now();
    const replyMsg = makeMessage({
      id: "m-reply",
      accountId: "acc-1",
      folderId: "f-inbox-1",
      uid: 11,
      subject: "请确认发布排期？",
      from: [{ name: "Leader", email: "lead@corp.com" }],
      dateSent: now,
      flags: 0,
    });
    const alertMsg = makeMessage({
      id: "m-alert",
      accountId: "acc-2",
      folderId: "f-inbox-2",
      uid: 22,
      subject: "您的订单已付款成功",
      from: [{ name: "Shop", email: "order@shop.com" }],
      dateSent: now,
      flags: 0,
    });
    const dueTodo: MailTodo = {
      id: "todo-due-1",
      messageId: "m-due",
      accountId: "acc-1",
      folderId: "f-inbox-1",
      uid: 33,
      title: "提交月度报表",
      sender: "Finance",
      done: false,
      createdAt: now - 10_000,
      dueAt: now,
      kind: "todo",
    };

    const snapshot = {
      ...computeBriefingSnapshot({
        messages: [replyMsg, alertMsg],
        todos: [dueTodo],
        accounts: [acc1, acc2],
        currentAccountId: "acc-1",
        timeRange: "today",
        accountScope: "all_authorized",
        coveredAccountIds: ["acc-1", "acc-2"],
        unsyncedAccountIds: ["acc-3"],
        now: new Date(now),
      }),
      lastError: "临时同步超时",
    };

    const onRefresh = vi.fn();
    const onOpenFull = vi.fn();
    const onJump = vi.fn();
    const onToggle = vi.fn();

    render(
      <BriefingPinnedCard
        snapshot={snapshot}
        loading={false}
        todos={[dueTodo]}
        accounts={[acc1, acc2]}
        multiAccount
        onRefresh={onRefresh}
        onOpenFullModal={onOpenFull}
        onToggleItemDone={onToggle}
        onJumpToMessage={onJump}
      />,
    );

    expect(screen.getByTestId("briefing-pinned-counts")).toHaveTextContent(
      "需回复 1·今日到期 1·待跟进 1",
    );
    expect(screen.getByTestId("briefing-pinned-coverage")).toHaveTextContent(
      "今日 · 覆盖 2 个账号 · 共 2 封 · 1 个账号未同步",
    );
    // 错误提示可见，且上次条目仍然保留
    expect(screen.getByTestId("briefing-pinned-error")).toHaveTextContent("已保留上次结果");
    expect(screen.getByText("请确认发布排期？")).toBeInTheDocument();
    expect(screen.getByText("提交月度报表")).toBeInTheDocument();
    expect(screen.getByText("您的订单已付款成功")).toBeInTheDocument();
    expect(screen.getAllByText("工作").length).toBeGreaterThan(0);
    expect(screen.getByText("个人")).toBeInTheDocument();

    // 重试与完整简报入口
    fireEvent.click(screen.getByTestId("briefing-pinned-retry"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("briefing-pinned-open-modal"));
    expect(onOpenFull).toHaveBeenCalledTimes(1);

    // 原信跳转
    const replySection = screen.getByTestId("briefing-pinned-reply");
    fireEvent.click(within(replySection).getByRole("button", { name: /打开原信/ }));
    expect(onJump).toHaveBeenCalledWith({
      accountId: "acc-1",
      folderId: "f-inbox-1",
      uid: 11,
    });

    // 勾选完成回调
    fireEvent.click(screen.getByTestId("briefing-pinned-check-need_reply:m-reply"));
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "m-reply", kind: "need_reply" }),
      true,
    );

    // 折叠与持久化
    fireEvent.click(screen.getByTestId("briefing-pinned-toggle"));
    expect(screen.queryByTestId("briefing-pinned-body")).toBeNull();
    expect(window.localStorage.getItem("smail.briefing.collapsed.v1")).toBe("true");
  });

  it("upsertBriefingTodo 严格按 (messageId, itemKey ?? kind) 去重，且简报卡片与 TodoModal 双向实时同步", () => {
    const now = Date.now();
    const first = upsertBriefingTodo({
      messageId: "m-sync",
      accountId: "acc-1",
      folderId: "f-1",
      uid: 99,
      title: "回复客户报价",
      sender: "Alice",
      kind: "todo",
      itemKey: "need_reply",
      source: "briefing",
      dueAt: now,
      done: true,
    });
    expect(first).toHaveLength(1);
    expect(first[0]?.done).toBe(true);

    // 再次以同一 (messageId, itemKey) 更新，不应产生重复记录
    const second = upsertBriefingTodo({
      messageId: "m-sync",
      accountId: "acc-1",
      folderId: "f-1",
      uid: 99,
      title: "回复客户报价",
      sender: "Alice",
      kind: "todo",
      itemKey: "need_reply",
      source: "briefing",
      dueAt: now,
      done: false,
    });
    expect(second).toHaveLength(1);
    expect(second[0]?.done).toBe(false);
    expect(findMatchingBriefingTodo(loadTodos(), "m-sync", "need_reply", "todo")?.id).toBe(
      second[0]?.id,
    );

    // 不同 itemKey 允许并存
    const third = upsertBriefingTodo({
      messageId: "m-sync",
      accountId: "acc-1",
      folderId: "f-1",
      uid: 99,
      title: "回复客户报价",
      sender: "Alice",
      kind: "todo",
      itemKey: "follow_up",
      source: "briefing",
      dueAt: now,
      done: false,
    });
    expect(third).toHaveLength(2);

    // 验证在 TodoModal 中勾选完成会同步反映到 BriefingPinnedCard
    saveTodos([third[1]!]);
    const syncedTodos = loadTodos();
    const msg = makeMessage({
      id: "m-sync",
      accountId: "acc-1",
      folderId: "f-1",
      uid: 99,
      subject: "请确认回复客户报价？",
      from: [{ name: "Alice", email: "alice@client.com" }],
      dateSent: now,
      flags: FLAG_SEEN,
    });
    const snapshot = computeBriefingSnapshot({
      messages: [msg],
      todos: syncedTodos,
      accounts: [makeAccount({ id: "acc-1" })],
      currentAccountId: "acc-1",
      timeRange: "today",
      accountScope: "current",
      coveredAccountIds: ["acc-1"],
      now: new Date(now),
    });

    const { rerender } = render(
      <BriefingPinnedCard
        snapshot={snapshot}
        loading={false}
        todos={syncedTodos}
        accounts={[makeAccount({ id: "acc-1" })]}
        multiAccount={false}
        onRefresh={() => {}}
        onOpenFullModal={() => {}}
        onToggleItemDone={() => {}}
        onJumpToMessage={() => {}}
      />,
    );
    expect(screen.getByTestId("briefing-pinned-check-need_reply:m-sync")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    const toggledTodos = syncedTodos.map((t) => ({ ...t, done: true }));
    rerender(
      <BriefingPinnedCard
        snapshot={snapshot}
        loading={false}
        todos={toggledTodos}
        accounts={[makeAccount({ id: "acc-1" })]}
        multiAccount={false}
        onRefresh={() => {}}
        onOpenFullModal={() => {}}
        onToggleItemDone={() => {}}
        onJumpToMessage={() => {}}
      />,
    );
    expect(screen.getByTestId("briefing-pinned-check-need_reply:m-sync")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    cleanup();
    render(
      <TodoModal
        open
        onOpenChange={() => {}}
        todos={toggledTodos}
        onToggleDone={() => {}}
        onRemove={() => {}}
        onJumpToMessage={() => {}}
      />,
    );
    expect(screen.getByText(/已完成（1）/)).toBeInTheDocument();
  });

  it("HomeBriefingModal 默认今日（含已读与未读），支持昨天/近7天/全部历史/自定义日期与指定账号查询", async () => {
    const acc1 = makeAccount({ id: "acc-1", email: "a1@example.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "a2@example.com" });
    const now = Date.now();
    const todayMsg = makeMessage({
      id: "m-today-read",
      accountId: "acc-1",
      subject: "请确认今天的上线方案？",
      from: [{ name: "Dev", email: "dev@example.com" }],
      dateSent: now,
      flags: FLAG_SEEN,
    });
    const acc2Msg = makeMessage({
      id: "m-acc2-reply",
      accountId: "acc-2",
      subject: "麻烦审批采购预算？",
      from: [{ name: "Ops", email: "ops@example.com" }],
      dateSent: now,
      flags: 0,
    });

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd !== "list_briefing_messages") return null;
      const req = (args?.request ?? {}) as { accountIds?: string[] };
      const requested = req.accountIds ?? [];
      const msgs =
        requested.length === 0
          ? [todayMsg, acc2Msg]
          : [todayMsg, acc2Msg].filter((m) => requested.includes(m.accountId));
      const resp: BriefingBackendResponse = {
        messages: msgs,
        coveredAccountIds: Array.from(new Set(msgs.map((m) => m.accountId))),
        unsyncedAccountIds: [],
        excludedUnauthorizedCount: 1,
        totalScanned: msgs.length,
        usingAllLocalAccounts: false,
      };
      return resp;
    });

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        accountEmail="a1@example.com"
        accounts={[acc1, acc2]}
        messages={[]}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
      />,
    );

    // 默认今日 + 后端返回已读需回复消息 + 覆盖说明含排除未授权账号提示
    await waitFor(() => {
      expect(screen.getByText("请确认今天的上线方案？")).toBeInTheDocument();
    });
    expect(screen.getByTestId("briefing-range-today").className).toContain(
      "briefing-seg-btn-active",
    );
    expect(screen.getByTestId("briefing-coverage-bar")).toHaveTextContent(
      "1 个未授权已排除",
    );

    // 切换自定义日期
    fireEvent.click(screen.getByTestId("briefing-range-custom"));
    expect(screen.getByTestId("briefing-custom-dates")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("briefing-custom-start"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByTestId("briefing-custom-end"), {
      target: { value: "2026-01-07" },
    });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "list_briefing_messages",
        expect.objectContaining({
          request: expect.objectContaining({
            sinceMs: expect.any(Number),
            untilMs: expect.any(Number),
          }),
        }),
      );
    });

    // 切回今日并切换指定账号勾选 acc-2
    fireEvent.click(screen.getByTestId("briefing-range-today"));
    fireEvent.click(screen.getByTestId("briefing-scope-selected"));
    expect(screen.getByTestId("briefing-account-chips")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("briefing-account-chip-acc-2"));
    await waitFor(() => {
      expect(screen.getByText("麻烦审批采购预算？")).toBeInTheDocument();
    });

    // 切换昨天并等待请求收敛，避免未包裹的异步 state 更新
    fireEvent.click(screen.getByTestId("briefing-range-yesterday"));
    await waitFor(() => {
      expect(screen.getByTestId("briefing-coverage-bar")).toHaveTextContent("昨天");
      expect(screen.getByTestId("briefing-modal-refresh")).toHaveTextContent("刷新");
    });
  });

  it("新增样式严格遵循零硬编码色值与 Android WebView 83 兼容性约束", () => {
    const rawCss: string = readFileSync("src/styles/briefing.css", "utf8");
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
    expect(css).not.toContain("color-mix(");
    expect(css).not.toContain(":has(");
    expect(css).not.toMatch(/\binset\s*:/);
    expect(css).not.toMatch(/(?:^|[;\s])gap\s*:/);
  });
});
