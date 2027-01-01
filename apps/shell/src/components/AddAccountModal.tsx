import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronLeft, X } from "./icons";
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
import { ProviderBrandIcon } from "./BrandLogo";
import { detectPlatform } from "./SettingsModal";
import { dismissToast, showToast } from "../toast";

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

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 账户建好了（可能带 id）：外层刷新列表、选中新账户并可选提示立即同步。 */
  onCreated: (account: Account, credentialSaved: boolean) => void;
  onError: (message: string) => void;
  feedback?: ReactNode;
}

/**
 * 添加账户：两步（先在画廊选服务商，再填表单）。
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
  const [form, setForm] = useState<NewAccountRequest>(() => createInitialForm());
  const [credential, setCredential] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);

  const setError = (msg: string | null) => {
    if (msg) {
      showToast({
        kind: "error",
        text: msg,
        id: "add-account-error",
        testId: "add-account-error",
      });
    } else {
      dismissToast("add-account-error");
    }
  };

  useEffect(() => {
    if (!open) return;
    setStep("pick");
    setForm(createInitialForm());
    setCredential("");
    setAdvanced(false);
    setError(null);
    setBusy(false);
  }, [open]);

  const set = <K extends keyof NewAccountRequest>(key: K, value: NewAccountRequest[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  /** 输入邮箱时顺带推导用户名与显示名（只在用户未手动改过时跟随）。 */
  const applyEmail = (next: string) => {
    setForm((current) => {
      const local = next.includes("@") ? next.split("@")[0]! : next;
      const prevLocal = current.email.includes("@")
        ? current.email.split("@")[0]!
        : current.email;
      const usernameUntouched =
        current.username === "" || current.username === current.email;
      const displayUntouched =
        (current.displayName ?? "") === "" || (current.displayName ?? "") === prevLocal;
      return {
        ...current,
        email: next,
        username: usernameUntouched ? next : current.username,
        displayName: displayUntouched ? local : (current.displayName ?? ""),
      };
    });
  };

  /** 选服务商：填实测预设；没有预设时自动展开高级设置。 */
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
    setAdvanced(!preset);
    setError(null);
    setStep("form");
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const requestedInterval = form.pollIntervalSecs;
      const defaultInterval = getDefaultSyncIntervalSecs();
      // smail-api 要求 create_account 时 pollIntervalSecs > 0；若用户选择「手动（0）」，
      // 先以合法默认值创建，再立即通过 update_account_sync_interval 切到 0。
      const createPayload: NewAccountRequest =
        requestedInterval === 0 ? { ...form, pollIntervalSecs: 300 } : form;
      let account = await invoke<Account>("create_account", { request: createPayload });
      if (requestedInterval === 0) {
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
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const providerLabel = PROVIDER_LABELS[form.provider] ?? form.provider;
  const activeProviderMeta = PROVIDERS.find((p) => p.id === form.provider);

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
                <p className="add-hint">
                  选择邮箱服务商。常用国内邮箱会自动填入实测可用的服务器参数，其余可在下一步手动填写。
                </p>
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

                  <label className="field">
                    <span>{form.provider === "google" ? "应用专用密码" : "授权码"}</span>
                    <input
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
                  </label>

                  {form.provider === "google" && (
                    <p className="add-provider-note" data-testid="gmail-app-password-hint">
                      Gmail 请先在 Google 账号开启两步验证，再生成 16 位「应用专用密码」（粘贴带空格会自动去除）。若当前网络无法直连，可在「偏好设置 → 网络与代理」中为 Gmail 开启代理。
                    </p>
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
                    className={advanced ? "add-advanced-chevron add-advanced-chevron-open" : "add-advanced-chevron"}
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
          </div>

          {step === "form" && (
            <footer className="add-foot">
              <button type="button" className="btn-ghost" onClick={() => setStep("pick")}>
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
