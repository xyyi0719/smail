import { invoke } from "@tauri-apps/api/core";
import {
  resolveLocale,
  type FlagStyle,
  type LocalePreference,
  type ResolvedLocale,
} from "./i18n";

/**
 * 外观与阅读个性化偏好（#21 / #28 / #67）：
 * - 主题模式：跟随系统 / 浅色 / 深色（`data-theme`）
 * - 强调色皮肤：5 套克制强调色（`data-accent`）
 * - 阅读字号：偏小 / 标准 / 偏大（`data-reader-font`）
 * - 阅读行距：紧凑 / 标准 / 舒展（`data-reader-lh`）
 * - 列表密度：舒适 / 紧凑（`data-density`）与摘要行数（1 / 2）
 * - 标为已读时机：立即 / 1 秒 / 3 秒 / 手动
 * - 重要邮件标记样式：星形（star）/ 红旗（flag）
 * - 界面语言：跟随系统 / 简体中文 / 繁體中文 / English（联动原生顶部菜单与托盘）
 * - 液态玻璃材质：侧栏与浮层半透明磨砂 + 原生窗口材质（`data-glass`）
 */

export type ThemeMode = "system" | "light" | "dark";
export type AccentPreset = "blue" | "indigo" | "emerald" | "amber" | "rose";
export type ReaderFontScale = "sm" | "md" | "lg";
export type ReaderLineHeight = "compact" | "normal" | "relaxed";
export type ListDensity = "comfortable" | "compact";
export type SnippetLines = 1 | 2;
export type MarkReadDelayMs = 0 | 1000 | 3000 | -1;

export type { FlagStyle, LocalePreference, ResolvedLocale };

export interface AppearancePrefs {
  theme: ThemeMode;
  accent: AccentPreset;
  readerFont: ReaderFontScale;
  readerLineHeight: ReaderLineHeight;
  density: ListDensity;
  snippetLines: SnippetLines;
  markReadDelayMs: MarkReadDelayMs;
  flagStyle: FlagStyle;
  locale: LocalePreference;
  glass: boolean;
}

const KEY = "smail.appearance";

export const DEFAULT_APPEARANCE_PREFS: AppearancePrefs = {
  theme: "system",
  accent: "blue",
  readerFont: "md",
  readerLineHeight: "normal",
  density: "comfortable",
  snippetLines: 1,
  markReadDelayMs: 1000,
  flagStyle: "star",
  locale: "zh-CN",
  glass: false,
};

let lastNativeGlassKey = "off";
let lastNativeLocaleKey = "zh-CN";

const listeners = new Set<() => void>();

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyAppearanceListeners(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function loadAppearance(): AppearancePrefs {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_APPEARANCE_PREFS;
    const parsed = JSON.parse(raw) as Partial<AppearancePrefs>;
    return {
      theme:
        parsed.theme === "light" ||
        parsed.theme === "dark" ||
        parsed.theme === "system"
          ? parsed.theme
          : "system",
      accent:
        parsed.accent === "blue" ||
        parsed.accent === "indigo" ||
        parsed.accent === "emerald" ||
        parsed.accent === "amber" ||
        parsed.accent === "rose"
          ? parsed.accent
          : "blue",
      readerFont:
        parsed.readerFont === "sm" ||
        parsed.readerFont === "md" ||
        parsed.readerFont === "lg"
          ? parsed.readerFont
          : "md",
      readerLineHeight:
        parsed.readerLineHeight === "compact" ||
        parsed.readerLineHeight === "normal" ||
        parsed.readerLineHeight === "relaxed"
          ? parsed.readerLineHeight
          : "normal",
      density:
        parsed.density === "compact" || parsed.density === "comfortable"
          ? parsed.density
          : "comfortable",
      snippetLines: parsed.snippetLines === 2 ? 2 : 1,
      markReadDelayMs:
        parsed.markReadDelayMs === 0 ||
        parsed.markReadDelayMs === 1000 ||
        parsed.markReadDelayMs === 3000 ||
        parsed.markReadDelayMs === -1
          ? parsed.markReadDelayMs
          : 1000,
      flagStyle: parsed.flagStyle === "flag" ? "flag" : "star",
      locale:
        parsed.locale === "zh-CN" ||
        parsed.locale === "zh-TW" ||
        parsed.locale === "en" ||
        parsed.locale === "system"
          ? parsed.locale
          : "zh-CN",
      glass: Boolean(parsed.glass),
    };
  } catch {
    return DEFAULT_APPEARANCE_PREFS;
  }
}

export function getResolvedLocale(prefs: AppearancePrefs = loadAppearance()): ResolvedLocale {
  return resolveLocale(prefs.locale);
}

export function applyAppearance(prefs: Partial<AppearancePrefs>): void {
  if (typeof document === "undefined") return;
  const full: AppearancePrefs = { ...DEFAULT_APPEARANCE_PREFS, ...prefs };
  const root = document.documentElement;
  if (full.theme === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = full.theme;
  }
  if (full.accent === "blue") {
    delete root.dataset.accent;
  } else {
    root.dataset.accent = full.accent;
  }
  root.dataset.readerFont = full.readerFont;
  root.dataset.readerLh = full.readerLineHeight;
  root.dataset.density = full.density;
  root.dataset.snippetLines = String(full.snippetLines);
  root.dataset.flagStyle = full.flagStyle;
  root.lang = resolveLocale(full.locale);

  if (full.glass) {
    root.dataset.glass = "true";
  } else {
    delete root.dataset.glass;
    delete root.dataset.glassNative;
    delete root.dataset.glassAmbient;
  }

  const nextNativeKey = full.glass ? `on:${full.theme}` : `off:${full.theme}`;
  if (nextNativeKey !== lastNativeGlassKey) {
    lastNativeGlassKey = nextNativeKey;
    try {
      void Promise.resolve(
        invoke<boolean>("set_window_glass_effect", {
          enabled: full.glass,
          theme: full.theme,
        }),
      )
        .then((nativeSupported) => {
          if (!full.glass) return;
          if (nativeSupported) {
            root.dataset.glassNative = "true";
            delete root.dataset.glassAmbient;
          } else {
            root.dataset.glassAmbient = "true";
            delete root.dataset.glassNative;
          }
        })
        .catch(() => {
          if (full.glass) {
            root.dataset.glassAmbient = "true";
            delete root.dataset.glassNative;
          }
        });
    } catch {
      // 浏览器预览或无原生桥接时自动启用前端大气液态玻璃层
      if (full.glass) {
        root.dataset.glassAmbient = "true";
        delete root.dataset.glassNative;
      }
    }
  }

  if (full.locale !== lastNativeLocaleKey) {
    lastNativeLocaleKey = full.locale;
    try {
      void Promise.resolve(
        invoke<string>("set_app_locale", { locale: full.locale }),
      ).catch(() => undefined);
    } catch {
      // 无原生桥接时仅切换前端文案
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
  notifyAppearanceListeners();
}

export function resetAppearance(): AppearancePrefs {
  saveAppearance({ ...DEFAULT_APPEARANCE_PREFS });
  return { ...DEFAULT_APPEARANCE_PREFS };
}
