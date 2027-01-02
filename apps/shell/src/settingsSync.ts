/**
 * 跨端应用设置与通讯录快照收集与恢复（用于 WebDAV / 坚果云端到端加密同步）：
 * - 包含外观、阅读切号与列宽、发信/收信通用偏好与通讯录联系人；
 * - 刻意排除「远程图片加载」与「通知/勿扰」（按设备独立配置，不互相覆盖）；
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
import { loadDesktopPrefs, saveDesktopPrefs } from "./preferences";
import {
  isAutoCloseOnAccountSwitchEnabled,
  loadListPaneWidth,
  saveListPaneWidth,
  setAutoCloseOnAccountSwitchEnabled,
} from "./readingPrefs";
import {
  getDefaultSyncIntervalSecs,
  setDefaultSyncIntervalSecs,
} from "./syncInterval";
import { loadContacts, saveContacts, type ContactItem } from "./todoAndContacts";

export interface SyncableAppSettings {
  version: 1;
  appearance: AppearancePrefs;
  readingPrefs: {
    autoCloseOnAccountSwitch: boolean;
    listPaneWidth: number | null;
  };
  desktopPrefs: {
    startupPage: "last" | "unified" | "account_inbox" | "todo" | "briefing";
    timeFormat: "24h" | "12h";
    liveActivityEnabled: boolean;
  };
  sendDelaySeconds: SendDelaySeconds;
  defaultSyncIntervalSecs: number;
  domainAvatarEnabled: boolean;
  contacts?: ContactItem[];
}

/** 收集当前设备的跨端通用应用设置与通讯录快照（不含远程图片与通知配置）。 */
export function collectSyncableAppSettings(): SyncableAppSettings {
  const desktop = loadDesktopPrefs();
  return {
    version: 1,
    appearance: loadAppearance(),
    readingPrefs: {
      autoCloseOnAccountSwitch: isAutoCloseOnAccountSwitchEnabled(),
      listPaneWidth: loadListPaneWidth(),
    },
    desktopPrefs: {
      startupPage: desktop.startupPage,
      timeFormat: desktop.timeFormat,
      liveActivityEnabled: desktop.liveActivityEnabled,
    },
    sendDelaySeconds: getSendDelaySeconds(),
    defaultSyncIntervalSecs: getDefaultSyncIntervalSecs(),
    domainAvatarEnabled: isDomainAvatarEnabled(),
    contacts: loadContacts(),
  };
}

/** 将云端拉取的应用设置与联系人快照校验并实时应用到本机。返回是否实际应用了任意项。 */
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
    if (typeof rp.listPaneWidth === "number" || rp.listPaneWidth === null) {
      saveListPaneWidth(rp.listPaneWidth);
      applied = true;
    }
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

  // 合并通讯录联系人（按邮箱去重，保留本机已有联系人不丢失，同时补齐云端新增联系人）
  if (Array.isArray(data.contacts)) {
    const local = loadContacts();
    const byEmail = new Map<string, ContactItem>();
    for (const item of local) {
      const key = item.email.trim().toLowerCase();
      if (key) byEmail.set(key, item);
    }
    for (const rawItem of data.contacts) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const email = typeof rawItem.email === "string" ? rawItem.email.trim().toLowerCase() : "";
      if (!email || !email.includes("@")) continue;
      if (byEmail.has(email)) continue;
      const name =
        typeof rawItem.name === "string" && rawItem.name.trim()
          ? rawItem.name.trim()
          : email.split("@")[0] || email;
      const group =
        typeof rawItem.group === "string" && rawItem.group.trim()
          ? rawItem.group.trim()
          : "默认";
      const note =
        typeof rawItem.note === "string" && rawItem.note.trim()
          ? rawItem.note.trim()
          : undefined;
      byEmail.set(email, {
        id:
          typeof rawItem.id === "string" && rawItem.id.trim()
            ? rawItem.id.trim()
            : `ct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        email,
        group,
        note,
      });
    }
    saveContacts(Array.from(byEmail.values()));
    applied = true;
  }

  return applied;
}
