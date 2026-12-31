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

/** 返回临时速查浮层的松开关闭提示文案。 */
export function getHoldCloseHint(mac: boolean): string {
  return mac ? "松开 ⌘ 即可关闭" : "松开左 Alt 即可关闭";
}

/** 按当前平台生成仅展示该系统键位的快捷键分组。 */
export function getShortcutGroups(mac: boolean): ShortcutGroup[] {
  return [
    {
      title: "导航",
      items: [
        { keys: "j / ↓", label: "下一封" },
        { keys: "k / ↑", label: "上一封" },
        { keys: "Enter / o", label: "打开" },
        { keys: "x", label: "勾选" },
        { keys: "Esc", label: "关闭 / 清空" },
      ],
    },
    {
      title: "邮件操作",
      items: [
        { keys: "r", label: "回复" },
        { keys: "a", label: "回复全部" },
        { keys: "f", label: "转发" },
        { keys: "e", label: "归档" },
        { keys: mac ? "# / ⌫" : "# / Del", label: "删除" },
        { keys: "s", label: "切换星标" },
        { keys: "u", label: "切换已读 / 未读" },
      ],
    },
    {
      title: "写信与全局",
      items: [
        { keys: "c", label: "写新邮件" },
        { keys: "Shift+R", label: "刷新收件箱" },
        { keys: mac ? "⌘K" : "Ctrl+K", label: "搜索" },
        { keys: mac ? "⌘\\" : "Ctrl+\\", label: "收起 / 展开侧栏" },
        { keys: "?", label: "常驻快捷键速查" },
        { keys: mac ? "长按 ⌘" : "长按左 Alt", label: "临时速查" },
      ],
    },
  ];
}
