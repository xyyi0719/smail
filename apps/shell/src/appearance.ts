/**
 * 外观与阅读个性化偏好（#21）：
 * - 主题模式：跟随系统 / 浅色 / 深色（`data-theme`）
 * - 阅读字号：小（13px）/ 标准（14.5px）/ 大（16px）（`data-reader-font`）
 * - 列表密度：舒适 / 紧凑（`data-density`）
 */

export type ThemeMode = "system" | "light" | "dark";
export type ReaderFontScale = "sm" | "md" | "lg";
export type ListDensity = "comfortable" | "compact";

export interface AppearancePrefs {
  theme: ThemeMode;
  readerFont: ReaderFontScale;
  density: ListDensity;
}

const KEY = "smail.appearance";

const DEFAULT_PREFS: AppearancePrefs = {
  theme: "system",
  readerFont: "md",
  density: "comfortable",
};

export function loadAppearance(): AppearancePrefs {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<AppearancePrefs>;
    return {
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : "system",
      readerFont:
        parsed.readerFont === "sm" || parsed.readerFont === "md" || parsed.readerFont === "lg"
          ? parsed.readerFont
          : "md",
      density:
        parsed.density === "compact" || parsed.density === "comfortable"
          ? parsed.density
          : "comfortable",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function applyAppearance(prefs: AppearancePrefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (prefs.theme === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = prefs.theme;
  }
  root.dataset.readerFont = prefs.readerFont;
  root.dataset.density = prefs.density;
}

export function saveAppearance(prefs: AppearancePrefs): void {
  applyAppearance(prefs);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // 忽略存储不可用
  }
}
