import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PenLine, Send, Settings, Sparkle, X } from "./icons";
import type { Message, MessageBody } from "../types";

interface ChatTurn {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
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

/**
 * 右侧 AI 助手侧栏（#11）：
 * - 显式展示当前引用的邮件并允许一键移除；
 * - 切换邮件时不会偷偷把新邮件混入旧会话；
 * - 生成回复后通过「放入回复」进入写信框，由用户亲自核对后点击发送。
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
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [running, setRunning] = useState(false);

  // 仅在首次打开且尚未有对话时自动挂接当前正在阅读的邮件，避免切信偷偷混入。
  useEffect(() => {
    if (open && turns.length === 0) {
      setAttachedMessage(message);
    }
  }, [open, message, turns.length]);

  if (!open) return null;

  const runPrompt = async (task: string, prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed || running) return;
    setTurns((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", text: trimmed },
    ]);
    setInput("");
    setRunning(true);
    try {
      const ctxBody =
        attachedMessage && message && attachedMessage.id === message.id
          ? body?.textPlain ?? message.snippet ?? ""
          : attachedMessage?.snippet ?? "";
      const res = await invoke<{ output: string; modelOrCli: string }>(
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
      setTurns((prev) => [
        ...prev,
        { id: `a-${Date.now()}`, role: "assistant", text: res.output },
      ]);
    } catch (e) {
      setTurns((prev) => [
        ...prev,
        { id: `e-${Date.now()}`, role: "error", text: String(e) },
      ]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <aside className="ai-sidebar" data-testid="ai-sidebar" aria-label="AI 助手">
      <header className="ai-sidebar-head">
        <div className="ai-sidebar-title">
          <Sparkle size={16} weight="duotone" aria-hidden="true" />
          <span>AI 助手</span>
        </div>
        <div className="ai-sidebar-actions">
          <button
            type="button"
            className="tool-btn tool-btn-sm"
            title="AI 设置"
            aria-label="打开 AI 设置"
            onClick={onOpenAiSettings}
          >
            <Settings size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tool-btn tool-btn-sm"
            title="收起 AI 侧栏"
            aria-label="收起 AI 侧栏"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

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

      <div className="ai-chat-body">
        {turns.length === 0 ? (
          <p className="ai-chat-empty">
            直接提问，或点击上方「总结要点」「起草回复」。AI 仅分析当前引用邮件，绝不会未经你确认自动发送。
          </p>
        ) : (
          turns.map((turn) => (
            <div
              key={turn.id}
              className={`ai-turn ai-turn-${turn.role}`}
              data-testid={`ai-turn-${turn.role}`}
            >
              <div className="ai-turn-text">{turn.text}</div>
              {turn.role === "assistant" && (
                <div className="ai-turn-actions">
                  <button
                    type="button"
                    className="list-action-btn"
                    data-testid="ai-insert-reply-btn"
                    onClick={() => onInsertReply(turn.text)}
                  >
                    <PenLine size={13} aria-hidden="true" />
                    放入回复
                  </button>
                </div>
              )}
              {turn.role === "error" && (
                <div className="ai-turn-actions">
                  <button
                    type="button"
                    className="list-action-btn"
                    onClick={onOpenAiSettings}
                  >
                    前往 AI 设置
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <form
        className="ai-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt("chat", input);
        }}
      >
        <input
          type="text"
          className="settings-input"
          aria-label="向 AI 助手提问"
          data-testid="ai-chat-input"
          placeholder={running ? "AI 正在处理…" : "输入指令，如：帮我起草简短回复…"}
          value={input}
          disabled={running}
          onChange={(e) => setInput(e.target.value)}
        />
        <button
          type="submit"
          className="vault-primary-btn"
          data-testid="ai-chat-send"
          disabled={running || !input.trim()}
        >
          <Send size={14} aria-hidden="true" />
        </button>
      </form>
    </aside>
  );
}
