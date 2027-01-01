import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Bell, X } from "./icons";
import {
  aggregateSubscriptions,
  loadNotificationSettings,
  saveNotificationSettings,
  type UnsubscribeStatus,
} from "../efficiency";
import { addSenderCategoryRule } from "../mailClassifier";
import { showToast } from "../toast";
import { detectPlatform } from "./SettingsModal";
import type { Message } from "../types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: Message[];
}

/**
 * 订阅管理弹窗（#33）：
 * 按账号和发件来源集中展示近 30 天订阅简报，清晰区分「静音提醒」「移出订阅分类」与「退订处理」。
 */
export default function SubscriptionsModal({
  open,
  onOpenChange,
  messages,
}: Props) {
  const mac = detectPlatform() === "macos";
  const [muted, setMuted] = useState<string[]>(
    () => loadNotificationSettings().mutedSources,
  );
  const [unsubStatus, setUnsubStatus] = useState<Record<string, UnsubscribeStatus>>({});
  const [removedKeys, setRemovedKeys] = useState<Set<string>>(() => new Set());

  const groups = useMemo(
    () => aggregateSubscriptions(messages).filter((g) => !removedKeys.has(g.key)),
    [messages, removedKeys],
  );

  const handleToggleMute = (senderEmail: string) => {
    const cfg = loadNotificationSettings();
    const exists = cfg.mutedSources.includes(senderEmail);
    const nextMuted = exists
      ? cfg.mutedSources.filter((s) => s !== senderEmail)
      : [senderEmail, ...cfg.mutedSources];
    saveNotificationSettings({ ...cfg, mutedSources: nextMuted });
    setMuted(nextMuted);
    showToast({
      kind: "info",
      text: exists
        ? `已恢复「${senderEmail}」的新信提醒。`
        : `已将「${senderEmail}」设为静音（仅停止本机提醒，不联系发件人，不影响同域订单与安全提醒）。`,
      id: "subscriptions-notice",
      testId: "subscriptions-notice",
    });
  };

  const handleMoveOut = (key: string, senderEmail: string) => {
    addSenderCategoryRule(senderEmail, "personal");
    setRemovedKeys((prev) => new Set(prev).add(key));
    showToast({
      kind: "ok",
      text: `已将「${senderEmail}」移出订阅分类，历史邮件保持不变。`,
      id: "subscriptions-notice",
      testId: "subscriptions-notice",
    });
  };

  const handleUnsubscribe = (key: string, senderEmail: string) => {
    setUnsubStatus((prev) => ({ ...prev, [key]: "manual" }));
    showToast({
      kind: "warn",
      text: `「${senderEmail}」未检测到 RFC 8058 一键退订头，不会自动访问正文未知链接；请打开原信核对底部官方退订入口。`,
      id: "subscriptions-notice",
      testId: "subscriptions-notice",
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="shortcuts-dialog briefing-dialog"
          aria-describedby={undefined}
          data-testid="subscriptions-modal"
        >
          <header className={mac ? "shortcuts-head shortcuts-head-mac" : "shortcuts-head"}>
            {mac && (
              <Dialog.Close className="settings-mac-close" aria-label="关闭订阅管理">
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <Dialog.Title className="shortcuts-title">
              <Bell size={16} weight="duotone" aria-hidden="true" />
              <span>订阅来源管理（近 30 天）</span>
            </Dialog.Title>
            {!mac && (
              <Dialog.Close className="settings-close" aria-label="关闭订阅管理">
                <X size={16} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>

          <div className="briefing-body">
            {groups.length === 0 ? (
              <p className="briefing-muted">当前列表未识别到订阅或促销简报来源。</p>
            ) : (
              <div className="briefing-list">
                {groups.map((g) => {
                  const isMuted = muted.includes(g.senderEmail);
                  const st = unsubStatus[g.key] ?? "idle";
                  return (
                    <div key={g.key} className="briefing-row" data-testid="subscription-source-row">
                      <div className="briefing-row-main">
                        <span className="briefing-row-subject">
                          {g.senderName} · 近 30 天 {g.count30d} 封
                        </span>
                        <span className="briefing-row-meta">
                          {g.senderEmail} · 示例：{g.sampleSubject}
                          {st === "manual" ? " · 需手动核对退订" : ""}
                        </span>
                      </div>
                      <div className="briefing-item-ops">
                        <button
                          type="button"
                          className={
                            isMuted ? "list-action-btn list-action-btn-active" : "list-action-btn"
                          }
                          onClick={() => handleToggleMute(g.senderEmail)}
                        >
                          {isMuted ? "已静音" : "静音提醒"}
                        </button>
                        <button
                          type="button"
                          className="list-action-btn"
                          onClick={() => handleMoveOut(g.key, g.senderEmail)}
                        >
                          移出订阅
                        </button>
                        <button
                          type="button"
                          className="list-action-btn list-action-btn-danger"
                          onClick={() => handleUnsubscribe(g.key, g.senderEmail)}
                        >
                          退订
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
