/**
 * 阅读与切换偏好（#43）：
 * - 切换邮箱账号时是否自动关闭上一账号已打开的邮件正文（默认开启）。
 */

export const AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY = "smail.autoCloseOnAccountSwitch";
export const READING_PREFS_CHANGED_EVENT = "smail:reading-prefs-changed";

/** 是否在切换邮箱账号时自动关闭已打开的邮件正文（默认 true；仅当存储值为 "false" 时关闭）。 */
export function isAutoCloseOnAccountSwitchEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY) !== "false";
  } catch {
    return true;
  }
}

/** 写入偏好并派发自定义事件，便于其他组件同步感知。 */
export function setAutoCloseOnAccountSwitchEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY, enabled ? "true" : "false");
  } catch {
    // 忽略存储不可用
  }
  window.dispatchEvent(new Event(READING_PREFS_CHANGED_EVENT));
}

/** 订阅阅读偏好变更事件。 */
export function subscribeReadingPrefs(listener: () => void): () => void {
  window.addEventListener(READING_PREFS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(READING_PREFS_CHANGED_EVENT, listener);
}
