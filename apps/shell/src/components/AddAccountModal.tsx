import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronLeft, X } from "lucide-react";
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

/** 服务商画廊的顺序：国内常用的在前。 */
const PROVIDERS: Array<{ id: ProviderKind; glyph: string }> = [
  { id: "netease_163", glyph: "163" },
  { id: "tencent", glyph: "QQ" },
  { id: "netease_126", glyph: "126" },
  { id: "wo", glyph: "沃" },
  { id: "netease_enterprise", glyph: "企" },
  { id: "google", glyph: "G" },
  { id: "exchange", glyph: "E" },
  { id: "generic", glyph: "…" },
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

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 账户建好了（可能带 id）：外层刷新列表并选中新账户。 */
  onCreated: (account: Account) => void;
  onError: (message: string) => void;
}

/**
 * 添加账户：两步（参考 WaftMail）——先在画廊里选服务商，再填表单。
 *
 * ## 为什么分两步
 *
 * 上一版是一张长表单：邮箱、授权码、服务商下拉、显示名、用户名、IMAP/SMTP
 * 六个框、两个下拉、轮询间隔……大部分人只需要「邮箱 + 授权码」，其余的
 * 预设会填好。现在默认只露这三样，服务器参数收在「高级设置」里；没有预设的
 * 服务商（126 / Gmail / Exchange / 其它）会自动展开，因为那些必须手填。
 *
 * ## 授权码
 *
 * 与账户**一起填**：建账户和存凭据是两个 IPC（账户落库 / 凭据进钥匙串），
 * 顺序不能反（`save_credential` 会校验账户存在）。凭据没存进去时不能假装
 * 成功——账户已在库里，但 `secretRef` 为空，用户得知道还差一步。
 */
export default function AddAccountModal({ open, onOpenChange, onCreated, onError }: Props) {
  const [step, setStep] = useState<"pick" | "form">("pick");
  const [form, setForm] = useState<NewAccountRequest>(EMPTY);
  const [credential, setCredential] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次打开都从「选服务商」重新开始，不留上一轮的输入。
  useEffect(() => {
    if (!open) return;
    setStep("pick");
    setForm(EMPTY);
    setCredential("");
    setAdvanced(false);
    setError(null);
    setBusy(false);
  }, [open]);

  const set = <K extends keyof NewAccountRequest>(key: K, value: NewAccountRequest[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  /**
   * 输入邮箱时**顺带填好用户名与显示名**（用户通常不用改）。
   *
   * 只在用户没单独改过时跟随：手工把显示名改成「工作邮箱」之后，再改邮箱
   * 不能把他的自定义名覆盖掉。判据是「当前值是否仍等于上一个邮箱推导出来的值」。
   */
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

  /** 选服务商：把**实测过的**服务器参数填进去；没有预设的不动，交给用户手填。 */
  const pick = (provider: ProviderKind) => {
    const preset = PROVIDER_PRESETS[provider];
    setForm({
      ...EMPTY,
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
    // 没有预设 ⇒ 必须手填 ⇒ 直接展开高级设置。
    setAdvanced(!preset);
    setError(null);
    setStep("form");
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const account = await invoke<Account>("create_account", { request: form });
      if (credential.trim() !== "") {
        try {
          await invoke("save_credential", {
            accountId: account.id,
            credential: credential.trim(),
          });
        } catch (credentialError) {
          // 账户已经建好了，凭据没存进去——**不能假装成功**。
          onCreated(account);
          onOpenChange(false);
          onError(
            `账户已创建，但授权码没能存进系统凭据库：${String(credentialError)}。` +
              `请在设置的账户卡片里重新填写授权码。`,
          );
          return;
        }
      }
      onCreated(account);
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const providerLabel = PROVIDER_LABELS[form.provider] ?? form.provider;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content className="add-modal" aria-describedby={undefined}>
          <header className="add-head">
            <Dialog.Title className="add-title">
              {step === "pick" ? "添加账户" : `添加 ${providerLabel}`}
            </Dialog.Title>
            <Dialog.Close className="settings-close" aria-label="关闭添加账户">
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </Dialog.Close>
          </header>

          <div className="add-body">
            {step === "pick" ? (
              <>
                <p className="add-hint">
                  先选服务商。服务器参数会按实测过的预设自动填好；没有预设的（126 / Gmail /
                  Exchange / 其它）下一步需要自己填。
                </p>
                <div className="provider-grid">
                  {PROVIDERS.map((provider) => {
                    const preset = PROVIDER_PRESETS[provider.id];
                    return (
                      <button
                        key={provider.id}
                        type="button"
                        className="provider-card"
                        // 无障碍名只取服务商名（下面的提示是补充信息）。
                        aria-label={PROVIDER_LABELS[provider.id]}
                        onClick={() => pick(provider.id)}
                      >
                        <span className="provider-icon" aria-hidden="true">
                          {provider.glyph}
                        </span>
                        <span className="provider-name">{PROVIDER_LABELS[provider.id]}</span>
                        <span className="provider-sub" aria-hidden="true">
                          {preset ? preset.imapHost : "手动填写服务器"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <form id="add-account-form" className="add-form" onSubmit={submit}>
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

                {/* 授权码紧跟邮箱：建账户时要用的两样东西放在一起，一次填完。 */}
                <label className="field">
                  <span>授权码</span>
                  <input
                    type="password"
                    value={credential}
                    onChange={(e) => setCredential(e.target.value)}
                    placeholder="邮箱的客户端授权码（不是登录密码）"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>

                <label className="field">
                  <span>显示名（可选）</span>
                  <input
                    type="text"
                    value={form.displayName ?? ""}
                    onChange={(e) => set("displayName", e.target.value)}
                  />
                </label>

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
                    style={{ transform: advanced ? "rotate(180deg)" : undefined }}
                  />
                  高级设置
                </button>

                {advanced && (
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
                      <span>轮询间隔（秒）</span>
                      <input
                        type="number"
                        value={form.pollIntervalSecs}
                        onChange={(e) => set("pollIntervalSecs", Number(e.target.value))}
                        min={1}
                        required
                      />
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
                )}
              </form>
            )}

            {error && <p className="add-error">{error}</p>}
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
