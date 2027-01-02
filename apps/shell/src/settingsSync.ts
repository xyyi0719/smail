/**
 * 跨端应用设置快照收集与恢复（用于 WebDAV / 坚果云端到端加密同步）：
 * - 仅包含外观、阅读、通知、发信等非敏感偏好；
 * - 绝不包含邮箱授权码、API Key、本机应用锁口令或设备路径。
 */

import {
  DEFAULT_APPEARANCE_PREFS,
  loadAppearance,
  saveAppearance,
  type AppearancePrefs,
} from "./appearance";
import { isDomainAvatarEnabled, setDomainAvatarEnabled } from "./avatar";
import {
  getSendDelaySeconds,
  SEND_DELAY_OPTIONS,
  setSendDelaySeconds,
  type SendDelaySeconds,
} from "./composeGuards";
import {
  loadNotificationSettings,
  saveNotificationSettings,
} from "./efficiency";
import { loadDesktopPrefs, saveDesktopPrefs } from "./preferences";
import {
  isAutoCloseOnAccountSwitchEnabled,
  isAutoLoadRemoteImagesEnabled,
  loadListPaneWidth,
  saveListPaneWidth,
  setAutoCloseOnAccountSwitchEnabled,
  setAutoLoadRemoteImagesEnabled,
} from "./readingPrefs";
import {
  getDefaultSyncIntervalSecs,
  setDefaultSyncIntervalSecs,
} from "./syncInterval";

export interface SyncableAppSettings {
  version: 1;
  appearance: AppearancePrefs;
  readingPrefs: {
    autoCloseOnAccountSwitch: boolean;
    autoLoadRemoteImages: boolean;
    listPaneWidth: number | null;
  };
  notifications: {
    enabled: boolean;
    dndEnabled: boolean;
    dndStartHour: number;
    dndEndHour: number;
    dndAllowVip: boolean;
    hidePreviewOnLock: boolean;
    vipSenders: string[];
  };
  desktopPrefs: {
    startupPage: "last" | "unified" | "account_inbox" | "todo" | "briefing";
    timeFormat: "24h" | "12h";
    liveActivityEnabled: boolean;
  };
  sendDelaySeconds: SendDelaySeconds;
  defaultSyncIntervalSecs: number;
  domainAvatarEnabled: boolean;
}

/** 收集当前设备的跨端通用应用设置快照。 */
export function collectSyncableAppSettings(): SyncableAppSettings {
  const notif = loadNotificationSettings();
  const desktop = loadDesktopPrefs();
  return {
    version: 1,
    appearance: loadAppearance(),
    readingPrefs: {
      autoCloseOnAccountSwitch: isAutoCloseOnAccountSwitchEnabled(),
      autoLoadRemoteImages: isAutoLoadRemoteImagesEnabled(),
      listPaneWidth: loadListPaneWidth(),
    },
    notifications: {
      enabled: notif.enabled !== false,
      dndEnabled: notif.dndEnabled,
      dndStartHour: notif.dndStartHour,
      dndEndHour: notif.dndEndHour,
      dndAllowVip: notif.dndAllowVip,
      hidePreviewOnLock: notif.hidePreviewOnLock,
      vipSenders: [...notif.vipSenders],
    },
    desktopPrefs: {
      startupPage: desktop.startupPage,
      timeFormat: desktop.timeFormat,
      liveActivityEnabled: desktop.liveActivityEnabled,
    },
    sendDelaySeconds: getSendDelaySeconds(),
    defaultSyncIntervalSecs: getDefaultSyncIntervalSecs(),
    domainAvatarEnabled: isDomainAvatarEnabled(),
  };
}

/** 将云端拉取的应用设置快照校验并实时应用到本机。返回是否实际应用了任意设置。 */
export function applySyncedAppSettings(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const data = raw as Partial<SyncableAppSettings>;
  let applied = false;

  if (data.appearance && typeof data.appearance === "object") {
    const a = data.appearance as Partial<AppearancePrefs>;
    const curr = loadAppearance();
    saveAppearance({
      ...DEFAULT_APPEARANCE_PREFS,
      ...curr,
      theme:
        a.theme === "light" || a.theme === "dark" || a.theme === "system"
          ? a.theme
          : curr.theme,
      accent:
        a.accent === "blue" ||
        a.accent === "indigo" ||
        a.accent === "emerald" ||
        a.accent === "amber" ||
        a.accent === "rose"
          ? a.accent
          : curr.accent,
      readerFont:
        a.readerFont === "sm" || a.readerFont === "md" || a.readerFont === "lg"
          ? a.readerFont
          : curr.readerFont,
      readerLineHeight:
        a.readerLineHeight === "compact" ||
        a.readerLineHeight === "normal" ||
        a.readerLineHeight === "relaxed"
          ? a.readerLineHeight
          : curr.readerLineHeight,
      density:
        a.density === "comfortable" || a.density === "compact"
          ? a.density
          : curr.density,
      snippetLines: a.snippetLines === 1 || a.snippetLines === 2 ? a.snippetLines : curr.snippetLines,
      markReadDelayMs:
        a.markReadDelayMs === 0 ||
        a.markReadDelayMs === 1000 ||
        a.markReadDelayMs === 3000 ||
        a.markReadDelayMs === -1
          ? a.markReadDelayMs
          : curr.markReadDelayMs,
      flagStyle: a.flagStyle === "star" || a.flagStyle === "flag" ? a.flagStyle : curr.flagStyle,
      locale:
        a.locale === "system" ||
        a.locale === "zh-CN" ||
        a.locale === "zh-TW" ||
        a.locale === "en"
          ? a.locale
          : curr.locale,
      glass: typeof a.glass === "boolean" ? a.glass : curr.glass,
    });
    applied = true;
  }

  if (data.readingPrefs && typeof data.readingPrefs === "object") {
    const rp = data.readingPrefs;
    if (typeof rp.autoCloseOnAccountSwitch === "boolean") {
      setAutoCloseOnAccountSwitchEnabled(rp.autoCloseOnAccountSwitch);
      applied = true;
    }
    if (typeof rp.autoLoadRemoteImages === "boolean") {
      setAutoLoadRemoteImagesEnabled(rp.autoLoadRemoteImages);
      applied = true;
    }
    if (typeof rp.listPaneWidth === "number" || rp.listPaneWidth === null) {
      saveListPaneWidth(rp.listPaneWidth);
      applied = true;
    }
  }

  if (data.notifications && typeof data.notifications === "object") {
    const n = data.notifications;
    const curr = loadNotificationSettings();
    saveNotificationSettings({
      ...curr,
      enabled: typeof n.enabled === "boolean" ? n.enabled : curr.enabled,
      dndEnabled: typeof n.dndEnabled === "boolean" ? n.dndEnabled : curr.dndEnabled,
      dndStartHour:
        typeof n.dndStartHour === "number" && n.dndStartHour >= 0 && n.dndStartHour <= 23
          ? Math.floor(n.dndStartHour)
          : curr.dndStartHour,
      dndEndHour:
        typeof n.dndEndHour === "number" && n.dndEndHour >= 0 && n.dndEndHour <= 23
          ? Math.floor(n.dndEndHour)
          : curr.dndEndHour,
      dndAllowVip: typeof n.dndAllowVip === "boolean" ? n.dndAllowVip : curr.dndAllowVip,
      hidePreviewOnLock:
        typeof n.hidePreviewOnLock === "boolean" ? n.hidePreviewOnLock : curr.hidePreviewOnLock,
      vipSenders: Array.isArray(n.vipSenders)
        ? n.vipSenders.filter((x): x is string => typeof x === "string" && x.includes("@"))
        : curr.vipSenders,
    });
    applied = true;
  }

  if (data.desktopPrefs && typeof data.desktopPrefs === "object") {
    const d = data.desktopPrefs;
    const curr = loadDesktopPrefs();
    saveDesktopPrefs({
      ...curr,
      startupPage:
        d.startupPage === "last" ||
        d.startupPage === "unified" ||
        d.startupPage === "account_inbox" ||
        d.startupPage === "todo" ||
        d.startupPage === "briefing"
          ? d.startupPage
          : curr.startupPage,
      timeFormat: d.timeFormat === "24h" || d.timeFormat === "12h" ? d.timeFormat : curr.timeFormat,
      liveActivityEnabled:
        typeof d.liveActivityEnabled === "boolean"
          ? d.liveActivityEnabled
          : curr.liveActivityEnabled,
    });
    applied = true;
  }

  if (
    typeof data.sendDelaySeconds === "number" &&
    (SEND_DELAY_OPTIONS as readonly number[]).includes(data.sendDelaySeconds)
  ) {
    setSendDelaySeconds(data.sendDelaySeconds as SendDelaySeconds);
    applied = true;
  }

  if (typeof data.defaultSyncIntervalSecs === "number" && data.defaultSyncIntervalSecs >= 0) {
    setDefaultSyncIntervalSecs(data.defaultSyncIntervalSecs);
    applied = true;
  }

  if (typeof data.domainAvatarEnabled === "boolean") {
    setDomainAvatarEnabled(data.domainAvatarEnabled);
    applied = true;
  }

  return applied;
}
