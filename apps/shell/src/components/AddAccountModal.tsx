import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Copy,
  ExternalLink,
  Info,
  RefreshCw,
  ShieldCheck,
  Sparkle,
  X,
} from "./icons";
import type {
  Account,
  NewAccountRequest,
  ProviderKind,
  SmtpAuth,
  SyncMode,
  TlsMode,
} from "../types";
import {
  PROVIDER_LABELS,
  PROVIDER_PRESETS,
  SMTP_AUTH_LABELS,
  SYNC_MODE_LABELS,
  TLS_LABELS,
} from "../types";
import {
  formatSyncInterval,
  getDefaultSyncIntervalSecs,
  isPresetSyncInterval,
  setAccountFollowDefaultInterval,
  SYNC_INTERVAL_OPTIONS,
} from "../syncInterval";
import {
  buildSanitizedTroubleshootPayload,
  classifySetupFailure,
  extractEmailDomain,
  formatTroubleshootPrompt,
  getAuthCodeGuide,
  matchProviderByEmail,
  sanitizeErrorForDiagnostics,
  type SanitizedTroubleshootPayload,
  type SetupFailureDiagnosis,
} from "../providerAutoMatch";
import { ProviderBrandIcon } from "./BrandLogo";
import { detectPlatform } from "./SettingsModal";
import "../styles/add-account-assist.css";

/** 服务商画廊的顺序：国内常用的在前，各自使用柔和色相区分。 */
const PROVIDERS: Array<{ id: ProviderKind; glyph: string; hue: number }> = [
  { id: "netease_163", glyph: "163", hue: 1 },
  { id: "tencent", glyph: "QQ", hue: 5 },
  { id: "netease_126", glyph: "126", hue: 3 },
  { id: "wo", glyph: "沃", hue: 2 },
  { id: "netease_enterprise", glyph: "企", hue: 11 },
  { id: "google", glyph: "G", hue: 7 },
  { id: "exchange", glyph: "E", hue: 4 },
  { id: "generic", glyph: "…", hue: 6 },
];

/** 没有任何预设时的初值：端口与加密用最常见的一组，主机名留给用户填。 */
const EMPTY: NewAccountRequest = {
  email: "",
  provider: "netease_163",
  displayName: "",
  imapHost: "",
  imapPort: 993,
  imapTls: "implicit",
  smtpHost: "",
  smtpPort: 465,
  smtpTls: "implicit",
  smtpAuth: "login",
  username: "",
  syncMode: "poll",
  pollIntervalSecs: 300,
};

function createInitialForm(): NewAccountRequest {
  return {
    ...EMPTY,
    pollIntervalSecs: getDefaultSyncIntervalSecs(),
  };
}

interface AiTroubleshootSettings {
  enabled: boolean;
  provider?: string;
  cliCommand?: string;
  apiModel?: string;
  apiBaseUrl?: string;
}

interface AiTaskOutput {
  output: string;
  modelOrCli?: string;
}

interface SetupFailureState {
  rawError: string;
  failedStep: string;
  diagnosis: SetupFailureDiagnosis;
  payload: SanitizedTroubleshootPayload;
}

type TroubleshootState =
  | { mode: "idle" }
  | { mode: "local" }
  | { mode: "preview"; targetLabel: string; payload: SanitizedTroubleshootPayload }
  | { mode: "loading"; targetLabel: string; payload: SanitizedTroubleshootPayload }
  | { mode: "result"; output: string; targetLabel: string }
  | { mode: "error"; message: string };

function describeAiTarget(settings: AiTroubleshootSettings): string {
  if (settings.provider === "custom_api") {
    const model = settings.apiModel?.trim();
    return model ? `自定义 API（${model}）` : "自定义 API";
  }
  const cli = settings.cliCommand?.trim();
  return cli ? `本机 Agent CLI（${cli}）` : "本机 Agent CLI";
}

function errorCategoryLabel(category: SetupFailureDiagnosis["category"]): string {
  switch (category) {
    case "auth_failed":
      return "身份验证 / 授权码错误";
    case "timeout":
      return "网络超时 / 无法连接";
    case "tls_error":
      return "TLS 证书 / 端口加密不匹配";
    case "unknown":
    default:
      return "未分类连接错误";
  }
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 账户建好了（可能带 id）：外层刷新列表、选中新账户并可选提示立即同步。 */
  onCreated: (account: Account, credentialSaved: boolean) => void;
  onError: (message: string) => void;
  feedback?: ReactNode;
}

/**
 * 添加账户：
 * - 首屏支持「输入邮箱地址自动匹配」与「直接选择常见服务商」两条入口；
 * - 表单内提供「授权码在哪里？」分步指引；
 * - 创建/连接失败时提供本地分类排查指南；启用 AI 时需先预览脱敏内容并经用户确认。
 */
export default function AddAccountModal({
  open,
  onOpenChange,
  onCreated,
  onError,
  feedback,
}: Props) {
  const isMac = detectPlatform() === "macos";
  const [step, setStep] = useState<"pick" | "form">("pick");
  const [smartEmail, setSmartEmail] = useState("");
  const [form, setForm] = useState<NewAccountRequest>(() => createInitialForm());
  const [matchedLabel, setMatchedLabel] = useState<string | null>(null);
  const [serverTouched, setServerTouched] = useState(false);
  const [credential, setCredential] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkingAi, setCheckingAi] = useState(false);
  const [failure, setFailure] = useState<SetupFailureState | null>(null);
  const [troubleshoot, setTroubleshoot] = useState<TroubleshootState>({ mode: "idle" });

  useEffect(() => {
    if (!open) return;
    setStep("pick");
    setSmartEmail("");
    setForm(createInitialForm());
    setMatchedLabel(null);
    setServerTouched(false);
    setCredential("");
    setAdvanced(false);
    setGuideOpen(false);
    setCopiedUrl(false);
    setBusy(false);
    setCheckingAi(false);
    setFailure(null);
    setTroubleshoot({ mode: "idle" });
  }, [open]);

  const clearFailure = () => {
    setFailure(null);
    setTroubleshoot({ mode: "idle" });
  };

  const set = <K extends keyof NewAccountRequest>(key: K, value: NewAccountRequest[K]) => {
    if (
      key === "imapHost" ||
      key === "imapPort" ||
      key === "imapTls" ||
      key === "smtpHost" ||
      key === "smtpPort" ||
      key === "smtpTls" ||
      key === "smtpAuth"
    ) {
      setServerTouched(true);
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  /** 输入邮箱时顺带推导用户名与显示名，并在用户未手动改过服务器参数时离线自动匹配。 */
  const applyEmail = (next: string) => {
    const prevDomain = extractEmailDomain(form.email);
    const nextDomain = extractEmailDomain(next);
    const shouldAutoMatch = !serverTouched && nextDomain !== "" && nextDomain !== prevDomain;
    const match = shouldAutoMatch ? matchProviderByEmail(next) : null;

    setForm((current) => {
      const local = next.includes("@") ? next.split("@")[0]! : next;
      const prevLocal = current.email.includes("@")
        ? current.email.split("@")[0]!
        : current.email;
      const usernameUntouched =
        current.username === "" || current.username === current.email;
      const displayUntouched =
        (current.displayName ?? "") === "" || (current.displayName ?? "") === prevLocal;

      const base: NewAccountRequest = {
        ...current,
        email: next,
        username: usernameUntouched ? next : current.username,
        displayName: displayUntouched ? local : (current.displayName ?? ""),
      };

      if (match?.matched && match.server) {
        return {
          ...base,
          provider: match.provider,
          imapHost: match.server.imapHost,
          imapPort: match.server.imapPort,
          imapTls: match.server.imapTls,
          smtpHost: match.server.smtpHost,
          smtpPort: match.server.smtpPort,
          smtpTls: match.server.smtpTls,
          smtpAuth: match.server.smtpAuth,
        };
      }
      if (match && !match.matched) {
        return {
          ...base,
          provider: "generic",
        };
      }
      return base;
    });

    if (match?.matched) {
      setMatchedLabel(match.displayLabel);
    } else if (match && !match.matched) {
      setMatchedLabel(null);
      setAdvanced(true);
    }
  };

  /** 首屏输入邮箱后继续：按域名离线预填，未识别则展开高级设置。 */
  const handleSmartContinue = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = smartEmail.trim();
    if (!trimmed) return;

    const match = matchProviderByEmail(trimmed);
    const local = trimmed.includes("@") ? trimmed.split("@")[0] ?? "" : trimmed;

    setForm({
      ...createInitialForm(),
      email: trimmed,
      username: trimmed,
      displayName: local,
      provider: match.provider,
      ...(match.matched && match.server ? match.server : {}),
    });
    setMatchedLabel(match.matched ? match.displayLabel : null);
    setServerTouched(false);
    setAdvanced(!match.matched);
    setGuideOpen(false);
    setCopiedUrl(false);
    clearFailure();
    setStep("form");
  };

  /** 选服务商画廊卡片：保持与 Rust 权威镜像一致的预设行为。 */
  const pick = (provider: ProviderKind) => {
    const preset = PROVIDER_PRESETS[provider];
    setForm({
      ...createInitialForm(),
      provider,
      ...(preset
        ? {
            imapHost: preset.imapHost,
            imapPort: preset.imapPort,
            imapTls: preset.imapTls,
            smtpHost: preset.smtpHost,
            smtpPort: preset.smtpPort,
            smtpTls: preset.smtpTls,
            smtpAuth: preset.smtpAuth,
          }
        : {}),
    });
    setMatchedLabel(null);
    setServerTouched(false);
    setAdvanced(!preset);
    setGuideOpen(false);
    setCopiedUrl(false);
    clearFailure();
    setStep("form");
  };

  const buildPayload = (failedStep: string, rawError: string): SanitizedTroubleshootPayload =>
    buildSanitizedTroubleshootPayload({
      email: form.email,
      provider: form.provider,
      providerLabel: matchedLabel ?? (PROVIDER_LABELS[form.provider] ?? form.provider),
      failedStep,
      rawError,
      imapHost: form.imapHost,
      imapPort: form.imapPort,
      imapTls: form.imapTls,
      smtpHost: form.smtpHost,
      smtpPort: form.smtpPort,
      smtpTls: form.smtpTls,
      credential,
      username: form.username,
    });

  const runSubmit = async () => {
    setBusy(true);
    clearFailure();
    let failedStep = "创建账户与连接配置";
    try {
      const requestedInterval = form.pollIntervalSecs;
      const defaultInterval = getDefaultSyncIntervalSecs();
      // smail-api 要求 create_account 时 pollIntervalSecs > 0；若用户选择「手动（0）」，
      // 先以合法默认值创建，再立即通过 update_account_sync_interval 切到 0。
      const createPayload: NewAccountRequest =
        requestedInterval === 0 ? { ...form, pollIntervalSecs: 300 } : form;
      let account = await invoke<Account>("create_account", { request: createPayload });
      if (requestedInterval === 0) {
        failedStep = "设置同步频率";
        account = await invoke<Account>("update_account_sync_interval", {
          id: account.id,
          pollIntervalSecs: 0,
        });
      }
      if (requestedInterval === defaultInterval) {
        setAccountFollowDefaultInterval(account.id, true);
      }
      let credentialSaved = false;
      // Google 应用专用密码展示为 4×4 带空格分段，粘贴时自动去掉空白。
      const normalizedCredential =
        form.provider === "google"
          ? credential.replace(/\s+/g, "")
          : credential.trim();
      if (normalizedCredential !== "") {
        try {
          await invoke("save_credential", {
            accountId: account.id,
            credential: normalizedCredential,
          });
          credentialSaved = true;
        } catch (credentialError) {
          onCreated(account, false);
          onOpenChange(false);
          onError(
            `账户已创建，但授权码没能存进系统凭据库：${String(credentialError)}。` +
              `请在设置的账户卡片里重新填写授权码。`,
          );
          return;
        }
      }
      onCreated(account, credentialSaved);
      onOpenChange(false);
    } catch (e) {
      const rawError = String(e);
      const diagnosis = classifySetupFailure(rawError);
      const payload = buildPayload(failedStep, rawError);
      setFailure({ rawError, failedStep, diagnosis, payload });
      setTroubleshoot({ mode: "idle" });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    await runSubmit();
  };

  const handleRequestHelp = async () => {
    if (!failure || checkingAi) return;
    setCheckingAi(true);
    try {
      const settings = await invoke<AiTroubleshootSettings>("get_ai_settings");
      if (!settings || settings.enabled !== true) {
        setTroubleshoot({ mode: "local" });
        return;
      }
      const freshPayload = buildPayload(failure.failedStep, failure.rawError);
      setTroubleshoot({
        mode: "preview",
        targetLabel: describeAiTarget(settings),
        payload: freshPayload,
      });
    } catch {
      // 查询 AI 设置失败或未启用时，直接回退到本地排查指南。
      setTroubleshoot({ mode: "local" });
    } finally {
      setCheckingAi(false);
    }
  };

  const handleConfirmAiHelp = async () => {
    if (troubleshoot.mode !== "preview") return;
    const { targetLabel, payload } = troubleshoot;
    setTroubleshoot({ mode: "loading", targetLabel, payload });
    try {
      const result = await invoke<AiTaskOutput>("run_ai_task", {
        request: {
          accountId: null,
          task: "account_setup_troubleshoot",
          prompt: formatTroubleshootPrompt(payload),
          contextSubject: null,
          contextFrom: null,
          contextBody: null,
        },
      });
      setTroubleshoot({
        mode: "result",
        output: result.output,
        targetLabel: result.modelOrCli ? `${targetLabel} · ${result.modelOrCli}` : targetLabel,
      });
    } catch (e) {
      setTroubleshoot({
        mode: "error",
        message: sanitizeErrorForDiagnostics(String(e), [credential, form.email, form.username]),
      });
    }
  };

  const handleOpenOfficialUrl = (url: string) => {
    if (!url) return;
    void openUrl(url).catch(() => undefined);
  };

  const handleCopyOfficialUrl = async (url: string) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
    } catch {
      setCopiedUrl(false);
    }
  };

  const smartMatch = matchProviderByEmail(smartEmail);
  const formDomain = extractEmailDomain(form.email);
  const formMatch = formDomain ? matchProviderByEmail(form.email) : null;
  const providerLabel = matchedLabel ?? (PROVIDER_LABELS[form.provider] ?? form.provider);
  const activeProviderMeta = PROVIDERS.find((p) => p.id === form.provider);
  const authGuide = getAuthCodeGuide(form.provider, formDomain);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="add-overlay" />
        <Dialog.Content
          className="add-modal"
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest(".toast-stack")) {
              event.preventDefault();
            }
          }}
        >
          <header className={isMac ? "add-head add-head-mac" : "add-head"}>
            {isMac && (
              <Dialog.Close
                className="settings-mac-close"
                data-testid="add-account-mac-close"
                aria-label="关闭添加账户"
              >
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <div className="add-head-title-wrap">
              {step === "form" && activeProviderMeta && (
                <ProviderBrandIcon
                  provider={activeProviderMeta.id}
                  size={26}
                  className="add-head-brand-badge"
                  fallback={
                    <span
                      className="add-head-badge"
                      aria-hidden="true"
                      style={{
                        background: `var(--avatar-${activeProviderMeta.hue}-bg)`,
                        color: `var(--avatar-${activeProviderMeta.hue}-ink)`,
                      }}
                    >
                      {activeProviderMeta.glyph}
                    </span>
                  }
                />
              )}
              <Dialog.Title className="add-title">
                {step === "pick" ? "添加账户" : `添加 ${providerLabel}`}
              </Dialog.Title>
            </div>
            {!isMac && (
              <Dialog.Close
                className="settings-close"
                data-testid="add-account-close"
                aria-label="关闭添加账户"
              >
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>

          {feedback && <div className="add-feedback">{feedback}</div>}

          <div className="add-body">
            {step === "pick" ? (
              <>
                <form className="smart-entry-card" onSubmit={handleSmartContinue}>
                  <label className="smart-entry-label" htmlFor="smart-email-input">
                    输入邮箱地址
                  </label>
                  <div className="smart-entry-row">
                    <input
                      id="smart-email-input"
                      data-testid="smart-email-input"
                      className="smart-entry-input"
                      type="text"
                      inputMode="email"
                      autoComplete="email"
                      value={smartEmail}
                      onChange={(e) => setSmartEmail(e.target.value)}
                      placeholder="例如 alice@qq.com 或 name@company.com"
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="smart-entry-submit"
                      data-testid="smart-email-continue"
                      disabled={smartEmail.trim() === ""}
                    >
                      继续
                    </button>
                  </div>
                  {smartMatch.domain && (
                    <div
                      className={
                        smartMatch.matched
                          ? "smart-match-banner smart-match-banner-ok"
                          : "smart-match-banner smart-match-banner-warn"
                      }
                      data-testid="smart-match-banner"
                    >
                      {smartMatch.matched ? (
                        <CheckCircle2
                          size={14}
                          className="smart-match-icon"
                          aria-hidden="true"
                        />
                      ) : (
                        <Info size={14} className="smart-match-icon" aria-hidden="true" />
                      )}
                      <span>
                        {smartMatch.matched && smartMatch.server
                          ? `已自动匹配 ${smartMatch.displayLabel} · ${smartMatch.server.imapHost}:${smartMatch.server.imapPort}`
                          : smartMatch.sourceLabel}
                      </span>
                    </div>
                  )}
                </form>

                <div className="smart-entry-divider" aria-hidden="true">
                  <span>或直接选择常见服务商</span>
                </div>

                <div className="provider-grid">
                  {PROVIDERS.map((provider) => {
                    const preset = PROVIDER_PRESETS[provider.id];
                    return (
                      <button
                        key={provider.id}
                        type="button"
                        className="provider-card"
                        aria-label={PROVIDER_LABELS[provider.id]}
                        onClick={() => pick(provider.id)}
                      >
                        <ProviderBrandIcon
                          provider={provider.id}
                          size={40}
                          className="provider-brand-icon"
                          fallback={
                            <span
                              className="provider-icon"
                              aria-hidden="true"
                              style={{
                                background: `var(--avatar-${provider.hue}-bg)`,
                                color: `var(--avatar-${provider.hue}-ink)`,
                              }}
                            >
                              {provider.glyph}
                            </span>
                          }
                        />
                        <span className="provider-name">{PROVIDER_LABELS[provider.id]}</span>
                        <span className="provider-sub" aria-hidden="true">
                          {preset ? preset.imapHost : "手动配置"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <form id="add-account-form" className="add-form" onSubmit={submit}>
                <section className="settings-group add-form-card">
                  <div>
                    <label className="field">
                      <span>邮箱</span>
                      <input
                        type="email"
                        value={form.email}
                        onChange={(e) => applyEmail(e.target.value)}
                        placeholder="user@example.com"
                        autoFocus
                        required
                      />
                    </label>
                    {formMatch && (
                      <div
                        className={
                          formMatch.matched
                            ? "add-form-match-pill"
                            : "add-form-match-pill add-form-match-pill-manual"
                        }
                        data-testid="form-match-status"
                      >
                        {formMatch.matched && form.imapHost
                          ? `已匹配 ${matchedLabel ?? formMatch.displayLabel} · ${form.imapHost}:${form.imapPort}`
                          : "未识别域名 · 请在「高级设置」手动配置服务器参数"}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="add-secret-head">
                      <label
                        className="add-secret-label"
                        htmlFor="add-account-secret-input"
                      >
                        {form.provider === "google" ? "应用专用密码" : "授权码"}
                      </label>
                      <button
                        type="button"
                        className="add-guide-toggle"
                        data-testid="auth-guide-toggle"
                        aria-expanded={guideOpen}
                        onClick={() => {
                          setGuideOpen((prev) => !prev);
                          setCopiedUrl(false);
                        }}
                      >
                        授权码在哪里？
                      </button>
                    </div>
                    <input
                      id="add-account-secret-input"
                      type="password"
                      value={credential}
                      onChange={(e) => setCredential(e.target.value)}
                      placeholder={
                        form.provider === "google"
                          ? "Google 账号安全页生成的 16 位应用专用密码"
                          : "邮箱客户端授权码（非网页登录密码）"
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />

                    {guideOpen && (
                      <div className="add-guide-card" data-testid="auth-guide-panel">
                        <h4 className="add-guide-title">{authGuide.title}</h4>
                        <ol className="add-guide-steps">
                          {authGuide.steps.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ol>
                        {authGuide.note && (
                          <p className="add-guide-note">{authGuide.note}</p>
                        )}
                        {authGuide.officialUrl && (
                          <div className="add-guide-links">
                            <button
                              type="button"
                              className="add-guide-link-btn"
                              onClick={() => handleOpenOfficialUrl(authGuide.officialUrl)}
                            >
                              <ExternalLink
                                size={12}
                                className="add-guide-link-icon"
                                aria-hidden="true"
                              />
                              {authGuide.officialLinkLabel}
                            </button>
                            <button
                              type="button"
                              className="add-guide-link-btn"
                              onClick={() => void handleCopyOfficialUrl(authGuide.officialUrl)}
                            >
                              <Copy
                                size={12}
                                className="add-guide-link-icon"
                                aria-hidden="true"
                              />
                              复制官方入口
                            </button>
                            {copiedUrl && (
                              <span className="add-guide-copied">已复制</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {form.provider === "google" && (
                    <p className="add-provider-note" data-testid="gmail-app-password-hint">
                      Gmail 请先在 Google 账号开启两步验证，再生成 16 位「应用专用密码」（粘贴带空格会自动去除）。若当前网络无法直连，可在「偏好设置 → 网络与代理」中为 Gmail 开启代理。
                    </p>
                  )}

                  {form.provider !== "google" && formMatch?.matched && formMatch.hint && (
                    <p className="add-provider-note">{formMatch.hint}</p>
                  )}

                  <label className="field">
                    <span>显示名（可选）</span>
                    <input
                      type="text"
                      value={form.displayName ?? ""}
                      onChange={(e) => set("displayName", e.target.value)}
                      placeholder="发件时展示的称呼"
                    />
                  </label>
                </section>

                <button
                  type="button"
                  className="add-advanced-toggle"
                  aria-expanded={advanced}
                  onClick={() => setAdvanced((value) => !value)}
                >
                  <ChevronDown
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    className={
                      advanced
                        ? "add-advanced-chevron add-advanced-chevron-open"
                        : "add-advanced-chevron"
                    }
                  />
                  高级设置
                </button>

                {advanced && (
                  <section className="settings-group add-advanced-card">
                    <div className="add-grid">
                      <label className="field">
                        <span>用户名</span>
                        <input
                          type="text"
                          value={form.username}
                          onChange={(e) => set("username", e.target.value)}
                          placeholder="通常是完整邮箱地址"
                          required
                        />
                      </label>

                      <label className="field">
                        <span>同步方式</span>
                        <select
                          value={form.syncMode}
                          onChange={(e) => set("syncMode", e.target.value as SyncMode)}
                        >
                          {(Object.keys(SYNC_MODE_LABELS) as SyncMode[]).map((key) => (
                            <option key={key} value={key}>
                              {SYNC_MODE_LABELS[key]}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>IMAP 服务器</span>
                        <input
                          type="text"
                          value={form.imapHost}
                          onChange={(e) => set("imapHost", e.target.value)}
                          placeholder="imap.example.com"
                          required
                        />
                      </label>

                      <label className="field">
                        <span>IMAP 端口</span>
                        <input
                          type="number"
                          value={form.imapPort}
                          onChange={(e) => set("imapPort", Number(e.target.value))}
                          min={1}
                          max={65535}
                          required
                        />
                      </label>

                      <label className="field">
                        <span>IMAP 加密</span>
                        <select
                          value={form.imapTls}
                          onChange={(e) => set("imapTls", e.target.value as TlsMode)}
                        >
                          {(Object.keys(TLS_LABELS) as TlsMode[]).map((key) => (
                            <option key={key} value={key}>
                              {TLS_LABELS[key]}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>自动收信间隔</span>
                        <select
                          value={String(form.pollIntervalSecs)}
                          onChange={(e) => set("pollIntervalSecs", Number(e.target.value))}
                        >
                          {SYNC_INTERVAL_OPTIONS.map((opt) => (
                            <option key={opt.secs} value={String(opt.secs)}>
                              {opt.label}
                            </option>
                          ))}
                          {!isPresetSyncInterval(form.pollIntervalSecs) && (
                            <option value={String(form.pollIntervalSecs)}>
                              {formatSyncInterval(form.pollIntervalSecs)}
                            </option>
                          )}
                        </select>
                      </label>

                      <label className="field">
                        <span>SMTP 服务器</span>
                        <input
                          type="text"
                          value={form.smtpHost}
                          onChange={(e) => set("smtpHost", e.target.value)}
                          placeholder="smtp.example.com"
                          required
                        />
                      </label>

                      <label className="field">
                        <span>SMTP 端口</span>
                        <input
                          type="number"
                          value={form.smtpPort}
                          onChange={(e) => set("smtpPort", Number(e.target.value))}
                          min={1}
                          max={65535}
                          required
                        />
                      </label>

                      <label className="field">
                        <span>SMTP 加密</span>
                        <select
                          value={form.smtpTls}
                          onChange={(e) => set("smtpTls", e.target.value as TlsMode)}
                        >
                          {(Object.keys(TLS_LABELS) as TlsMode[]).map((key) => (
                            <option key={key} value={key}>
                              {TLS_LABELS[key]}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>SMTP 认证</span>
                        <select
                          value={form.smtpAuth}
                          onChange={(e) => set("smtpAuth", e.target.value as SmtpAuth)}
                        >
                          {(Object.keys(SMTP_AUTH_LABELS) as SmtpAuth[]).map((key) => (
                            <option key={key} value={key}>
                              {SMTP_AUTH_LABELS[key]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </section>
                )}
              </form>
            )}

            {failure && (
              <section className="add-diagnosis-card" data-testid="setup-failure-card">
                <div className="add-diagnosis-head">
                  <AlertCircle
                    size={16}
                    className="add-diagnosis-icon"
                    aria-hidden="true"
                  />
                  <div className="add-diagnosis-copy">
                    <h4 className="add-diagnosis-title">{failure.diagnosis.title}</h4>
                    <p className="add-diagnosis-summary">{failure.diagnosis.summary}</p>
                    <p className="add-diagnosis-raw">{failure.payload.sanitizedError}</p>
                  </div>
                </div>

                <div className="add-diagnosis-actions">
                  <button
                    type="button"
                    className="add-diagnosis-btn add-diagnosis-btn-retry"
                    data-testid="setup-retry-btn"
                    disabled={busy}
                    onClick={() => void runSubmit()}
                  >
                    <RefreshCw
                      size={13}
                      className="add-diagnosis-btn-icon"
                      aria-hidden="true"
                    />
                    重新尝试
                  </button>
                  <button
                    type="button"
                    className="add-diagnosis-btn add-diagnosis-btn-help"
                    data-testid="troubleshoot-help-btn"
                    disabled={busy || checkingAi}
                    onClick={() => void handleRequestHelp()}
                  >
                    <Sparkle
                      size={13}
                      className="add-diagnosis-btn-icon"
                      aria-hidden="true"
                    />
                    {checkingAi ? "检查中…" : "帮我解决"}
                  </button>
                </div>

                {troubleshoot.mode === "local" && (
                  <div className="add-troubleshoot-box" data-testid="troubleshoot-local-guide">
                    <h5 className="add-troubleshoot-title">
                      <ShieldCheck
                        size={14}
                        className="add-troubleshoot-title-icon"
                        aria-hidden="true"
                      />
                      本地排查指南（无需启用 AI）
                    </h5>
                    <p className="add-troubleshoot-note">
                      当前未启用 AI 助手，以下为本机内置的排查步骤，完成后可直接重试。
                    </p>
                    <ol className="add-guide-steps">
                      {failure.diagnosis.localSteps.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ol>
                  </div>
                )}

                {(troubleshoot.mode === "preview" || troubleshoot.mode === "loading") && (
                  <div className="add-troubleshoot-box" data-testid="troubleshoot-preview">
                    <h5 className="add-troubleshoot-title">
                      <Sparkle
                        size={14}
                        className="add-troubleshoot-title-icon"
                        aria-hidden="true"
                      />
                      确认发送脱敏诊断信息
                    </h5>
                    <p className="add-troubleshoot-note">
                      目标 AI 服务：{troubleshoot.targetLabel}。确认后仅会发送下方白名单字段，添加邮箱不会自动授予 AI 读信、简报或发信权限。
                    </p>
                    <div className="add-troubleshoot-fields">
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">服务商类型</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.providerLabel}
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">邮箱域名</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.domainOnly}
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">失败步骤</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.failedStep}
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">错误类别</span>
                        <span className="add-troubleshoot-field-val">
                          {errorCategoryLabel(troubleshoot.payload.errorCategory)}（
                          {troubleshoot.payload.errorCategory}）
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">脱敏错误摘要</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.sanitizedError}
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">IMAP 端口 / 加密</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.imapPort} / {troubleshoot.payload.imapTls}
                        </span>
                      </div>
                      <div className="add-troubleshoot-field-row">
                        <span className="add-troubleshoot-field-key">SMTP 端口 / 加密</span>
                        <span className="add-troubleshoot-field-val">
                          {troubleshoot.payload.smtpPort} / {troubleshoot.payload.smtpTls}
                        </span>
                      </div>
                    </div>
                    <p className="add-troubleshoot-privacy">
                      已严格排除密码、授权码、验证码、令牌、完整邮箱地址、原始长日志及任何邮件内容。
                    </p>
                    <div className="add-troubleshoot-actions">
                      <button
                        type="button"
                        className="add-diagnosis-btn add-diagnosis-btn-retry"
                        data-testid="troubleshoot-cancel-btn"
                        disabled={troubleshoot.mode === "loading"}
                        onClick={() => setTroubleshoot({ mode: "idle" })}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="add-diagnosis-btn add-diagnosis-btn-help"
                        data-testid="troubleshoot-confirm-btn"
                        disabled={troubleshoot.mode === "loading"}
                        onClick={() => void handleConfirmAiHelp()}
                      >
                        {troubleshoot.mode === "loading" ? "求助中…" : "确认求助"}
                      </button>
                    </div>
                  </div>
                )}

                {troubleshoot.mode === "result" && (
                  <div className="add-troubleshoot-box" data-testid="troubleshoot-ai-result">
                    <h5 className="add-troubleshoot-title">
                      <Sparkle
                        size={14}
                        className="add-troubleshoot-title-icon"
                        aria-hidden="true"
                      />
                      排查建议（{troubleshoot.targetLabel}）
                    </h5>
                    <p className="add-troubleshoot-ai-text">{troubleshoot.output}</p>
                  </div>
                )}

                {troubleshoot.mode === "error" && (
                  <div className="add-troubleshoot-box" data-testid="troubleshoot-ai-error">
                    <p className="add-troubleshoot-err">
                      AI 排查暂不可用：{troubleshoot.message}。已为你展示本地排查步骤：
                    </p>
                    <ol className="add-guide-steps">
                      {failure.diagnosis.localSteps.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </section>
            )}
          </div>

          {step === "form" && (
            <footer className="add-foot">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  clearFailure();
                  setStep("pick");
                }}
              >
                <ChevronLeft size={15} strokeWidth={2} aria-hidden="true" />
                返回
              </button>
              <button
                type="submit"
                form="add-account-form"
                className="btn-primary"
                disabled={busy}
              >
                {busy ? "添加中…" : "添加账户"}
              </button>
            </footer>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
