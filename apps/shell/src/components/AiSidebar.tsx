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
import type { Message, MessageBody } from "../types";
import "../styles/ai-sidebar.css";

type TurnRole = "user" | "assistant" | "error";
type AiProviderKind = "local_cli" | "custom_api";
type ThinkingEffort = "auto" | "low" | "medium" | "high";
type ApprovalMode = "read_only" | "ask" | "full_allow";
type OpenPopover = "cli" | "model" | "thinking" | "approval" | null;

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
}

interface ChatSession {
  id: string;
  title: string;
  updatedAt: number;
  turns: ChatTurn[];
}

interface AiSettingsSummary {
  enabled?: boolean;
  provider?: AiProviderKind;
  cliCommand?: string;
  apiBaseUrl?: string;
  apiModel?: string;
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
  providerOverride: AiProviderKind | null;
  cliCommandOverride: string | null;
  modelOverride: string | null;
  thinkingEffort: ThinkingEffort;
  approvalMode: ApprovalMode;
}

interface Props {
  open: boolean;
  onClose: () => void;
  accountId: string | null;
  message: Message | null;
  body: MessageBody | null;
  onInsertReply: (replyText: string) => void;
  onOpenAiSettings: () => void;
}

const AI_SESSIONS_STORAGE_KEY = "smail.ai.sessions.v1";
const AI_PREFS_STORAGE_KEY = "smail.ai.composer_prefs.v1";
const MAX_STORED_SESSIONS = 20;
const BOTTOM_THRESHOLD_PX = 48;
const MAX_TEXTAREA_HEIGHT_PX = 140;

const DEFAULT_PREFS: AiComposerPrefs = {
  providerOverride: null,
  cliCommandOverride: null,
  modelOverride: null,
  thinkingEffort: "auto",
  approvalMode: "read_only",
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
    desc: "需要执行动作时由 CLI/用户确认",
  },
  {
    value: "full_allow",
    label: "完全允许",
    desc: "自动审批并自动执行全部操作",
  },
];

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

function loadPrefs(): AiComposerPrefs {
  try {
    const raw = window.localStorage.getItem(AI_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_PREFS;
    const record = parsed as Record<string, unknown>;
    return {
      providerOverride: isProviderKind(record.providerOverride)
        ? record.providerOverride
        : null,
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
  if (/未.*授权访问|未授权|unauthorized|forbidden|\b401\b|\b403\b|permission|access denied/i.test(raw)) {
    return { kind: "auth", ctaLabel: "去授权" };
  }
  if (/关闭状态|尚未选择|API 地址|API Key|api key|模型名称|设置 → AI/i.test(raw)) {
    return { kind: "config", ctaLabel: "去设置" };
  }
  return { kind: "runtime", ctaLabel: "去设置" };
}

function isLikelyDraftReply(turn: ChatTurn): boolean {
  if (turn.task === "draft_reply") return true;
  const trimmed = turn.text.trim();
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
      detectCliKind(cli.command) === detectCliKind(trimmed) && detectCliKind(trimmed) !== "custom",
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

/**
 * 右侧 AI 助手侧栏（#11 / #90 / #98）：
 * - 极简单行顶栏 + 历史会话下拉菜单；
 * - 居中克制的空态欢迎区，发送首条消息后自动收起；
 * - 底部一体化圆角 Composer 卡片：引用邮件胶囊 + 自适应多行输入 + 左下角三件套选择器 + 右下角圆形发送/停止按钮；
 * - 左下角支持切换本机 CLI / 自定义 API、模型（预设 + API 拉取 + 自定义输入）、思考强度与执行权限，并透传给 Rust 后端。
 */
export default function AiSidebar({
  open,
  onClose,
  accountId,
  message,
  body,
  onInsertReply,
  onOpenAiSettings,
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
  const [detectedClis, setDetectedClis] = useState<DetectedCliSummary[]>([]);
  const [cliScanning, setCliScanning] = useState(false);
  const [apiModels, setApiModels] = useState<string[]>([]);
  const [apiModelsLoading, setApiModelsLoading] = useState(false);
  const [apiModelsError, setApiModelsError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [customModelInput, setCustomModelInput] = useState("");
  const [prefs, setPrefs] = useState<AiComposerPrefs>(() => loadPrefs());

  const requestIdRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chatBodyRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);

  const effectiveProvider: AiProviderKind =
    prefs.providerOverride ?? settings?.provider ?? "local_cli";
  const effectiveCliCommand =
    (prefs.cliCommandOverride ?? settings?.cliCommand ?? "").trim();
  const effectiveCliKind = detectCliKind(effectiveCliCommand);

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
    if (effectiveProvider === "custom_api") {
      return {
        label: "自定义 API",
        versionShort: null as string | null,
        connected: Boolean(settings?.apiBaseUrl?.trim()),
        isCustomApi: true,
        title: settings?.apiBaseUrl
          ? `自定义 API · ${settings.apiBaseUrl}`
          : "自定义 API（未配置地址）",
      };
    }
    if (!effectiveCliCommand) {
      return {
        label: "选择本机 CLI",
        versionShort: null as string | null,
        connected: false,
        isCustomApi: false,
        title: "点击选择要关联的本机 CLI 助手",
      };
    }
    const label = activeDetectedCli?.label ?? formatCliDisplayLabel(effectiveCliCommand, detectedClis);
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
      title: detailParts.join(" · "),
    };
  }, [activeDetectedCli, detectedClis, effectiveCliCommand, effectiveProvider, settings?.apiBaseUrl]);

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
        title: apiModel ? `自定义 API 默认模型 · ${apiModel}` : "自定义 API（未填模型）",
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
    () => THINKING_OPTIONS.find((item) => item.value === prefs.thinkingEffort) ?? THINKING_OPTIONS[0]!,
    [prefs.thinkingEffort],
  );

  const activeApproval = useMemo(
    () => APPROVAL_OPTIONS.find((item) => item.value === prefs.approvalMode) ?? APPROVAL_OPTIONS[0]!,
    [prefs.approvalMode],
  );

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
        if (cancelled || !res || typeof res !== "object") return;
        setSettings(res);
      })
      .catch(() => undefined);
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

  // 打开模型菜单且当前为自定义 API 时拉取可用模型列表。
  useEffect(() => {
    if (open && openPopover === "model" && effectiveProvider === "custom_api") {
      if (apiModels.length === 0 && !apiModelsLoading && !apiModelsError) {
        void loadApiModels();
      }
    }
  }, [apiModels.length, apiModelsError, apiModelsLoading, effectiveProvider, loadApiModels, open, openPopover]);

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
        openPopover &&
        openPopover !== "cli" &&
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

  const runPrompt = useCallback(
    async (task: string, prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed || running) return;

      const reqId = requestIdRef.current + 1;
      requestIdRef.current = reqId;
      const sessionId = activeSessionId;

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

      const userTurn: ChatTurn = {
        id: makeId("u"),
        role: "user",
        text: trimmed,
        task,
      };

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
        if (startedAtRef.current !== null) {
          setElapsedMs(Date.now() - startedAtRef.current);
        }
      }, 100);

      try {
        const ctxBody =
          attachedMessage && message && attachedMessage.id === message.id
            ? body?.textPlain ?? message.snippet ?? ""
            : attachedMessage?.snippet ?? "";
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
              providerOverride: prefs.providerOverride,
              cliCommandOverride: prefs.cliCommandOverride,
              modelOverride: prefs.modelOverride,
              thinkingEffort: prefs.thinkingEffort,
              approvalMode: prefs.approvalMode,
            },
          },
        );
        // 若用户在等待期间点击了「停止」或切换了会话，忽略迟到返回。
        if (requestIdRef.current !== reqId) return;

        const totalElapsed = Date.now() - startedAt;
        if (typeof res.modelOrCli === "string" && res.modelOrCli.trim()) {
          traceSteps.push(`调用完成：${res.modelOrCli.trim()}`);
        }
        const assistantTurn: ChatTurn = {
          id: makeId("a"),
          role: "assistant",
          text: res.output,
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
          traceSteps,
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
      attachedMessage,
      body,
      clearElapsedTimer,
      message,
      prefs,
      running,
      saveSessionSnapshot,
    ],
  );

  if (!open) return null;

  return (
    <aside
      className="ai-sidebar ai-sidebar-v2"
      data-testid="ai-sidebar"
      aria-label="AI 助手"
    >
      {/* 1. 顶栏：直显本机 CLI 助手选择器 + 历史/新对话/设置/关闭 */}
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
            aria-label="选择本机 CLI 助手"
            aria-expanded={openPopover === "cli"}
            aria-haspopup="menu"
            onClick={() => togglePopover("cli")}
          >
            {cliHeaderInfo.isCustomApi ? (
              <Globe size={13} className="ai-cli-globe" aria-hidden="true" />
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
              <div className="ai-popover-section-label">本机已安装 CLI</div>
              {availableCliSwitchItems.length === 0 ? (
                <div className="ai-cli-empty">
                  <p className="ai-cli-empty-text">
                    未检测到 Claude Code、Codex CLI 或 Gemini CLI。请先在本机安装并登录，或前往设置手动指定路径。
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
                      effectiveProvider === "local_cli" &&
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
                  effectiveProvider === "custom_api"
                    ? "ai-popover-item ai-popover-item-active"
                    : "ai-popover-item"
                }
                data-testid="ai-cli-option-custom_api"
                onClick={() => {
                  updatePrefs({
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
                {effectiveProvider === "custom_api" && (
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

      {/* 2. 消息流 / 居中克制的空态欢迎区 */}
      <div
        className="ai-chat-body"
        ref={chatBodyRef}
        data-testid="ai-chat-body"
        onScroll={handleChatScroll}
      >
        {turns.length === 0 && !running ? (
          <div className="ai-welcome" data-testid="ai-welcome">
            <div className="ai-welcome-mark" aria-hidden="true">
              <Sparkle size={18} weight="duotone" />
            </div>
            <h3 className="ai-welcome-title">有什么可以帮您处理邮件？</h3>
            <p className="ai-welcome-sub">
              仅分析引用内容，发信、转发与删除均需人工确认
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

      {/* 3. 底部一体化圆角 Composer 输入卡片 */}
      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt("chat", input);
        }}
      >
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
                    选择「完全允许」将向本机 CLI 传入全自动审批参数，不再限制操作范围。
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
