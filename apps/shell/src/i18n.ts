/**
 * Smail 多语言与标记样式词典（#21 / #67 / #28）：
 * - 支持 `system`（跟随系统）、`zh-CN`、`zh-TW`、`en`；
 * - 仅影响本地界面文案与系统内置文件夹展示，绝不重命名用户自建文件夹；
 * - 星标 / 红旗文案集中在此派生，确保侧栏、列表、阅读区、右键与辅助功能一致。
 */

export type LocalePreference = "system" | "zh-CN" | "zh-TW" | "en";
export type ResolvedLocale = "zh-CN" | "zh-TW" | "en";
export type FlagStyle = "star" | "flag";

export function resolveLocale(pref: LocalePreference): ResolvedLocale {
  if (pref !== "system") return pref;
  const raw =
    typeof navigator !== "undefined" ? (navigator.language || "zh-CN") : "zh-CN";
  const lower = raw.toLowerCase();
  if (lower.startsWith("en")) return "en";
  if (
    lower.includes("tw") ||
    lower.includes("hk") ||
    lower.includes("mo") ||
    lower.includes("hant")
  ) {
    return "zh-TW";
  }
  return "zh-CN";
}

export interface FlagTexts {
  folderLabel: string;
  filterLabel: string;
  addLabel: string;
  removeLabel: string;
  batchAddLabel: string;
  batchRemoveLabel: string;
  emptyLabel: string;
  shortcutLabel: string;
}

export function getFlagTexts(
  style: FlagStyle,
  locale: ResolvedLocale = "zh-CN",
): FlagTexts {
  if (locale === "en") {
    return style === "flag"
      ? {
          folderLabel: "Flagged",
          filterLabel: "Flagged",
          addLabel: "Flag",
          removeLabel: "Unflag",
          batchAddLabel: "Flag selected",
          batchRemoveLabel: "Unflag selected",
          emptyLabel: "No flagged messages",
          shortcutLabel: "Toggle flag",
        }
      : {
          folderLabel: "Starred",
          filterLabel: "Starred",
          addLabel: "Star",
          removeLabel: "Unstar",
          batchAddLabel: "Star selected",
          batchRemoveLabel: "Unstar selected",
          emptyLabel: "No starred messages",
          shortcutLabel: "Toggle star",
        };
  }
  if (locale === "zh-TW") {
    return style === "flag"
      ? {
          folderLabel: "紅旗郵件",
          filterLabel: "紅旗",
          addLabel: "標記紅旗",
          removeLabel: "取消紅旗",
          batchAddLabel: "批次標記紅旗",
          batchRemoveLabel: "批次取消紅旗",
          emptyLabel: "沒有紅旗郵件",
          shortcutLabel: "切換紅旗",
        }
      : {
          folderLabel: "星號郵件",
          filterLabel: "星號",
          addLabel: "加上星號",
          removeLabel: "取消星號",
          batchAddLabel: "批次加上星號",
          batchRemoveLabel: "批次取消星號",
          emptyLabel: "沒有星號郵件",
          shortcutLabel: "切換星號",
        };
  }
  return style === "flag"
    ? {
        folderLabel: "红旗邮件",
        filterLabel: "红旗",
        addLabel: "标记红旗",
        removeLabel: "取消红旗",
        batchAddLabel: "批量标记红旗",
        batchRemoveLabel: "批量取消红旗",
        emptyLabel: "没有红旗邮件",
        shortcutLabel: "切换红旗",
      }
    : {
        folderLabel: "星标邮件",
        filterLabel: "星标",
        addLabel: "加星标",
        removeLabel: "取消星标",
        batchAddLabel: "批量加星标",
        batchRemoveLabel: "批量取消星标",
        emptyLabel: "没有星标邮件",
        shortcutLabel: "切换星标",
      };
}

export interface ShortcutCopy {
  dialogTitle: string;
  closeLabel: string;
  legend: string;
  holdHintMac: string;
  holdHintOther: string;
  groups: {
    nav: string;
    mail: string;
    global: string;
  };
  actions: {
    next: string;
    prev: string;
    open: string;
    select: string;
    escape: string;
    reply: string;
    replyAll: string;
    forward: string;
    archive: string;
    deleteMsg: string;
    toggleFlag: string;
    toggleRead: string;
    compose: string;
    refresh: string;
    search: string;
    toggleSidebar: string;
    shortcuts: string;
    tempShortcuts: string;
  };
  keys: {
    openMac: string;
    openOther: string;
    deleteMac: string;
    deleteOther: string;
    holdMac: string;
    holdOther: string;
  };
}

export function getShortcutCopy(
  locale: ResolvedLocale,
  flagStyle: FlagStyle = "star",
): ShortcutCopy {
  const flag = getFlagTexts(flagStyle, locale);
  if (locale === "en") {
    return {
      dialogTitle: "Keyboard Shortcuts",
      closeLabel: "Close keyboard shortcuts",
      legend: "⌘ Command · ↩ Return · ⌫ Delete",
      holdHintMac: "Release ⌘ to close",
      holdHintOther: "Release Left Alt to close",
      groups: {
        nav: "Navigation",
        mail: "Message Actions",
        global: "Compose & Global",
      },
      actions: {
        next: "Next message",
        prev: "Previous message",
        open: "Open message",
        select: "Select message",
        escape: "Close / Clear",
        reply: "Reply",
        replyAll: "Reply All",
        forward: "Forward",
        archive: "Archive",
        deleteMsg: "Delete",
        toggleFlag: flag.shortcutLabel,
        toggleRead: "Toggle read / unread",
        compose: "Compose new message",
        refresh: "Refresh inbox",
        search: "Search mail",
        toggleSidebar: "Toggle sidebar",
        shortcuts: "Keyboard shortcuts",
        tempShortcuts: "Quick peek shortcuts",
      },
      keys: {
        openMac: "↩ / o",
        openOther: "Enter / o",
        deleteMac: "# / ⌫",
        deleteOther: "# / Del",
        holdMac: "Hold ⌘",
        holdOther: "Hold Left Alt",
      },
    };
  }
  if (locale === "zh-TW") {
    return {
      dialogTitle: "鍵盤快速鍵",
      closeLabel: "關閉快速鍵說明",
      legend: "⌘ Command（命令鍵）· ↩ Return（回車）· ⌫ 刪除",
      holdHintMac: "放開 ⌘ 即可關閉",
      holdHintOther: "放開左 Alt 即可關閉",
      groups: {
        nav: "導覽",
        mail: "郵件操作",
        global: "撰寫與全域",
      },
      actions: {
        next: "下一封",
        prev: "上一封",
        open: "開啟",
        select: "勾選",
        escape: "關閉 / 清空",
        reply: "回覆",
        replyAll: "全部回覆",
        forward: "轉寄",
        archive: "封存",
        deleteMsg: "刪除",
        toggleFlag: flag.shortcutLabel,
        toggleRead: "切換已讀 / 未讀",
        compose: "撰寫新郵件",
        refresh: "重新整理收件匣",
        search: "搜尋郵件",
        toggleSidebar: "收合 / 展開側欄",
        shortcuts: "常駐快速鍵說明",
        tempShortcuts: "長按暫時檢視",
      },
      keys: {
        openMac: "↩ / o",
        openOther: "Enter / o",
        deleteMac: "# / ⌫",
        deleteOther: "# / Del",
        holdMac: "長按 ⌘",
        holdOther: "長按左 Alt",
      },
    };
  }
  return {
    dialogTitle: "键盘快捷键",
    closeLabel: "关闭快捷键速查",
    legend: "⌘ Command（命令键）· ↩ 回车 · ⌫ 删除",
    holdHintMac: "松开 ⌘ 即可关闭",
    holdHintOther: "松开左 Alt 即可关闭",
    groups: {
      nav: "导航",
      mail: "邮件操作",
      global: "写信与全局",
    },
    actions: {
      next: "下一封",
      prev: "上一封",
      open: "打开",
      select: "勾选",
      escape: "关闭 / 清空",
      reply: "回复",
      replyAll: "回复全部",
      forward: "转发",
      archive: "归档",
      deleteMsg: "删除",
      toggleFlag: flag.shortcutLabel,
      toggleRead: "切换已读 / 未读",
      compose: "写新邮件",
      refresh: "刷新收件箱",
      search: "搜索",
      toggleSidebar: "收起 / 展开侧栏",
      shortcuts: "常驻快捷键速查",
      tempShortcuts: "临时速查",
    },
    keys: {
      openMac: "Enter / o",
      openOther: "Enter / o",
      deleteMac: "# / ⌫",
      deleteOther: "# / Del",
      holdMac: "长按 ⌘",
      holdOther: "长按左 Alt",
    },
  };
}

export interface SearchCopy {
  placeholder: string;
  clearLabel: string;
  searching: string;
  empty: string;
}

export function getSearchCopy(locale: ResolvedLocale): SearchCopy {
  if (locale === "en") {
    return {
      placeholder: "Search mail",
      clearLabel: "Clear search",
      searching: "Searching…",
      empty: "No matching messages in local cache.",
    };
  }
  if (locale === "zh-TW") {
    return {
      placeholder: "搜尋郵件",
      clearLabel: "清空搜尋",
      searching: "搜尋中…",
      empty: "找不到符合的郵件（僅搜尋已同步至本機的郵件）。",
    };
  }
  return {
    placeholder: "搜索邮件",
    clearLabel: "清空搜索",
    searching: "搜索中…",
    empty: "没找到（仅搜索已同步到本地的邮件）。",
  };
}
