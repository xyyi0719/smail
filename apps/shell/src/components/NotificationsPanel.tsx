import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Bell, Plus, RefreshCw, Trash2 } from "./icons";
import {
  evaluateNotificationDecision,
  loadNotificationSettings,
  saveNotificationSettings,
  type AccountNotifyMode,
  type BadgeCountMode,
  type NotificationSettings,
} from "../efficiency";
import type {
  Account,
  Notice,
  NotificationPermissionStatus,
  TestNotificationResult,
} from "../types";

const PERMISSION_LABELS: Record<NotificationPermissionStatus, string> = {
  granted: "已开启",
  denied: "未授权（请在系统设置中开启 Smail 通知）",
  prompt: "需请求权限",
  unsupported: "当前环境不支持",
};

/**
 * 设置 → 通知管理面板（#18 / #94）：
 * 系统通知权限检测与测试提醒、按账号控制新信提醒（全部 / 仅 VIP / 关闭）、VIP 发件人、
 * 跨夜勿扰时段、锁屏隐藏正文与样信模拟预览。
 */
export default function NotificationsPanel({
  accounts = [],
  onNotice,
}: {
  accounts?: Account[];
  onNotice?: (notice: Notice) => void;
}) {
  const [cfg, setCfg] = useState<NotificationSettings>(() =>
    loadNotificationSettings(),
  );
  const [permissionStatus, setPermissionStatus] =
    useState<NotificationPermissionStatus | null>(null);
  const [checkingPermission, setCheckingPermission] = useState(false);
  const [testingSystem, setTestingSystem] = useState(false);
  const [testFeedback, setTestFeedback] = useState<string | null>(null);
  const [vipInput, setVipInput] = useState("");
  const [simAccountId, setSimAccountId] = useState(accounts[0]?.id ?? "");
  const [simSender, setSimSender] = useState("boss@company.com");
  const [simHour, setSimHour] = useState(23);
  const isMobileOs =
    typeof navigator !== "undefined" &&
    /android|iphone|ipad|ipod/i.test(navigator.userAgent || "");

  const refreshPermissionStatus = useCallback(async () => {
    setCheckingPermission(true);
    try {
      const status = await invoke<NotificationPermissionStatus>(
        "get_notification_permission_status",
      );
      setPermissionStatus(
        status === "granted" ||
          status === "denied" ||
          status === "prompt" ||
          status === "unsupported"
          ? status
          : "unsupported",
      );
    } catch {
      setPermissionStatus("unsupported");
    } finally {
      setCheckingPermission(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void invoke<NotificationPermissionStatus>("get_notification_permission_status")
      .then((status) => {
        if (cancelled) return;
        setPermissionStatus(
          status === "granted" ||
            status === "denied" ||
            status === "prompt" ||
            status === "unsupported"
            ? status
            : "unsupported",
        );
      })
      .catch(() => {
        if (cancelled) return;
        setPermissionStatus("unsupported");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleTestInApp = () => {
    const text = "收到 1 封新邮件（测试）";
    onNotice?.({ kind: "ok", text });
    setTestFeedback(`已触发应用内气泡：${text}`);
  };

  const handleTestSystem = async () => {
    setTestingSystem(true);
    setTestFeedback(null);
    try {
      const result = await invoke<TestNotificationResult>("send_test_notification");
      setPermissionStatus(result.permission);
      setTestFeedback(result.message);
      onNotice?.({
        kind: result.sent ? "ok" : "warn",
        text: result.message,
      });
    } catch (e) {
      const msg = `发送测试通知失败：${String(e)}`;
      setTestFeedback(msg);
      onNotice?.({ kind: "error", text: msg });
    } finally {
      setTestingSystem(false);
    }
  };

  const update = (next: NotificationSettings) => {
    setCfg(next);
    saveNotificationSettings(next);
  };

  const setAccountPref = (
    accountId: string,
    patch: { mode?: AccountNotifyMode; badge?: BadgeCountMode },
  ) => {
    const prev = cfg.perAccount[accountId] ?? {
      mode: "all" as AccountNotifyMode,
      badge: "all_unread" as BadgeCountMode,
    };
    update({
      ...cfg,
      perAccount: {
        ...cfg.perAccount,
        [accountId]: { ...prev, ...patch },
      },
    });
  };

  const addVip = () => {
    const email = vipInput.trim().toLowerCase();
    if (!email.includes("@") || cfg.vipSenders.includes(email)) return;
    update({ ...cfg, vipSenders: [email, ...cfg.vipSenders] });
    setVipInput("");
  };

  const simResult = evaluateNotificationDecision(cfg, {
    accountId: simAccountId || accounts[0]?.id || "default",
    senderEmail: simSender,
    hour: simHour,
  });

  const permissionLabel = permissionStatus
    ? PERMISSION_LABELS[permissionStatus]
    : "检测中…";

  const masterEnabled = cfg.enabled !== false;

  const handleToggleMaster = async () => {
    const nextEnabled = !masterEnabled;
    update({ ...cfg, enabled: nextEnabled });
    if (!nextEnabled) return;
    // 打开通知总开关时立即向系统申请通知权限（尤其是 Android 13+ / iOS 首次开启）
    try {
      const nextStatus = await invoke<NotificationPermissionStatus>(
        "request_notification_permission",
      );
      const normalized: NotificationPermissionStatus =
        nextStatus === "granted" ||
        nextStatus === "denied" ||
        nextStatus === "prompt" ||
        nextStatus === "unsupported"
          ? nextStatus
          : "unsupported";
      setPermissionStatus(normalized);
      if (normalized === "denied") {
        onNotice?.({
          kind: "warn",
          text: "系统通知权限尚未开启，请在系统设置中允许 Smail 发送通知。",
        });
      }
    } catch {
      // 旧测试环境或未注册命令时静默退化，不阻断开关切换
    }
  };

  return (
    <div className="settings-stack" data-testid="notifications-panel">
      <div className="settings-block">
        <h4 className="settings-group-label">通知总开关</h4>
        <section className="settings-group">
          <div className="settings-switch-row" data-testid="notifications-master-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">接收新邮件通知</div>
              {!masterEnabled && (
                <div className="settings-row-desc">
                  已静音全部提醒，收信同步不受影响。
                </div>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={masterEnabled}
              aria-label="接收新邮件通知"
              data-testid="notifications-master-switch"
              className={
                masterEnabled ? "settings-switch settings-switch-on" : "settings-switch"
              }
              onClick={() => void handleToggleMaster()}
            >
              <span className="settings-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      {masterEnabled && (
        <>
          <div className="settings-block">
            <h4 className="settings-group-label">勿扰时段与隐私</h4>
            <section className="settings-group">
              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">开启勿扰时段（支持跨夜）</div>
                  <div className="settings-row-desc">
                    勿扰期内静音，结束后不补弹积压通知。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={cfg.dndEnabled}
                  aria-label="开启勿扰时段"
                  data-testid="dnd-toggle-switch"
                  className={
                    cfg.dndEnabled ? "settings-switch settings-switch-on" : "settings-switch"
                  }
                  onClick={() => update({ ...cfg, dndEnabled: !cfg.dndEnabled })}
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>

              {cfg.dndEnabled && (
                <>
                  <div className="settings-action-row" data-testid="dnd-time-range-row">
                    <div className="settings-row-copy">
                      <div className="settings-row-title">勿扰时间范围</div>
                    </div>
                    <div className="ai-inline-row">
                      <input
                        type="number"
                        min={0}
                        max={23}
                        className="settings-input settings-input-compact"
                        aria-label="勿扰开始小时"
                        value={cfg.dndStartHour}
                        onChange={(e) =>
                          update({ ...cfg, dndStartHour: Number(e.target.value) % 24 })
                        }
                      />
                      <span>至</span>
                      <input
                        type="number"
                        min={0}
                        max={23}
                        className="settings-input settings-input-compact"
                        aria-label="勿扰结束小时"
                        value={cfg.dndEndHour}
                        onChange={(e) =>
                          update({ ...cfg, dndEndHour: Number(e.target.value) % 24 })
                        }
                      />
                    </div>
                  </div>

                  <div className="settings-switch-row" data-testid="dnd-vip-exception-row">
                    <div className="settings-row-copy">
                      <div className="settings-row-title">勿扰期间放行 VIP 例外</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={cfg.dndAllowVip}
                      aria-label="勿扰期间放行 VIP 例外"
                      className={
                        cfg.dndAllowVip ? "settings-switch settings-switch-on" : "settings-switch"
                      }
                      onClick={() => update({ ...cfg, dndAllowVip: !cfg.dndAllowVip })}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}

              <div className="settings-switch-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">锁屏时隐藏邮件正文摘要</div>
                  <div className="settings-row-desc">锁屏仅显示未读数量。</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={cfg.hidePreviewOnLock}
                  aria-label="锁屏时隐藏邮件正文摘要"
                  className={
                    cfg.hidePreviewOnLock
                      ? "settings-switch settings-switch-on"
                      : "settings-switch"
                  }
                  onClick={() =>
                    update({ ...cfg, hidePreviewOnLock: !cfg.hidePreviewOnLock })
                  }
                >
                  <span className="settings-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </section>
          </div>

          <div className="settings-block">
            <h4 className="settings-group-label">按账号管理新信提醒</h4>
            <section className="settings-group">
              {accounts.length === 0 ? (
                <div className="settings-action-row">
                  <div className="settings-row-copy">
                    <div className="settings-row-title">暂无邮箱账号</div>
                    <div className="settings-row-desc">添加邮箱后可为每个账号单独配置提醒与角标策略。</div>
                  </div>
                </div>
              ) : (
                accounts.map((acc) => {
                  const pref = cfg.perAccount[acc.id] ?? {
                    mode: "all" as AccountNotifyMode,
                    badge: "all_unread" as BadgeCountMode,
                  };
                  return (
                    <div key={acc.id} className="settings-action-row settings-action-row-stack">
                      <div className="settings-row-copy">
                        <div className="settings-row-title">{acc.email}</div>
                      </div>
                      <div className="ai-inline-row">
                        <select
                          className="settings-select"
                          aria-label={`${acc.email} 提醒策略`}
                          data-testid={`notify-mode-${acc.id}`}
                          value={pref.mode}
                          onChange={(e) =>
                            setAccountPref(acc.id, {
                              mode: e.target.value as AccountNotifyMode,
                            })
                          }
                        >
                          <option value="all">全部新信</option>
                          <option value="vip_only">仅 VIP</option>
                          <option value="muted">关闭提醒</option>
                        </select>
                        {!isMobileOs && (
                          <select
                            className="settings-select"
                            aria-label={`${acc.email} 角标规则`}
                            value={pref.badge}
                            onChange={(e) =>
                              setAccountPref(acc.id, {
                                badge: e.target.value as BadgeCountMode,
                              })
                            }
                          >
                            <option value="all_unread">角标：全部未读</option>
                            <option value="important_unread">角标：重要未读</option>
                            <option value="off">角标：关闭</option>
                          </select>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          </div>

          <div className="settings-block">
            <h4 className="settings-group-label">VIP 重要发件人</h4>
            <section className="settings-group">
              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">VIP 发件人</div>
                  <div className="settings-row-desc">
                    「仅 VIP」账号与勿扰例外会放行。
                  </div>
                  <div className="ai-inline-row">
                    <input
                      type="email"
                      className="settings-input"
                      aria-label="添加 VIP 发件人"
                      data-testid="vip-sender-input"
                      placeholder="输入 VIP 邮箱，如 boss@company.com"
                      value={vipInput}
                      onChange={(e) => setVipInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="vault-primary-btn"
                      data-testid="vip-add-btn"
                      onClick={addVip}
                    >
                      <Plus size={14} aria-hidden="true" />
                      添加
                    </button>
                  </div>
                  {cfg.vipSenders.length > 0 && (
                    <ul className="ai-client-list">
                      {cfg.vipSenders.map((vip) => (
                        <li key={vip} className="ai-client-item">
                          <span>{vip}</span>
                          <button
                            type="button"
                            className="vault-secondary-btn"
                            aria-label={`移除 VIP ${vip}`}
                            onClick={() =>
                              update({
                                ...cfg,
                                vipSenders: cfg.vipSenders.filter((x) => x !== vip),
                              })
                            }
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            移除
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          </div>

          <div className="settings-block">
            <h4 className="settings-group-label">提醒通道与权限测试</h4>
            <section className="settings-group">
              <div className="settings-action-row settings-action-row-stack">
                <div className="settings-row-copy">
                  <div className="settings-row-title">
                    系统通知权限：
                    <span data-testid="notification-permission-status">
                      {permissionLabel}
                    </span>
                  </div>
                  <div className="settings-row-desc">
                    前台仅弹应用内气泡，后台才发系统通知，互不重复。
                  </div>
                  <div className="ai-inline-row">
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      data-testid="notification-refresh-status-btn"
                      disabled={checkingPermission}
                      onClick={() => void refreshPermissionStatus()}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      {checkingPermission ? "刷新中…" : "刷新状态"}
                    </button>
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      data-testid="notification-test-inapp-btn"
                      onClick={handleTestInApp}
                    >
                      <Bell size={13} aria-hidden="true" />
                      测试应用内气泡
                    </button>
                    <button
                      type="button"
                      className="vault-primary-btn"
                      data-testid="notification-test-system-btn"
                      disabled={testingSystem}
                      onClick={() => void handleTestSystem()}
                    >
                      <Bell size={13} aria-hidden="true" />
                      {testingSystem ? "发送中…" : "测试系统通知横幅"}
                    </button>
                  </div>
                  {testFeedback && (
                    <p
                      className="briefing-notice"
                      data-testid="notification-test-feedback"
                    >
                      {testFeedback}
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>

          {!isMobileOs && (
            <div className="settings-block">
              <h4 className="settings-group-label">样信提醒预览</h4>
              <section className="settings-group">
                <div className="settings-action-row settings-action-row-stack">
                  <div className="settings-row-copy">
                    <div className="settings-row-title">
                      <Bell size={14} aria-hidden="true" /> 模拟验证为什么会响 / 不会响
                    </div>
                    <div className="ai-inline-row">
                      {accounts.length > 0 && (
                        <select
                          className="settings-select"
                          aria-label="样信账号"
                          value={simAccountId || accounts[0]!.id}
                          onChange={(e) => setSimAccountId(e.target.value)}
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.email}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        type="email"
                        className="settings-input"
                        aria-label="样信发件人"
                        value={simSender}
                        onChange={(e) => setSimSender(e.target.value)}
                      />
                      <input
                        type="number"
                        min={0}
                        max={23}
                        className="settings-input settings-input-compact"
                        aria-label="样信小时"
                        value={simHour}
                        onChange={(e) => setSimHour(Number(e.target.value) % 24)}
                      />
                    </div>
                    <p className="briefing-notice" data-testid="notify-sim-result">
                      {simResult.notify ? "会提醒" : "不提醒"}：{simResult.reason}
                    </p>
                  </div>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
