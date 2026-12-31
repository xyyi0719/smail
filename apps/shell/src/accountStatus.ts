import type { Account, SyncState } from "./types";

export const LAST_SYNC_AT_KEY = "smail.lastSyncAtByAccount";

export type AccountStatusTone = "ok" | "warn" | "danger" | "syncing" | "muted";

export interface AccountSyncStatus {
  tone: AccountStatusTone;
  /** 列表与详情共用的精简真实状态文案（绝不把“钥匙串已保存”当成“同步正常”）。 */
  label: string;
  /** 详情页异常或待登录时直接展示的原因说明。 */
  detail?: string;
  isSyncing: boolean;
  needsCredential: boolean;
  isReauth: boolean;
  isError: boolean;
  needsAttention: boolean;
}

/** 读取本地持久化的各账户最近一次成功同步时间戳（epoch ms）。 */
export function loadLastSyncAtByAccount(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(LAST_SYNC_AT_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [id, val] of Object.entries(parsed)) {
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        out[id] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 持久化单个账户的最近同步时间戳。 */
export function persistLastSyncAt(
  current: Record<string, number>,
  accountId: string,
  epochMs: number,
): Record<string, number> {
  if (!accountId || !Number.isFinite(epochMs) || epochMs <= 0) return current;
  const next = { ...current, [accountId]: epochMs };
  try {
    window.localStorage.setItem(LAST_SYNC_AT_KEY, JSON.stringify(next));
  } catch {
    // localStorage 不可用时退化为内存态
  }
  return next;
}

/** 删除账户时清理其本地同步时间戳记录。 */
export function deleteLastSyncAt(
  current: Record<string, number>,
  accountId: string,
): Record<string, number> {
  if (!(accountId in current)) return current;
  const next = { ...current };
  delete next[accountId];
  try {
    window.localStorage.setItem(LAST_SYNC_AT_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

/** 将最近同步时间格式化为简洁的相对中文文案。 */
export function formatRelativeSyncTime(epochMs: number, nowMs: number = Date.now()): string {
  const diff = Math.max(0, nowMs - epochMs);
  if (diff < 60_000) return "刚刚同步";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

/** 精简后端错误文案，避免技术堆栈或重复前缀撑爆列表行。 */
export function compactSyncError(raw: string): string {
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/^(操作失败|同步失败|Error)[：:]\s*/i, "")
    .trim();
  if (!cleaned) return "请检查网络或授权码后重试";
  return cleaned.length > 72 ? `${cleaned.slice(0, 72)}…` : cleaned;
}

/** 账号显示名与地址去重：若 displayName 为空或与 email 相同，只展示一次地址。 */
export function getAccountDisplayText(account: Account): {
  primary: string;
  secondary: string | null;
} {
  const name = (account.displayName ?? "").trim();
  const email = account.email.trim();
  if (name !== "" && name.toLowerCase() !== email.toLowerCase()) {
    return { primary: name, secondary: email };
  }
  return { primary: email, secondary: null };
}

/** 计算账户真实同步状态（供 Master 列表与 Detail 头部共用）。 */
export function resolveAccountSyncStatus(params: {
  account: Account;
  syncState?: SyncState;
  syncError?: string;
  lastSyncAt?: number;
  nowMs?: number;
}): AccountSyncStatus {
  const { account, syncState, syncError, lastSyncAt, nowMs } = params;
  const hasCred = account.secretRef !== null;
  const trimmedError = syncError?.trim() ?? "";

  if (
    syncState === "connecting" ||
    syncState === "authenticating" ||
    syncState === "syncing"
  ) {
    return {
      tone: "syncing",
      label: "正在同步…",
      isSyncing: true,
      needsCredential: !hasCred,
      isReauth: false,
      isError: false,
      needsAttention: false,
    };
  }

  if (syncState === "reauth_required") {
    return {
      tone: "danger",
      label: "需要重新登录",
      detail: trimmedError
        ? compactSyncError(trimmedError)
        : "登录凭据已失效或被服务器拒绝，请重新输入授权码。",
      isSyncing: false,
      needsCredential: !hasCred,
      isReauth: true,
      isError: false,
      needsAttention: true,
    };
  }

  if (!hasCred) {
    return {
      tone: "warn",
      label: "需要登录 / 缺少授权码",
      detail: trimmedError
        ? compactSyncError(trimmedError)
        : "未保存客户端授权码，填入并保存后才能自动同步邮件。",
      isSyncing: false,
      needsCredential: true,
      isReauth: false,
      isError: false,
      needsAttention: true,
    };
  }

  if (syncState === "failed" || trimmedError !== "") {
    return {
      tone: "danger",
      label: "同步异常",
      detail: trimmedError
        ? compactSyncError(trimmedError)
        : "连接服务器失败，请检查网络或代理设置后重试。",
      isSyncing: false,
      needsCredential: false,
      isReauth: false,
      isError: true,
      needsAttention: true,
    };
  }

  if (typeof lastSyncAt === "number" && Number.isFinite(lastSyncAt) && lastSyncAt > 0) {
    return {
      tone: "ok",
      label: formatRelativeSyncTime(lastSyncAt, nowMs),
      isSyncing: false,
      needsCredential: false,
      isReauth: false,
      isError: false,
      needsAttention: false,
    };
  }

  return {
    tone: "muted",
    label: "尚未同步",
    isSyncing: false,
    needsCredential: false,
    isReauth: false,
    isError: false,
    needsAttention: false,
  };
}
