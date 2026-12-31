import { invoke } from "@tauri-apps/api/core";

/**
 * 外观与阅读个性化偏好（#21）：
 * - 主题模式：跟随系统 / 浅色 / 深色（`data-theme`）
 * - 阅读字号：小（13px）/ 标准（14.5px）/ 大（16px）（`data-reader-font`）
 * - 列表密度：舒适 / 紧凑（`data-density`）
 * - 液态玻璃材质：侧栏与浮层半透明磨砂 + 原生窗口材质（`data-glass`）
 */

export type ThemeMode = "system" | "light" | "dark";
export type ReaderFontScale = "sm" | "md" | "lg";
export type ListDensity = "comfortable" | "compact";

export interface AppearancePrefs {
  theme: ThemeMode;
  readerFont: ReaderFontScale;
  density: ListDensity;
  glass: boolean;
}

const KEY = "smail.appearance";

const DEFAULT_PREFS: AppearancePrefs = {
  theme: "system",
  readerFont: "md",
  density: "comfortable",
  glass: false,
};

let lastNativeGlassKey = "off";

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
      glass: Boolean(parsed.glass),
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
  if (prefs.glass) {
    root.dataset.glass = "true";
  } else {
    delete root.dataset.glass;
  }

  const nextNativeKey = prefs.glass ? `on:${prefs.theme}` : "off";
  if (nextNativeKey !== lastNativeGlassKey) {
    lastNativeGlassKey = nextNativeKey;
    try {
      void Promise.resolve(
        invoke<boolean>("set_window_glass_effect", {
          enabled: prefs.glass,
          theme: prefs.theme,
        }),
      ).catch(() => undefined);
    } catch {
      // 浏览器预览或无原生桥接时自动降级为纯 CSS 液态玻璃
    }
  }
}

export function saveAppearance(prefs: AppearancePrefs): void {
  applyAppearance(prefs);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // 忽略存储不可用
  }
}
