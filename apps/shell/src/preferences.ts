/**
 * 桌面与跨端偏好设置（#20 启动页/窗口行为/时间格式、#37 应用锁、#29 邮箱替身别名、#8 实时活动）。
 * 全部偏好持久化至 localStorage，提供事件订阅以供主界面与多窗口同步响应。
 */

export type StartupPage =
  | "last"
  | "unified"
  | "account_inbox"
  | "todo"
  | "briefing";

export type CloseBehavior = "tray" | "quit";
export type TimeFormat = "24h" | "12h";

export interface DesktopPrefs {
  startupPage: StartupPage;
  startupAccountId: string | null;
  closeBehavior: CloseBehavior;
  timeFormat: TimeFormat;
  liveActivityEnabled: boolean;
  appLockEnabled: boolean;
  appLockIdleMinutes: 0 | 1 | 5 | 15 | 30;
  appLockOnHide: boolean;
}

export type AliasStatus = "send_receive" | "forward_only" | "unverified";

export interface EmailAlias {
  id: string;
  accountId: string;
  email: string;
  displayName: string;
  signature: string;
  status: AliasStatus;
  isDefault: boolean;
}

const PREFS_KEY = "smail.desktop.prefs.v1";
const ALIASES_KEY = "smail.account.aliases.v1";

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  startupPage: "last",
  startupAccountId: null,
  closeBehavior: "tray",
  timeFormat: "24h",
  liveActivityEnabled: true,
  appLockEnabled: false,
  appLockIdleMinutes: 15,
  appLockOnHide: true,
};

const prefListeners = new Set<() => void>();
const aliasListeners = new Set<() => void>();

export function loadDesktopPrefs(): DesktopPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_DESKTOP_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopPrefs>;
    const startupPage: StartupPage =
      parsed.startupPage === "unified" ||
      parsed.startupPage === "account_inbox" ||
      parsed.startupPage === "todo" ||
      parsed.startupPage === "briefing"
        ? parsed.startupPage
        : "last";
    const closeBehavior: CloseBehavior = parsed.closeBehavior === "quit" ? "quit" : "tray";
    const timeFormat: TimeFormat = parsed.timeFormat === "12h" ? "12h" : "24h";
    const idle = parsed.appLockIdleMinutes;
    const appLockIdleMinutes: 0 | 1 | 5 | 15 | 30 =
      idle === 0 || idle === 1 || idle === 5 || idle === 15 || idle === 30 ? idle : 15;
    return {
      startupPage,
      startupAccountId:
        typeof parsed.startupAccountId === "string" && parsed.startupAccountId.trim()
          ? parsed.startupAccountId
          : null,
      closeBehavior,
      timeFormat,
      liveActivityEnabled: parsed.liveActivityEnabled !== false,
      appLockEnabled: parsed.appLockEnabled === true,
      appLockIdleMinutes,
      appLockOnHide: parsed.appLockOnHide !== false,
    };
  } catch {
    return { ...DEFAULT_DESKTOP_PREFS };
  }
}

export function saveDesktopPrefs(next: DesktopPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  for (const fn of prefListeners) fn();
}

export function subscribeDesktopPrefs(fn: () => void): () => void {
  prefListeners.add(fn);
  return () => {
    prefListeners.delete(fn);
  };
}

/**
 * 解析重启后实际可用的启动页目标（#20 验收：目标账号删除或 AI 停用后自动回退可用收件箱）。
 */
export function resolveStartupTarget(
  prefs: DesktopPrefs,
  opts: { accountIds: string[]; aiEnabled: boolean },
): { kind: "last" | "unified" | "account_inbox" | "todo" | "briefing"; accountId?: string } {
  if (prefs.startupPage === "briefing") {
    return opts.aiEnabled ? { kind: "briefing" } : { kind: "unified" };
  }
  if (prefs.startupPage === "account_inbox") {
    if (prefs.startupAccountId && opts.accountIds.includes(prefs.startupAccountId)) {
      return { kind: "account_inbox", accountId: prefs.startupAccountId };
    }
    return opts.accountIds[0]
      ? { kind: "account_inbox", accountId: opts.accountIds[0] }
      : { kind: "last" };
  }
  return { kind: prefs.startupPage };
}

// ---------------------------------------------------------------------------
// 邮箱替身地址 / 别名管理（#29）
// ---------------------------------------------------------------------------

function loadAllAliases(): Record<string, EmailAlias[]> {
  try {
    const raw = window.localStorage.getItem(ALIASES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, EmailAlias[]>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveAllAliases(map: Record<string, EmailAlias[]>): void {
  try {
    window.localStorage.setItem(ALIASES_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
  for (const fn of aliasListeners) fn();
}

export function loadAliasesForAccount(accountId: string): EmailAlias[] {
  const list = loadAllAliases()[accountId];
  return Array.isArray(list) ? list : [];
}

export function saveAliasesForAccount(accountId: string, aliases: EmailAlias[]): void {
  const all = loadAllAliases();
  all[accountId] = aliases;
  saveAllAliases(all);
}

export function subscribeAliases(fn: () => void): () => void {
  aliasListeners.add(fn);
  return () => {
    aliasListeners.delete(fn);
  };
}

export interface ReplyIdentityResolution {
  /** 匹配到的原收件地址（主邮箱或替身别名）。 */
  matchedEmail: string | null;
  /** 若命中已配置的替身别名，给出对象。 */
  alias: EmailAlias | null;
  /** 是否允许直接用该身份发送；为 false 时必须暂停发送并提示，绝不静默改用主邮箱。 */
  canSend: boolean;
  /** 需要向用户明确展示的提醒或拦截原因。 */
  warning: string | null;
}

/**
 * 回复/全部回复时根据原邮件 `To`/`Cc` 自动保留原有身份（#29）：
 * - 命中可收发别名：自动选中该别名（含其显示名与签名）；
 * - 命中仅转收或未验证别名：禁止静默改用主邮箱，返回 `canSend: false` 与明确提醒；
 * - 命中主邮箱：正常使用主邮箱；
 * - 无法确认收件身份且该账号存在替身别名：给出核对提示，避免无意暴露主邮箱。
 */
export function resolveReplyIdentity(
  accountId: string,
  primaryEmail: string,
  recipientEmails: string[],
): ReplyIdentityResolution {
  const aliases = loadAliasesForAccount(accountId);
  const normalizedRecips = recipientEmails
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const primaryLower = primaryEmail.trim().toLowerCase();

  for (const alias of aliases) {
    const aliasLower = alias.email.trim().toLowerCase();
    if (normalizedRecips.includes(aliasLower)) {
      if (alias.status === "send_receive") {
        return {
          matchedEmail: alias.email,
          alias,
          canSend: true,
          warning: null,
        };
      }
      if (alias.status === "forward_only") {
        return {
          matchedEmail: alias.email,
          alias,
          canSend: false,
          warning: `原邮件寄给了「仅转收」替身地址 ${alias.email}，该别名不支持直接发信。已暂停发送，不会静默改用主邮箱，请手动确认或切换发件身份。`,
        };
      }
      return {
        matchedEmail: alias.email,
        alias,
        canSend: false,
        warning: `原邮件寄给了「未验证」替身地址 ${alias.email}，请先在服务商处完成验证或手动切换发件身份后再发送。`,
      };
    }
  }

  if (normalizedRecips.includes(primaryLower)) {
    return {
      matchedEmail: primaryEmail,
      alias: null,
      canSend: true,
      warning: null,
    };
  }

  if (aliases.length > 0 && normalizedRecips.length > 0) {
    return {
      matchedEmail: null,
      alias: null,
      canSend: true,
      warning: `未能确认原信收件身份（收件地址：${normalizedRecips[0]}），发信前请核对发件人与签名以免暴露主邮箱。`,
    };
  }

  return {
    matchedEmail: primaryEmail,
    alias: null,
    canSend: true,
    warning: null,
  };
}
