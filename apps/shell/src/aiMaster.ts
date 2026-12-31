/**
 * AI 功能全局总开关（默认关闭）：
 * - 关闭时彻底隐藏「设置 → AI」选项卡与全部 AI 子配置，同时隐藏侧栏「今日简报」与「AI 助手」入口；
 * - 开启后恢复全部 AI 设置与主界面入口，并同步持久化到本机偏好。
 */

const AI_MASTER_KEY = "smail.ai.master_enabled";
const listeners = new Set<() => void>();

export function isAiMasterEnabled(): boolean {
  try {
    return window.localStorage.getItem(AI_MASTER_KEY) === "true";
  } catch {
    return false;
  }
}

export function setAiMasterEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(AI_MASTER_KEY, enabled ? "true" : "false");
  } catch {
    // ignore
  }
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeAiMaster(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
