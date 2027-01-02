/**
 * 阅读与布局偏好：
 * - 切换邮箱账号时是否自动关闭上一账号已打开的邮件正文（默认开启）
 * - 是否自动加载邮件中的远程图片（默认开启；关闭后默认拦截并按需手动加载）
 * - 桌面端三栏模式下邮件列表栏自定义宽度（像素）
 */

export const AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY = "smail.autoCloseOnAccountSwitch";
export const AUTO_LOAD_REMOTE_IMAGES_KEY = "smail.autoLoadRemoteImages";
export const LIST_PANE_WIDTH_KEY = "smail.listPaneWidth";
export const READING_PREFS_CHANGED_EVENT = "smail:reading-prefs-changed";

export const MIN_LIST_PANE_WIDTH = 260;
export const MAX_LIST_PANE_WIDTH = 640;

/** 是否在切换邮箱账号时自动关闭已打开的邮件正文（默认 true；仅当存储值为 "false" 时关闭）。 */
export function isAutoCloseOnAccountSwitchEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY) !== "false";
  } catch {
    return true;
  }
}

/** 写入切号自动关闭正文偏好并派发事件。 */
export function setAutoCloseOnAccountSwitchEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CLOSE_ON_ACCOUNT_SWITCH_KEY, enabled ? "true" : "false");
  } catch {
    // 忽略存储不可用
  }
  window.dispatchEvent(new Event(READING_PREFS_CHANGED_EVENT));
}

/** 是否默认自动加载邮件远程图片（默认 true；仅当存储值为 "false" 时拦截并提示手动显示）。 */
export function isAutoLoadRemoteImagesEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUTO_LOAD_REMOTE_IMAGES_KEY) !== "false";
  } catch {
    return true;
  }
}

/** 写入远程图片自动加载偏好并派发事件。 */
export function setAutoLoadRemoteImagesEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_LOAD_REMOTE_IMAGES_KEY, enabled ? "true" : "false");
  } catch {
    // 忽略存储不可用
  }
  window.dispatchEvent(new Event(READING_PREFS_CHANGED_EVENT));
}

/** 读取桌面端邮件列表栏自定义宽度（像素）；未自定义时返回 null 使用自适应默认宽度。 */
export function loadListPaneWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(LIST_PANE_WIDTH_KEY);
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.min(MAX_LIST_PANE_WIDTH, Math.max(MIN_LIST_PANE_WIDTH, n)));
  } catch {
    return null;
  }
}

/** 保存桌面端邮件列表栏宽度（传 null 清除并恢复自适应默认）。 */
export function saveListPaneWidth(width: number | null): void {
  try {
    if (width === null) {
      window.localStorage.removeItem(LIST_PANE_WIDTH_KEY);
    } else {
      const clamped = Math.round(
        Math.min(MAX_LIST_PANE_WIDTH, Math.max(MIN_LIST_PANE_WIDTH, width)),
      );
      window.localStorage.setItem(LIST_PANE_WIDTH_KEY, String(clamped));
    }
  } catch {
    // 忽略存储不可用
  }
  window.dispatchEvent(new Event(READING_PREFS_CHANGED_EVENT));
}

/** 订阅阅读与布局偏好变更事件。 */
export function subscribeReadingPrefs(listener: () => void): () => void {
  window.addEventListener(READING_PREFS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(READING_PREFS_CHANGED_EVENT, listener);
}
