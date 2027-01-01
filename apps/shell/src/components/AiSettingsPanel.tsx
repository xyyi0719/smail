import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Info,
  KeyRound,
  Lock,
  Minus,
  PlugZap,
  RefreshCw,
  Robot,
  ShieldCheck,
  Sparkle,
  Trash2,
} from "./icons";
import type { Account } from "../types";
import { isAiMasterEnabled, setAiMasterEnabled } from "../aiMaster";
import { dismissToast, showToast } from "../toast";
import {
  cancelPendingBriefingRefresh,
  loadBriefingPrefs,
  refreshBriefing,
  subscribeBriefingPrefs,
  updateBriefingPrefs,
  type AutoBriefingPrefs,
} from "../briefingEngine";
import "../styles/ai-settings.css";

export type AiProviderKind = "local_cli" | "custom_api";

export interface McpClientRecord {
  id: string;
  name: string;
  tokenHash: string;
  readonly: boolean;
  allowedAccountIds: string[];
  createdAt: number;
}

export interface AiSettingsView {
  enabled: boolean;
  provider: AiProviderKind;
  cliCommand: string;
  apiBaseUrl: string;
  apiModel: string;
  allowedAccountIds: string[];
  includeAttachments: boolean;
  consentAcknowledged: boolean;
  mcpEnabled: boolean;
  mcpPort: number;
  mcpClients: McpClientRecord[];
  hasApiKey: boolean;
  mcpRunning: boolean;
  mcpEndpoint: string | null;
}

export interface DetectedAiCli {
  id: string;
  label: string;
  command: string;
  available: boolean;
  version: string | null;
  resolvedPath?: string | null;
  defaultModel?: string | null;
}

export interface McpClientGrantResult {
  client: McpClientRecord;
  token: string;
  endpoint: string;
  configSnippet: string;
  testCommand: string;
}

interface InlineTestResult {
  status: "ok" | "err" | "warn";
  text: string;
  elapsedMs?: number;
}

interface PersistableAiSettings {
  enabled: boolean;
  provider: AiProviderKind;
  cliCommand: string;
  apiBaseUrl: string;
  apiModel: string;
  allowedAccountIds: string[];
  includeAttachments: boolean;
  consentAcknowledged: boolean;
  mcpEnabled: boolean;
  mcpPort: number;
  mcpClients: McpClientRecord[];
}

const DEFAULT_VIEW: AiSettingsView = {
  enabled: false,
  provider: "local_cli",
  cliCommand: "",
  apiBaseUrl: "https://api.openai.com/v1",
  apiModel: "gpt-4o-mini",
  allowedAccountIds: [],
  includeAttachments: false,
  consentAcknowledged: false,
  mcpEnabled: false,
  mcpPort: 0,
  mcpClients: [],
  hasApiKey: false,
  mcpRunning: false,
  mcpEndpoint: null,
};

function toPersistable(view: AiSettingsView): PersistableAiSettings {
  return {
    enabled: view.enabled,
    provider: view.provider,
    cliCommand: view.cliCommand,
    apiBaseUrl: view.apiBaseUrl,
    apiModel: view.apiModel,
    allowedAccountIds: view.allowedAccountIds,
    includeAttachments: view.includeAttachments,
    consentAcknowledged: view.consentAcknowledged,
    mcpEnabled: view.mcpEnabled,
    mcpPort: view.mcpPort,
    mcpClients: view.mcpClients,
  };
}

function formatElapsed(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function agentTestKey(command: string): string {
  return `agent:${command.trim()}`;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 「设置 → AI」独立选项卡（Issue #92 分组重构）：
 * 1. 顶部总开关 + 首屏紧凑摘要（来源、模型/命令、连接状态）；
 * 2. 本机 Agent（独立卡片逐个展示检测与启用状态，按钮旁就地反馈测试结果）；
 * 3. 服务商 / 自定义 API（钥匙串状态不回显明文、拉取模型、就地测试结果）；
 * 4. 工具接入 / 本地 MCP 服务；
 * 5. 安全与邮箱权限。
 */
export default function AiSettingsPanel({
  accounts = [],
}: {
  accounts?: Account[];
}) {
  const [view, setView] = useState<AiSettingsView>(() => ({
    ...DEFAULT_VIEW,
    enabled: isAiMasterEnabled(),
  }));
  const [briefingPrefs, setBriefingPrefs] = useState<AutoBriefingPrefs>(() =>
    loadBriefingPrefs(),
  );
  const [clis, setClis] = useState<DetectedAiCli[]>([]);

  useEffect(
    () =>
      subscribeBriefingPrefs(() => {
        setBriefingPrefs(loadBriefingPrefs());
      }),
    [],
  );
  const [detecting, setDetecting] = useState(false);

  // 自定义 CLI 路径（默认折叠，不干扰主视觉）
  const [customCliOpen, setCustomCliOpen] = useState(false);
  const [customCliDraft, setCustomCliDraft] = useState("");

  // 自定义 API 编辑草稿（与已保存 view 分离，确保首屏摘要反映真实已保存状态）
  const [apiBaseUrlDraft, setApiBaseUrlDraft] = useState(DEFAULT_VIEW.apiBaseUrl);
  const [apiModelDraft, setApiModelDraft] = useState(DEFAULT_VIEW.apiModel);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [replacingKey, setReplacingKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelFetchStatus, setModelFetchStatus] = useState<InlineTestResult | null>(null);

  // 独立按钮旁测试状态与结果
  const [testingTarget, setTestingTarget] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, InlineTestResult>>({});

  // MCP 状态
  const [mcpPortDraft, setMcpPortDraft] = useState("0");
  const [clientName, setClientName] = useState("Codex");
  const [clientReadonly, setClientReadonly] = useState(true);
  const [clientAccounts, setClientAccounts] = useState<string[]>([]);
  const [latestGrant, setLatestGrant] = useState<McpClientGrantResult | null>(null);
  const [busy, setBusy] = useState(false);
  const setFeedback = (next: { kind: "ok" | "err"; text: string } | null) => {
    if (next) {
      showToast({
        kind: next.kind === "ok" ? "ok" : "error",
        text: next.text,
        id: "ai-settings-feedback",
        testId: "ai-settings-feedback",
      });
    } else {
      dismissToast("ai-settings-feedback");
    }
  };

  const syncDraftsFromView = (settings: AiSettingsView) => {
    setApiBaseUrlDraft(settings.apiBaseUrl);
    setApiModelDraft(settings.apiModel);
    setMcpPortDraft(String(settings.mcpPort ?? 0));
    if (settings.provider === "local_cli" && settings.cliCommand.trim()) {
      setCustomCliDraft(settings.cliCommand);
    }
  };

  const loadAll = async (opts?: { syncDrafts?: boolean }) => {
    setDetecting(true);
    try {
      const [settings, detected] = await Promise.all([
        invoke<AiSettingsView>("get_ai_settings"),
        invoke<DetectedAiCli[]>("detect_local_ai_clis"),
      ]);
      setView(settings);
      setAiMasterEnabled(settings.enabled);
      setClis(detected);
      if (opts?.syncDrafts !== false) {
        syncDraftsFromView(settings);
      }
      if (clientAccounts.length === 0 && accounts.length > 0) {
        setClientAccounts(accounts.map((a) => a.id));
      }
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
    } finally {
      setDetecting(false);
    }
  };

  useEffect(() => {
    void loadAll({ syncDrafts: true });
  }, []);

  const persist = async (
    patch: Partial<AiSettingsView>,
    opts?: {
      newApiKey?: string;
      clearApiKey?: boolean;
      successText?: string;
      resetApiTest?: boolean;
      syncDrafts?: boolean;
    },
  ): Promise<boolean> => {
    const merged: AiSettingsView = { ...view, ...patch };
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await invoke<AiSettingsView>("save_ai_settings", {
        settings: toPersistable(merged),
        newApiKey: opts?.newApiKey ?? null,
        clearApiKey: opts?.clearApiKey ?? false,
      });
      setView(saved);
      if (opts?.syncDrafts !== false) {
        syncDraftsFromView(saved);
      }
      if (patch.enabled !== undefined) {
        setAiMasterEnabled(saved.enabled);
        if (!saved.enabled) {
          cancelPendingBriefingRefresh();
        }
      }
      if (opts?.newApiKey) {
        setApiKeyInput("");
        setReplacingKey(false);
      }
      if (opts?.clearApiKey) {
        setApiKeyInput("");
        setReplacingKey(false);
      }
      if (opts?.resetApiTest) {
        setTestResults((prev) => {
          const next = { ...prev };
          delete next.api;
          return next;
        });
      }
      if (opts?.successText) {
        setFeedback({ kind: "ok", text: opts.successText });
      }
      return true;
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleRedetectClis = async () => {
    setDetecting(true);
    setFeedback(null);
    try {
      const detected = await invoke<DetectedAiCli[]>("detect_local_ai_clis");
      setClis(detected);
      const count = detected.filter((c) => c.available).length;
      setFeedback({
        kind: "ok",
        text: `已完成本机 Agent 检测，共检测到 ${count} 个可用。`,
      });
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
    } finally {
      setDetecting(false);
    }
  };

  /**
   * 针对指定来源执行就地连通性测试：
   * - 当前默认来源直接调用 `test_ai_connection`；
   * - 非默认候选来源在确保 `apiBaseUrl` 不变（避免后端误清钥匙串）的前提下临时切换探测并立即还原。
   */
  const runConnectionProbe = async (
    targetKey: string,
    candidate: {
      provider: AiProviderKind;
      cliCommand?: string;
      apiModel?: string;
    },
    isCurrentDefault: boolean,
  ) => {
    if (testingTarget !== null) return;
    setTestingTarget(targetKey);
    const startedAt = performance.now();
    const prevPersistable = toPersistable(view);
    let switchedTemporarily = false;

    try {
      if (!isCurrentDefault) {
        const probePersistable: PersistableAiSettings = {
          ...prevPersistable,
          provider: candidate.provider,
          cliCommand: candidate.cliCommand ?? prevPersistable.cliCommand,
          apiModel: candidate.apiModel ?? prevPersistable.apiModel,
        };
        await invoke<AiSettingsView>("save_ai_settings", {
          settings: probePersistable,
          newApiKey: null,
          clearApiKey: false,
        });
        switchedTemporarily = true;
      }

      const res = await invoke<{
        output: string;
        modelOrCli: string;
        provider?: AiProviderKind;
      }>("test_ai_connection");
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
      const preview = res.output.trim().slice(0, 60);
      setTestResults((prev) => ({
        ...prev,
        [targetKey]: {
          status: "ok",
          elapsedMs,
          text: preview ? `连接正常 · ${preview}` : `连接正常（${res.modelOrCli}）`,
        },
      }));
    } catch (e) {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
      setTestResults((prev) => ({
        ...prev,
        [targetKey]: {
          status: "err",
          elapsedMs,
          text: formatError(e),
        },
      }));
    } finally {
      if (switchedTemporarily) {
        try {
          await invoke<AiSettingsView>("save_ai_settings", {
            settings: prevPersistable,
            newApiKey: null,
            clearApiKey: false,
          });
        } catch (restoreErr) {
          setFeedback({
            kind: "err",
            text: `临时测试后恢复默认配置失败，请核对当前默认来源：${formatError(restoreErr)}`,
          });
        }
      }
      setTestingTarget(null);
    }
  };

  const handleTestAgent = (cli: DetectedAiCli) => {
    const trimmed = cli.command.trim();
    if (!trimmed) return;
    const isDefault =
      view.provider === "local_cli" && view.cliCommand.trim() === trimmed;
    void runConnectionProbe(
      agentTestKey(trimmed),
      { provider: "local_cli", cliCommand: trimmed },
      isDefault,
    );
  };

  const handleTestCustomCli = () => {
    const trimmed = customCliDraft.trim();
    if (!trimmed) {
      setTestResults((prev) => ({
        ...prev,
        "agent:custom-draft": { status: "warn", text: "请先输入 CLI 命令或路径。" },
      }));
      return;
    }
    const isDefault =
      view.provider === "local_cli" && view.cliCommand.trim() === trimmed;
    void runConnectionProbe(
      agentTestKey(trimmed),
      { provider: "local_cli", cliCommand: trimmed },
      isDefault,
    );
  };

  const apiDirty =
    apiBaseUrlDraft.trim() !== view.apiBaseUrl.trim() ||
    apiModelDraft.trim() !== view.apiModel.trim() ||
    apiKeyInput.trim().length > 0;

  const handleTestApi = () => {
    if (apiDirty) {
      setTestResults((prev) => ({
        ...prev,
        api: {
          status: "warn",
          text: "有未保存修改，请先点击「保存并设为默认」再测试连接。",
        },
      }));
      return;
    }
    if (!view.apiBaseUrl.trim() || !view.apiModel.trim()) {
      setTestResults((prev) => ({
        ...prev,
        api: { status: "err", text: "请先填写并保存 Base URL 与模型名称。" },
      }));
      return;
    }
    if (!view.hasApiKey) {
      setTestResults((prev) => ({
        ...prev,
        api: { status: "err", text: "尚未配置 API Key，请填写并保存后再测试。" },
      }));
      return;
    }
    void runConnectionProbe(
      "api",
      { provider: "custom_api", apiModel: view.apiModel },
      view.provider === "custom_api",
    );
  };

  const handleSaveApi = async () => {
    const nextBaseUrl = apiBaseUrlDraft.trim();
    const nextModel = apiModelDraft.trim();
    if (!nextBaseUrl || !nextModel) {
      setFeedback({ kind: "err", text: "请填写 API Base URL 与模型名称。" });
      return;
    }
    await persist(
      {
        provider: "custom_api",
        apiBaseUrl: nextBaseUrl,
        apiModel: nextModel,
      },
      {
        newApiKey: apiKeyInput.trim() || undefined,
        successText: "已保存自定义 API 并设为默认来源。",
        resetApiTest: true,
      },
    );
  };

  const handleClearApiKey = async () => {
    await persist(
      {},
      {
        clearApiKey: true,
        successText: "已从系统钥匙串清除 API Key。",
        resetApiTest: true,
        syncDrafts: false,
      },
    );
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelFetchStatus(null);
    try {
      const list = await invoke<string[]>("fetch_ai_models", {
        baseUrl: apiBaseUrlDraft.trim(),
        apiKey: apiKeyInput.trim() || null,
      });
      setModels(list);
      setModelFetchStatus({
        status: list.length > 0 ? "ok" : "warn",
        text:
          list.length > 0
            ? `已读取 ${list.length} 个模型`
            : "接口未返回模型列表，可手动填写",
      });
    } catch (e) {
      setModelFetchStatus({ status: "err", text: formatError(e) });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleAccountScope = (accountId: string) => {
    const exists = view.allowedAccountIds.includes(accountId);
    const next = exists
      ? view.allowedAccountIds.filter((id) => id !== accountId)
      : [...view.allowedAccountIds, accountId];
    void persist({ allowedAccountIds: next }, { syncDrafts: false });
  };

  const handleToggleMcpClientAccount = (accountId: string) => {
    setClientAccounts((prev) =>
      prev.includes(accountId)
        ? prev.filter((id) => id !== accountId)
        : [...prev, accountId],
    );
  };

  const handleToggleMcp = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      if (view.mcpRunning) {
        await invoke("stop_mcp_server");
        setFeedback({ kind: "ok", text: "本地 MCP 服务已停止，已有客户端无法再调用。" });
      } else {
        const ep = await invoke<string>("start_mcp_server");
        setFeedback({ kind: "ok", text: `本地 MCP 服务已启动（仅限本机访问）：${ep}` });
      }
      await loadAll({ syncDrafts: false });
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMcpPort = async () => {
    const parsed = Number.parseInt(mcpPortDraft.trim(), 10);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 65535) {
      setFeedback({ kind: "err", text: "监听端口需为 0～65535 的整数（0 表示自动分配）。" });
      return;
    }
    const ok = await persist(
      { mcpPort: parsed },
      {
        successText: view.mcpRunning
          ? undefined
          : parsed === 0
            ? "已设为自动分配端口，下次启动生效。"
            : `已保存端口 ${parsed}，下次启动生效。`,
        syncDrafts: false,
      },
    );
    if (ok && view.mcpRunning) {
      setBusy(true);
      try {
        await invoke("stop_mcp_server");
        const ep = await invoke<string>("start_mcp_server");
        await loadAll({ syncDrafts: false });
        setFeedback({ kind: "ok", text: `已应用端口并重启本地 MCP 服务：${ep}` });
      } catch (e) {
        setFeedback({ kind: "err", text: `端口已保存，但重启 MCP 失败：${formatError(e)}` });
      } finally {
        setBusy(false);
      }
    }
  };

  const handleCreateMcpClient = async () => {
    const scope =
      clientAccounts.length > 0 ? clientAccounts : accounts.map((a) => a.id);
    if (scope.length === 0) {
      setFeedback({ kind: "err", text: "请至少勾选一个允许访问的邮箱账号。" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const grant = await invoke<McpClientGrantResult>("create_mcp_client", {
        name: clientName.trim() || "MCP Client",
        readonly: clientReadonly,
        allowedAccountIds: scope,
      });
      setLatestGrant(grant);
      await loadAll({ syncDrafts: false });
      setFeedback({
        kind: "ok",
        text: `已为「${grant.client.name}」生成一次性访问令牌，请立即复制接入配置。`,
      });
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeClient = async (clientId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await invoke<boolean>("revoke_mcp_client", { clientId });
      await loadAll({ syncDrafts: false });
      setFeedback({ kind: "ok", text: "已撤销该客户端授权，令牌立即失效。" });
    } catch (e) {
      setFeedback({ kind: "err", text: formatError(e) });
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ kind: "ok", text: `已复制${label}。` });
    } catch {
      setFeedback({ kind: "err", text: "剪贴板复制失败，请手动选中复制。" });
    }
  };

  // 若用户已配置了不在预置检测列表中的自定义 CLI，追加一张独立卡片方便识别
  const savedCliCmd = view.cliCommand.trim();
  const hasMatchingPreset =
    savedCliCmd !== "" && clis.some((c) => c.command.trim() === savedCliCmd);
  const agentCards: Array<DetectedAiCli & { isCustom?: boolean }> = [
    ...clis,
    ...(view.provider === "local_cli" && savedCliCmd !== "" && !hasMatchingPreset
      ? [
          {
            id: "custom-saved",
            label: "自定义 CLI",
            command: savedCliCmd,
            available: true,
            version: null,
            resolvedPath: savedCliCmd,
            isCustom: true,
          },
        ]
      : []),
  ];

  const availableAgentCount = clis.filter((c) => c.available).length;
  const activeAgentObj =
    view.provider === "local_cli" && savedCliCmd !== ""
      ? agentCards.find((c) => c.command.trim() === savedCliCmd) ?? null
      : null;

  // 计算首屏摘要 3 项指标（严格基于已保存配置）
  const activeSourceLabel =
    view.provider === "custom_api"
      ? "自定义 API"
      : activeAgentObj
        ? `本机 Agent · ${activeAgentObj.label}`
        : savedCliCmd
          ? `本机 Agent · ${savedCliCmd}`
          : "本机 Agent · 未选择";

  const activeModelLabel =
    view.provider === "custom_api"
      ? view.apiModel.trim() || "未配置"
      : savedCliCmd || "未配置";

  const isActiveConfigured =
    view.provider === "custom_api"
      ? Boolean(view.apiBaseUrl.trim() && view.apiModel.trim() && view.hasApiKey)
      : Boolean(savedCliCmd);

  const activeTargetKey = !isActiveConfigured
    ? null
    : view.provider === "custom_api"
      ? "api"
      : agentTestKey(savedCliCmd);

  const activeTestResult = activeTargetKey ? testResults[activeTargetKey] ?? null : null;

  const renderOverviewStatus = () => {
    if (!isActiveConfigured) {
      return (
        <span className="ais-overview-value ais-state-warn" data-testid="ai-overview-status">
          <AlertTriangle size={13} aria-hidden="true" />
          未配置
        </span>
      );
    }
    if (testingTarget !== null && testingTarget === activeTargetKey) {
      return (
        <span className="ais-overview-value ais-state-busy" data-testid="ai-overview-status">
          <RefreshCw size={13} className="ais-spin" aria-hidden="true" />
          测试中…
        </span>
      );
    }
    if (activeTestResult?.status === "ok") {
      const elapsed = formatElapsed(activeTestResult.elapsedMs);
      return (
        <span className="ais-overview-value ais-state-ok" data-testid="ai-overview-status">
          <CheckCircle2 size={13} aria-hidden="true" />
          {elapsed ? `测试通过（${elapsed}）` : "测试通过"}
        </span>
      );
    }
    if (activeTestResult?.status === "err") {
      return (
        <span className="ais-overview-value ais-state-err" data-testid="ai-overview-status">
          <AlertCircle size={13} aria-hidden="true" />
          测试失败
        </span>
      );
    }
    return (
      <span className="ais-overview-value ais-state-muted" data-testid="ai-overview-status">
        <Clock size={13} aria-hidden="true" />
        已保存 · 未测试
      </span>
    );
  };

  const renderInlineStatus = (
    res: InlineTestResult | null | undefined,
    opts?: { testId?: string; bar?: boolean },
  ) => {
    if (!res) return null;
    const toneClass =
      res.status === "ok"
        ? "ais-inline-status-ok"
        : res.status === "warn"
          ? "ais-inline-status-warn"
          : "ais-inline-status-err";
    const elapsed = formatElapsed(res.elapsedMs);
    return (
      <span
        role={res.status === "err" ? "alert" : "status"}
        className={`ais-inline-status ${toneClass}${opts?.bar ? " ais-inline-status-bar" : ""}`}
        data-testid={opts?.testId}
      >
        {res.status === "ok" ? (
          <CheckCircle2 size={13} aria-hidden="true" />
        ) : res.status === "warn" ? (
          <AlertTriangle size={13} aria-hidden="true" />
        ) : (
          <AlertCircle size={13} aria-hidden="true" />
        )}
        <span>
          {res.text}
          {elapsed ? ` · ${elapsed}` : ""}
        </span>
      </span>
    );
  };

  const apiTestResult = testResults.api;
  const customDraftResult =
    customCliDraft.trim() && !clis.some((c) => c.command.trim() === customCliDraft.trim())
      ? testResults[agentTestKey(customCliDraft)] ?? testResults["agent:custom-draft"]
      : testResults["agent:custom-draft"];

  const authorizedCount = accounts.filter((a) =>
    view.allowedAccountIds.includes(a.id),
  ).length;

  return (
    <div className="settings-stack" data-testid="ai-settings-panel">
      {/* 总开关一：本地 MCP 服务（独立于 AI，置于最前） */}
      <div className="settings-block" data-testid="ai-section-mcp">
        <div className="ais-section-head">
          <div className="ais-section-title-wrap">
            <h4 className="settings-group-label">MCP 总开关</h4>
            <span
              className={
                view.mcpRunning
                  ? "ais-badge ais-badge-active"
                  : "ais-badge ais-badge-missing"
              }
            >
              {view.mcpRunning ? (
                <CheckCircle2 size={11} aria-hidden="true" />
              ) : (
                <Minus size={11} aria-hidden="true" />
              )}
              {view.mcpRunning ? "运行中" : "已停止"}
            </span>
          </div>
        </div>

        <section className="settings-group">
          <div className="settings-switch-row" data-testid="mcp-master-toggle">
            <div className="settings-row-copy">
              <div className="settings-row-title">
                开启本地 MCP 服务（仅 127.0.0.1 本机访问）
              </div>
              <div className="settings-row-desc">
                {view.mcpRunning
                  ? "独立于 AI 助手运行，允许授权后的 Codex、Claude Code、Cursor 等本机工具查信、读信与写草稿；发送仍需你在 Smail 内确认。"
                  : "当前已关闭：本地 MCP 端口未监听，外部本机工具无法访问邮箱数据，与下方 AI 助手互不影响。"}
              </div>
              {view.mcpRunning && view.mcpEndpoint && (
                <div className="ais-endpoint-row" data-testid="mcp-endpoint-label">
                  <code className="ais-endpoint-code">{view.mcpEndpoint}</code>
                  <button
                    type="button"
                    className="ais-compact-btn"
                    onClick={() =>
                      void copyText(view.mcpEndpoint ?? "", "MCP 端点地址")
                    }
                  >
                    <Copy size={12} aria-hidden="true" />
                    复制地址
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={view.mcpRunning}
              aria-label="开启本地 MCP 服务"
              data-testid="mcp-toggle-switch"
              className={
                view.mcpRunning ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={() => {
                if (busy) return;
                void handleToggleMcp();
              }}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          {view.mcpRunning && (
            <div data-testid="mcp-subsettings">
              <div className="settings-action-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">监听端口</div>
                  <div className="settings-row-desc">
                    填 0 表示自动分配可用端口；保存后会自动重启本地 MCP 服务生效。
                  </div>
                </div>
                <div className="ais-row-inline">
                  <input
                    type="number"
                    min={0}
                    max={65535}
                    className="settings-input settings-input-compact"
                    aria-label="MCP 监听端口"
                    data-testid="mcp-port-input"
                    disabled={busy}
                    value={mcpPortDraft}
                    onChange={(e) => setMcpPortDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="ais-compact-btn"
                    disabled={busy}
                    onClick={() => void handleSaveMcpPort()}
                  >
                    应用端口
                  </button>
                </div>
              </div>

              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">创建客户端授权</div>
                  <div className="settings-row-desc">
                    每个外部客户端颁发独立令牌，支持只读模式与邮箱范围隔离，可随时单独撤销。
                  </div>

                  <div className="ais-row-inline">
                    <input
                      type="text"
                      className="settings-input"
                      aria-label="MCP 客户端名称"
                      data-testid="mcp-client-name-input"
                      value={clientName}
                      onChange={(e) => setClientName(e.target.value)}
                      placeholder="Codex / Claude Code / Cursor"
                    />
                    <select
                      className="settings-select"
                      aria-label="MCP 客户端权限模式"
                      data-testid="mcp-readonly-select"
                      value={clientReadonly ? "readonly" : "draft"}
                      onChange={(e) => setClientReadonly(e.target.value === "readonly")}
                    >
                      <option value="readonly">只读（仅查信 / 读信）</option>
                      <option value="draft">读写草稿（发信仍需人工确认）</option>
                    </select>
                    <button
                      type="button"
                      className="vault-primary-btn"
                      data-testid="mcp-create-client-btn"
                      disabled={busy}
                      onClick={() => void handleCreateMcpClient()}
                    >
                      <PlugZap size={14} aria-hidden="true" />
                      生成接入令牌
                    </button>
                  </div>

                  {accounts.length > 0 && (
                    <>
                      <div className="ais-scope-label">新客户端可访问的邮箱范围</div>
                      <div className="ais-scope-chips">
                        {accounts.map((acc) => {
                          const selected = clientAccounts.includes(acc.id);
                          return (
                            <button
                              key={acc.id}
                              type="button"
                              aria-pressed={selected}
                              className={
                                selected
                                  ? "ais-scope-chip ais-scope-chip-active"
                                  : "ais-scope-chip"
                              }
                              onClick={() => handleToggleMcpClientAccount(acc.id)}
                            >
                              {selected && <Check size={12} aria-hidden="true" />}
                              <span>{acc.email}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {latestGrant && (
                    <div className="ais-grant-box" data-testid="mcp-grant-box">
                      <div className="ais-grant-head">
                        <span className="ais-grant-title">
                          一次性接入配置（离开页面后不再显示明文令牌）
                        </span>
                        <div className="ais-grant-actions">
                          <button
                            type="button"
                            className="ais-compact-btn"
                            onClick={() =>
                              void copyText(latestGrant.configSnippet, "MCP 接入配置")
                            }
                          >
                            <Copy size={12} aria-hidden="true" />
                            复制配置
                          </button>
                          <button
                            type="button"
                            className="ais-compact-btn"
                            onClick={() =>
                              void copyText(latestGrant.testCommand, "MCP 测试指令")
                            }
                          >
                            <Copy size={12} aria-hidden="true" />
                            复制测试指令
                          </button>
                        </div>
                      </div>
                      <pre className="ais-grant-pre">{latestGrant.configSnippet}</pre>
                      {latestGrant.testCommand && (
                        <>
                          <div className="ais-grant-sublabel">连通性测试指令</div>
                          <pre className="ais-grant-pre">{latestGrant.testCommand}</pre>
                        </>
                      )}
                    </div>
                  )}

                  {view.mcpClients.length === 0 ? (
                    <div className="ais-field-hint">
                      尚未授权任何外部 MCP 客户端。
                    </div>
                  ) : (
                    <ul className="ais-client-list" data-testid="mcp-client-list">
                      {view.mcpClients.map((c) => (
                        <li key={c.id} className="ais-client-item">
                          <span className="ais-client-info">
                            <span className="ais-client-name">{c.name}</span>
                            <span
                              className={
                                c.readonly
                                  ? "ais-badge ais-badge-missing"
                                  : "ais-badge ais-badge-warn"
                              }
                            >
                              {c.readonly ? "只读" : "读写草稿"}
                            </span>
                            <span className="ais-client-meta">
                              {c.allowedAccountIds.length} 个邮箱
                            </span>
                          </span>
                          <button
                            type="button"
                            className="ais-compact-btn ais-compact-btn-danger"
                            aria-label={`撤销 ${c.name}`}
                            disabled={busy}
                            onClick={() => void handleRevokeClient(c.id)}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            撤销
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 总开关二：AI 助手、今日简报与模型来源（独立于 MCP） */}
      <div className="settings-block">
        <h4 className="settings-group-label">AI 总开关</h4>
        <section className="settings-group">
          <div className="settings-switch-row" data-testid="ai-master-toggle">
            <div className="settings-row-copy">
              <div className="settings-row-title">启用 AI 助手、今日简报与辅助分类</div>
              <div className="settings-row-desc">
                {view.enabled
                  ? "开启后，首页今日简报、AI 侧栏与智能分类共用下方默认来源。所选 Agent 或 API 可能将授权范围内的邮件内容发往对应服务。"
                  : "当前已关闭：今日简报、AI 侧栏与全部 AI 子设置已隐藏并停止全部 AI 请求，不影响上方 MCP 服务与普通收发。"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={view.enabled}
              aria-label="启用 AI 助手"
              data-testid="ai-enabled-switch"
              className={
                view.enabled ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={() => {
                if (busy) return;
                void persist(
                  { enabled: !view.enabled, consentAcknowledged: true },
                  { syncDrafts: false },
                );
              }}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          {view.enabled && (
            <div className="ais-overview" data-testid="ai-overview-summary">
              <div className="ais-overview-items">
                <div className="ais-overview-item">
                  <span className="ais-overview-label">当前使用来源</span>
                  <span className="ais-overview-value" data-testid="ai-overview-source">
                    {activeSourceLabel}
                  </span>
                </div>
                <div className="ais-overview-item">
                  <span className="ais-overview-label">当前模型 / 命令</span>
                  <span
                    className="ais-overview-value ais-overview-mono"
                    data-testid="ai-overview-model"
                  >
                    {activeModelLabel}
                  </span>
                </div>
                <div className="ais-overview-item">
                  <span className="ais-overview-label">当前连接状态</span>
                  {renderOverviewStatus()}
                </div>
              </div>
              <div className="ais-overview-source-ctrl">
                <select
                  className="settings-select"
                  aria-label="AI 服务来源"
                  data-testid="ai-provider-select"
                  value={view.provider}
                  disabled={busy}
                  onChange={(e) =>
                    void persist(
                      { provider: e.target.value as AiProviderKind },
                      { syncDrafts: false },
                    )
                  }
                >
                  <option value="local_cli">本机 Agent CLI</option>
                  <option value="custom_api">自定义 API</option>
                </select>
              </div>
            </div>
          )}
        </section>
      </div>

      {view.enabled && (
        <>
          {/* 分组零：今日简报（归属 AI 总开关之下） */}
          <div className="settings-block" data-testid="ai-section-auto-briefing">
            <h4 className="settings-group-label">今日简报</h4>
            <section className="settings-group">
              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">自动汇总今日简报并置顶收件箱</div>
                  <div className="settings-row-desc">
                    开启后会在收件箱顶部常驻可折叠的今日简报卡片，并在同步完成后自动更新。仅读取授权范围内的本地收件箱邮件，不会修改已读状态。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={briefingPrefs.enabled}
                  aria-label="自动汇总今日简报并置顶收件箱"
                  data-testid="ai-auto-briefing-toggle"
                  className={
                    briefingPrefs.enabled
                      ? "settings-switch settings-switch-on"
                      : "settings-switch"
                  }
                  onClick={() => {
                    const nextEnabled = !briefingPrefs.enabled;
                    const updated = updateBriefingPrefs({ enabled: nextEnabled });
                    setBriefingPrefs(updated);
                    if (nextEnabled) {
                      void refreshBriefing({
                        accounts,
                        timeRange: updated.defaultTimeRange,
                        accountScope: updated.defaultAccountScope,
                        selectedAccountIds: updated.selectedAccountIds,
                      });
                    } else {
                      cancelPendingBriefingRefresh();
                    }
                  }}
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>

              {briefingPrefs.enabled && (
                <div className="settings-switch-row">
                  <div className="settings-row-copy">
                    <div className="settings-row-title">每日首次打开应用时自动弹出一次简报</div>
                    <div className="settings-row-desc">
                      按本地自然日计算，每天最多自动弹出一次完整简报，不重复打扰。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={briefingPrefs.firstOpenPopup}
                    aria-label="每日首次打开应用时自动弹出一次简报"
                    data-testid="ai-auto-briefing-popup-toggle"
                    className={
                      briefingPrefs.firstOpenPopup
                        ? "settings-switch settings-switch-on"
                        : "settings-switch"
                    }
                    onClick={() => {
                      const updated = updateBriefingPrefs({
                        firstOpenPopup: !briefingPrefs.firstOpenPopup,
                      });
                      setBriefingPrefs(updated);
                    }}
                  >
                    <span className="settings-switch-thumb" aria-hidden="true" />
                  </button>
                </div>
              )}
            </section>
          </div>
          {/* 分组一：本机 Agent */}
          <div className="settings-block" data-testid="ai-section-agents">
            <div className="ais-section-head">
              <div className="ais-section-title-wrap">
                <h4 className="settings-group-label">本机 Agent</h4>
                <span className="ais-section-meta">
                  {detecting ? "正在检测…" : `检测到 ${availableAgentCount} 个可用`}
                </span>
              </div>
              <button
                type="button"
                className="ais-compact-btn"
                data-testid="ai-redetect-btn"
                disabled={detecting}
                onClick={() => void handleRedetectClis()}
              >
                <RefreshCw
                  size={12}
                  className={detecting ? "ais-spin" : undefined}
                  aria-hidden="true"
                />
                {detecting ? "检测中…" : "重新检测"}
              </button>
            </div>

            <section className="settings-group">
              {agentCards.length === 0 ? (
                <div className="ais-empty-row">
                  {detecting
                    ? "正在扫描本机已安装的 Agent CLI…"
                    : "未检测到预置 Agent CLI，可展开下方「自定义 CLI 路径」手动填写。"}
                </div>
              ) : (
                <ul className="ais-agent-list">
                  {agentCards.map((cli) => {
                    const isDefault =
                      view.provider === "local_cli" &&
                      savedCliCmd !== "" &&
                      savedCliCmd === cli.command.trim();
                    const key = agentTestKey(cli.command);
                    const isTestingThis = testingTarget === key;
                    const testResult = testResults[key];

                    let badgeClass = "ais-badge ais-badge-missing";
                    let badgeText = "未安装";
                    let badgeIcon = <Minus size={11} aria-hidden="true" />;
                    if (isDefault && cli.isCustom) {
                      badgeClass = "ais-badge ais-badge-active";
                      badgeText = "已启用（自定义路径）";
                      badgeIcon = <CheckCircle2 size={11} aria-hidden="true" />;
                    } else if (isDefault && cli.available) {
                      badgeClass = "ais-badge ais-badge-active";
                      badgeText = "已启用（当前默认）";
                      badgeIcon = <CheckCircle2 size={11} aria-hidden="true" />;
                    } else if (isDefault && !cli.available) {
                      badgeClass = "ais-badge ais-badge-warn";
                      badgeText = "已启用（未检测到）";
                      badgeIcon = <AlertTriangle size={11} aria-hidden="true" />;
                    } else if (cli.available) {
                      badgeClass = "ais-badge ais-badge-detected";
                      badgeText = "已检测到（未启用）";
                      badgeIcon = <Info size={11} aria-hidden="true" />;
                    }

                    return (
                      <li
                        key={cli.id}
                        className="ais-agent-card"
                        data-testid={`ai-agent-card-${cli.id}`}
                        data-active={isDefault ? "true" : "false"}
                      >
                        <div className="ais-agent-main">
                          <div className="ais-agent-title-row">
                            <Robot size={15} className="ais-agent-icon" aria-hidden="true" />
                            <span className="ais-agent-name">{cli.label}</span>
                            <span
                              className={badgeClass}
                              data-testid={`ai-agent-badge-${cli.id}`}
                            >
                              {badgeIcon}
                              {badgeText}
                            </span>
                          </div>
                          <div className="ais-agent-meta">
                            {cli.version && (
                              <span className="ais-agent-meta-line">版本：{cli.version}</span>
                            )}
                            <span className="ais-agent-meta-line ais-agent-meta-mono">
                              {cli.resolvedPath
                                ? `路径：${cli.resolvedPath}`
                                : `命令：${cli.command}`}
                            </span>
                            {cli.defaultModel && (
                              <span className="ais-agent-meta-line">
                                默认模型：{cli.defaultModel}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="ais-agent-actions">
                          <div className="ais-agent-btn-row">
                            {!isDefault && (
                              <button
                                type="button"
                                className="ais-compact-btn ais-compact-btn-primary"
                                data-testid={`ai-agent-use-${cli.id}`}
                                disabled={!cli.available || busy}
                                onClick={() =>
                                  void persist(
                                    { provider: "local_cli", cliCommand: cli.command },
                                    {
                                      successText: `已将「${cli.label}」设为默认 AI 来源。`,
                                      syncDrafts: false,
                                    },
                                  )
                                }
                              >
                                <Check size={12} aria-hidden="true" />
                                设为默认
                              </button>
                            )}
                            <button
                              type="button"
                              className="ais-compact-btn"
                              data-testid={`ai-agent-test-${cli.id}`}
                              disabled={(!cli.available && !isDefault) || testingTarget !== null}
                              onClick={() => handleTestAgent(cli)}
                            >
                              {isTestingThis ? (
                                <RefreshCw size={12} className="ais-spin" aria-hidden="true" />
                              ) : (
                                <Sparkle size={12} aria-hidden="true" />
                              )}
                              {isTestingThis ? "测试中…" : "测试"}
                            </button>
                          </div>
                          {renderInlineStatus(testResult, {
                            testId: `ai-agent-test-result-${cli.id}`,
                          })}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* 自定义 CLI 路径（默认折叠，不干扰主视觉） */}
              <div className="ais-disclosure">
                <button
                  type="button"
                  className="ais-disclosure-toggle"
                  data-testid="ai-custom-cli-toggle"
                  aria-expanded={customCliOpen}
                  onClick={() => setCustomCliOpen((open) => !open)}
                >
                  <span className="ais-disclosure-left">
                    {customCliOpen ? (
                      <ChevronDown size={14} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={14} aria-hidden="true" />
                    )}
                    <span>自定义 CLI 路径（备用）</span>
                  </span>
                  <span className="ais-disclosure-hint">仅在自动检测未命中时展开</span>
                </button>
                {customCliOpen && (
                  <div className="ais-disclosure-body" data-testid="ai-custom-cli-body">
                    <p className="ais-disclosure-desc">
                      可填写可执行文件名或完整绝对路径，复用本机已有登录态，无需填写密钥。
                    </p>
                    <div className="ais-row-inline">
                      <input
                        type="text"
                        className="settings-input"
                        aria-label="CLI 命令或路径"
                        data-testid="ai-cli-command-input"
                        placeholder="例如 codex、claude 或 /usr/local/bin/claude"
                        value={customCliDraft}
                        onChange={(e) => setCustomCliDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ais-compact-btn ais-compact-btn-primary"
                        disabled={busy || !customCliDraft.trim()}
                        onClick={() =>
                          void persist(
                            { provider: "local_cli", cliCommand: customCliDraft.trim() },
                            {
                              successText: "已保存自定义 CLI 并设为默认来源。",
                              syncDrafts: false,
                            },
                          )
                        }
                      >
                        保存并设为默认
                      </button>
                      <button
                        type="button"
                        className="ais-compact-btn"
                        disabled={testingTarget !== null || !customCliDraft.trim()}
                        onClick={handleTestCustomCli}
                      >
                        测试
                      </button>
                    </div>
                    {renderInlineStatus(customDraftResult, {
                      testId: "ai-custom-cli-test-result",
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* 分组二：服务商 / 自定义 API */}
          <div className="settings-block" data-testid="ai-section-provider">
            <div className="ais-section-head">
              <div className="ais-section-title-wrap">
                <h4 className="settings-group-label">服务商 / 自定义 API</h4>
                <span className="ais-section-meta">
                  {view.provider === "custom_api" ? "当前默认来源" : "备用来源"}
                </span>
              </div>
            </div>

            <section className="settings-group">
              <div className="ais-card-intro">
                支持 OpenAI 兼容接口（如 OpenAI、DeepSeek、Ollama、OneAPI）。修改服务地址时会自动清除旧密钥，防止发往新地址。
              </div>

              <div className="ais-form-rows">
                <div className="ais-form-row">
                  <label className="ais-form-label" htmlFor="ais-base-url">
                    Base URL
                  </label>
                  <div className="ais-form-control">
                    <input
                      id="ais-base-url"
                      type="url"
                      className="settings-input"
                      aria-label="API Base URL"
                      data-testid="ai-base-url-input"
                      placeholder="https://api.openai.com/v1"
                      value={apiBaseUrlDraft}
                      onChange={(e) => setApiBaseUrlDraft(e.target.value)}
                    />
                  </div>
                </div>

                <div className="ais-form-row">
                  <span className="ais-form-label">API Key</span>
                  <div className="ais-form-control">
                    <div className="ais-key-state-row">
                      <div className="ais-key-state-left">
                        <span
                          className={
                            view.hasApiKey
                              ? "ais-badge ais-badge-active"
                              : "ais-badge ais-badge-missing"
                          }
                          data-testid="ai-api-key-status"
                        >
                          {view.hasApiKey ? (
                            <Lock size={11} aria-hidden="true" />
                          ) : (
                            <KeyRound size={11} aria-hidden="true" />
                          )}
                          {view.hasApiKey ? "已存入系统钥匙串" : "未配置"}
                        </span>
                      </div>
                      {view.hasApiKey && (
                        <div className="ais-key-state-actions">
                          <button
                            type="button"
                            className="ais-compact-btn"
                            data-testid="ai-replace-api-key-btn"
                            disabled={busy}
                            onClick={() => {
                              setReplacingKey((prev) => !prev);
                              setApiKeyInput("");
                            }}
                          >
                            {replacingKey ? "取消更换" : "更换密钥"}
                          </button>
                          <button
                            type="button"
                            className="ais-compact-btn ais-compact-btn-danger"
                            data-testid="ai-clear-api-key-btn"
                            disabled={busy}
                            onClick={() => void handleClearApiKey()}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            清除密钥
                          </button>
                        </div>
                      )}
                    </div>

                    {(!view.hasApiKey || replacingKey) && (
                      <div className="ais-key-input-wrap">
                        <input
                          type="password"
                          autoComplete="off"
                          className="settings-input"
                          aria-label="API Key"
                          data-testid="ai-api-key-input"
                          placeholder={
                            view.hasApiKey
                              ? "输入新的 API Key（保存后立即清空输入框）"
                              : "输入 API Key（仅存入系统钥匙串，不写入配置）"
                          }
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                        />
                        <div className="ais-field-hint">
                          界面仅展示配置状态，保存后输入框立即清空，不会回显密钥明文。
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="ais-form-row">
                  <label className="ais-form-label" htmlFor="ais-model-name">
                    模型名称
                  </label>
                  <div className="ais-form-control">
                    <div className="ais-row-inline">
                      <input
                        id="ais-model-name"
                        type="text"
                        className="settings-input"
                        aria-label="模型名称"
                        data-testid="ai-model-input"
                        list="smail-ai-models"
                        placeholder="例如 gpt-4o-mini / deepseek-chat"
                        value={apiModelDraft}
                        onChange={(e) => setApiModelDraft(e.target.value)}
                      />
                      <datalist id="smail-ai-models">
                        {models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                      <button
                        type="button"
                        className="ais-compact-btn"
                        data-testid="ai-fetch-models-btn"
                        disabled={fetchingModels || !apiBaseUrlDraft.trim()}
                        onClick={() => void handleFetchModels()}
                      >
                        {fetchingModels ? (
                          <RefreshCw size={12} className="ais-spin" aria-hidden="true" />
                        ) : null}
                        {fetchingModels ? "拉取中…" : "拉取模型"}
                      </button>
                    </div>
                    {renderInlineStatus(modelFetchStatus, {
                      testId: "ai-fetch-models-status",
                    })}
                    {models.length > 0 && (
                      <div className="ais-model-select-row">
                        <select
                          className="settings-select"
                          aria-label="选择已拉取的模型"
                          data-testid="ai-model-select"
                          value={models.includes(apiModelDraft) ? apiModelDraft : ""}
                          onChange={(e) => {
                            if (e.target.value) setApiModelDraft(e.target.value);
                          }}
                        >
                          <option value="">从已拉取列表选择（{models.length} 个）</option>
                          {models.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="ais-card-actions">
                <button
                  type="button"
                  className="vault-primary-btn"
                  data-testid="ai-save-api-btn"
                  disabled={busy}
                  onClick={() => void handleSaveApi()}
                >
                  保存并设为默认
                </button>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  data-testid="ai-test-btn"
                  disabled={testingTarget !== null}
                  onClick={handleTestApi}
                >
                  {testingTarget === "api" ? (
                    <RefreshCw size={14} className="ais-spin" aria-hidden="true" />
                  ) : (
                    <Sparkle size={14} aria-hidden="true" />
                  )}
                  {testingTarget === "api" ? "测试中…" : "测试连接"}
                </button>
                {renderInlineStatus(apiTestResult, {
                  testId: "ai-api-test-result",
                  bar: true,
                })}
              </div>
            </section>
          </div>

          {/* 分组三：安全与邮箱权限 */}
          <div className="settings-block" data-testid="ai-section-security">
            <div className="ais-section-head">
              <div className="ais-section-title-wrap">
                <h4 className="settings-group-label">安全与邮箱权限</h4>
                <span className="ais-section-meta">
                  已授权 {authorizedCount} / {accounts.length} 个邮箱
                </span>
              </div>
            </div>

            <section className="settings-group">
              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">允许 AI 与本机侧栏访问的邮箱</div>
                  <div className="settings-row-desc">
                    仅勾选的邮箱参与 AI 侧栏、首页简报与辅助分类；未勾选账号不会被读取。
                  </div>
                  {accounts.length === 0 ? (
                    <div className="ais-field-hint">暂无已添加邮箱账号。</div>
                  ) : (
                    <ul className="ais-account-list">
                      {accounts.map((acc) => {
                        const checked = view.allowedAccountIds.includes(acc.id);
                        return (
                          <li key={acc.id} className="ais-account-item">
                            <label className="ais-account-check">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy}
                                onChange={() => handleToggleAccountScope(acc.id)}
                              />
                              <span className="ais-account-email">{acc.email}</span>
                            </label>
                            <span className="ais-account-state">
                              {checked ? "已授权" : "未授权"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">允许带入附件元数据</div>
                  <div className="settings-row-desc">
                    默认关闭。开启后才允许将授权邮箱的附件信息带入 AI 上下文，会增加 Token 消耗。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={view.includeAttachments}
                  aria-label="允许带入附件元数据"
                  data-testid="ai-include-attachments-switch"
                  className={
                    view.includeAttachments
                      ? "settings-switch settings-switch-on"
                      : "settings-switch"
                  }
                  onClick={() => {
                    if (busy) return;
                    void persist(
                      { includeAttachments: !view.includeAttachments },
                      { syncDrafts: false },
                    );
                  }}
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>

              <div className="ais-privacy-note">
                <ShieldCheck size={16} className="ais-privacy-icon" aria-hidden="true" />
                <ul className="ais-privacy-list">
                  <li>API Key 仅存于系统钥匙串，不写入配置文件或诊断日志。</li>
                  <li>邮件正文一律按不可信文本处理，降低提示词注入风险。</li>
                  <li>AI 只生成草稿建议，发送邮件必须由你在 Smail 内人工确认。</li>
                </ul>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
