import {
  getShortcutCopy,
  type FlagStyle,
  type ResolvedLocale,
} from "./i18n";

export interface ShortcutItem {
  keys: string;
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const HOLD_SHORTCUT_DELAY_MS = 450;

/**
 * 判断当前运行平台是否为 macOS。
 * 优先使用非空的 platform（便于测试与明确平台值覆盖），仅在 platform 缺失时回退到 userAgent。
 */
export function isMacPlatform(platform?: string, userAgent?: string): boolean {
  const navPlatform =
    platform ?? (typeof navigator !== "undefined" ? navigator.platform : "");
  if (navPlatform) {
    return /mac/i.test(navPlatform);
  }
  const navUa =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (!navUa) return false;
  return /macintosh|mac os x/i.test(navUa) && !/iphone|ipad|ipod/i.test(navUa);
}

/**
 * 判断按键是否为当前平台的长按临时速查触发键：
 * - macOS：单独按住 Meta（⌘），且未叠加 Ctrl / Alt / Shift
 * - Windows / Linux：单独按住左 Alt（location === 1），排除右 Alt / AltGr（location === 2）及组合修饰键
 */
export function isHoldShortcutTriggerKey(
  event: Pick<
    KeyboardEvent,
    "key" | "location" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey"
  >,
  mac: boolean,
): boolean {
  if (mac) {
    return event.key === "Meta" && !event.ctrlKey && !event.altKey && !event.shiftKey;
  }
  return (
    event.key === "Alt" &&
    event.location === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

/** 返回临时速查浮层的松开关闭提示文案（支持多语言）。 */
export function getHoldCloseHint(
  mac: boolean,
  locale: ResolvedLocale = "zh-CN",
): string {
  const copy = getShortcutCopy(locale);
  return mac ? copy.holdHintMac : copy.holdHintOther;
}

/** 按平台返回「搜索邮件」快捷键帽文案（⌘K vs Ctrl+K）。 */
export function getSearchShortcutKeycap(mac: boolean = isMacPlatform()): string {
  return mac ? "⌘K" : "Ctrl+K";
}

/** 按当前平台与界面语言生成快捷键分组。 */
export function getShortcutGroups(
  mac: boolean,
  locale: ResolvedLocale = "zh-CN",
  flagStyle: FlagStyle = "star",
): ShortcutGroup[] {
  const copy = getShortcutCopy(locale, flagStyle);
  return [
    {
      title: copy.groups.nav,
      items: [
        { keys: "j / ↓", label: copy.actions.next },
        { keys: "k / ↑", label: copy.actions.prev },
        { keys: mac ? copy.keys.openMac : copy.keys.openOther, label: copy.actions.open },
        { keys: "x", label: copy.actions.select },
        { keys: "Esc", label: copy.actions.escape },
      ],
    },
    {
      title: copy.groups.mail,
      items: [
        { keys: "r", label: copy.actions.reply },
        { keys: "a", label: copy.actions.replyAll },
        { keys: "f", label: copy.actions.forward },
        { keys: "e", label: copy.actions.archive },
        {
          keys: mac ? copy.keys.deleteMac : copy.keys.deleteOther,
          label: copy.actions.deleteMsg,
        },
        { keys: "s", label: copy.actions.toggleFlag },
        { keys: "u", label: copy.actions.toggleRead },
      ],
    },
    {
      title: copy.groups.global,
      items: [
        { keys: "c", label: copy.actions.compose },
        { keys: "Shift+R", label: copy.actions.refresh },
        { keys: getSearchShortcutKeycap(mac), label: copy.actions.search },
        { keys: mac ? "⌘\\" : "Ctrl+\\", label: copy.actions.toggleSidebar },
        { keys: "?", label: copy.actions.shortcuts },
        {
          keys: mac ? copy.keys.holdMac : copy.keys.holdOther,
          label: copy.actions.tempShortcuts,
        },
      ],
    },
  ];
}
