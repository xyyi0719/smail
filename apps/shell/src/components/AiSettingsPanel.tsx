import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  PlugZap,
  RefreshCw,
  Robot,
  ShieldCheck,
  Sparkle,
  Trash2,
} from "./icons";
import type { Account } from "../types";
import { isAiMasterEnabled, setAiMasterEnabled } from "../aiMaster";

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
}

export interface McpClientGrantResult {
  client: McpClientRecord;
  token: string;
  endpoint: string;
  configSnippet: string;
  testCommand: string;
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

/**
 * 「设置 → AI」独立选项卡（#14 服务来源 + #10 本地 MCP 工具接入 + #11 安全边界）。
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
  const [clis, setClis] = useState<DetectedAiCli[]>([]);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clientName, setClientName] = useState("Codex");
  const [clientReadonly, setClientReadonly] = useState(true);
  const [clientAccounts, setClientAccounts] = useState<string[]>([]);
  const [latestGrant, setLatestGrant] = useState<McpClientGrantResult | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    try {
      const [settings, detected] = await Promise.all([
        invoke<AiSettingsView>("get_ai_settings"),
        invoke<DetectedAiCli[]>("detect_local_ai_clis"),
      ]);
      setView(settings);
      setAiMasterEnabled(settings.enabled);
      setClis(detected);
      if (clientAccounts.length === 0 && accounts.length > 0) {
        setClientAccounts(accounts.map((a) => a.id));
      }
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const persist = async (
    patch: Partial<AiSettingsView>,
    opts?: { newApiKey?: string; clearApiKey?: boolean; successText?: string },
  ) => {
    const merged: AiSettingsView = { ...view, ...patch };
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await invoke<AiSettingsView>("save_ai_settings", {
        settings: {
          enabled: merged.enabled,
          provider: merged.provider,
          cliCommand: merged.cliCommand,
          apiBaseUrl: merged.apiBaseUrl,
          apiModel: merged.apiModel,
          allowedAccountIds: merged.allowedAccountIds,
          includeAttachments: merged.includeAttachments,
          consentAcknowledged: merged.consentAcknowledged,
          mcpEnabled: merged.mcpEnabled,
          mcpPort: merged.mcpPort,
          mcpClients: merged.mcpClients,
        },
        newApiKey: opts?.newApiKey ?? null,
        clearApiKey: opts?.clearApiKey ?? false,
      });
      setView(saved);
      if (patch.enabled !== undefined) {
        setAiMasterEnabled(saved.enabled);
        if (!saved.enabled && saved.mcpRunning) {
          void invoke("stop_mcp_server").catch(() => undefined);
        }
      }
      if (opts?.newApiKey) setApiKeyInput("");
      if (opts?.successText) {
        setFeedback({ kind: "ok", text: opts.successText });
      }
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAccountScope = (accountId: string) => {
    const exists = view.allowedAccountIds.includes(accountId);
    const next = exists
      ? view.allowedAccountIds.filter((id) => id !== accountId)
      : [...view.allowedAccountIds, accountId];
    void persist({ allowedAccountIds: next });
  };

  const handleFetchModels = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const list = await invoke<string[]>("fetch_ai_models", {
        baseUrl: view.apiBaseUrl,
        apiKey: apiKeyInput.trim() || null,
      });
      setModels(list);
      setFeedback({
        kind: "ok",
        text: list.length > 0 ? `已读取 ${list.length} 个可用模型。` : "接口未返回模型列表，可手动填写模型名。",
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await invoke<{ output: string; modelOrCli: string }>("test_ai_connection");
      setFeedback({
        kind: "ok",
        text: `连接正常（${res.modelOrCli}），示例回复：${res.output.slice(0, 80)}`,
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setTesting(false);
    }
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
      await loadAll();
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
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
        name: clientName,
        readonly: clientReadonly,
        allowedAccountIds: scope,
      });
      setLatestGrant(grant);
      await loadAll();
      setFeedback({
        kind: "ok",
        text: `已为「${grant.client.name}」生成一次性访问令牌，请立刻复制接入配置。`,
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeClient = async (clientId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await invoke<boolean>("revoke_mcp_client", { clientId });
      await loadAll();
      setFeedback({ kind: "ok", text: "已撤销该客户端授权，令牌立即失效。" });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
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

  return (
    <div className="settings-stack" data-testid="ai-settings-panel">
      {/* 1. 总开关与服务来源（#14） */}
      <div className="settings-block">
        <h4 className="settings-group-label">AI 服务来源</h4>
        <section className="settings-group">
          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">启用 AI 助手、简报与辅助分类</div>
              <div className="settings-row-desc">
                关闭后隐藏全部 AI 子设置与主界面入口并停止全部 AI 请求，普通收发与本地规则完全不受影响。启用即知悉所选 CLI 或自定义 API 可能会将授权范围内的邮件内容发往对应模型服务。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={view.enabled}
              aria-label="启用 AI 助手"
              data-testid="ai-enabled-switch"
              className={view.enabled ? "settings-switch settings-switch-on" : "settings-switch"}
              onClick={() => {
                if (busy) return;
                void persist({
                  enabled: !view.enabled,
                  consentAcknowledged: true,
                });
              }}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          {view.enabled && (
            <>
              <div className="settings-action-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">默认来源</div>
                  <div className="settings-row-desc">
                    首页简报、AI 侧栏与智能分类共用同一默认来源；不可用时直接报错，不私自切换其他服务。
                  </div>
                </div>
                <select
                  className="settings-select"
                  aria-label="AI 服务来源"
                  data-testid="ai-provider-select"
                  value={view.provider}
                  onChange={(e) =>
                    void persist({ provider: e.target.value as AiProviderKind })
                  }
                >
                  <option value="local_cli">本机 Agent CLI</option>
                  <option value="custom_api">自定义 OpenAI 兼容 API</option>
                </select>
              </div>

              {view.provider === "local_cli" ? (
                <div className="settings-action-row settings-action-row-stack">
                  <div className="settings-row-copy">
                    <div className="settings-row-title">本机已检测 CLI</div>
                    <div className="settings-row-desc">
                      复用本机 CLI 已有登录态，无需重复填写密钥；也可手动填写可执行路径。
                    </div>
                    <div className="ai-cli-chips">
                      {clis.map((cli) => (
                        <button
                          key={cli.id}
                          type="button"
                          className={
                            view.cliCommand === cli.command
                              ? "list-action-btn list-action-btn-active"
                              : "list-action-btn"
                          }
                          onClick={() => void persist({ cliCommand: cli.command })}
                          title={cli.version ?? (cli.available ? "可用" : "未在 PATH 检测到")}
                        >
                          <Robot size={13} aria-hidden="true" />
                          <span>
                            {cli.label}
                            {cli.available ? " · 可用" : " · 未检测到"}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="ai-inline-row">
                      <input
                        type="text"
                        className="settings-input"
                        aria-label="CLI 命令或路径"
                        data-testid="ai-cli-command-input"
                        placeholder="例如 codex、claude 或 /usr/local/bin/claude"
                        value={view.cliCommand}
                        onChange={(e) =>
                          setView((prev) => ({ ...prev, cliCommand: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="vault-secondary-btn"
                        onClick={() => void loadAll()}
                      >
                        <RefreshCw size={13} aria-hidden="true" />
                        重新检测
                      </button>
                      <button
                        type="button"
                        className="vault-primary-btn"
                        disabled={busy}
                        onClick={() =>
                          void persist(
                            { cliCommand: view.cliCommand },
                            { successText: "已保存本机 CLI 配置。" },
                          )
                        }
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="settings-action-row settings-action-row-stack">
                  <div className="settings-row-copy">
                    <div className="settings-row-title">自定义 OpenAI 兼容接口</div>
                    <div className="settings-row-desc">
                      API Key 仅存于系统钥匙串，不写入配置文件或日志；修改服务地址时会自动清除旧密钥。
                    </div>
                    <div className="ai-form-grid">
                      <input
                        type="url"
                        className="settings-input"
                        aria-label="API Base URL"
                        data-testid="ai-base-url-input"
                        placeholder="https://api.openai.com/v1"
                        value={view.apiBaseUrl}
                        onChange={(e) =>
                          setView((prev) => ({ ...prev, apiBaseUrl: e.target.value }))
                        }
                      />
                      <input
                        type="password"
                        className="settings-input"
                        aria-label="API Key"
                        data-testid="ai-api-key-input"
                        placeholder={
                          view.hasApiKey
                            ? "已保存在系统钥匙串（留空则保持不变）"
                            : "输入 API Key"
                        }
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                      />
                      <div className="ai-inline-row">
                        <input
                          type="text"
                          className="settings-input"
                          aria-label="模型名称"
                          data-testid="ai-model-input"
                          list="smail-ai-models"
                          placeholder="例如 gpt-4o-mini / deepseek-chat"
                          value={view.apiModel}
                          onChange={(e) =>
                            setView((prev) => ({ ...prev, apiModel: e.target.value }))
                          }
                        />
                        <datalist id="smail-ai-models">
                          {models.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                        <button
                          type="button"
                          className="vault-secondary-btn"
                          disabled={busy}
                          onClick={() => void handleFetchModels()}
                        >
                          拉取模型
                        </button>
                        <button
                          type="button"
                          className="vault-primary-btn"
                          disabled={busy}
                          data-testid="ai-save-api-btn"
                          onClick={() =>
                            void persist(
                              {
                                apiBaseUrl: view.apiBaseUrl,
                                apiModel: view.apiModel,
                              },
                              {
                                newApiKey: apiKeyInput.trim() || undefined,
                                successText: "自定义 API 配置已保存。",
                              },
                            )
                          }
                        >
                          保存配置
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="settings-action-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">连通性测试</div>
                  <div className="settings-row-desc">
                    仅发送一段内置示例文本测试模型响应，绝不读取你的真实邮件。
                  </div>
                </div>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  data-testid="ai-test-btn"
                  disabled={testing}
                  onClick={() => void handleTestConnection()}
                >
                  <Sparkle size={14} aria-hidden="true" />
                  {testing ? "测试中…" : "测试连接"}
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 2. 本地 MCP 工具接入（#10）— 总开关关闭时整体隐藏 */}
      {view.enabled && (
        <>
          <div className="settings-block">
            <h4 className="settings-group-label">本地 MCP 服务（工具接入）</h4>
            <section className="settings-group">
              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">
                    开启本地 MCP 服务（仅 127.0.0.1 本机访问）
                  </div>
                  <div className="settings-row-desc">
                    让 Codex、Claude Code、Cursor 等本机工具在授权范围内查信、读信与写草稿（发送仍需你在 Smail 内确认）。需要保持 Smail 运行。
                  </div>
                  {view.mcpRunning && view.mcpEndpoint && (
                    <div className="settings-row-desc" data-testid="mcp-endpoint-label">
                      运行地址：<code>{view.mcpEndpoint}</code>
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

              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">新增客户端授权</div>
                  <div className="settings-row-desc">
                    每个外部客户端颁发独立令牌，支持只读模式与指定邮箱范围，随时可单独撤销。
                  </div>
                  <div className="ai-inline-row">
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

                  {latestGrant && (
                    <div className="ai-grant-box" data-testid="mcp-grant-box">
                      <div className="ai-grant-head">
                        <span>一次性接入配置（关闭后不再显示明文令牌）</span>
                        <button
                          type="button"
                          className="vault-secondary-btn"
                          onClick={() => void copyText(latestGrant.configSnippet, "MCP 接入配置")}
                        >
                          <Copy size={13} aria-hidden="true" />
                          复制配置
                        </button>
                      </div>
                      <pre className="ai-grant-pre">{latestGrant.configSnippet}</pre>
                    </div>
                  )}

                  {view.mcpClients.length > 0 && (
                    <ul className="ai-client-list" data-testid="mcp-client-list">
                      {view.mcpClients.map((c) => (
                        <li key={c.id} className="ai-client-item">
                          <span>
                            <strong>{c.name}</strong> · {c.readonly ? "只读" : "可建草稿"} ·{" "}
                            {c.allowedAccountIds.length} 个账号
                          </span>
                          <button
                            type="button"
                            className="vault-secondary-btn"
                            aria-label={`撤销 ${c.name}`}
                            onClick={() => void handleRevokeClient(c.id)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            撤销
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* 3. 安全边界（#14 / #11） */}
          <div className="settings-block">
            <h4 className="settings-group-label">安全与授权范围</h4>
            <section className="settings-group">
              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">允许 AI 访问的邮箱账号</div>
                  <div className="settings-row-desc">
                    仅勾选的账号会参与 AI 侧栏与首页简报；未勾选账号不会被读取。
                  </div>
                  <div className="ai-cli-chips">
                    {accounts.length === 0 ? (
                      <span className="settings-row-desc">暂无已添加账号</span>
                    ) : (
                      accounts.map((acc) => {
                        const checked = view.allowedAccountIds.includes(acc.id);
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            className={
                              checked
                                ? "list-action-btn list-action-btn-active"
                                : "list-action-btn"
                            }
                            aria-pressed={checked}
                            onClick={() => handleToggleAccountScope(acc.id)}
                          >
                            <ShieldCheck size={13} aria-hidden="true" />
                            <span>{acc.email}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">默认不带入附件内容</div>
                  <div className="settings-row-desc">
                    保护隐私与节省 Token，关闭后才允许将附件文本带入 AI 上下文。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={!view.includeAttachments}
                  aria-label="默认不带入附件内容"
                  className={
                    !view.includeAttachments
                      ? "settings-switch settings-switch-on"
                      : "settings-switch"
                  }
                  onClick={() => {
                    if (busy) return;
                    void persist({ includeAttachments: !view.includeAttachments });
                  }}
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </section>
          </div>
        </>
      )}

      {feedback && (
        <p
          className={
            feedback.kind === "ok"
              ? "vault-message vault-ok"
              : "vault-message vault-err"
          }
          data-testid="ai-settings-feedback"
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 size={15} aria-hidden="true" />
          ) : (
            <AlertCircle size={15} aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </p>
      )}
    </div>
  );
}
