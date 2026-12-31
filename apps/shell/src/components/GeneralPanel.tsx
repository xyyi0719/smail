import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, CheckCircle2, Clock, Image as ImageIcon, Palette, Trash2 } from "lucide-react";
import {
  clearClientAvatarCache,
  isDomainAvatarEnabled,
  setDomainAvatarEnabled,
} from "../avatar";
import {
  loadAppearance,
  saveAppearance,
  type AppearancePrefs,
  type ListDensity,
  type ReaderFontScale,
  type ThemeMode,
} from "../appearance";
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

/**
 * 通用与显示设置面板：控制品牌域名 Logo 头像开关与本地图标缓存清理。
 */
export default function GeneralPanel() {
  const [domainAvatar, setDomainAvatar] = useState<boolean>(() => isDomainAvatarEnabled());
  const [sendDelay, setSendDelay] = useState<SendDelaySeconds>(() => getSendDelaySeconds());
  const [appearance, setAppearance] = useState<AppearancePrefs>(() => loadAppearance());
  const [autoCloseOnSwitch, setAutoCloseOnSwitch] = useState<boolean>(() =>
    isAutoCloseOnAccountSwitchEnabled(),
  );
  const [clearing, setClearing] = useState(false);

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
    setAppearance((prev) => {
      const next = { ...prev, [key]: value };
      saveAppearance(next);
      return next;
    });
  };
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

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

  return (
    <div className="settings-stack" data-testid="general-settings-panel">
      <div className="settings-block">
        <h4 className="settings-group-label">外观与阅读</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <span className="settings-row-icon settings-row-icon-brand" aria-hidden="true">
              <Palette size={15} strokeWidth={1.9} />
            </span>
            <div className="settings-row-copy">
              <div className="settings-row-title">主题外观</div>
              <div className="settings-row-desc">跟随系统浅/深色，或手动固定主题。</div>
            </div>
            <select
              aria-label="主题外观"
              data-testid="theme-mode-select"
              style={{ width: 120, flex: "none" }}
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
              <div className="settings-row-title">阅读正文字号</div>
              <div className="settings-row-desc">调整邮件阅读区默认文字大小。</div>
            </div>
            <select
              aria-label="阅读正文字号"
              data-testid="reader-font-select"
              style={{ width: 120, flex: "none" }}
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
              <div className="settings-row-title">列表密度</div>
              <div className="settings-row-desc">紧凑模式可在同屏展示更多邮件条目。</div>
            </div>
            <select
              aria-label="列表密度"
              data-testid="list-density-select"
              style={{ width: 120, flex: "none" }}
              value={appearance.density}
              onChange={(e) => updateAppearance("density", e.target.value as ListDensity)}
            >
              <option value="comfortable">舒适</option>
              <option value="compact">紧凑</option>
            </select>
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
        <h4 className="settings-group-label">发件人头像</h4>
        <section className="settings-group">
          <div className="settings-switch-row">
            <span className="settings-row-icon settings-row-icon-brand" aria-hidden="true">
              <ImageIcon size={15} strokeWidth={1.9} />
            </span>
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

          <div className="settings-action-row">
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
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">写信与发送</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <span className="settings-row-icon settings-row-icon-neutral" aria-hidden="true">
              <Clock size={15} strokeWidth={1.9} />
            </span>
            <div className="settings-row-copy">
              <div className="settings-row-title">延迟发送（可取消）</div>
              <div className="settings-row-desc">
                点击发送后短暂等待，倒计时内可随时取消回到草稿编辑，未到时不会提交服务器。
              </div>
            </div>
            <select
              aria-label="延迟发送时长"
              data-testid="send-delay-select"
              style={{ width: 112, flex: "none" }}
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

      {feedback && (
        <p
          className={
            feedback.kind === "ok"
              ? "vault-message vault-ok"
              : "vault-message vault-err"
          }
          data-testid="general-feedback"
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />
          ) : (
            <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </p>
      )}
    </div>
  );
}
