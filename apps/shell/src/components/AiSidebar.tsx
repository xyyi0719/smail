import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  KeyRound,
  PenLine,
  Plus,
  Send,
  Settings,
  Sparkle,
  Square,
  Trash2,
  X,
} from "./icons";
import { markdownToPlainReply, renderMarkdownNodes } from "../markdown";
import type { Message, MessageBody } from "../types";
import "../styles/ai-sidebar.css";

type TurnRole = "user" | "assistant" | "error";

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
  provider?: string;
  cliCommand?: string;
  apiModel?: string;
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
const MAX_STORED_SESSIONS = 20;
const BOTTOM_THRESHOLD_PX = 48;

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
  return raw.length > 24 ? `${raw.slice(0, 24)}…` : raw;
}

function formatModelLabel(settings: AiSettingsSummary | null): string {
  if (!settings) return "AI 助手就绪";
  if (settings.enabled === false) return "AI 未启用 · 请前往设置";
  if (settings.provider === "custom_api") {
    return settings.apiModel && settings.apiModel.trim()
      ? `API · ${settings.apiModel.trim()}`
      : "自定义 API（未填模型）";
  }
  if (settings.provider === "local_cli") {
    return settings.cliCommand && settings.cliCommand.trim()
      ? `CLI · ${settings.cliCommand.trim()}`
      : "本地 CLI（未指定）";
  }
  return "AI 助手就绪";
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
 * - 安全 Markdown 渲染，零 `dangerouslySetInnerHTML`，杜绝 XSS；
 * - 清晰左右对话层次：用户靠右自适应气泡，助手靠左无外框直接排版；
 * - 生成中实时耗时 + 停止按钮 + 可折叠上下文/工具记录（完成后默认收起）；
 * - 权限/配置异常使用轻量行内提示与「去授权 / 去设置」入口；
 * - 支持多会话切换、底部固定多行输入、历史阅读不强跳底部。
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
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [modelLabel, setModelLabel] = useState("AI 助手就绪");

  const requestIdRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chatBodyRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);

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

  // 仅在首次打开且尚未有对话时自动挂接当前正在阅读的邮件，避免切信偷偷混入。
  useEffect(() => {
    if (open && turns.length === 0) {
      setAttachedMessage(message);
    }
  }, [open, message, turns.length]);

  // 读取当前 AI 配置以在底部工具栏展示模型/来源状态（静默容错）。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve(invoke<AiSettingsSummary>("get_ai_settings"))
      .then((res) => {
        if (cancelled || !res || typeof res !== "object") return;
        if (
          typeof res.enabled === "boolean" ||
          typeof res.cliCommand === "string" ||
          typeof res.apiModel === "string"
        ) {
          setModelLabel(formatModelLabel(res));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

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
      traceSteps.push(`执行任务：${task === "summarize" ? "总结要点" : task === "draft_reply" ? "起草回复" : "对话问答"}`);

      const userTurn: ChatTurn = {
        id: makeId("u"),
        role: "user",
        text: trimmed,
        task,
      };

      isAtBottomRef.current = true;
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
            },
          },
        );
        // 若用户在等待期间点击了「停止」或切换了会话，忽略迟到返回。
        if (requestIdRef.current !== reqId) return;

        const totalElapsed = Date.now() - startedAt;
        if (typeof res.modelOrCli === "string" && res.modelOrCli.trim()) {
          setModelLabel(res.modelOrCli.trim());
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
      <header className="ai-sidebar-head">
        <div className="ai-sidebar-title">
          <Sparkle size={16} weight="duotone" aria-hidden="true" />
          <span>AI 助手</span>
        </div>
        <div className="ai-sidebar-actions">
          <button
            type="button"
            className="ai-head-btn"
            data-testid="ai-new-session-btn"
            title="新对话"
            aria-label="新对话"
            onClick={handleNewSession}
          >
            <Plus size={13} aria-hidden="true" />
            <span>新对话</span>
          </button>
          <button
            type="button"
            className={
              historyOpen ? "ai-head-btn ai-head-btn-active" : "ai-head-btn"
            }
            data-testid="ai-history-toggle-btn"
            title="历史对话"
            aria-label="切换历史对话列表"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <Clock size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-head-btn"
            title="AI 设置"
            aria-label="打开 AI 设置"
            onClick={onOpenAiSettings}
          >
            <Settings size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-head-btn"
            title="收起 AI 侧栏"
            aria-label="收起 AI 侧栏"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      {historyOpen && (
        <div className="ai-history-panel" data-testid="ai-history-panel">
          <div className="ai-history-head">
            <span>历史对话（{sessions.length}）</span>
          </div>
          {sessions.length === 0 ? (
            <p className="ai-history-empty">暂无历史对话。</p>
          ) : (
            sessions.map((session) => (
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
            ))
          )}
        </div>
      )}

      {attachedMessage ? (
        <div className="ai-context-chip" data-testid="ai-context-chip">
          <span className="ai-context-label">
            已引用：{attachedMessage.subject || "（无主题）"}
          </span>
          <button
            type="button"
            className="ai-context-remove"
            aria-label="移除引用邮件"
            onClick={() => setAttachedMessage(null)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      ) : (
        message && (
          <div className="ai-context-chip ai-context-chip-muted">
            <span>未引用邮件</span>
            <button
              type="button"
              className="list-action-btn"
              onClick={() => setAttachedMessage(message)}
            >
              引用当前邮件
            </button>
          </div>
        )
      )}

      <div className="ai-quick-bar">
        <button
          type="button"
          className="list-action-btn"
          data-testid="ai-quick-summarize"
          disabled={running}
          onClick={() =>
            void runPrompt(
              "summarize",
              "请用 3 条以内要点总结这封邮件的核心结论与需要我确认的事项。",
            )
          }
        >
          总结要点
        </button>
        <button
          type="button"
          className="list-action-btn"
          data-testid="ai-quick-draft-reply"
          disabled={running}
          onClick={() =>
            void runPrompt(
              "draft_reply",
              "请起草一封礼貌简洁的中文回复正文，只输出可直接放入回复框的正文内容。",
            )
          }
        >
          起草回复
        </button>
      </div>

      <div
        className="ai-chat-body"
        ref={chatBodyRef}
        data-testid="ai-chat-body"
        onScroll={handleChatScroll}
      >
        {turns.length === 0 && !running ? (
          <p className="ai-chat-empty">
            直接提问，或点击上方「总结要点」「起草回复」。AI 仅分析当前引用邮件，绝不会未经你确认自动发送。
          </p>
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

      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt("chat", input);
        }}
      >
        <div className="ai-composer-box">
          <textarea
            className="ai-composer-textarea"
            aria-label="向 AI 助手提问"
            data-testid="ai-chat-input"
            rows={2}
            placeholder={
              running
                ? "AI 正在生成，可点击「停止」中止…"
                : "输入指令（Enter 发送，Shift+Enter 换行）"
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
            <span
              className="ai-model-status"
              data-testid="ai-model-status"
              title={modelLabel}
            >
              {modelLabel}
            </span>
            {running ? (
              <button
                type="button"
                className="ai-composer-stop"
                data-testid="ai-chat-stop"
                aria-label="停止生成"
                onClick={handleStop}
              >
                <Square size={11} weight="fill" aria-hidden="true" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="submit"
                className="ai-composer-send"
                data-testid="ai-chat-send"
                aria-label="发送"
                disabled={!input.trim()}
              >
                <Send size={13} aria-hidden="true" />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
