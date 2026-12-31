import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Clock,
  Inbox,
  KeyRound,
  MailPlus,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { Account, Notice, SyncResult } from "../types";
import { PROVIDER_LABELS, TLS_LABELS } from "../types";
import { avatarHue, avatarInitial } from "../avatar";
import {
  formatSyncInterval,
  getDefaultSyncIntervalSecs,
  isAccountFollowDefaultInterval,
  isPresetSyncInterval,
  setAccountFollowDefaultInterval,
  SYNC_INTERVAL_OPTIONS,
} from "../syncInterval";
import ConfirmDialog from "./ConfirmDialog";
import SyncPanel from "./SyncPanel";
import DkimPanel from "./DkimPanel";

interface Props {
  accounts: Account[];
  selectedId: string | null;
  onSelect: (account: Account) => void;
  onDelete: (id: string) => void;
  onSynced: (result: SyncResult) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  onChanged: () => void;
  onAddAccount: () => void;
}

/**
 * 设置里的「账户」页：顶部精简账户切换条 + 下方 Inset-Grouped 设置分组。
 *
 * - 账户条目不嵌套 `<button>`，保持屏幕阅读器与键盘导航无障碍。
 * - 删除账户接入 Radix 二次确认弹窗，防止误删本地缓存与系统钥匙串凭据。
 */
function AccountList({
  accounts,
  selectedId,
  onSelect,
  onDelete,
  onSynced,
  onError,
  onNotice,
  onChanged,
  onAddAccount,
}: Props) {
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [savingInterval, setSavingInterval] = useState(false);
  const selected = accounts.find((account) => account.id === selectedId) ?? accounts[0] ?? null;
  const defaultInterval = getDefaultSyncIntervalSecs();

  const handleIntervalChange = async (account: Account, rawValue: string) => {
    const followDefault = rawValue === "follow";
    const nextSecs = followDefault ? defaultInterval : Number(rawValue);
    setSavingInterval(true);
    try {
      await invoke<Account>("update_account_sync_interval", {
        id: account.id,
        pollIntervalSecs: nextSecs,
      });
      setAccountFollowDefaultInterval(account.id, followDefault);
      onNotice({
        kind: "ok",
        text: followDefault
          ? `已切换为跟随通用（${formatSyncInterval(nextSecs)}）`
          : `自动收信间隔已保存：${formatSyncInterval(nextSecs)}`,
      });
      onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setSavingInterval(false);
    }
  };

  const forget = async (account: Account) => {
    try {
      const removed = await invoke<boolean>("forget_credential", {
        accountId: account.id,
      });
      onNotice(
        removed
          ? { kind: "ok", text: "已从系统凭据库移除该授权码" }
          : { kind: "info", text: "系统凭据库里本来就没有这个授权码" },
      );
      onChanged();
    } catch (e) {
      const msg = String(e).replace(/^删除授权码失败：/, "");
      onNotice({ kind: "error", text: `忘记凭据失败：${msg}` });
    }
  };

  if (accounts.length === 0) {
    return (
      <section className="settings-group settings-empty-card">
        <span className="settings-empty-icon" aria-hidden="true">
          <MailPlus size={22} strokeWidth={1.8} />
        </span>
        <h3 className="settings-empty-title">还没有连接邮箱账户</h3>
        <p className="settings-empty-desc">
          添加一个 163、QQ、沃邮箱或自定义 IMAP/SMTP 账户，即可开始在本地同步收发邮件。
        </p>
        <button type="button" className="btn-primary" onClick={onAddAccount}>
          <Plus size={15} strokeWidth={2.2} aria-hidden="true" />
          添加账户
        </button>
      </section>
    );
  }

  const selectedHue = selected ? avatarHue(selected.email) : 5;
  const selectedHasCred = selected !== null && selected.secretRef !== null;

  return (
    <div className="settings-stack">
      {/* 顶部精简账户切换条 */}
      <div className="settings-block">
        <div className="settings-list-head">
          <h4 className="settings-group-label">已连接账户（{accounts.length}）</h4>
          <button type="button" className="settings-add-btn" onClick={onAddAccount}>
            <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
            添加账户
          </button>
        </div>

        <ul className="acct-switcher" aria-label="已连接账户">
          {accounts.map((account) => {
            const active = selected?.id === account.id;
            const hasCred = account.secretRef !== null;
            return (
              <li
                key={account.id}
                className={active ? "acct-chip acct-chip-active" : "acct-chip"}
                data-testid="account-item"
              >
                <button
                  type="button"
                  className="acct-chip-btn"
                  aria-label={account.email}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(account)}
                >
                  <span
                    className={
                      hasCred
                        ? "acct-status-dot acct-status-dot-ok"
                        : "acct-status-dot acct-status-dot-warn"
                    }
                    aria-hidden="true"
                  />
                  <span className="acct-chip-email">{account.email}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {selected && (
        <>
          {/* 选中账户摘要卡 */}
          <section className="settings-group acct-hero">
            <span
              className="acct-hero-avatar"
              aria-hidden="true"
              style={{
                background: `var(--avatar-${selectedHue}-bg)`,
                color: `var(--avatar-${selectedHue}-ink)`,
              }}
            >
              {avatarInitial(selected.displayName || selected.email)}
            </span>
            <div className="acct-hero-info">
              <div className="acct-hero-top">
                <h3 className="acct-hero-email">{selected.email}</h3>
                <span
                  className={
                    selectedHasCred
                      ? "settings-pill settings-pill-ok"
                      : "settings-pill settings-pill-warn"
                  }
                >
                  {selectedHasCred ? (
                    <CheckCircle2 size={12} strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <ShieldAlert size={12} strokeWidth={2.2} aria-hidden="true" />
                  )}
                  {selectedHasCred ? "钥匙串已保存" : "未保存授权码"}
                </span>
              </div>
              <p className="acct-hero-sub">
                {PROVIDER_LABELS[selected.provider] ?? selected.provider} · 用户名{" "}
                {selected.username}
              </p>
            </div>
            <button
              type="button"
              className="acct-delete-btn"
              onClick={() => setDeleteTarget(selected)}
            >
              <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
              删除账户
            </button>
          </section>

          {/* 分组一：凭据与同步 */}
          <div className="settings-block">
            <h4 className="settings-group-label">授权码与同步</h4>
            <section className="settings-group">
              <div className="settings-status-row">
                <span
                  className={
                    selectedHasCred
                      ? "settings-row-icon settings-row-icon-ok"
                      : "settings-row-icon settings-row-icon-warn"
                  }
                  aria-hidden="true"
                >
                  <KeyRound size={15} strokeWidth={1.9} />
                </span>
                <div className="settings-row-copy">
                  <div className="settings-row-title">
                    {selectedHasCred ? "系统钥匙串已托管授权码" : "尚未保存客户端授权码"}
                  </div>
                  <div className="settings-row-desc">
                    {selectedHasCred
                      ? "收发邮件与同步将自动读取系统钥匙串，如需更换可在下方输入新授权码。"
                      : "授权码默认仅本次同步有效；存入系统钥匙串后无需重复输入。"}
                  </div>
                </div>
                {selectedHasCred && (
                  <button
                    type="button"
                    className="settings-row-action settings-row-action-danger"
                    onClick={() => void forget(selected)}
                  >
                    忘记凭据
                  </button>
                )}
              </div>

              <div className="settings-sync-row">
                <SyncPanel
                  key={selected.id}
                  account={selected}
                  onSynced={onSynced}
                  onError={onError}
                  onNotice={onNotice}
                  onChanged={onChanged}
                />
              </div>
            </section>
          </div>

          {/* 分组二：服务器与轮询参数 */}
          <div className="settings-block">
            <h4 className="settings-group-label">服务器与连接</h4>
            <section className="settings-group">
              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <Inbox size={14} strokeWidth={1.9} aria-hidden="true" />
                  收件服务器 (IMAP)
                </span>
                <span className="settings-kv-val settings-kv-endpoint">
                  <code className="settings-endpoint-host tabular">
                    {selected.server.imapHost}:{selected.server.imapPort}
                  </code>
                  <span className="settings-proto-tag">
                    {TLS_LABELS[selected.server.imapTls]}
                  </span>
                </span>
              </div>

              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <Send size={14} strokeWidth={1.9} aria-hidden="true" />
                  发件服务器 (SMTP)
                </span>
                <span className="settings-kv-val settings-kv-endpoint">
                  <code className="settings-endpoint-host tabular">
                    {selected.server.smtpHost}:{selected.server.smtpPort}
                  </code>
                  <span className="settings-proto-tag">
                    {TLS_LABELS[selected.server.smtpTls]}
                  </span>
                </span>
              </div>

              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <Clock size={14} strokeWidth={1.9} aria-hidden="true" />
                  同步方式
                </span>
                <span className="settings-kv-val" data-testid="account-sync-mode">
                  {selected.syncMode === "idle" ? "实时推送（IDLE）" : "定时轮询"}
                </span>
              </div>

              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <Clock size={14} strokeWidth={1.9} aria-hidden="true" />
                  自动收信间隔
                </span>
                <select
                  className="settings-select settings-select-wide"
                  aria-label="自动收信间隔"
                  data-testid="account-sync-interval-select"
                  title={
                    selected.syncMode === "idle"
                      ? "实时推送（IDLE）断开或不支持时，按此间隔兜底检查"
                      : "控制后台定时检查新邮件的频率；选择「手动」后仅点击收件箱刷新"
                  }
                  disabled={savingInterval}
                  value={
                    isAccountFollowDefaultInterval(selected.id)
                      ? "follow"
                      : String(selected.pollIntervalSecs)
                  }
                  onChange={(e) => void handleIntervalChange(selected, e.target.value)}
                >
                  <option value="follow">
                    {`跟随通用（${formatSyncInterval(defaultInterval)}）`}
                  </option>
                  {SYNC_INTERVAL_OPTIONS.map((opt) => (
                    <option key={opt.secs} value={String(opt.secs)}>
                      {opt.label}
                    </option>
                  ))}
                  {!isAccountFollowDefaultInterval(selected.id) &&
                    !isPresetSyncInterval(selected.pollIntervalSecs) && (
                      <option value={String(selected.pollIntervalSecs)}>
                        {formatSyncInterval(selected.pollIntervalSecs)}
                      </option>
                    )}
                </select>
              </div>
            </section>
          </div>

          {/* 分组三：DKIM 发信签名 */}
          <div className="settings-block">
            <h4 className="settings-group-label">邮件签名（DKIM）</h4>
            <DkimPanel key={selected.id} account={selected} onNotice={onNotice} />
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="确认删除账户？"
        description={
          deleteTarget
            ? `将删除 ${deleteTarget.email} 的本地缓存邮件、系统钥匙串中的授权码与 DKIM 私钥。服务器上的邮件不会被删除。`
            : ""
        }
        confirmLabel="确认删除"
        danger
        testId="delete-account-confirm"
        onConfirm={() => {
          if (deleteTarget) {
            onDelete(deleteTarget.id);
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}

export default AccountList;
