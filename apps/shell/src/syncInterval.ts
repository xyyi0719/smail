/**
 * 自动收信间隔配置与格式化纯模块（Issue #63）。
 *
 * - `0` 表示手动模式（不启用后台定时轮询，仍可点击收件箱或按快捷键手动刷新）。
 * - 其余预设区间为常用时间：`60`（1 分钟）至 `3600`（1 小时）。
 */

export const DEFAULT_SYNC_INTERVAL_SECS = 300;
export const MIN_SYNC_INTERVAL_SECS = 60;
export const MAX_SYNC_INTERVAL_SECS = 86_400;

export const DEFAULT_SYNC_INTERVAL_KEY = "smail.defaultSyncIntervalSecs";
export const FOLLOW_DEFAULT_MAP_KEY = "smail.syncIntervalFollowDefault";

export interface SyncIntervalOption {
  secs: number;
  label: string;
}

export const SYNC_INTERVAL_OPTIONS: readonly SyncIntervalOption[] = [
  { secs: 0, label: "手动" },
  { secs: 60, label: "每 1 分钟" },
  { secs: 300, label: "每 5 分钟" },
  { secs: 900, label: "每 15 分钟" },
  { secs: 1800, label: "每 30 分钟" },
  { secs: 3600, label: "每 1 小时" },
];

/** 判断秒数是否为合法的自动收信间隔（0 或 60..=86400）。 */
export function isValidSyncIntervalSecs(secs: number): boolean {
  if (!Number.isFinite(secs) || !Number.isInteger(secs)) return false;
  return secs === 0 || (secs >= MIN_SYNC_INTERVAL_SECS && secs <= MAX_SYNC_INTERVAL_SECS);
}

/** 判断秒数是否命中预设快捷选项。 */
export function isPresetSyncInterval(secs: number): boolean {
  return SYNC_INTERVAL_OPTIONS.some((opt) => opt.secs === secs);
}

/** 将收信间隔秒数格式化为日常中文文案。 */
export function formatSyncInterval(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) {
    return "手动";
  }
  const rounded = Math.round(secs);
  const preset = SYNC_INTERVAL_OPTIONS.find((opt) => opt.secs === rounded);
  if (preset) {
    return preset.label;
  }
  if (rounded % 3600 === 0) {
    return `每 ${rounded / 3600} 小时`;
  }
  if (rounded % 60 === 0) {
    return `每 ${rounded / 60} 分钟`;
  }
  if (rounded > 60) {
    const mins = Math.floor(rounded / 60);
    const rem = rounded % 60;
    return `每 ${mins} 分 ${rem} 秒`;
  }
  return `每 ${rounded} 秒`;
}

/** 读取通用默认自动收信间隔（默认 300 秒）。 */
export function getDefaultSyncIntervalSecs(): number {
  try {
    const raw = window.localStorage.getItem(DEFAULT_SYNC_INTERVAL_KEY);
    if (raw === null) return DEFAULT_SYNC_INTERVAL_SECS;
    const parsed = Number(raw);
    return isValidSyncIntervalSecs(parsed) ? parsed : DEFAULT_SYNC_INTERVAL_SECS;
  } catch {
    return DEFAULT_SYNC_INTERVAL_SECS;
  }
}

/** 持久化通用默认自动收信间隔。 */
export function setDefaultSyncIntervalSecs(secs: number): void {
  if (!isValidSyncIntervalSecs(secs)) return;
  try {
    window.localStorage.setItem(DEFAULT_SYNC_INTERVAL_KEY, String(secs));
  } catch {
    // localStorage 不可用时退化为仅当次交互生效
  }
}

function readFollowMap(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(FOLLOW_DEFAULT_MAP_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "boolean") out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

/** 查询某账户是否跟随通用默认自动收信间隔（默认 false，不强行覆写既有账户配置）。 */
export function isAccountFollowDefaultInterval(accountId: string): boolean {
  if (!accountId) return false;
  return readFollowMap()[accountId] === true;
}

/** 设置某账户是否跟随通用默认自动收信间隔。 */
export function setAccountFollowDefaultInterval(accountId: string, follow: boolean): void {
  if (!accountId) return;
  try {
    const map = readFollowMap();
    if (follow) {
      map[accountId] = true;
    } else {
      delete map[accountId];
    }
    window.localStorage.setItem(FOLLOW_DEFAULT_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}
