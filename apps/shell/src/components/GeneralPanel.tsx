import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Lock, Trash2 } from "./icons";
import type { Account } from "../types";
import { dismissToast, showToast } from "../toast";
import {
  loadDesktopPrefs,
  saveDesktopPrefs,
  type CloseBehavior,
  type DesktopPrefs,
  type StartupPage,
  type TimeFormat,
} from "../preferences";
import { isAiMasterEnabled, subscribeAiMaster } from "../aiMaster";
import {
  formatSyncInterval,
  getDefaultSyncIntervalSecs,
  isAccountFollowDefaultInterval,
  setDefaultSyncIntervalSecs,
  SYNC_INTERVAL_OPTIONS,
} from "../syncInterval";
import {
  clearClientAvatarCache,
  isDomainAvatarEnabled,
  setDomainAvatarEnabled,
} from "../avatar";
import {
  getResolvedLocale,
  loadAppearance,
  resetAppearance,
  saveAppearance,
  type AccentPreset,
  type AppearancePrefs,
  type FlagStyle,
  type ListDensity,
  type LocalePreference,
  type MarkReadDelayMs,
  type ReaderFontScale,
  type ReaderLineHeight,
  type ThemeMode,
} from "../appearance";
import { getFlagTexts } from "../i18n";
import { Flag, Star } from "./icons";
import {
  getSendDelaySeconds,
  SEND_DELAY_OPTIONS,
  setSendDelaySeconds,
  type SendDelaySeconds,
} from "../composeGuards";
import {
  isAutoCloseOnAccountSwitchEnabled,
  setAutoCloseOnAccountSwitchEnabled,
  subscribeReadingPrefs,
} from "../readingPrefs";
import {
  isMacPlatform,
  loadHoldShortcutEnabled,
  saveHoldShortcutEnabled,
  subscribeHoldShortcutEnabled,
} from "../shortcutsPlatform";

/**
 * 通用与显示设置面板：控制品牌域名 Logo 头像开关、自动收信默认间隔与本地图标缓存清理。
 */
export default function GeneralPanel({
  accounts = [],
  onChanged,
  onLockNow,
}: {
  accounts?: Account[];
  onChanged?: () => void;
  onLockNow?: () => void;
} = {}) {
  const [domainAvatar, setDomainAvatar] = useState<boolean>(() => isDomainAvatarEnabled());
  const [sendDelay, setSendDelay] = useState<SendDelaySeconds>(() => getSendDelaySeconds());
  const [defaultSyncInterval, setDefaultSyncInterval] = useState<number>(() =>
    getDefaultSyncIntervalSecs(),
  );
  const [updatingInterval, setUpdatingInterval] = useState(false);
  const [appearance, setAppearance] = useState<AppearancePrefs>(() => loadAppearance());
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPrefs>(() => loadDesktopPrefs());
  const [aiAvailable, setAiAvailable] = useState<boolean>(() => isAiMasterEnabled());
  const [autostart, setAutostart] = useState<boolean>(false);
  const [hasPasscode, setHasPasscode] = useState<boolean>(false);
  const [passcodeInput, setPasscodeInput] = useState<string>("");
  const mac = isMacPlatform();
  const [holdShortcutEnabled, setHoldShortcutEnabled] = useState<boolean>(() =>
    loadHoldShortcutEnabled(mac),
  );
  const [autoCloseOnSwitch, setAutoCloseOnSwitch] = useState<boolean>(() =>
    isAutoCloseOnAccountSwitchEnabled(),
  );
  const [clearing, setClearing] = useState(false);
  const isMobileOs =
    typeof navigator !== "undefined" &&
    /android|iphone|ipad|ipod/i.test(navigator.userAgent || "");

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let disposed = false;
    void Promise.resolve(invoke<boolean>("get_autostart_enabled"))
      .then((v) => {
        if (!disposed && typeof v === "boolean") {
          setAutostart((prev) => (prev === v ? prev : v));
        }
      })
      .catch(() => undefined);
    void Promise.resolve(invoke<boolean>("has_app_lock_passcode"))
      .then((v) => {
        if (!disposed && typeof v === "boolean") {
          setHasPasscode((prev) => (prev === v ? prev : v));
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => subscribeAiMaster(() => setAiAvailable(isAiMasterEnabled())), []);

  const updateDesktopPref = <K extends keyof DesktopPrefs>(
    key: K,
    value: DesktopPrefs[K],
  ) => {
    const next = { ...desktopPrefs, [key]: value };
    setDesktopPrefs(next);
    saveDesktopPrefs(next);
    if (key === "closeBehavior") {
      void invoke("set_close_behavior", { behavior: value }).catch(() => undefined);
    }
  };

  const handleToggleAutostart = async () => {
    const next = !autostart;
    try {
      const saved = await invoke<boolean>("set_autostart_enabled", { enabled: next });
      setAutostart(Boolean(saved));
      setFeedback({
        kind: "ok",
        text: saved ? "已开启登录系统时自动启动 Smail。" : "已关闭开机自启。",
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    }
  };

  const handleSavePasscode = async () => {
    try {
      const saved = await invoke<boolean>("set_app_lock_passcode", {
        passcode: passcodeInput,
      });
      setHasPasscode(Boolean(saved));
      setPasscodeInput("");
      setFeedback({
        kind: "ok",
        text: saved ? "本机解锁口令已更新（仅保存加盐哈希，不存明文）。" : "已清除本机解锁口令。",
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    }
  };

  useEffect(
    () =>
      subscribeHoldShortcutEnabled(() => {
        setHoldShortcutEnabled(loadHoldShortcutEnabled(mac));
      }),
    [mac],
  );

  const handleToggleHoldShortcut = () => {
    const next = !holdShortcutEnabled;
    setHoldShortcutEnabled(next);
    saveHoldShortcutEnabled(next);
  };

  useEffect(
    () =>
      subscribeReadingPrefs(() => {
        setAutoCloseOnSwitch(isAutoCloseOnAccountSwitchEnabled());
      }),
    [],
  );

  const handleToggleAutoCloseOnSwitch = () => {
    const next = !autoCloseOnSwitch;
    setAutoCloseOnSwitch(next);
    setAutoCloseOnAccountSwitchEnabled(next);
  };

  const updateAppearance = <K extends keyof AppearancePrefs>(
    key: K,
    value: AppearancePrefs[K],
  ) => {
    const next = { ...appearance, [key]: value };
    setAppearance(next);
    saveAppearance(next);
  };

  const handleResetAppearance = () => {
    const next = resetAppearance();
    setAppearance(next);
    setFeedback({ kind: "ok", text: "外观与阅读设置已恢复默认。" });
  };

  const previewFlagTexts = getFlagTexts(
    appearance.flagStyle,
    getResolvedLocale(appearance),
  );
  const setFeedback = (next: { kind: "ok" | "err"; text: string } | null) => {
    if (next) {
      showToast({
        kind: next.kind === "ok" ? "ok" : "error",
        text: next.text,
        id: "general-feedback",
        testId: "general-feedback",
      });
    } else {
      dismissToast("general-feedback");
    }
  };

  const handleToggle = () => {
    const next = !domainAvatar;
    setDomainAvatar(next);
    setDomainAvatarEnabled(next);
    setFeedback(null);
  };

  const handleClearCache = async () => {
    setClearing(true);
    setFeedback(null);
    try {
      const removed = await invoke<number>("clear_avatar_cache");
      clearClientAvatarCache();
      setFeedback({
        kind: "ok",
        text:
          removed > 0
            ? `已清除 ${removed} 个本地缓存的品牌图标。`
            : "本地图标缓存已为空。",
      });
    } catch (e) {
      setFeedback({ kind: "err", text: String(e) });
    } finally {
      setClearing(false);
    }
  };

  const handleDefaultSyncIntervalChange = async (nextSecs: number) => {
    setDefaultSyncInterval(nextSecs);
    setDefaultSyncIntervalSecs(nextSecs);
    setFeedback(null);

    const following = accounts.filter((acc) => isAccountFollowDefaultInterval(acc.id));
    if (following.length === 0) {
      setFeedback({
        kind: "ok",
        text: `默认自动收信间隔已设为「${formatSyncInterval(nextSecs)}」。`,
      });
      return;
    }

    setUpdatingInterval(true);
    try {
      let failed = 0;
      for (const acc of following) {
        try {
          await invoke<Account>("update_account_sync_interval", {
            id: acc.id,
            pollIntervalSecs: nextSecs,
          });
        } catch {
          failed += 1;
        }
      }
      onChanged?.();
      setFeedback(
        failed > 0
          ? {
              kind: "err",
              text: `默认间隔已更新，但有 ${failed} 个跟随通用的邮箱同步失败。`,
            }
          : {
              kind: "ok",
              text: `默认自动收信间隔已设为「${formatSyncInterval(nextSecs)}」，并已同步至 ${following.length} 个跟随通用的邮箱。`,
            },
      );
    } finally {
      setUpdatingInterval(false);
    }
  };

  return (
    <div className="settings-stack" data-testid="general-settings-panel">
      <div className="settings-block">
        <h4 className="settings-group-label">外观与阅读</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">主题外观</div>
              <div className="settings-row-desc">跟随系统浅/深色，或手动固定主题。</div>
            </div>
            <select
              className="settings-select"
              aria-label="主题外观"
              data-testid="theme-mode-select"
              value={appearance.theme}
              onChange={(e) => updateAppearance("theme", e.target.value as ThemeMode)}
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">强调色</div>
              <div className="settings-row-desc">调整主按钮、选中高亮与重点徽章的主题色。</div>
            </div>
            <select
              className="settings-select"
              aria-label="强调色"
              data-testid="accent-preset-select"
              value={appearance.accent}
              onChange={(e) => updateAppearance("accent", e.target.value as AccentPreset)}
            >
              <option value="blue">海洋蓝（默认）</option>
              <option value="indigo">靛蓝</option>
              <option value="emerald">松石绿</option>
              <option value="amber">琥珀橙</option>
              <option value="rose">绯红</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">界面语言</div>
              <div className="settings-row-desc">
                切换应用界面、快捷键速查与桌面原生顶部菜单 / 托盘语言；不会重命名你自建的文件夹。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="界面语言"
              data-testid="locale-select"
              value={appearance.locale}
              onChange={(e) => updateAppearance("locale", e.target.value as LocalePreference)}
            >
              <option value="system">跟随系统</option>
              <option value="zh-CN">简体中文</option>
              <option value="zh-TW">繁體中文</option>
              <option value="en">English</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">重要邮件标记样式</div>
              <div className="settings-row-desc">
                在星标与红旗之间自由切换，二者共用服务器同一标记状态，切换不会改动已有邮件。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="重要邮件标记样式"
              data-testid="flag-style-select"
              value={appearance.flagStyle}
              onChange={(e) => updateAppearance("flagStyle", e.target.value as FlagStyle)}
            >
              <option value="star">星标</option>
              <option value="flag">红旗</option>
            </select>
          </div>

          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">液态玻璃材质</div>
              <div className="settings-row-desc">
                为侧栏与浮层启用半透明磨砂高光，并在 macOS / Windows 11 联动系统原生窗口材质；阅读正文区保持高对比纸面。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={appearance.glass}
              aria-label="液态玻璃材质"
              data-testid="liquid-glass-switch"
              className={
                appearance.glass ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={() => updateAppearance("glass", !appearance.glass)}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">阅读正文字号</div>
              <div className="settings-row-desc">仅调整本机阅读区字号，不影响原始邮件与发出样式。</div>
            </div>
            <select
              className="settings-select"
              aria-label="阅读正文字号"
              data-testid="reader-font-select"
              value={appearance.readerFont}
              onChange={(e) =>
                updateAppearance("readerFont", e.target.value as ReaderFontScale)
              }
            >
              <option value="sm">偏小</option>
              <option value="md">标准</option>
              <option value="lg">偏大</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">阅读行距</div>
              <div className="settings-row-desc">调节邮件正文行间距以适配长文阅读。</div>
            </div>
            <select
              className="settings-select"
              aria-label="阅读行距"
              data-testid="reader-line-height-select"
              value={appearance.readerLineHeight}
              onChange={(e) =>
                updateAppearance("readerLineHeight", e.target.value as ReaderLineHeight)
              }
            >
              <option value="compact">紧凑</option>
              <option value="normal">标准</option>
              <option value="relaxed">舒展</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">列表密度</div>
              <div className="settings-row-desc">紧凑模式可在同屏展示更多邮件条目。</div>
            </div>
            <select
              className="settings-select"
              aria-label="列表密度"
              data-testid="list-density-select"
              value={appearance.density}
              onChange={(e) => updateAppearance("density", e.target.value as ListDensity)}
            >
              <option value="comfortable">舒适</option>
              <option value="compact">紧凑</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">列表摘要行数</div>
              <div className="settings-row-desc">控制邮件列表每条卡片展示的正文摘要行数。</div>
            </div>
            <select
              className="settings-select"
              aria-label="列表摘要行数"
              data-testid="snippet-lines-select"
              value={String(appearance.snippetLines)}
              onChange={(e) =>
                updateAppearance("snippetLines", Number(e.target.value) === 2 ? 2 : 1)
              }
            >
              <option value="1">1 行</option>
              <option value="2">2 行</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">打开邮件后自动标为已读</div>
              <div className="settings-row-desc">可选择立即、延迟标为已读，或改为仅手动标记。</div>
            </div>
            <select
              className="settings-select"
              aria-label="打开邮件后自动标为已读"
              data-testid="mark-read-delay-select"
              value={String(appearance.markReadDelayMs)}
              onChange={(e) =>
                updateAppearance(
                  "markReadDelayMs",
                  Number(e.target.value) as MarkReadDelayMs,
                )
              }
            >
              <option value="0">立即</option>
              <option value="1000">1 秒后（默认）</option>
              <option value="3000">3 秒后</option>
              <option value="-1">仅手动标记</option>
            </select>
          </div>

          <div className="settings-action-row">
            <div className="appearance-preview" data-testid="appearance-preview">
              <div className="appearance-preview-head">
                <span className="appearance-preview-sender">Smail 团队</span>
                <span className="appearance-preview-flag">
                  {appearance.flagStyle === "flag" ? (
                    <Flag size={13} weight="fill" aria-hidden="true" />
                  ) : (
                    <Star size={13} weight="fill" aria-hidden="true" />
                  )}
                  <span>{previewFlagTexts.folderLabel}</span>
                </span>
              </div>
              <div className="appearance-preview-body">
                实时预览当前主题、强调色与阅读字号排版效果，不影响对方收到的邮件样式。
              </div>
            </div>
            <button
              type="button"
              className="vault-secondary-btn"
              data-testid="reset-appearance-btn"
              onClick={handleResetAppearance}
            >
              恢复默认
            </button>
          </div>

          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">切换账号时自动关闭已打开的邮件</div>
              <div className="settings-row-desc">
                从当前邮箱切换到其他邮箱时，自动清空右侧阅读区正文，避免跨账号误操作；关闭后可保留正文方便对照查看。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoCloseOnSwitch}
              aria-label="切换账号时自动关闭已打开的邮件"
              data-testid="auto-close-account-switch"
              className={
                autoCloseOnSwitch ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={handleToggleAutoCloseOnSwitch}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">启动与窗口</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">启动页</div>
              <div className="settings-row-desc">
                打开 Smail 时默认进入的视图；目标账号被删除或 AI 停用时会自动回到可用收件箱。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="启动页"
              data-testid="startup-page-select"
              value={desktopPrefs.startupPage}
              onChange={(e) =>
                updateDesktopPref("startupPage", e.target.value as StartupPage)
              }
            >
              <option value="last">上次位置</option>
              <option value="unified">所有收件箱</option>
              <option value="account_inbox">指定账号收件箱</option>
              <option value="todo">今日待办</option>
              {aiAvailable && <option value="briefing">今日简报（AI）</option>}
            </select>
          </div>

          {desktopPrefs.startupPage === "account_inbox" && accounts.length > 0 && (
            <div className="settings-action-row">
              <div className="settings-row-copy">
                <div className="settings-row-title">默认打开账号</div>
                <div className="settings-row-desc">启动后直接定位该账号的收件箱。</div>
              </div>
              <select
                className="settings-select"
                aria-label="默认打开账号"
                data-testid="startup-account-select"
                value={desktopPrefs.startupAccountId ?? accounts[0]?.id ?? ""}
                onChange={(e) =>
                  updateDesktopPref("startupAccountId", e.target.value || null)
                }
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.email}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!isMobileOs && (
            <>
              <div className="settings-action-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">关闭主窗口后行为</div>
                  <div className="settings-row-desc">
                    可选择隐藏到系统托盘继续后台收信，或直接完全退出应用。
                  </div>
                </div>
                <select
                  className="settings-select"
                  aria-label="关闭主窗口后行为"
                  data-testid="close-behavior-select"
                  value={desktopPrefs.closeBehavior}
                  onChange={(e) =>
                    updateDesktopPref("closeBehavior", e.target.value as CloseBehavior)
                  }
                >
                  <option value="tray">最小化到托盘（保持收信）</option>
                  <option value="quit">直接退出应用</option>
                </select>
              </div>

              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">开机自动启动</div>
                  <div className="settings-row-desc">
                    登录桌面系统后自动启动 Smail 并恢复后台同步。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autostart}
                  aria-label="开机自动启动"
                  data-testid="autostart-switch"
                  className={autostart ? "settings-switch settings-switch-on" : "settings-switch"}
                  onClick={() => void handleToggleAutostart()}
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </>
          )}

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">时间格式</div>
              <div className="settings-row-desc">控制邮件列表与详情页的时间显示格式。</div>
            </div>
            <select
              className="settings-select"
              aria-label="时间格式"
              data-testid="time-format-select"
              value={desktopPrefs.timeFormat}
              onChange={(e) =>
                updateDesktopPref("timeFormat", e.target.value as TimeFormat)
              }
            >
              <option value="24h">24 小时制（14:30）</option>
              <option value="12h">12 小时制（下午 2:30）</option>
            </select>
          </div>

          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">菜单栏 / 灵动岛实时收发状态</div>
              <div className="settings-row-desc">
                发送大邮件或手动收信时在菜单栏/托盘展示进度与汇总数量；锁屏与共享屏幕时不暴露主题、发件人或正文。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={desktopPrefs.liveActivityEnabled}
              aria-label="菜单栏与灵动岛实时收发状态"
              data-testid="live-activity-switch"
              className={
                desktopPrefs.liveActivityEnabled
                  ? "settings-switch settings-switch-on"
                  : "settings-switch"
              }
              onClick={() =>
                updateDesktopPref("liveActivityEnabled", !desktopPrefs.liveActivityEnabled)
              }
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">隐私与安全（应用锁）</h4>
        <section className="settings-group">
          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">启用离开自动锁定</div>
              <div className="settings-row-desc">
                遮挡全部主窗口、独立读信/写信窗口与侧栏，并暂停外部 MCP 新读写（不撤销授权）。注：应用锁仅保护界面视图，不代表本机数据库已全盘加密。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={desktopPrefs.appLockEnabled}
              aria-label="启用离开自动锁定"
              data-testid="app-lock-switch"
              className={
                desktopPrefs.appLockEnabled
                  ? "settings-switch settings-switch-on"
                  : "settings-switch"
              }
              onClick={() =>
                updateDesktopPref("appLockEnabled", !desktopPrefs.appLockEnabled)
              }
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          {desktopPrefs.appLockEnabled && (
            <>
              <div className="settings-action-row" data-testid="app-lock-idle-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">闲置自动锁定时长</div>
                  <div className="settings-row-desc">
                    无操作达到设定时长后自动遮挡界面，回来后通过 Touch ID / 系统验证或本机口令解锁。
                  </div>
                </div>
                <select
                  className="settings-select"
                  aria-label="闲置自动锁定时长"
                  data-testid="app-lock-idle-select"
                  value={String(desktopPrefs.appLockIdleMinutes)}
                  onChange={(e) =>
                    updateDesktopPref(
                      "appLockIdleMinutes",
                      Number(e.target.value) as 0 | 1 | 5 | 15 | 30,
                    )
                  }
                >
                  <option value="1">1 分钟</option>
                  <option value="5">5 分钟</option>
                  <option value="15">15 分钟</option>
                  <option value="30">30 分钟</option>
                  <option value="0">仅手动锁定</option>
                </select>
              </div>

              <div className="settings-action-row settings-action-row-stack" data-testid="app-lock-passcode-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">
                    本机解锁口令（{hasPasscode ? "已设置" : "未设置"}）
                  </div>
                  <div className="settings-row-desc">
                    macOS 支持 Touch ID / 系统身份验证；无指纹设备或 Linux / Windows 使用此处口令解锁（至少 4 位，留空保存可清除）。
                  </div>
                  <div className="ai-inline-row">
                    <input
                      type="password"
                      className="settings-input"
                      aria-label="本机解锁口令"
                      data-testid="app-lock-passcode-input"
                      placeholder={hasPasscode ? "输入新口令（留空保存可清除）" : "设置至少 4 位解锁口令"}
                      value={passcodeInput}
                      onChange={(e) => setPasscodeInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      data-testid="app-lock-passcode-save"
                      onClick={() => void handleSavePasscode()}
                    >
                      保存口令
                    </button>
                    {onLockNow && (
                      <button
                        type="button"
                        className="vault-primary-btn"
                        data-testid="app-lock-now-btn"
                        onClick={onLockNow}
                      >
                        <Lock size={13} aria-hidden="true" />
                        立即锁定
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">快捷键</h4>
        <section className="settings-group">
          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">长按修饰键显示快捷键速查</div>
              <div className="settings-row-desc">
                {mac
                  ? "默认关闭，避免与 macOS 系统长按 ⌘ 快捷键浮层重叠；随时可按 ? 或点击侧栏键盘图标查看全部快捷键。"
                  : "长按左 Alt 键 0.45 秒临时显示快捷键速查浮层，松开即关；随时可按 ? 或点击侧栏键盘图标查看全部快捷键。"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={holdShortcutEnabled}
              aria-label="长按修饰键显示快捷键速查"
              data-testid="hold-shortcut-switch"
              className={
                holdShortcutEnabled ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={handleToggleHoldShortcut}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">发件人头像</h4>
        <section className="settings-group">
          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">自动获取发件人品牌域名 Logo</div>
              <div className="settings-row-desc">
                仅按发件域名请求公开站点图标并缓存至本机（14 天有效），绝不上传个人邮箱地址；获取失败自动回退为首字母色块。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={domainAvatar}
              aria-label="自动获取发件人品牌域名 Logo"
              data-testid="domain-avatar-switch"
              className={
                domainAvatar ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={handleToggle}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          {domainAvatar && (
            <div className="settings-action-row" data-testid="avatar-cache-row">
              <div className="settings-row-copy">
                <div className="settings-row-title">本地图标缓存</div>
                <div className="settings-row-desc">
                  若某个品牌更换了新图标，可清空本机缓存后重新拉取。
                </div>
              </div>
              <button
                type="button"
                className="vault-secondary-btn"
                data-testid="clear-avatar-cache-btn"
                disabled={clearing}
                onClick={() => void handleClearCache()}
              >
                <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                {clearing ? "清理中…" : "清除图标缓存"}
              </button>
            </div>
          )}
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">收信</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">默认自动收信间隔</div>
              <div className="settings-row-desc">
                作为新增邮箱的默认值；已勾选「跟随通用」的邮箱也会同步应用。选择「手动」后仅点击收件箱或按快捷键刷新。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="默认自动收信间隔"
              data-testid="default-sync-interval-select"
              disabled={updatingInterval}
              value={String(defaultSyncInterval)}
              onChange={(e) => void handleDefaultSyncIntervalChange(Number(e.target.value))}
            >
              {SYNC_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.secs} value={String(opt.secs)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">写信与发送</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">延迟发送（可取消）</div>
              <div className="settings-row-desc">
                点击发送后短暂等待，倒计时内可随时取消回到草稿编辑，未到时不会提交服务器。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="延迟发送时长"
              data-testid="send-delay-select"
              value={String(sendDelay)}
              onChange={(e) => {
                const next = Number(e.target.value) as SendDelaySeconds;
                setSendDelay(next);
                setSendDelaySeconds(next);
              }}
            >
              {SEND_DELAY_OPTIONS.map((sec) => (
                <option key={sec} value={String(sec)}>
                  {sec === 0 ? "关闭" : `${sec} 秒`}
                </option>
              ))}
            </select>
          </div>
        </section>
      </div>
    </div>
  );
}
