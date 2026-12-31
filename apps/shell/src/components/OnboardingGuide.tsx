import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, Sparkle, X } from "./icons";
import { detectPlatform } from "./SettingsModal";

export const MANUAL_URL = "https://xyyi0719.github.io/smail/";
const ONBOARDING_KEY = "smail.onboarding.done";

export function isOnboardingCompleted(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_KEY) === "true";
  } catch {
    return true;
  }
}

export function markOnboardingCompleted(done: boolean = true): void {
  try {
    if (done) {
      window.localStorage.setItem(ONBOARDING_KEY, "true");
    } else {
      window.localStorage.removeItem(ONBOARDING_KEY);
    }
  } catch {
    // ignore
  }
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasAccounts: boolean;
  onOpenAddAccount: () => void;
  onTriggerSync: () => void;
  onOpenCompose: () => void;
}

const PROVIDER_TIPS: Array<{
  id: string;
  label: string;
  anchor: string;
  steps: string[];
}> = [
  {
    id: "qq",
    label: "QQ 邮箱",
    anchor: "#provider-qq",
    steps: [
      "网页登录 mail.qq.com → 顶部「设置」→「账号」",
      "下滑找到「POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务」，开启 IMAP/SMTP",
      "按提示发送短信获取 16 位客户端授权码（不是 QQ 登录密码），粘贴进 Smail",
    ],
  },
  {
    id: "163",
    label: "163 邮箱",
    anchor: "#provider-163",
    steps: [
      "网页登录 mail.163.com → 顶部「设置」→「POP3/SMTP/IMAP」",
      "开启「IMAP/SMTP 服务」并点击「新增授权密码」",
      "保存生成的客户端授权密码（仅显示一次），粘贴进 Smail 账户授权码栏",
    ],
  },
  {
    id: "wo",
    label: "沃邮箱",
    anchor: "#provider-wo",
    steps: [
      "网页登录 mail.wo.cn →「设置」→「客户端设置」开启 IMAP/SMTP",
      "生成客户端专用授权码并在 Smail 选择「联通沃邮箱」预设",
    ],
  },
  {
    id: "gmail",
    label: "Gmail",
    anchor: "#provider-gmail",
    steps: [
      "前往 Google 账号安全页开启「两步验证」",
      "在「应用专用密码」页生成 16 位密码；如需代理，先在「设置 → 网络与代理」勾选 Gmail 走代理",
    ],
  },
];

/**
 * 首次使用 4 步聚焦引导（#12）：
 * 1. 添加邮箱  2. 获取客户端授权码  3. 收到第一封信  4. 发出第一封信
 * 支持上一步、跳过、随时退出与「设置 → 关于」随时重看；尊重 prefers-reduced-motion。
 */
export default function OnboardingGuide({
  open,
  onOpenChange,
  hasAccounts,
  onOpenAddAccount,
  onTriggerSync,
  onOpenCompose,
}: Props) {
  const mac = detectPlatform() === "macos";
  const [step, setStep] = useState(1);
  const [providerTab, setProviderTab] = useState("qq");

  useEffect(() => {
    if (open) {
      setStep(hasAccounts ? 3 : 1);
    }
  }, [open, hasAccounts]);

  const finish = () => {
    markOnboardingCompleted(true);
    onOpenChange(false);
  };

  const activeTip =
    PROVIDER_TIPS.find((p) => p.id === providerTab) ?? PROVIDER_TIPS[0]!;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) markOnboardingCompleted(true);
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="shortcuts-dialog briefing-dialog"
          aria-describedby={undefined}
          data-testid="onboarding-guide"
        >
          <header className={mac ? "shortcuts-head shortcuts-head-mac" : "shortcuts-head"}>
            {mac && (
              <Dialog.Close className="settings-mac-close" aria-label="跳过引导">
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <Dialog.Title className="shortcuts-title">
              <Sparkle size={16} weight="duotone" aria-hidden="true" />
              <span>欢迎使用 Smail · 第 {step} 步，共 4 步</span>
            </Dialog.Title>
            {!mac && (
              <Dialog.Close className="settings-close" aria-label="跳过引导">
                <X size={16} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>

          <div className="briefing-body">
            {step === 1 && (
              <section className="briefing-card" data-testid="onboarding-step-1">
                <h4>第 1 步：添加你的第一个邮箱</h4>
                <p className="briefing-muted">
                  Smail 内置 QQ、163、联通沃邮箱、Gmail 等常用参数预设，凭据安全存放在系统钥匙串，不经过任何第三方中转服务器。
                </p>
                <div className="ai-inline-row">
                  <button
                    type="button"
                    className="vault-primary-btn"
                    data-testid="onboarding-add-account-btn"
                    onClick={() => {
                      onOpenAddAccount();
                      setStep(2);
                    }}
                  >
                    跟我设置：添加邮箱
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn"
                    onClick={finish}
                  >
                    自己探索
                  </button>
                </div>
              </section>
            )}

            {step === 2 && (
              <section className="briefing-card" data-testid="onboarding-step-2">
                <h4>第 2 步：获取客户端授权码（不是邮箱网页密码）</h4>
                <p className="briefing-muted">
                  为了保护账号安全，主流邮箱要求第三方客户端使用独立的「授权码 / 应用专用密码」，而非日常网页登录密码。
                </p>
                <div className="briefing-cats">
                  {PROVIDER_TIPS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={
                        providerTab === p.id
                          ? "list-action-btn list-action-btn-active"
                          : "list-action-btn"
                      }
                      onClick={() => setProviderTab(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <ol className="onboarding-steps-list">
                  {activeTip.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  onClick={() =>
                    void openUrl(`${MANUAL_URL}${activeTip.anchor}`).catch(
                      () => undefined,
                    )
                  }
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  打开 {activeTip.label} 图文教程
                </button>
              </section>
            )}

            {step === 3 && (
              <section className="briefing-card" data-testid="onboarding-step-3">
                <h4>第 3 步：收到你的第一封信</h4>
                <p className="briefing-muted">
                  点击左侧栏顶部的「收件箱」即可触发刷新同步，底部账号区实时展示同步进度；如果刚注册的邮箱暂无邮件，空收件箱也可以直接继续下一步。
                </p>
                <div className="ai-inline-row">
                  <button
                    type="button"
                    className="vault-primary-btn"
                    disabled={!hasAccounts}
                    onClick={() => {
                      onTriggerSync();
                      setStep(4);
                    }}
                  >
                    立即同步收件箱
                  </button>
                </div>
              </section>
            )}

            {step === 4 && (
              <section className="briefing-card" data-testid="onboarding-step-4">
                <h4>第 4 步：发出第一封测试邮件</h4>
                <p className="briefing-muted">
                  点击「写信」可先确认顶部发件账号，再给自己发一封测试邮件。只有你亲自点「发送」才会投递；若遇网络波动显示「结果待确认」，请先核对「已发送」避免重复投递。
                </p>
                <div className="ai-inline-row">
                  <button
                    type="button"
                    className="vault-primary-btn"
                    disabled={!hasAccounts}
                    onClick={() => {
                      finish();
                      onOpenCompose();
                    }}
                  >
                    打开写信试发一封
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn"
                    data-testid="onboarding-finish-btn"
                    onClick={finish}
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />
                    完成引导
                  </button>
                </div>
              </section>
            )}

            <div className="onboarding-footer">
              <button
                type="button"
                className="vault-secondary-btn"
                disabled={step <= 1}
                onClick={() => setStep((s) => Math.max(1, s - 1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                上一步
              </button>
              <button
                type="button"
                className="vault-secondary-btn"
                onClick={finish}
              >
                跳过引导
              </button>
              {step < 4 ? (
                <button
                  type="button"
                  className="vault-primary-btn"
                  data-testid="onboarding-next-btn"
                  onClick={() => setStep((s) => Math.min(4, s + 1))}
                >
                  下一步
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="vault-primary-btn"
                  onClick={finish}
                >
                  开始使用
                </button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
