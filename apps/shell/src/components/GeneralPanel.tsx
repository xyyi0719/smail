import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, CheckCircle2, Image as ImageIcon, Trash2 } from "lucide-react";
import {
  clearClientAvatarCache,
  isDomainAvatarEnabled,
  setDomainAvatarEnabled,
} from "../avatar";

/**
 * 通用与显示设置面板：控制品牌域名 Logo 头像开关与本地图标缓存清理。
 */
export default function GeneralPanel() {
  const [domainAvatar, setDomainAvatar] = useState<boolean>(() => isDomainAvatarEnabled());
  const [clearing, setClearing] = useState(false);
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
