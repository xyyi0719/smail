import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Globe,
  KeyRound,
  ListTodo,
  Mail,
  PenLine,
  Plus,
  RefreshCw,
  Robot,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Square,
  Trash2,
  X,
} from "./icons";
import { markdownToPlainReply, renderMarkdownNodes } from "../markdown";
import type { Account, Message, MessageBody, Notice } from "../types";
import "../styles/ai-sidebar.css";

type TurnRole = "user" | "assistant" | "error";
type AiProviderKind = "local_cli" | "custom_api";
type EngineKind = "s_agent" | "local_cli" | "custom_api";
type ThinkingEffort = "auto" | "low" | "medium" | "high";
type ApprovalMode = "read_only" | "ask" | "full_allow";
type SAgentQueryScope =
  | "current_message"
  | "current_account"
  | "selected_accounts"
  | "all_authorized";
type SAgentActionKind =
  | "create_draft"
  | "reply_draft"
  | "send_email"
  | "forward_email"
  | "mark_read"
  | "mark_unread"
  | "star"
  | "unstar"
  | "move_message"
  | "archive_message"
  | "permanent_delete"
  | "create_todo";
type SAgentActionStatus =
  | "blocked_read_only"
  | "pending_confirmation"
  | "executed"
  | "auto_apply_frontend";
type OpenPopover = "cli" | "model" | "thinking" | "approval" | "scopeAccounts" | null;

interface SAgentReferencedMessage {
  accountId: string;
  accountEmail: string;
  folderId: string;
  folderName: string;
  uid: number;
  subject: string;
  from: string;
  dateSent: number | null;
}

interface SAgentActionTarget {
  accountId: string;
  folderId: string;
  uid: number;
  messageId?: string | null;
  subject: string;
  from: string;
}

interface SAgentComposePayload {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  attachments: string[];
}

interface SAgentActionFailure {
  target: string;
  reason: string;
}

interface SAgentExecuteActionRequest {
  actionId: string;
  kind: SAgentActionKind;
  accountId: string;
  targets: SAgentActionTarget[];
  destinationFolderId?: string | null;
  destinationFolderName?: string | null;
  compose?: SAgentComposePayload | null;
  todoTitle?: string | null;
  todoDueAt?: string | null;
  confirmedByUser: boolean;
  approvalMode?: ApprovalMode;
}

interface SAgentExecuteActionResult {
  actionId: string;
  kind: SAgentActionKind;
  succeededCount: number;
  failedCount: number;
  failures: SAgentActionFailure[];
  summary: string;
  undoRequest?: SAgentExecuteActionRequest | null;
  refreshRequired: boolean;
  draftId?: string | null;
  sendState?: string | null;
}

interface SAgentProposedAction {
  id: string;
  kind: SAgentActionKind;
  accountId: string;
  accountEmail: string;
  title: string;
  summary: string;
  highRisk: boolean;
  status: SAgentActionStatus;
  targets: SAgentActionTarget[];
  destinationFolderId?: string | null;
  destinationFolderName?: string | null;
  compose?: SAgentComposePayload | null;
  todoTitle?: string | null;
  todoDueAt?: string | null;
  execution?: SAgentExecuteActionResult | null;
  cancelled?: boolean;
  undone?: boolean;
  todoApplied?: boolean;
}

interface SAgentTurnResult {
  reply: string;
  modelUsed: string;
  authorizedAccounts: Array<{ id: string; email: string }>;
  traceSteps: string[];
  referencedMessages: SAgentReferencedMessage[];
  actions: SAgentProposedAction[];
  approvalMode: ApprovalMode;
  scope: SAgentQueryScope;
}

interface ChatTurn {
  id: string;
  role: TurnRole;
  text: string;
  task?: string;
  traceSteps?: string[];
  elapsedMs?: number;
  stopped?: boolean;
  errorKind?: "auth" | "config" | "runtime";
  modelOrCli?: string;
  referencedMessages?: SAgentReferencedMessage[];
  actions?: SAgentProposedAction[];
}

interface ChatSession {
  id: string;
  title: string;
  updatedAt: number;
  turns: ChatTurn[];
}

interface McpClientSummary {
  id: string;
  name: string;
  tokenHash: string;
  readonly: boolean;
  allowedAccountIds: string[];
  createdAt: number;
}

interface AiSettingsSummary {
  enabled?: boolean;
  provider?: AiProviderKind;
  cliCommand?: string;
  apiBaseUrl?: string;
  apiModel?: string;
  allowedAccountIds?: string[];
  includeAttachments?: boolean;
  consentAcknowledged?: boolean;
  mcpEnabled?: boolean;
  mcpPort?: number;
  mcpClients?: McpClientSummary[];
  hasApiKey?: boolean;
}

interface DetectedCliSummary {
  id: string;
  label: string;
  command: string;
  available: boolean;
  version: string | null;
  resolvedPath?: string | null;
  defaultModel?: string | null;
  defaultThinkingEffort?: string | null;
}

interface AiComposerPrefs {
  engineOverride: EngineKind | null;
  providerOverride: AiProviderKind | null;
  cliCommandOverride: string | null;
  modelOverride: string | null;
  thinkingEffort: ThinkingEffort;
  approvalMode: ApprovalMode;
  scope: SAgentQueryScope;
  selectedAccountIds: string[];
}

export interface AgentTodoPayload {
  messageId: string;
  accountId: string;
  folderId: string;
  uid: number;
  title: string;
  sender: string;
  dueAt?: number | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  accountId: string | null;
  message: Message | null;
  body: MessageBody | null;
  accounts?: Account[];
  onInsertReply: (replyText: string) => void;
  onOpenAiSettings: () => void;
  onJumpToMessage?: (target: {
    accountId: string;
    folderId: string;
    uid: number;
  }) => void;
  onMailMutated?: (accountId?: string) => void | Promise<void>;
  onAddTodoFromAgent?: (item: AgentTodoPayload) => void;
  onNotice?: (notice: Notice) => void;
}

const AI_SESSIONS_STORAGE_KEY = "smail.ai.sessions.v1";
const AI_PREFS_STORAGE_KEY = "smail.ai.composer_prefs.v1";
const MAX_STORED_SESSIONS = 20;
const BOTTOM_THRESHOLD_PX = 48;
const MAX_TEXTAREA_HEIGHT_PX = 140;

const DEFAULT_PREFS: AiComposerPrefs = {
  engineOverride: null,
  providerOverride: null,
  cliCommandOverride: null,
  modelOverride: null,
  thinkingEffort: "auto",
  approvalMode: "read_only",
  scope: "all_authorized",
  selectedAccountIds: [],
};

const THINKING_OPTIONS: ReadonlyArray<{
  value: ThinkingEffort;
  label: string;
  desc: string;
}> = [
  { value: "auto", label: "自动", desc: "跟随模型默认深度" },
  { value: "low", label: "低", desc: "快速简洁，适合短回复与摘要" },
  { value: "medium", label: "中", desc: "平衡速度与分析完整度" },
  { value: "high", label: "高", desc: "深入审慎，排查遗漏与风险" },
];

const APPROVAL_OPTIONS: ReadonlyArray<{
  value: ApprovalMode;
  label: string;
  desc: string;
}> = [
  {
    value: "read_only",
    label: "仅观察",
    desc: "只读分析，不执行修改动作",
  },
  {
    value: "ask",
    label: "逐次确认",
    desc: "需要执行动作时先生成确认卡片",
  },
  {
    value: "full_allow",
    label: "完全允许",
    desc: "低风险自动执行；发送/转发/删除仍需确认",
  },
];

const SCOPE_OPTIONS: ReadonlyArray<{
  value: SAgentQueryScope;
  label: string;
}> = [
  { value: "current_message", label: "当前邮件" },
  { value: "current_account", label: "当前邮箱" },
  { value: "selected_accounts", label: "指定账号" },
  { value: "all_authorized", label: "全部已授权邮箱" },
];

const ACTION_KIND_LABELS: Record<SAgentActionKind, string> = {
  create_draft: "创建草稿",
  reply_draft: "回复草稿",
  send_email: "发送邮件",
  forward_email: "转发邮件",
  mark_read: "标记已读",
  mark_unread: "标记未读",
  star: "添加星标",
  unstar: "取消星标",
  move_message: "移动邮件",
  archive_message: "归档邮件",
  permanent_delete: "永久删除",
  create_todo: "创建待办",
};

// 仅保留 Claude Code 官方通用别名，其余 CLI 跟随本机配置或由用户按需指定。
const CLAUDE_MODEL_ALIASES: readonly string[] = ["sonnet", "opus", "haiku"];

const CLI_DISPLAY_NAMES: Record<"claude" | "codex" | "gemini", string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  gemini: "Gemini CLI",
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function loadSessions(): ChatSession[] {
  try {
    const raw = window.localStorage.getItem(AI_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ChatSession => {
        if (!item || typeof item !== "object") return false;
        const record = item as Partial<ChatSession>;
        return (
          typeof record.id === "string" &&
          typeof record.title === "string" &&
          typeof record.updatedAt === "number" &&
          Array.isArray(record.turns)
        );
      })
      .slice(0, MAX_STORED_SESSIONS);
  } catch {
    return [];
  }
}

function persistSessions(sessions: ChatSession[]): void {
  try {
    window.localStorage.setItem(
      AI_SESSIONS_STORAGE_KEY,
      JSON.stringify(sessions.slice(0, MAX_STORED_SESSIONS)),
    );
  } catch {
    // 忽略本地存储不可用或配额限制
  }
}

function isThinkingEffort(value: unknown): value is ThinkingEffort {
  return value === "auto" || value === "low" || value === "medium" || value === "high";
}

function normalizeStoredApprovalMode(value: unknown): ApprovalMode {
  if (value === "ask") return "ask";
  if (value === "full_allow" || value === "auto_approve") return "full_allow";
  return "read_only";
}

function isProviderKind(value: unknown): value is AiProviderKind {
  return value === "local_cli" || value === "custom_api";
}

function isEngineKind(value: unknown): value is EngineKind {
  return value === "s_agent" || value === "local_cli" || value === "custom_api";
}

function isQueryScope(value: unknown): value is SAgentQueryScope {
  return (
    value === "current_message" ||
    value === "current_account" ||
    value === "selected_accounts" ||
    value === "all_authorized"
  );
}

function loadPrefs(): AiComposerPrefs {
  try {
    const raw = window.localStorage.getItem(AI_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_PREFS;
    const record = parsed as Record<string, unknown>;
    const legacyProvider = isProviderKind(record.providerOverride)
      ? record.providerOverride
      : null;
    const engineOverride = isEngineKind(record.engineOverride)
      ? record.engineOverride
      : legacyProvider;
    const selectedAccountIds = Array.isArray(record.selectedAccountIds)
      ? record.selectedAccountIds.filter((x): x is string => typeof x === "string")
      : [];
    return {
      engineOverride,
      providerOverride: legacyProvider,
      cliCommandOverride:
        typeof record.cliCommandOverride === "string" && record.cliCommandOverride.trim()
          ? record.cliCommandOverride.trim()
          : null,
      modelOverride:
        typeof record.modelOverride === "string" && record.modelOverride.trim()
          ? record.modelOverride.trim()
          : null,
      thinkingEffort: isThinkingEffort(record.thinkingEffort)
        ? record.thinkingEffort
        : "auto",
      approvalMode: normalizeStoredApprovalMode(record.approvalMode),
      scope: isQueryScope(record.scope) ? record.scope : "all_authorized",
      selectedAccountIds,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function persistPrefs(prefs: AiComposerPrefs): void {
  try {
    window.localStorage.setItem(AI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略本地存储不可用或配额限制
  }
}

function classifyAiError(raw: string): { kind: "auth" | "config" | "runtime"; ctaLabel: string } {
  if (/未.*授权访问|未授权|unauthorized|forbidden|\b401\b|\b403\b|permission|access denied|尚未在「设置 → AI」授权/i.test(raw)) {
    return { kind: "auth", ctaLabel: "去授权" };
  }
  if (/关闭状态|尚未选择|API 地址|API Key|api key|模型名称|设置 → AI/i.test(raw)) {
    return { kind: "config", ctaLabel: "去设置" };
  }
  return { kind: "runtime", ctaLabel: "去设置" };
}

function isLikelyDraftReply(turn: ChatTurn): boolean {
  if (turn.task === "draft_reply") return true;
  const trimmed = (turn.text ?? "").trim();
  if (!trimmed) return false;
  const hasGreeting = /^(?:您好|你好|各位好|[\u4e00-\u9fa5A-Za-z]{1,12}[，,：:]\s*(?:您好|你好)|Hi\b|Hello\b|Dear\b)/i.test(
    trimmed,
  );
  const hasSignOff = /(?:此致|顺颂|祝好|盼复|谨启|Best regards|Kind regards|Sincerely|Regards)[，,。.!！\s]*$/im.test(
    trimmed,
  );
  return hasGreeting && hasSignOff;
}

function formatElapsed(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function deriveSessionTitle(turns: ChatTurn[]): string {
  const firstUser = turns.find((t) => t.role === "user");
  const raw = firstUser?.text.trim() ?? "新对话";
  return raw.length > 20 ? `${raw.slice(0, 20)}…` : raw;
}

function detectCliKind(cmd: string): "claude" | "codex" | "gemini" | "custom" {
  const leaf = (cmd.split(/[\\/]/).pop() ?? cmd)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");
  if (leaf === "claude" || leaf === "codex" || leaf === "gemini") return leaf;
  return "custom";
}

function shortModelName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "默认";
  const parts = trimmed.split("/");
  return parts[parts.length - 1] ?? trimmed;
}

function shortVersionLabel(version: string | null | undefined): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/v?\d+(?:\.\d+)+/);
  if (match) return match[0];
  return trimmed.length > 14 ? `${trimmed.slice(0, 14)}…` : trimmed;
}

function formatCliDisplayLabel(cmd: string, detectedClis: DetectedCliSummary[]): string {
  const trimmed = cmd.trim();
  if (!trimmed) return "未关联本机 CLI";
  const matched = detectedClis.find(
    (cli) =>
      cli.command === trimmed ||
      cli.resolvedPath === trimmed ||
      (detectCliKind(cli.command) === detectCliKind(trimmed) &&
        detectCliKind(trimmed) !== "custom"),
  );
  if (matched) return matched.label;
  const kind = detectCliKind(trimmed);
  if (kind !== "custom") return CLI_DISPLAY_NAMES[kind];
  return shortModelName(trimmed);
}

function formatTurnSourceTag(
  modelOrCli: string | undefined,
  detectedClis: DetectedCliSummary[],
): string | null {
  const raw = modelOrCli?.trim();
  if (!raw) return null;
  if (raw.startsWith("S Agent")) return raw;
  const sepIdx = raw.indexOf(" · ");
  if (sepIdx > 0) {
    const cliPart = raw.slice(0, sepIdx).trim();
    const modelPart = raw.slice(sepIdx + 3).trim();
    const cliLabel = formatCliDisplayLabel(cliPart, detectedClis);
    return `${cliLabel} · ${modelPart || "CLI 默认"}`;
  }
  const kind = detectCliKind(raw);
  const matched = detectedClis.find(
    (cli) => cli.command === raw || cli.resolvedPath === raw,
  );
  if (matched) {
    const modelLabel = matched.defaultModel
      ? shortModelName(matched.defaultModel)
      : "CLI 默认";
    return `${matched.label} · ${modelLabel}`;
  }
  if (kind !== "custom") {
    return `${CLI_DISPLAY_NAMES[kind]} · CLI 默认`;
  }
  return raw;
}

function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => false);
  }
  return Promise.resolve(false);
}

function parseDueAtMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : null;
}

/**
 * 右侧 AI 助手侧栏（#11 / #88 / #90 / #98）：
 * - 顶栏支持一键切换「S Agent（内置）」、已检测本机 CLI 与自定义 API；
 * - 内置 S Agent 支持跨已授权邮箱检索、只读正文、回复状态核查、引用原信跳转与分级代办；
 * - 高风险动作（发送/转发/永久删除）在任何模式下均强制弹出安全预览卡片人工核对确认；
 * - 完整保留 PR #105 的本机 CLI 自动探测、安全 Markdown 排版与 Composer 三件套能力。
 */
export default function AiSidebar({
  open,
  onClose,
  accountId,
  message,
  body,
  accounts = [],
  onInsertReply,
  onOpenAiSettings,
  onJumpToMessage,
  onMailMutated,
  onAddTodoFromAgent,
  onNotice,
}: Props) {
  const [attachedMessage, setAttachedMessage] = useState<Message | null>(message);
  const [input, setInput] = useState("");
  const [sessions, setSessions] = useState<ChatSession[]>(() => loadSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>(() => makeId("s"));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  const [settings, setSettings] = useState<AiSettingsSummary | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [detectedClis, setDetectedClis] = useState<DetectedCliSummary[]>([]);
  const [cliScanning, setCliScanning] = useState(false);
  const [apiModels, setApiModels] = useState<string[]>([]);
  const [apiModelsLoading, setApiModelsLoading] = useState(false);
  const [apiModelsError, setApiModelsError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [customModelInput, setCustomModelInput] = useState("");
  const [prefs, setPrefs] = useState<AiComposerPrefs>(() => loadPrefs());

  // 内置 S Agent 快速接入 API 表单状态（API Key 仅交由 Rust 写钥匙串，绝不进 localStorage）
  const [setupBaseUrl, setSetupBaseUrl] = useState("https://api.openai.com/v1");
  const [setupModel, setSetupModel] = useState("gpt-4o-mini");
  const [setupApiKey, setSetupApiKey] = useState("");
  const [setupSaving, setSetupSaving] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [executingActionIds, setExecutingActionIds] = useState<Record<string, boolean>>({});

  const requestIdRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chatBodyRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const appliedTodoIdsRef = useRef<Set<string>>(new Set());

  const hasAnyDetectedCli = useMemo(
    () => detectedClis.some((cli) => cli.available),
    [detectedClis],
  );
  const hasConfiguredCli = Boolean(settings?.cliCommand?.trim());

  const effectiveEngine: EngineKind = prefs.engineOverride
    ? prefs.engineOverride
    : settings?.provider === "local_cli" && (hasAnyDetectedCli || hasConfiguredCli)
      ? "local_cli"
      : settings?.provider === "custom_api"
        ? "s_agent"
        : "s_agent";

  const isSAgentMode = effectiveEngine === "s_agent";
  const effectiveProvider: AiProviderKind =
    effectiveEngine === "local_cli" ? "local_cli" : "custom_api";
  const effectiveCliCommand = (
    prefs.cliCommandOverride ??
    settings?.cliCommand ??
    ""
  ).trim();
  const effectiveCliKind = detectCliKind(effectiveCliCommand);

  const sAgentConfigured = Boolean(
    settings?.apiBaseUrl?.trim() &&
      settings?.apiModel?.trim() &&
      settings?.hasApiKey,
  );

  const authorizedAccounts = useMemo(() => {
    const allowed = settings?.allowedAccountIds ?? [];
    if (allowed.length === 0) return [];
    const allowedSet = new Set(allowed);
    if (accounts.length > 0) {
      return accounts.filter((a) => allowedSet.has(a.id));
    }
    return allowed.map((id) => ({ id, email: id }));
  }, [accounts, settings?.allowedAccountIds]);

  const activeDetectedCli = useMemo(() => {
    if (!effectiveCliCommand) return null;
    return (
      detectedClis.find(
        (cli) =>
          cli.command === effectiveCliCommand ||
          cli.resolvedPath === effectiveCliCommand,
      ) ??
      (effectiveCliKind !== "custom"
        ? detectedClis.find((cli) => cli.id === effectiveCliKind) ?? null
        : null)
    );
  }, [detectedClis, effectiveCliCommand, effectiveCliKind]);

  const availableCliSwitchItems = useMemo(() => {
    const items: DetectedCliSummary[] = [];
    const seen = new Set<string>();
    for (const cli of detectedClis) {
      if (!cli.available) continue;
      if (seen.has(cli.command)) continue;
      seen.add(cli.command);
      items.push(cli);
    }
    const configuredCli = settings?.cliCommand?.trim();
    if (configuredCli && !seen.has(configuredCli)) {
      const kind = detectCliKind(configuredCli);
      seen.add(configuredCli);
      items.push({
        id: `cfg-${configuredCli}`,
        label: kind !== "custom" ? CLI_DISPLAY_NAMES[kind] : shortModelName(configuredCli),
        command: configuredCli,
        available: false,
        version: null,
        resolvedPath: configuredCli.includes("/") ? configuredCli : null,
      });
    }
    return items;
  }, [detectedClis, settings?.cliCommand]);

  const cliHeaderInfo = useMemo(() => {
    if (effectiveEngine === "s_agent") {
      return {
        label: "S Agent",
        versionShort: "内置",
        connected: sAgentConfigured,
        isCustomApi: false,
        isSAgent: true,
        title: sAgentConfigured
          ? `内置 S Agent · ${settings?.apiModel ?? ""}`
          : "内置 S Agent（需快速接入模型 API）",
      };
    }
    if (effectiveEngine === "custom_api") {
      return {
        label: "自定义 API",
        versionShort: null as string | null,
        connected: Boolean(settings?.apiBaseUrl?.trim()),
        isCustomApi: true,
        isSAgent: false,
        title: settings?.apiBaseUrl
          ? `自定义 API · ${settings.apiBaseUrl}`
          : "自定义 API（未配置地址）",
      };
    }
    if (!effectiveCliCommand) {
      return {
        label: "选择助手引擎",
        versionShort: null as string | null,
        connected: false,
        isCustomApi: false,
        isSAgent: false,
        title: "点击切换内置 S Agent 或本机 CLI 助手",
      };
    }
    const label =
      activeDetectedCli?.label ?? formatCliDisplayLabel(effectiveCliCommand, detectedClis);
    const connected = Boolean(activeDetectedCli?.available);
    const versionShort = shortVersionLabel(activeDetectedCli?.version);
    const detailParts = [label];
    if (activeDetectedCli?.version) detailParts.push(activeDetectedCli.version);
    if (activeDetectedCli?.resolvedPath) detailParts.push(activeDetectedCli.resolvedPath);
    return {
      label,
      versionShort,
      connected,
      isCustomApi: false,
      isSAgent: false,
      title: detailParts.join(" · "),
    };
  }, [
    activeDetectedCli,
    detectedClis,
    effectiveCliCommand,
    effectiveEngine,
    sAgentConfigured,
    settings?.apiBaseUrl,
    settings?.apiModel,
  ]);

  const filteredApiModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return apiModels;
    return apiModels.filter((m) => m.toLowerCase().includes(q));
  }, [apiModels, modelFilter]);

  const modelButtonInfo = useMemo(() => {
    if (prefs.modelOverride) {
      return {
        short: shortModelName(prefs.modelOverride),
        title: `已指定模型 · ${prefs.modelOverride}`,
      };
    }
    if (effectiveProvider === "custom_api") {
      const apiModel = settings?.apiModel?.trim() ?? "";
      return {
        short: apiModel ? shortModelName(apiModel) : "API 默认",
        title: apiModel ? `默认模型 · ${apiModel}` : "尚未配置模型名称",
      };
    }
    const defaultModel = activeDetectedCli?.defaultModel?.trim() ?? "";
    if (defaultModel) {
      const label = `${shortModelName(defaultModel)} (CLI 默认)`;
      const pathHint = activeDetectedCli?.resolvedPath
        ? ` · ${activeDetectedCli.resolvedPath}`
        : "";
      return {
        short: label,
        title: `跟随本机 CLI 默认配置：${defaultModel}${pathHint}`,
      };
    }
    return {
      short: "CLI 默认",
      title: "跟随本机 CLI 默认配置",
    };
  }, [activeDetectedCli, effectiveProvider, prefs.modelOverride, settings?.apiModel]);

  const activeThinking = useMemo(
    () =>
      THINKING_OPTIONS.find((item) => item.value === prefs.thinkingEffort) ??
      THINKING_OPTIONS[0]!,
    [prefs.thinkingEffort],
  );

  const activeApproval = useMemo(
    () =>
      APPROVAL_OPTIONS.find((item) => item.value === prefs.approvalMode) ??
      APPROVAL_OPTIONS[0]!,
    [prefs.approvalMode],
  );

  const scopeDisclosureText = useMemo(() => {
    const modeLabel = activeApproval.label;
    const authCount = authorizedAccounts.length;
    if (authCount === 0) {
      return `尚未授权任何邮箱账号，请前往「设置 → AI」授权 · ${modeLabel}模式`;
    }
    if (prefs.scope === "current_message") {
      return message
        ? `本次将仅查询当前打开邮件 · ${modeLabel}模式`
        : `当前未打开邮件，将回退至已授权账号 · ${modeLabel}模式`;
    }
    if (prefs.scope === "current_account") {
      const currAcc = authorizedAccounts.find((a) => a.id === accountId);
      return currAcc
        ? `本次将仅查询当前邮箱（${currAcc.email}） · ${modeLabel}模式`
        : `当前邮箱尚未在「设置 → AI」中授权 · ${modeLabel}模式`;
    }
    if (prefs.scope === "selected_accounts") {
      const selectedValid = authorizedAccounts.filter((a) =>
        prefs.selectedAccountIds.includes(a.id),
      ).length;
      return `本次将仅查询指定的 ${selectedValid} 个已授权邮箱 · ${modeLabel}模式`;
    }
    return `本次将仅查询已授权的 ${authCount} 个邮箱 · ${modeLabel}模式`;
  }, [accountId, activeApproval.label, authorizedAccounts, message, prefs.scope, prefs.selectedAccountIds]);

  const defaultThinkingHint =
    effectiveProvider === "local_cli" && activeDetectedCli?.defaultThinkingEffort
      ? `跟随本机默认（当前：${activeDetectedCli.defaultThinkingEffort}）`
      : "跟随模型默认深度";

  const updatePrefs = useCallback((patch: Partial<AiComposerPrefs>) => {
    setPrefs((prev) => {
      const next: AiComposerPrefs = { ...prev, ...patch };
      persistPrefs(next);
      return next;
    });
  }, []);

  const clearElapsedTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    startedAtRef.current = null;
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = chatBodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const rescanLocalClis = useCallback(async () => {
    setCliScanning(true);
    try {
      const res = await invoke<DetectedCliSummary[]>("detect_local_ai_clis");
      if (Array.isArray(res)) {
        setDetectedClis(res);
      }
    } catch {
      // 静默容错，不阻断侧栏使用
    } finally {
      setCliScanning(false);
    }
  }, []);

  const loadApiModels = useCallback(async () => {
    const baseUrl = settings?.apiBaseUrl?.trim();
    if (!baseUrl) {
      setApiModelsError("尚未配置 API 地址，可直接在下方输入模型名");
      return;
    }
    setApiModelsLoading(true);
    setApiModelsError(null);
    try {
      const res = await invoke<string[]>("fetch_ai_models", {
        baseUrl,
        apiKey: null,
      });
      setApiModels(Array.isArray(res) ? res : []);
    } catch {
      setApiModelsError("暂未能拉取模型列表，可直接在下方输入模型名");
    } finally {
      setApiModelsLoading(false);
    }
  }, [settings?.apiBaseUrl]);

  // 仅在首次打开且尚未有对话时自动挂接当前正在阅读的邮件，避免切信偷偷混入。
  useEffect(() => {
    if (open && turns.length === 0) {
      setAttachedMessage(message);
    }
  }, [open, message, turns.length]);

  // 打开时读取 AI 配置与已检测本机 CLI（静默容错）。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve(invoke<AiSettingsSummary>("get_ai_settings"))
      .then((res) => {
        if (cancelled) return;
        setSettingsLoaded(true);
        if (!res || typeof res !== "object") return;
        setSettings(res);
        if (res.apiBaseUrl?.trim()) setSetupBaseUrl(res.apiBaseUrl.trim());
        if (res.apiModel?.trim()) setSetupModel(res.apiModel.trim());
      })
      .catch(() => {
        if (!cancelled) setSettingsLoaded(true);
      });
    void Promise.resolve(invoke<DetectedCliSummary[]>("detect_local_ai_clis"))
      .then((res) => {
        if (cancelled || !Array.isArray(res)) return;
        setDetectedClis(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 打开模型菜单且当前为 S Agent / 自定义 API 时拉取可用模型列表。
  useEffect(() => {
    if (open && openPopover === "model" && effectiveProvider === "custom_api") {
      if (apiModels.length === 0 && !apiModelsLoading && !apiModelsError) {
        void loadApiModels();
      }
    }
  }, [
    apiModels.length,
    apiModelsError,
    apiModelsLoading,
    effectiveProvider,
    loadApiModels,
    open,
    openPopover,
  ]);

  // 点击外部与 Escape 键关闭下拉菜单/浮层。
  useEffect(() => {
    if (!historyOpen && !openPopover) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        (historyOpen || openPopover === "cli") &&
        headerRef.current &&
        !headerRef.current.contains(target)
      ) {
        setHistoryOpen(false);
        if (openPopover === "cli") setOpenPopover(null);
      }
      if (
        openPopover === "scopeAccounts" &&
        scopeRef.current &&
        !scopeRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
      if (
        openPopover &&
        openPopover !== "cli" &&
        openPopover !== "scopeAccounts" &&
        controlsRef.current &&
        !controlsRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHistoryOpen(false);
        setOpenPopover(null);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [historyOpen, openPopover]);

  // 输入框随内容平滑自增高（最高 140px）。
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!input) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, [input]);

  // 卸载时清理所有定时器与悬空请求。
  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      clearElapsedTimer();
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, [clearElapsedTimer]);

  // 当消息变化时，仅在用户原本处于底部时自动跟随滚动。
  useEffect(() => {
    if (isAtBottomRef.current) {
      scrollToBottom();
    }
  }, [turns, running, scrollToBottom]);

  const saveSessionSnapshot = useCallback(
    (sessionId: string, nextTurns: ChatTurn[]) => {
      if (nextTurns.length === 0) return;
      const snapshot: ChatSession = {
        id: sessionId,
        title: deriveSessionTitle(nextTurns),
        updatedAt: Date.now(),
        turns: nextTurns,
      };
      setSessions((prev) => {
        const filtered = prev.filter((item) => item.id !== sessionId);
        const next = [snapshot, ...filtered].slice(0, MAX_STORED_SESSIONS);
        persistSessions(next);
        return next;
      });
    },
    [],
  );

  const applyTodoIfNeeded = useCallback(
    (action: SAgentProposedAction) => {
      if (!onAddTodoFromAgent || appliedTodoIdsRef.current.has(action.id)) return;
      appliedTodoIdsRef.current.add(action.id);
      const firstTarget = action.targets[0];
      const msgId =
        firstTarget?.messageId ||
        (firstTarget
          ? `${firstTarget.accountId}:${firstTarget.folderId}:${firstTarget.uid}`
          : `agent-${action.id}`);
      onAddTodoFromAgent({
        messageId: msgId,
        accountId: firstTarget?.accountId || action.accountId,
        folderId: firstTarget?.folderId || "",
        uid: firstTarget?.uid ?? 0,
        title: action.todoTitle || action.title || "AI 待办事项",
        sender: firstTarget?.from || action.accountEmail,
        dueAt: parseDueAtMs(action.todoDueAt),
      });
    },
    [onAddTodoFromAgent],
  );

  const handleSaveQuickApiSetup = useCallback(async () => {
    const cleanBase = setupBaseUrl.trim().replace(/\/+$/, "");
    const cleanModel = setupModel.trim();
    const cleanKey = setupApiKey.trim();
    if (!cleanBase || (!cleanBase.startsWith("http://") && !cleanBase.startsWith("https://"))) {
      setSetupError("请输入以 http:// 或 https:// 开头的 Base URL");
      return;
    }
    if (!cleanModel) {
      setSetupError("请输入模型名称");
      return;
    }
    if (!cleanKey && !settings?.hasApiKey) {
      setSetupError("请输入 API Key（将安全保存至系统钥匙串）");
      return;
    }
    setSetupSaving(true);
    setSetupError(null);
    try {
      const saved = await invoke<AiSettingsSummary>("save_ai_settings", {
        settings: {
          enabled: true,
          provider: settings?.provider ?? "custom_api",
          cliCommand: settings?.cliCommand ?? "",
          apiBaseUrl: cleanBase,
          apiModel: cleanModel,
          allowedAccountIds: settings?.allowedAccountIds ?? [],
          includeAttachments: settings?.includeAttachments ?? false,
          consentAcknowledged: true,
          mcpEnabled: settings?.mcpEnabled ?? false,
          mcpPort: settings?.mcpPort ?? 0,
          mcpClients: settings?.mcpClients ?? [],
        },
        newApiKey: cleanKey || null,
        clearApiKey: false,
      });
      setSettings(saved);
      setSetupApiKey("");
      setApiModels([]);
      setApiModelsError(null);
      onNotice?.({ kind: "ok", text: "已保存模型 API 配置（密钥已写入系统钥匙串）" });
    } catch (e) {
      setSetupError(String(e));
    } finally {
      setSetupSaving(false);
    }
  }, [onNotice, settings, setupApiKey, setupBaseUrl, setupModel]);

  const updateActionInTurns = useCallback(
    (
      turnId: string,
      actionId: string,
      updater: (action: SAgentProposedAction) => SAgentProposedAction,
    ) => {
      setTurns((prev) => {
        const next = prev.map((t) => {
          if (t.id !== turnId || !t.actions) return t;
          return {
            ...t,
            actions: t.actions.map((a) => (a.id === actionId ? updater(a) : a)),
          };
        });
        saveSessionSnapshot(activeSessionId, next);
        return next;
      });
    },
    [activeSessionId, saveSessionSnapshot],
  );

  const handleConfirmAction = useCallback(
    async (turnId: string, action: SAgentProposedAction) => {
      if (executingActionIds[action.id]) return;

      if (action.kind === "create_todo") {
        applyTodoIfNeeded(action);
        const execRes: SAgentExecuteActionResult = {
          actionId: action.id,
          kind: action.kind,
          succeededCount: 1,
          failedCount: 0,
          failures: [],
          summary: "已添加到待办事项列表",
          refreshRequired: false,
        };
        updateActionInTurns(turnId, action.id, (cur) => ({
          ...cur,
          status: "executed",
          execution: execRes,
          todoApplied: true,
        }));
        return;
      }

      setExecutingActionIds((prev) => ({ ...prev, [action.id]: true }));
      try {
        const res = await invoke<SAgentExecuteActionResult>("execute_s_agent_action", {
          request: {
            actionId: action.id,
            kind: action.kind,
            accountId: action.accountId,
            targets: action.targets,
            destinationFolderId: action.destinationFolderId ?? null,
            destinationFolderName: action.destinationFolderName ?? null,
            compose: action.compose ?? null,
            todoTitle: action.todoTitle ?? null,
            todoDueAt: action.todoDueAt ?? null,
            confirmedByUser: true,
            approvalMode: prefs.approvalMode,
          },
        });
        updateActionInTurns(turnId, action.id, (cur) => ({
          ...cur,
          status: "executed",
          execution: res,
        }));
        if (res.refreshRequired) {
          void onMailMutated?.(action.accountId);
        }
      } catch (e) {
        const errMsg = String(e);
        updateActionInTurns(turnId, action.id, (cur) => ({
          ...cur,
          status: "executed",
          execution: {
            actionId: action.id,
            kind: action.kind,
            succeededCount: 0,
            failedCount: Math.max(1, action.targets.length),
            failures: [{ target: action.accountEmail, reason: errMsg }],
            summary: `执行失败：${errMsg}`,
            refreshRequired: false,
          },
        }));
      } finally {
        setExecutingActionIds((prev) => {
          const next = { ...prev };
          delete next[action.id];
          return next;
        });
      }
    },
    [applyTodoIfNeeded, executingActionIds, onMailMutated, prefs.approvalMode, updateActionInTurns],
  );

  const handleUndoAction = useCallback(
    async (turnId: string, action: SAgentProposedAction) => {
      const undoReq = action.execution?.undoRequest;
      if (!undoReq || executingActionIds[action.id]) return;

      setExecutingActionIds((prev) => ({ ...prev, [action.id]: true }));
      try {
        const res = await invoke<SAgentExecuteActionResult>("execute_s_agent_action", {
          request: undoReq,
        });
        updateActionInTurns(turnId, action.id, (cur) => ({
          ...cur,
          undone: true,
          execution: cur.execution
            ? {
                ...cur.execution,
                undoRequest: null,
                summary: `${cur.execution.summary}（已撤销：${res.summary}）`,
              }
            : res,
        }));
        if (res.refreshRequired) {
          void onMailMutated?.(action.accountId);
        }
        onNotice?.({ kind: "ok", text: "已撤销刚才的邮件操作" });
      } catch (e) {
        onNotice?.({ kind: "error", text: `撤销失败：${String(e)}` });
      } finally {
        setExecutingActionIds((prev) => {
          const next = { ...prev };
          delete next[action.id];
          return next;
        });
      }
    },
    [executingActionIds, onMailMutated, onNotice, updateActionInTurns],
  );

  const handleStop = useCallback(() => {
    if (!running) return;
    requestIdRef.current += 1;
    const elapsed =
      startedAtRef.current !== null ? Date.now() - startedAtRef.current : elapsedMs;
    clearElapsedTimer();
    setRunning(false);
    setElapsedMs(0);
    setTurns((prev) => {
      const next: ChatTurn[] = [
        ...prev,
        {
          id: makeId("a"),
          role: "assistant",
          text: "",
          stopped: true,
          elapsedMs: elapsed,
        },
      ];
      saveSessionSnapshot(activeSessionId, next);
      return next;
    });
  }, [activeSessionId, clearElapsedTimer, elapsedMs, running, saveSessionSnapshot]);

  const handleNewSession = useCallback(() => {
    requestIdRef.current += 1;
    clearElapsedTimer();
    setRunning(false);
    setElapsedMs(0);
    setTurns([]);
    setInput("");
    setExpandedTraces({});
    setHistoryOpen(false);
    setOpenPopover(null);
    setActiveSessionId(makeId("s"));
    setAttachedMessage(message);
    isAtBottomRef.current = true;
  }, [clearElapsedTimer, message]);

  const handleSelectSession = useCallback(
    (session: ChatSession) => {
      requestIdRef.current += 1;
      clearElapsedTimer();
      setRunning(false);
      setElapsedMs(0);
      setActiveSessionId(session.id);
      setTurns(session.turns);
      setExpandedTraces({});
      setHistoryOpen(false);
      setOpenPopover(null);
      isAtBottomRef.current = true;
    },
    [clearElapsedTimer],
  );

  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      setSessions((prev) => {
        const next = prev.filter((item) => item.id !== sessionId);
        persistSessions(next);
        return next;
      });
      if (sessionId === activeSessionId) {
        handleNewSession();
      }
    },
    [activeSessionId, handleNewSession],
  );

  const handleCopy = useCallback((turn: ChatTurn) => {
    const plain = markdownToPlainReply(turn.text);
    void copyTextSafely(plain).then(() => {
      setCopiedTurnId(turn.id);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedTurnId(null);
      }, 1600);
    });
  }, []);

  const toggleTrace = useCallback((turnId: string) => {
    setExpandedTraces((prev) => ({ ...prev, [turnId]: !prev[turnId] }));
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = chatBodyRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    isAtBottomRef.current = distance <= BOTTOM_THRESHOLD_PX;
  }, []);

  const handleApplyCustomModel = useCallback(() => {
    const trimmed = customModelInput.trim();
    if (!trimmed) return;
    updatePrefs({ modelOverride: trimmed });
    setCustomModelInput("");
    setOpenPopover(null);
  }, [customModelInput, updatePrefs]);

  const togglePopover = useCallback((target: Exclude<OpenPopover, null>) => {
    setHistoryOpen(false);
    setOpenPopover((prev) => (prev === target ? null : target));
  }, []);

  const toggleSelectedAccount = useCallback(
    (accId: string) => {
      setPrefs((prev) => {
        const exists = prev.selectedAccountIds.includes(accId);
        const nextIds = exists
          ? prev.selectedAccountIds.filter((id) => id !== accId)
          : [...prev.selectedAccountIds, accId];
        const next: AiComposerPrefs = {
          ...prev,
          scope: "selected_accounts",
          selectedAccountIds: nextIds,
        };
        persistPrefs(next);
        return next;
      });
    },
    [],
  );

  const runPrompt = useCallback(
    async (task: string, prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed || running) return;

      const reqId = requestIdRef.current + 1;
      requestIdRef.current = reqId;
      const sessionId = activeSessionId;

      const userTurn: ChatTurn = {
        id: makeId("u"),
        role: "user",
        text: trimmed,
        task,
      };

      const recentHistory = turns
        .filter((t) => t.role === "user" || (t.role === "assistant" && !t.stopped && t.text))
        .slice(-10)
        .map((t) => ({
          role: t.role === "user" ? "user" : "assistant",
          content: t.text,
        }));

      isAtBottomRef.current = true;
      setHistoryOpen(false);
      setOpenPopover(null);
      setTurns((prev) => {
        const next = [...prev, userTurn];
        saveSessionSnapshot(sessionId, next);
        return next;
      });
      setInput("");
      setRunning(true);
      setElapsedMs(0);

      const startedAt = Date.now();
      clearElapsedTimer();
      startedAtRef.current = startedAt;
      timerRef.current = window.setInterval(() => {
        if (startedAtRef.current !== null && !document.hidden) {
          setElapsedMs(Date.now() - startedAtRef.current);
        }
      }, 500);

      try {
        // 若用户在配置尚未加载完成时立即发送，先等待一次权威配置再决定引擎，避免误调错误命令。
        let activeSettings = settings;
        let activeClis = detectedClis;
        if (!settingsLoaded && !prefs.engineOverride) {
          try {
            const loaded = await invoke<AiSettingsSummary>("get_ai_settings");
            if (loaded && typeof loaded === "object") {
              activeSettings = loaded;
              setSettings(loaded);
              if (loaded.apiBaseUrl?.trim()) setSetupBaseUrl(loaded.apiBaseUrl.trim());
              if (loaded.apiModel?.trim()) setSetupModel(loaded.apiModel.trim());
            }
          } catch {
            // 忽略并走默认回退
          }
          setSettingsLoaded(true);
        }
        const resolvedEngine: EngineKind = prefs.engineOverride
          ? prefs.engineOverride
          : activeSettings?.provider === "local_cli" &&
              (activeClis.some((cli) => cli.available) ||
                Boolean(activeSettings?.cliCommand?.trim()))
            ? "local_cli"
            : "s_agent";
        const useSAgent = resolvedEngine === "s_agent";
        const resolvedProvider: AiProviderKind =
          resolvedEngine === "local_cli" ? "local_cli" : "custom_api";

        const ctxBody =
          attachedMessage && message && attachedMessage.id === message.id
            ? body?.textPlain ?? message.snippet ?? ""
            : attachedMessage?.snippet ?? "";

        if (useSAgent) {
          const res = await invoke<SAgentTurnResult>("run_s_agent_turn", {
            request: {
              prompt: trimmed,
              history: recentHistory,
              scope: prefs.scope,
              currentAccountId: accountId ?? message?.accountId ?? null,
              selectedAccountIds: prefs.selectedAccountIds,
              currentMessage: attachedMessage
                ? {
                    accountId: attachedMessage.accountId,
                    folderId: attachedMessage.folderId,
                    uid: attachedMessage.uid,
                    subject: attachedMessage.subject ?? null,
                    from: attachedMessage.from?.[0]?.email ?? null,
                    bodyText: ctxBody,
                  }
                : null,
              modelOverride: prefs.modelOverride,
              thinkingEffort: prefs.thinkingEffort,
              approvalMode: prefs.approvalMode,
            },
          });
          if (requestIdRef.current !== reqId) return;

          const totalElapsed = Date.now() - startedAt;
          let shouldRefresh = false;
          const actions = Array.isArray(res.actions) ? res.actions : [];
          const normalizedActions: SAgentProposedAction[] = actions.map((act) => {
            if (act.status === "auto_apply_frontend" && act.kind === "create_todo") {
              applyTodoIfNeeded(act);
              return {
                ...act,
                status: "executed",
                todoApplied: true,
                execution: {
                  actionId: act.id,
                  kind: act.kind,
                  succeededCount: 1,
                  failedCount: 0,
                  failures: [],
                  summary: "已自动添加至待办列表",
                  refreshRequired: false,
                },
              };
            }
            if (act.status === "executed" && act.execution?.refreshRequired) {
              shouldRefresh = true;
            }
            return act;
          });

          const assistantTurn: ChatTurn = {
            id: makeId("a"),
            role: "assistant",
            text: typeof res.reply === "string" ? res.reply : "",
            task,
            traceSteps: Array.isArray(res.traceSteps) ? res.traceSteps : [],
            elapsedMs: totalElapsed,
            modelOrCli: `S Agent · ${res.modelUsed || "内置"}`,
            referencedMessages: Array.isArray(res.referencedMessages)
              ? res.referencedMessages
              : [],
            actions: normalizedActions,
          };
          setTurns((prev) => {
            const next = [...prev, assistantTurn];
            saveSessionSnapshot(sessionId, next);
            return next;
          });
          if (shouldRefresh) {
            void onMailMutated?.();
          }
          return;
        }

        // 本机 CLI / 自定义 API 单轮模式（完整保留 PR #105 行为）
        const traceSteps: string[] = [];
        if (attachedMessage) {
          traceSteps.push(
            `读取邮件上下文：${attachedMessage.subject || "（无主题）"}`,
          );
        } else {
          traceSteps.push("未附带邮件上下文");
        }
        const taskLabel =
          task === "summarize"
            ? "总结要点"
            : task === "draft_reply"
              ? "起草回复"
              : task === "extract_todos"
                ? "提取待办"
                : "对话问答";
        traceSteps.push(`执行任务：${taskLabel}`);

        const res = await invoke<{ output: string; modelOrCli?: string }>(
          "run_ai_task",
          {
            request: {
              accountId,
              task,
              prompt: trimmed,
              contextSubject: attachedMessage?.subject ?? null,
              contextFrom: attachedMessage?.from?.[0]?.email ?? null,
              contextBody: attachedMessage ? ctxBody : null,
              providerOverride: resolvedProvider,
              cliCommandOverride:
                resolvedProvider === "local_cli" ? prefs.cliCommandOverride : null,
              modelOverride: prefs.modelOverride,
              thinkingEffort: prefs.thinkingEffort,
              approvalMode: prefs.approvalMode,
            },
          },
        );
        if (requestIdRef.current !== reqId) return;

        const totalElapsed = Date.now() - startedAt;
        if (typeof res.modelOrCli === "string" && res.modelOrCli.trim()) {
          traceSteps.push(`调用完成：${res.modelOrCli.trim()}`);
        }
        const assistantTurn: ChatTurn = {
          id: makeId("a"),
          role: "assistant",
          text: typeof res.output === "string" ? res.output : "",
          task,
          traceSteps,
          elapsedMs: totalElapsed,
          modelOrCli: res.modelOrCli,
        };
        setTurns((prev) => {
          const next = [...prev, assistantTurn];
          saveSessionSnapshot(sessionId, next);
          return next;
        });
      } catch (e) {
        if (requestIdRef.current !== reqId) return;
        const errText = String(e);
        const info = classifyAiError(errText);
        const errorTurn: ChatTurn = {
          id: makeId("e"),
          role: "error",
          text: errText,
          errorKind: info.kind,
        };
        setTurns((prev) => {
          const next = [...prev, errorTurn];
          saveSessionSnapshot(sessionId, next);
          return next;
        });
      } finally {
        if (requestIdRef.current === reqId) {
          clearElapsedTimer();
          setRunning(false);
          setElapsedMs(0);
        }
      }
    },
    [
      accountId,
      activeSessionId,
      applyTodoIfNeeded,
      attachedMessage,
      body,
      clearElapsedTimer,
      detectedClis,
      message,
      onMailMutated,
      prefs,
      running,
      saveSessionSnapshot,
      settings,
      settingsLoaded,
      turns,
    ],
  );

  if (!open) return null;

  return (
    <aside
      className="ai-sidebar ai-sidebar-v2"
      data-testid="ai-sidebar"
      aria-label="AI 助手"
    >
      {/* 1. 顶栏：内置 S Agent / 本机 CLI / 自定义 API 切换 + 历史/新对话/设置/关闭 */}
      <header className="ai-sidebar-head" ref={headerRef}>
        <div className="ai-cli-picker">
          <button
            type="button"
            className={
              openPopover === "cli"
                ? "ai-cli-trigger ai-cli-trigger-open"
                : "ai-cli-trigger"
            }
            data-testid="ai-cli-selector"
            title={cliHeaderInfo.title}
            aria-label="选择 AI 引擎"
            aria-expanded={openPopover === "cli"}
            aria-haspopup="menu"
            onClick={() => togglePopover("cli")}
          >
            {cliHeaderInfo.isCustomApi ? (
              <Globe size={13} className="ai-cli-globe" aria-hidden="true" />
            ) : cliHeaderInfo.isSAgent ? (
              <span
                className={
                  cliHeaderInfo.connected
                    ? "ai-cli-dot ai-cli-dot-online"
                    : "ai-cli-dot ai-cli-dot-agent"
                }
                aria-hidden="true"
              />
            ) : (
              <span
                className={
                  cliHeaderInfo.connected
                    ? "ai-cli-dot ai-cli-dot-online"
                    : "ai-cli-dot"
                }
                aria-hidden="true"
              />
            )}
            <span className="ai-cli-trigger-text">{cliHeaderInfo.label}</span>
            {cliHeaderInfo.versionShort && (
              <span className="ai-cli-trigger-ver">{cliHeaderInfo.versionShort}</span>
            )}
            <ChevronDown size={12} aria-hidden="true" />
          </button>

          {openPopover === "cli" && (
            <div
              className="ai-cli-popover"
              data-testid="ai-cli-popover"
              role="menu"
            >
              <div className="ai-popover-section-label">内置智能体</div>
              <button
                type="button"
                className={
                  effectiveEngine === "s_agent"
                    ? "ai-popover-item ai-popover-item-active"
                    : "ai-popover-item"
                }
                data-testid="ai-cli-option-s_agent"
                onClick={() => {
                  updatePrefs({
                    engineOverride: "s_agent",
                    providerOverride: "custom_api",
                    cliCommandOverride: null,
                    modelOverride: null,
                  });
                  setOpenPopover(null);
                }}
              >
                <div className="ai-cli-item-main">
                  <span className="ai-cli-badge-agent" aria-hidden="true">
                    S
                  </span>
                  <div className="ai-popover-item-copy">
                    <span className="ai-popover-item-title">S Agent（内置）</span>
                    <span className="ai-popover-item-desc">
                      跨邮箱查信 · 分级代办 · 安全预览
                    </span>
                  </div>
                </div>
                {effectiveEngine === "s_agent" && (
                  <Check size={13} className="ai-popover-check" aria-hidden="true" />
                )}
              </button>

              <div className="ai-popover-divider" />
              <div className="ai-popover-section-label">本机已安装 CLI</div>
              {availableCliSwitchItems.length === 0 ? (
                <div className="ai-cli-empty">
                  <p className="ai-cli-empty-text">
                    未检测到 Claude Code、Codex CLI 或 Gemini CLI。可直接使用内置 S Agent，或前往设置手动指定路径。
                  </p>
                  <button
                    type="button"
                    className="ai-cli-settings-link"
                    onClick={() => {
                      setOpenPopover(null);
                      onOpenAiSettings();
                    }}
                  >
                    前往设置指定路径
                  </button>
                </div>
              ) : (
                <div className="ai-cli-list">
                  {availableCliSwitchItems.map((cli) => {
                    const active =
                      effectiveEngine === "local_cli" &&
                      effectiveCliCommand === cli.command;
                    const metaParts: string[] = [];
                    if (cli.version) metaParts.push(cli.version);
                    if (cli.resolvedPath) metaParts.push(cli.resolvedPath);
                    return (
                      <button
                        key={cli.id}
                        type="button"
                        className={
                          active
                            ? "ai-popover-item ai-popover-item-active"
                            : "ai-popover-item"
                        }
                        data-testid={`ai-cli-option-${cli.id}`}
                        onClick={() => {
                          updatePrefs({
                            engineOverride: "local_cli",
                            providerOverride: "local_cli",
                            cliCommandOverride: cli.command,
                            modelOverride: null,
                          });
                          setOpenPopover(null);
                        }}
                      >
                        <div className="ai-cli-item-main">
                          <span
                            className={
                              cli.available
                                ? "ai-cli-dot ai-cli-dot-online"
                                : "ai-cli-dot"
                            }
                            aria-hidden="true"
                          />
                          <div className="ai-popover-item-copy">
                            <span className="ai-popover-item-title">{cli.label}</span>
                            {metaParts.length > 0 && (
                              <span className="ai-popover-item-desc ai-popover-item-mono">
                                {metaParts.join(" · ")}
                              </span>
                            )}
                          </div>
                        </div>
                        {active && (
                          <Check size={13} className="ai-popover-check" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="ai-popover-divider" />
              <button
                type="button"
                className={
                  effectiveEngine === "custom_api"
                    ? "ai-popover-item ai-popover-item-active"
                    : "ai-popover-item"
                }
                data-testid="ai-cli-option-custom_api"
                onClick={() => {
                  updatePrefs({
                    engineOverride: "custom_api",
                    providerOverride: "custom_api",
                    cliCommandOverride: null,
                    modelOverride: null,
                  });
                  setOpenPopover(null);
                }}
              >
                <div className="ai-cli-item-main">
                  <Globe size={13} className="ai-cli-globe" aria-hidden="true" />
                  <div className="ai-popover-item-copy">
                    <span className="ai-popover-item-title">自定义 API</span>
                    <span className="ai-popover-item-desc">
                      {settings?.apiBaseUrl || "使用 OpenAI 兼容接口"}
                    </span>
                  </div>
                </div>
                {effectiveEngine === "custom_api" && (
                  <Check size={13} className="ai-popover-check" aria-hidden="true" />
                )}
              </button>

              <div className="ai-popover-divider" />
              <button
                type="button"
                className="ai-cli-rescan-btn"
                data-testid="ai-cli-rescan-btn"
                disabled={cliScanning}
                onClick={() => void rescanLocalClis()}
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>{cliScanning ? "正在检测本机 CLI…" : "重新检测本机 CLI"}</span>
              </button>
            </div>
          )}
        </div>

        <div className="ai-sidebar-actions">
          <div className="ai-history-anchor">
            <button
              type="button"
              className="ai-icon-btn"
              data-testid="ai-history-toggle-btn"
              title="历史对话"
              aria-label="切换历史对话列表"
              aria-expanded={historyOpen}
              onClick={() => {
                setOpenPopover(null);
                setHistoryOpen((v) => !v);
              }}
            >
              <Clock size={15} aria-hidden="true" />
            </button>

            {historyOpen && (
              <div className="ai-history-panel" data-testid="ai-history-panel">
                <button
                  type="button"
                  className="ai-history-new"
                  onClick={handleNewSession}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>新建对话</span>
                </button>
                <div className="ai-history-divider" />
                <div className="ai-history-head">
                  <span>历史对话（{sessions.length}）</span>
                </div>
                {sessions.length === 0 ? (
                  <p className="ai-history-empty">暂无历史对话。</p>
                ) : (
                  <div className="ai-history-list">
                    {sessions.map((session) => (
                      <div
                        key={session.id}
                        className={
                          session.id === activeSessionId
                            ? "ai-history-item ai-history-item-active"
                            : "ai-history-item"
                        }
                      >
                        <button
                          type="button"
                          className="ai-history-select"
                          onClick={() => handleSelectSession(session)}
                        >
                          <span className="ai-history-title">{session.title}</span>
                          <span className="ai-history-meta">
                            {session.turns.length} 条消息
                          </span>
                        </button>
                        <button
                          type="button"
                          className="ai-history-del"
                          aria-label={`删除会话：${session.title}`}
                          onClick={() => handleDeleteSession(session.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className="ai-icon-btn"
            data-testid="ai-new-session-btn"
            title="新对话"
            aria-label="新对话"
            onClick={handleNewSession}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-icon-btn"
            title="AI 设置"
            aria-label="打开 AI 设置"
            onClick={onOpenAiSettings}
          >
            <Settings size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-icon-btn"
            title="收起 AI 侧栏"
            aria-label="收起 AI 侧栏"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* 2. 消息流 / 快速接入卡片 / 居中克制的空态欢迎区 */}
      <div
        className="ai-chat-body"
        ref={chatBodyRef}
        data-testid="ai-chat-body"
        onScroll={handleChatScroll}
      >
        {isSAgentMode && settingsLoaded && !sAgentConfigured && (
          <section
            className="s-agent-setup-card"
            data-testid="s-agent-setup-card"
            aria-label="快速接入模型 API"
          >
            <div className="s-agent-setup-head">
              <KeyRound size={14} aria-hidden="true" />
              <span>快速接入模型 API</span>
            </div>
            <p className="s-agent-setup-desc">
              无需安装本机 CLI。API Key 将直接写入系统钥匙串（不存 localStorage），保存后即可启用内置 S Agent。
            </p>
            <div className="s-agent-setup-field">
              <label className="s-agent-setup-label" htmlFor="s-agent-base-url">
                Base URL（OpenAI 兼容）
              </label>
              <input
                id="s-agent-base-url"
                type="text"
                className="s-agent-setup-input"
                data-testid="s-agent-setup-base-url"
                placeholder="https://api.openai.com/v1"
                value={setupBaseUrl}
                onChange={(e) => setSetupBaseUrl(e.target.value)}
              />
            </div>
            <div className="s-agent-setup-field">
              <label className="s-agent-setup-label" htmlFor="s-agent-model">
                模型名称
              </label>
              <input
                id="s-agent-model"
                type="text"
                className="s-agent-setup-input"
                data-testid="s-agent-setup-model"
                placeholder="gpt-4o-mini"
                value={setupModel}
                onChange={(e) => setSetupModel(e.target.value)}
              />
            </div>
            <div className="s-agent-setup-field">
              <label className="s-agent-setup-label" htmlFor="s-agent-api-key">
                API Key
              </label>
              <input
                id="s-agent-api-key"
                type="password"
                className="s-agent-setup-input"
                data-testid="s-agent-setup-api-key"
                placeholder="sk-..."
                value={setupApiKey}
                onChange={(e) => setSetupApiKey(e.target.value)}
              />
            </div>
            {setupError && (
              <p className="s-agent-setup-error" role="alert">
                {setupError}
              </p>
            )}
            <div className="s-agent-setup-actions">
              <button
                type="button"
                className="s-agent-btn-primary"
                data-testid="s-agent-setup-save"
                disabled={setupSaving}
                onClick={() => void handleSaveQuickApiSetup()}
              >
                {setupSaving ? "保存中…" : "保存并启用"}
              </button>
              <button
                type="button"
                className="s-agent-btn-secondary"
                onClick={onOpenAiSettings}
              >
                打开设置
              </button>
            </div>
          </section>
        )}

        {isSAgentMode && settingsLoaded && sAgentConfigured && authorizedAccounts.length === 0 && (
          <div className="s-agent-auth-warn" data-testid="s-agent-auth-warn">
            <span className="s-agent-auth-warn-text">
              尚未授权任何邮箱账号，S Agent 无法读取或操作邮件。
            </span>
            <button
              type="button"
              className="ai-error-cta"
              onClick={onOpenAiSettings}
            >
              去授权
            </button>
          </div>
        )}

        {turns.length === 0 && !running ? (
          <div className="ai-welcome" data-testid="ai-welcome">
            <div className="ai-welcome-mark" aria-hidden="true">
              <Sparkle size={18} weight="duotone" />
            </div>
            <h3 className="ai-welcome-title">有什么可以帮您处理邮件？</h3>
            <p className="ai-welcome-sub">
              {isSAgentMode
                ? "可跨已授权邮箱查信、核查回复状态并生成待办；发送、转发与删除始终需人工确认"
                : "仅分析引用内容，发信、转发与删除均需人工确认"}
            </p>
            <div className="ai-welcome-chips">
              <button
                type="button"
                className="ai-suggest-chip"
                data-testid="ai-quick-summarize"
                onClick={() =>
                  void runPrompt(
                    "summarize",
                    "请用 3 条以内要点总结这封邮件的核心结论与需要我确认的事项。",
                  )
                }
              >
                <Sparkle size={13} aria-hidden="true" />
                <span>总结这封邮件</span>
              </button>
              <button
                type="button"
                className="ai-suggest-chip"
                data-testid="ai-quick-draft-reply"
                onClick={() =>
                  void runPrompt(
                    "draft_reply",
                    "请起草一封礼貌简洁的中文回复正文，只输出可直接放入回复框的正文内容。",
                  )
                }
              >
                <PenLine size={13} aria-hidden="true" />
                <span>帮我起草回复</span>
              </button>
              <button
                type="button"
                className="ai-suggest-chip"
                data-testid="ai-quick-todos"
                onClick={() =>
                  void runPrompt(
                    "extract_todos",
                    "请从这封邮件中提取具体的待办事项、责任人与截止时间；没有则明确说明。",
                  )
                }
              >
                <ListTodo size={13} aria-hidden="true" />
                <span>提取待办事项</span>
              </button>
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            if (turn.role === "user") {
              return (
                <div
                  key={turn.id}
                  className="ai-msg-row ai-msg-row-user"
                  data-testid="ai-turn-user"
                >
                  <div className="ai-msg-user">{turn.text}</div>
                </div>
              );
            }

            if (turn.role === "error") {
              const info = classifyAiError(turn.text);
              const isPermissionOrConfig =
                info.kind === "auth" || info.kind === "config";
              return (
                <div
                  key={turn.id}
                  className="ai-msg-row ai-msg-row-error"
                  data-testid="ai-turn-error"
                >
                  <div
                    className={
                      isPermissionOrConfig
                        ? "ai-error-inline ai-error-inline-warn"
                        : "ai-error-inline"
                    }
                    role="alert"
                  >
                    {info.kind === "auth" ? (
                      <KeyRound size={14} className="ai-error-icon" aria-hidden="true" />
                    ) : (
                      <AlertCircle size={14} className="ai-error-icon" aria-hidden="true" />
                    )}
                    <span className="ai-error-text">{turn.text}</span>
                    <button
                      type="button"
                      className="ai-error-cta"
                      data-testid="ai-error-cta"
                      onClick={onOpenAiSettings}
                    >
                      {info.ctaLabel}
                    </button>
                  </div>
                </div>
              );
            }

            const traceSteps = turn.traceSteps ?? [];
            const traceOpen = Boolean(expandedTraces[turn.id]);
            const draftHighlight = isLikelyDraftReply(turn);
            const sourceTag = formatTurnSourceTag(turn.modelOrCli, detectedClis);
            const refs = turn.referencedMessages ?? [];
            const actions = turn.actions ?? [];

            return (
              <div
                key={turn.id}
                className="ai-msg-row ai-msg-row-assistant"
                data-testid="ai-turn-assistant"
              >
                <div className="ai-msg-assistant">
                  {traceSteps.length > 0 && (
                    <div className="ai-trace">
                      <button
                        type="button"
                        className="ai-trace-toggle"
                        data-testid="ai-trace-toggle"
                        aria-expanded={traceOpen}
                        onClick={() => toggleTrace(turn.id)}
                      >
                        {traceOpen ? (
                          <ChevronDown size={12} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={12} aria-hidden="true" />
                        )}
                        <span className="ai-trace-label">
                          {traceSteps.length} 步记录
                          {typeof turn.elapsedMs === "number"
                            ? ` · ${formatElapsed(turn.elapsedMs)}`
                            : ""}
                        </span>
                      </button>
                      {traceOpen && (
                        <ul className="ai-trace-list">
                          {traceSteps.map((step, idx) => (
                            <li key={`${turn.id}-st-${idx}`}>{step}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {turn.stopped ? (
                    <div className="ai-stopped-note">已停止生成</div>
                  ) : (
                    <>
                      {renderMarkdownNodes(turn.text)}

                      {/* 引用原信列表 */}
                      {refs.length > 0 && (
                        <div className="s-agent-refs" data-testid="s-agent-refs">
                          <div className="s-agent-refs-label">
                            引用邮件（{refs.length}）
                          </div>
                          {refs.map((ref) => (
                            <div
                              key={`${ref.accountId}:${ref.folderId}:${ref.uid}`}
                              className="s-agent-ref-chip"
                              data-testid="s-agent-ref-chip"
                            >
                              <div className="s-agent-ref-meta">
                                <span className="s-agent-ref-badge">
                                  {ref.accountEmail}
                                  {ref.folderName ? ` · ${ref.folderName}` : ""}
                                </span>
                                <span className="s-agent-ref-subject">
                                  {ref.subject || "（无主题）"}
                                </span>
                                <span className="s-agent-ref-sender">
                                  {ref.from || "未知发件人"}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="s-agent-ref-open"
                                data-testid="s-agent-open-ref-btn"
                                onClick={() =>
                                  onJumpToMessage?.({
                                    accountId: ref.accountId,
                                    folderId: ref.folderId,
                                    uid: ref.uid,
                                  })
                                }
                              >
                                打开原信
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* 结构化动作计划 / 高风险安全预览 / 执行结果卡片 */}
                      {actions.length > 0 && (
                        <div className="s-agent-actions">
                          {actions.map((act) => {
                            const busy = Boolean(executingActionIds[act.id]);
                            const exec = act.execution;
                            const isComposeHighRisk =
                              act.highRisk &&
                              (act.kind === "send_email" || act.kind === "forward_email");
                            const cardClass = [
                              "s-agent-action-card",
                              act.status === "blocked_read_only"
                                ? "s-agent-action-card-blocked"
                                : act.status === "pending_confirmation" && act.highRisk
                                  ? "s-agent-action-card-high"
                                  : act.status === "executed" && exec && exec.failedCount > 0
                                    ? "s-agent-action-card-partial"
                                    : act.status === "executed" && exec
                                      ? "s-agent-action-card-done"
                                      : "",
                            ]
                              .filter(Boolean)
                              .join(" ");

                            return (
                              <div
                                key={act.id}
                                className={cardClass}
                                data-testid={
                                  act.status === "blocked_read_only"
                                    ? "s-agent-action-blocked"
                                    : act.status === "pending_confirmation" && act.highRisk
                                      ? "s-agent-high-risk-card"
                                      : "s-agent-action-card"
                                }
                              >
                                <div className="s-agent-action-head">
                                  <span
                                    className={
                                      act.highRisk
                                        ? "s-agent-action-kind s-agent-action-kind-high"
                                        : "s-agent-action-kind"
                                    }
                                  >
                                    {ACTION_KIND_LABELS[act.kind]}
                                  </span>
                                  <span className="s-agent-action-title">{act.title}</span>
                                  <span
                                    className="s-agent-action-account"
                                    data-testid="s-agent-action-account"
                                  >
                                    {act.accountEmail}
                                  </span>
                                </div>

                                {act.summary && (
                                  <p className="s-agent-action-summary">{act.summary}</p>
                                )}

                                {act.status === "pending_confirmation" && act.highRisk && (
                                  <div className="s-agent-high-risk-banner">
                                    <ShieldAlert size={13} aria-hidden="true" />
                                    <span>高风险操作 · 请逐项核对后再确认执行</span>
                                  </div>
                                )}

                                {/* 发信 / 转发高风险预览：显式展示发件账号/收件人/抄送/主题/正文/附件 */}
                                {isComposeHighRisk && act.compose && (
                                  <div
                                    className="s-agent-preview-grid"
                                    data-testid="s-agent-compose-preview"
                                  >
                                    <div className="s-agent-preview-row">
                                      <span className="s-agent-preview-key">发件账号</span>
                                      <span className="s-agent-preview-val">
                                        {act.accountEmail}
                                      </span>
                                    </div>
                                    <div className="s-agent-preview-row">
                                      <span className="s-agent-preview-key">收件人</span>
                                      <span className="s-agent-preview-val">
                                        {act.compose.to.length > 0
                                          ? act.compose.to.join(", ")
                                          : "（未填写）"}
                                      </span>
                                    </div>
                                    <div className="s-agent-preview-row">
                                      <span className="s-agent-preview-key">抄送</span>
                                      <span className="s-agent-preview-val">
                                        {act.compose.cc.length > 0
                                          ? act.compose.cc.join(", ")
                                          : "无"}
                                      </span>
                                    </div>
                                    <div className="s-agent-preview-row">
                                      <span className="s-agent-preview-key">主题</span>
                                      <span className="s-agent-preview-val">
                                        {act.compose.subject || "（无主题）"}
                                      </span>
                                    </div>
                                    <div className="s-agent-preview-row">
                                      <span className="s-agent-preview-key">附件</span>
                                      <span className="s-agent-preview-val">
                                        {act.compose.attachments.length > 0
                                          ? act.compose.attachments.join("、")
                                          : "无附件"}
                                      </span>
                                    </div>
                                    <div className="s-agent-preview-body">
                                      {act.compose.bodyText || "（正文为空）"}
                                    </div>
                                  </div>
                                )}

                                {/* 受影响邮件列表（非发信预览或同时存在目标时展示） */}
                                {act.targets.length > 0 && !isComposeHighRisk && (
                                  <ul className="s-agent-action-targets">
                                    {act.targets.slice(0, 5).map((t) => (
                                      <li key={`${t.accountId}:${t.folderId}:${t.uid}`}>
                                        {t.subject || `邮件 UID ${t.uid}`}
                                        {t.from ? `（${t.from}）` : ""}
                                      </li>
                                    ))}
                                    {act.targets.length > 5 && (
                                      <li>其余 {act.targets.length - 5} 封（共 {act.targets.length} 封）</li>
                                    )}
                                  </ul>
                                )}

                                {act.destinationFolderName && (
                                  <p className="s-agent-action-note">
                                    目标文件夹：{act.destinationFolderName}
                                  </p>
                                )}

                                {/* 状态分流 */}
                                {act.status === "blocked_read_only" && (
                                  <div className="s-agent-action-footer">
                                    <span className="s-agent-status-badge">
                                      仅观察模式已拦截，未产生任何修改
                                    </span>
                                    <button
                                      type="button"
                                      className="s-agent-btn-secondary"
                                      data-testid="s-agent-switch-ask-btn"
                                      onClick={() => updatePrefs({ approvalMode: "ask" })}
                                    >
                                      切换为逐次确认
                                    </button>
                                  </div>
                                )}

                                {act.status === "pending_confirmation" && !act.cancelled && (
                                  <div className="s-agent-action-footer">
                                    <button
                                      type="button"
                                      className={
                                        act.highRisk
                                          ? "s-agent-btn-danger"
                                          : "s-agent-btn-primary"
                                      }
                                      data-testid="s-agent-confirm-action-btn"
                                      disabled={busy}
                                      onClick={() => void handleConfirmAction(turn.id, act)}
                                    >
                                      {busy
                                        ? "正在执行…"
                                        : act.highRisk
                                          ? "核对无误，确认执行"
                                          : "确认执行"}
                                    </button>
                                    <button
                                      type="button"
                                      className="s-agent-btn-secondary"
                                      data-testid="s-agent-cancel-action-btn"
                                      disabled={busy}
                                      onClick={() =>
                                        updateActionInTurns(turn.id, act.id, (cur) => ({
                                          ...cur,
                                          cancelled: true,
                                        }))
                                      }
                                    >
                                      取消
                                    </button>
                                  </div>
                                )}

                                {act.cancelled && (
                                  <div className="s-agent-action-footer">
                                    <span className="s-agent-status-badge">已取消执行</span>
                                  </div>
                                )}

                                {act.status === "executed" && exec && (
                                  <div data-testid="s-agent-action-result">
                                    <div className="s-agent-action-note">
                                      <strong
                                        className={
                                          exec.failedCount > 0
                                            ? "s-agent-status-badge s-agent-status-badge-warn"
                                            : "s-agent-status-badge s-agent-status-badge-ok"
                                        }
                                      >
                                        成功 {exec.succeededCount} 项 / 失败 {exec.failedCount} 项
                                      </strong>
                                      {" · "}
                                      {exec.summary}
                                    </div>
                                    {exec.failures.length > 0 && (
                                      <ul className="s-agent-action-failures">
                                        {exec.failures.map((f, fIdx) => (
                                          <li key={`${act.id}-fail-${fIdx}`}>
                                            {f.target}：{f.reason}
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                    {exec.undoRequest && !act.undone && (
                                      <div className="s-agent-action-footer">
                                        <button
                                          type="button"
                                          className="s-agent-btn-secondary"
                                          data-testid="s-agent-undo-action-btn"
                                          disabled={busy}
                                          onClick={() => void handleUndoAction(turn.id, act)}
                                        >
                                          <RotateCcw size={12} aria-hidden="true" />
                                          <span style={{ marginLeft: 4 }}>撤销</span>
                                        </button>
                                      </div>
                                    )}
                                    {act.undone && (
                                      <div className="s-agent-action-footer">
                                        <span className="s-agent-status-badge">已撤销</span>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <div className="ai-msg-actions">
                        <button
                          type="button"
                          className="ai-action-btn"
                          data-testid="ai-copy-btn"
                          title={copiedTurnId === turn.id ? "已复制" : "复制内容"}
                          aria-label={copiedTurnId === turn.id ? "已复制" : "复制内容"}
                          onClick={() => handleCopy(turn)}
                        >
                          {copiedTurnId === turn.id ? (
                            <>
                              <Check size={12} aria-hidden="true" />
                              <span>已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy size={12} aria-hidden="true" />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className={
                            draftHighlight
                              ? "ai-action-btn ai-action-btn-primary"
                              : "ai-action-btn"
                          }
                          data-testid="ai-insert-reply-btn"
                          data-primary-hint={draftHighlight ? "true" : "false"}
                          onClick={() =>
                            onInsertReply(markdownToPlainReply(turn.text))
                          }
                        >
                          <PenLine size={12} aria-hidden="true" />
                          <span>放入回复</span>
                        </button>
                        {sourceTag && (
                          <span
                            className="ai-turn-source-tag"
                            data-testid="ai-turn-source-tag"
                            title={`本次回复来源：${sourceTag}`}
                          >
                            {sourceTag}
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}

        {running && (
          <div className="ai-msg-row ai-msg-row-assistant">
            <div className="ai-status-row" data-testid="ai-status-row">
              <span className="ai-status-dot" aria-hidden="true" />
              <span>思考中</span>
              <span className="ai-status-elapsed">
                · {formatElapsed(elapsedMs)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 3. 底部查询范围选择（S Agent 模式下）+ 一体化圆角 Composer 输入卡片 */}
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt("chat", input);
        }}
      >
        {isSAgentMode && (
          <div
            className="s-agent-scope-bar"
            ref={scopeRef}
            data-testid="s-agent-scope-bar"
          >
            <div className="s-agent-scope-pills">
              {SCOPE_OPTIONS.map((opt) => {
                const active = prefs.scope === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={
                      active
                        ? "s-agent-scope-pill s-agent-scope-pill-active"
                        : "s-agent-scope-pill"
                    }
                    data-testid={`s-agent-scope-${opt.value}`}
                    onClick={() => {
                      if (opt.value === "selected_accounts") {
                        updatePrefs({ scope: "selected_accounts" });
                        togglePopover("scopeAccounts");
                      } else {
                        updatePrefs({ scope: opt.value });
                        if (openPopover === "scopeAccounts") setOpenPopover(null);
                      }
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {openPopover === "scopeAccounts" && (
              <div
                className="s-agent-accounts-popover"
                data-testid="s-agent-accounts-popover"
              >
                <div className="ai-popover-section-label">选择要查询的已授权账号</div>
                {authorizedAccounts.length === 0 ? (
                  <div className="ai-popover-hint">暂无已授权账号，请前往设置授权。</div>
                ) : (
                  authorizedAccounts.map((acc) => {
                    const checked = prefs.selectedAccountIds.includes(acc.id);
                    return (
                      <label key={acc.id} className="s-agent-acc-option">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelectedAccount(acc.id)}
                        />
                        <span className="s-agent-acc-email">{acc.email}</span>
                      </label>
                    );
                  })
                )}
              </div>
            )}

            <div
              className="s-agent-scope-disclosure"
              data-testid="s-agent-scope-disclosure"
            >
              {scopeDisclosureText}
            </div>
          </div>
        )}

        <div className="ai-composer-card" data-testid="ai-composer-card">
          {attachedMessage ? (
            <div className="ai-context-row">
              <div className="ai-context-chip" data-testid="ai-context-chip">
                <Mail size={12} className="ai-context-icon" aria-hidden="true" />
                <span className="ai-context-label">
                  {attachedMessage.subject || "（无主题）"}
                </span>
                <button
                  type="button"
                  className="ai-context-remove"
                  aria-label="移除引用邮件"
                  onClick={() => setAttachedMessage(null)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            message && (
              <div className="ai-context-row">
                <button
                  type="button"
                  className="ai-context-attach-btn"
                  onClick={() => setAttachedMessage(message)}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>引用当前邮件</span>
                </button>
              </div>
            )
          )}

          <textarea
            ref={textareaRef}
            className="ai-composer-textarea"
            aria-label="向 AI 助手提问"
            data-testid="ai-chat-input"
            rows={2}
            placeholder={
              running
                ? "正在生成回复，可点击停止中止…"
                : isSAgentMode
                  ? "问我：最近谁发了发票？是否已回复？（Enter 发送）"
                  : "输入问题或指令…（Enter 发送）"
            }
            value={input}
            disabled={running}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void runPrompt("chat", input);
              }
            }}
          />

          <div className="ai-composer-bar">
            <div className="ai-composer-controls" ref={controlsRef}>
              {/* 选择器 1：模型 / 来源 */}
              <button
                type="button"
                className={
                  openPopover === "model"
                    ? "ai-ctrl-btn ai-ctrl-btn-open"
                    : "ai-ctrl-btn"
                }
                data-testid="ai-model-selector"
                title={modelButtonInfo.title}
                aria-expanded={openPopover === "model"}
                aria-haspopup="menu"
                onClick={() => togglePopover("model")}
              >
                {effectiveProvider === "custom_api" ? (
                  <Globe size={12} aria-hidden="true" />
                ) : (
                  <Robot size={12} aria-hidden="true" />
                )}
                <span className="ai-ctrl-text">{modelButtonInfo.short}</span>
                <ChevronDown size={11} aria-hidden="true" />
              </button>

              {/* 选择器 2：思考强度 */}
              <button
                type="button"
                className={
                  openPopover === "thinking"
                    ? "ai-ctrl-btn ai-ctrl-btn-open"
                    : "ai-ctrl-btn"
                }
                data-testid="ai-thinking-selector"
                title={`思考强度：${activeThinking.label}（${activeThinking.desc}）`}
                aria-expanded={openPopover === "thinking"}
                aria-haspopup="menu"
                onClick={() => togglePopover("thinking")}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span className="ai-ctrl-text">{activeThinking.label}</span>
              </button>

              {/* 选择器 3：执行权限 / 自动审批 */}
              <button
                type="button"
                className={[
                  "ai-ctrl-btn",
                  openPopover === "approval" ? "ai-ctrl-btn-open" : "",
                  prefs.approvalMode === "full_allow" ? "ai-ctrl-btn-warn" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-testid="ai-approval-selector"
                title={`执行权限：${activeApproval.label}`}
                aria-expanded={openPopover === "approval"}
                aria-haspopup="menu"
                onClick={() => togglePopover("approval")}
              >
                {prefs.approvalMode === "full_allow" ? (
                  <ShieldAlert size={12} aria-hidden="true" />
                ) : (
                  <ShieldCheck size={12} aria-hidden="true" />
                )}
                <span className="ai-ctrl-text">{activeApproval.label}</span>
              </button>

              {/* 浮层 1：模型配置菜单 */}
              {openPopover === "model" && (
                <div
                  className="ai-popover ai-popover-model"
                  data-testid="ai-model-popover"
                  role="menu"
                >
                  <button
                    type="button"
                    className={
                      !prefs.modelOverride
                        ? "ai-popover-item ai-popover-item-active"
                        : "ai-popover-item"
                    }
                    data-testid="ai-model-default-option"
                    onClick={() => {
                      updatePrefs({ modelOverride: null });
                      setOpenPopover(null);
                    }}
                  >
                    <div className="ai-popover-item-copy">
                      <span className="ai-popover-item-title">
                        {effectiveProvider === "custom_api"
                          ? "跟随设置中的默认模型"
                          : "跟随本机 CLI 默认配置"}
                      </span>
                      <span className="ai-popover-item-desc">
                        {effectiveProvider === "custom_api"
                          ? settings?.apiModel || "请在设置中填写默认模型名"
                          : activeDetectedCli?.defaultModel
                            ? `当前：${activeDetectedCli.defaultModel}${activeDetectedCli.resolvedPath ? ` · ${activeDetectedCli.resolvedPath}` : ""}`
                            : activeDetectedCli?.resolvedPath
                              ? `未在本地配置指定模型 · ${activeDetectedCli.resolvedPath}`
                              : "由本机 CLI 自身默认配置决定"}
                      </span>
                    </div>
                    {!prefs.modelOverride && (
                      <Check size={13} className="ai-popover-check" aria-hidden="true" />
                    )}
                  </button>

                  {effectiveProvider === "custom_api" ? (
                    <>
                      <div className="ai-popover-divider" />
                      <div className="ai-popover-models">
                        <div className="ai-popover-row-head">
                          <span className="ai-popover-section-label">API 可用模型</span>
                          <button
                            type="button"
                            className="ai-popover-refresh"
                            title="刷新模型列表"
                            aria-label="刷新模型列表"
                            disabled={apiModelsLoading}
                            onClick={() => void loadApiModels()}
                          >
                            <RefreshCw size={11} aria-hidden="true" />
                          </button>
                        </div>
                        {apiModels.length > 6 && (
                          <input
                            type="text"
                            className="ai-popover-filter"
                            placeholder="筛选模型…"
                            value={modelFilter}
                            onChange={(e) => setModelFilter(e.target.value)}
                          />
                        )}
                        {apiModelsLoading ? (
                          <div className="ai-popover-hint">正在拉取模型列表…</div>
                        ) : apiModelsError ? (
                          <div className="ai-popover-hint">{apiModelsError}</div>
                        ) : filteredApiModels.length === 0 ? (
                          <div className="ai-popover-hint">未找到匹配模型，可在下方手动输入</div>
                        ) : (
                          <div className="ai-popover-list">
                            {filteredApiModels.map((modelName) => {
                              const selected = prefs.modelOverride === modelName;
                              return (
                                <button
                                  key={modelName}
                                  type="button"
                                  className={
                                    selected
                                      ? "ai-popover-item ai-popover-item-active"
                                      : "ai-popover-item"
                                  }
                                  onClick={() => {
                                    updatePrefs({ modelOverride: modelName });
                                    setOpenPopover(null);
                                  }}
                                >
                                  <span className="ai-popover-item-title ai-popover-item-mono">
                                    {modelName}
                                  </span>
                                  {selected && (
                                    <Check size={13} className="ai-popover-check" aria-hidden="true" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  ) : effectiveCliKind === "claude" ? (
                    <>
                      <div className="ai-popover-divider" />
                      <div className="ai-popover-models">
                        <div className="ai-popover-section-label">Claude 官方通用别名</div>
                        <div className="ai-popover-list">
                          {CLAUDE_MODEL_ALIASES.map((alias) => {
                            const selected = prefs.modelOverride === alias;
                            return (
                              <button
                                key={alias}
                                type="button"
                                className={
                                  selected
                                    ? "ai-popover-item ai-popover-item-active"
                                    : "ai-popover-item"
                                }
                                onClick={() => {
                                  updatePrefs({ modelOverride: alias });
                                  setOpenPopover(null);
                                }}
                              >
                                <span className="ai-popover-item-title ai-popover-item-mono">
                                  {alias}
                                </span>
                                {selected && (
                                  <Check size={13} className="ai-popover-check" aria-hidden="true" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  ) : null}

                  <div className="ai-popover-divider" />
                  <div className="ai-popover-section-label">指定模型名（可选）</div>
                  <div className="ai-custom-model-row">
                    <input
                      type="text"
                      className="ai-custom-model-input"
                      data-testid="ai-custom-model-input"
                      aria-label="指定模型名（可选）"
                      placeholder="按需覆盖模型名，回车应用"
                      value={customModelInput}
                      onChange={(e) => setCustomModelInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleApplyCustomModel();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ai-custom-model-apply"
                      disabled={!customModelInput.trim()}
                      onClick={handleApplyCustomModel}
                    >
                      应用
                    </button>
                  </div>
                </div>
              )}

              {/* 浮层 2：思考强度菜单 */}
              {openPopover === "thinking" && (
                <div
                  className="ai-popover ai-popover-compact"
                  data-testid="ai-thinking-popover"
                  role="menu"
                >
                  <div className="ai-popover-section-label">思考强度</div>
                  {THINKING_OPTIONS.map((opt) => {
                    const selected = prefs.thinkingEffort === opt.value;
                    const desc = opt.value === "auto" ? defaultThinkingHint : opt.desc;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={
                          selected
                            ? "ai-popover-item ai-popover-item-active"
                            : "ai-popover-item"
                        }
                        data-testid={`ai-thinking-option-${opt.value}`}
                        onClick={() => {
                          updatePrefs({ thinkingEffort: opt.value });
                          setOpenPopover(null);
                        }}
                      >
                        <div className="ai-popover-item-copy">
                          <span className="ai-popover-item-title">{opt.label}</span>
                          <span className="ai-popover-item-desc">{desc}</span>
                        </div>
                        {selected && (
                          <Check size={13} className="ai-popover-check" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 浮层 3：执行权限 / 自动审批菜单 */}
              {openPopover === "approval" && (
                <div
                  className="ai-popover ai-popover-compact"
                  data-testid="ai-approval-popover"
                  role="menu"
                >
                  <div className="ai-popover-section-label">执行权限与审批</div>
                  {APPROVAL_OPTIONS.map((opt) => {
                    const selected = prefs.approvalMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={
                          selected
                            ? "ai-popover-item ai-popover-item-active"
                            : "ai-popover-item"
                        }
                        data-testid={`ai-approval-option-${opt.value}`}
                        onClick={() => {
                          updatePrefs({ approvalMode: opt.value });
                          setOpenPopover(null);
                        }}
                      >
                        <div className="ai-popover-item-copy">
                          <span
                            className={
                              opt.value === "full_allow"
                                ? "ai-popover-item-title ai-popover-item-warn"
                                : "ai-popover-item-title"
                            }
                          >
                            {opt.label}
                          </span>
                          <span className="ai-popover-item-desc">{opt.desc}</span>
                        </div>
                        {selected && (
                          <Check size={13} className="ai-popover-check" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                  <div className="ai-popover-divider" />
                  <p className="ai-popover-footnote">
                    {isSAgentMode
                      ? "「完全允许」会自动执行标已读/星标/移动/归档/建草稿与待办；发送、转发与永久删除始终需要人工核对确认。"
                      : "选择「完全允许」将向本机 CLI 传入全自动审批参数，不再限制操作范围。"}
                  </p>
                </div>
              )}
            </div>

            {running ? (
              <button
                type="button"
                className="ai-composer-stop"
                data-testid="ai-chat-stop"
                title="停止生成"
                aria-label="停止生成"
                onClick={handleStop}
              >
                <Square size={10} weight="fill" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                className="ai-composer-send"
                data-testid="ai-chat-send"
                title="发送"
                aria-label="发送"
                disabled={!input.trim()}
              >
                <Send size={13} weight="fill" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
