import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Inbox,
  KeyRound,
  MailPlus,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  UserRound,
} from "./icons";
import type { Account, Notice, SyncResult, SyncState } from "../types";
import { PROVIDER_LABELS, TLS_LABELS } from "../types";
import { avatarHue, avatarInitial } from "../avatar";
import {
  getAccountDisplayText,
  resolveAccountSyncStatus,
  type AccountSyncStatus,
} from "../accountStatus";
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
import AccountAliasesSection from "./AccountAliasesSection";

interface Props {
  accounts: Account[];
  selectedId: string | null;
  /** 从外部直达某个账户的详情页（如侧栏点击单个账号设置图标）；为空时默认展示 Master 列表。 */
  initialDetailId?: string | null;
  /** 各账户实时同步状态（由 App 传入）。 */
  syncStates?: Record<string, SyncState>;
  /** 各账户最近同步错误信息（由 App 传入）。 */
  syncErrors?: Record<string, string>;
  /** 各账户最近一次同步成功时间（epoch ms，由 App 传入并持久化）。 */
  lastSyncAtByAccount?: Record<string, number>;
  /** 设置内容区滚动容器 ref，用于从详情返回列表时恢复滚动位置。 */
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  /** 注册 Escape 键从详情返回列表的回调；返回 true 表示已消费 Escape。 */
  onRegisterEscapeBack?: (handler: (() => boolean) | null) => void;
  /** 账户同步失败回调（通知父级更新该账户的 syncErrors，使列表和详情立即反映真实状态）。 */
  onSyncFailed?: (accountId: string, message: string) => void;
  onSelect: (account: Account) => void;
  onDelete: (id: string) => void;
  onSynced: (result: SyncResult, accountId?: string) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  onChanged: () => void;
  onAddAccount: () => void;
}

function StatusGlyph({ status, size = 13 }: { status: AccountSyncStatus; size?: number }) {
  if (status.isSyncing) {
    return <RefreshCw size={size} strokeWidth={2.1} className="spin" aria-hidden="true" />;
  }
  if (status.isReauth || status.isError) {
    return <AlertTriangle size={size} strokeWidth={2.1} aria-hidden="true" />;
  }
  if (status.needsCredential) {
    return <ShieldAlert size={size} strokeWidth={2.1} aria-hidden="true" />;
  }
  if (status.tone === "ok") {
    return <CheckCircle2 size={size} strokeWidth={2.1} aria-hidden="true" />;
  }
  return <Clock size={size} strokeWidth={2.1} aria-hidden="true" />;
}

/**
 * 设置里的「账户」页：Master 账号列表 → Detail 单账户详情。
 *
 * - 首屏单列列表只展示 4 要素：头像、名称/地址（不重复）、真实同步状态、箭头；
 * - 详情首屏只保留高频操作（立即同步、自动收信频率、授权与凭据按需展开）；
 * - 服务器参数、用户名与 DKIM 默认收进「高级设置」；
 * - 危险操作（忘记凭据、删除账户）沉底并接入二次确认弹窗。
 */
function AccountList({
  accounts,
  selectedId,
  initialDetailId = null,
  syncStates = {},
  syncErrors = {},
  lastSyncAtByAccount = {},
  scrollContainerRef,
  onRegisterEscapeBack,
  onSyncFailed,
  onSelect,
  onDelete,
  onSynced,
  onError,
  onNotice,
  onChanged,
  onAddAccount,
}: Props) {
  const [detailId, setDetailId] = useState<string | null>(initialDetailId);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [forgetTarget, setForgetTarget] = useState<Account | null>(null);
  const [savingInterval, setSavingInterval] = useState(false);
  const [editingCredential, setEditingCredential] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [credentialDraft, setCredentialDraft] = useState("");
  const [lastCredentialDraft, setLastCredentialDraft] = useState("");
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [localLastSyncAt, setLocalLastSyncAt] = useState<Record<string, number>>({});
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});

  const listScrollTopRef = useRef(0);
  const lastFocusedAccountIdRef = useRef<string | null>(null);
  const pendingRestoreFocusRef = useRef(false);
  const credInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const defaultInterval = getDefaultSyncIntervalSecs();

  // 外部直达目标账户变化时同步切换
  useEffect(() => {
    setDetailId(initialDetailId);
  }, [initialDetailId]);

  const detailAccount =
    detailId !== null ? accounts.find((account) => account.id === detailId) ?? null : null;

  // 若正在查看的账户已被删除，自动退回列表
  useEffect(() => {
    if (detailId !== null && !accounts.some((account) => account.id === detailId)) {
      setDetailId(null);
    }
  }, [accounts, detailId]);

  // 切换详情账户时重置折叠状态与未提交草稿，杜绝跨账户串输入
  useEffect(() => {
    setEditingCredential(false);
    setAdvancedOpen(false);
    setCredentialDraft("");
    setLastCredentialDraft("");
  }, [detailAccount?.id]);

  // 返回列表时恢复进入前的滚动位置与行焦点
  useEffect(() => {
    if (detailAccount !== null || !pendingRestoreFocusRef.current) return;
    pendingRestoreFocusRef.current = false;
    if (scrollContainerRef?.current) {
      scrollContainerRef.current.scrollTop = listScrollTopRef.current;
    }
    const targetId = lastFocusedAccountIdRef.current;
    if (targetId) {
      rowRefs.current[targetId]?.focus();
    }
  }, [detailAccount, scrollContainerRef]);

  const handleOpenDetail = useCallback(
    (account: Account) => {
      listScrollTopRef.current = scrollContainerRef?.current?.scrollTop ?? 0;
      lastFocusedAccountIdRef.current = account.id;
      setDetailId(account.id);
      onSelect(account);
      if (scrollContainerRef?.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    },
    [onSelect, scrollContainerRef],
  );

  const handleBackToList = useCallback(() => {
    pendingRestoreFocusRef.current = true;
    setDetailId(null);
  }, []);

  // 注册 Escape 键从详情页返回列表（存在二次确认弹窗时交给弹窗自身消费）
  useEffect(() => {
    if (!onRegisterEscapeBack) return;
    const handler = () => {
      if (detailAccount !== null && deleteTarget === null && forgetTarget === null) {
        handleBackToList();
        return true;
      }
      return false;
    };
    onRegisterEscapeBack(handler);
    return () => {
      onRegisterEscapeBack(null);
    };
  }, [onRegisterEscapeBack, detailAccount, deleteTarget, forgetTarget, handleBackToList]);

  const getAccountStatus = (account: Account): AccountSyncStatus => {
    const rawState = syncStates[account.id];
    const effectiveState: SyncState | undefined =
      syncingAccountId === account.id ? "syncing" : rawState;
    const effectiveError =
      syncErrors[account.id] ?? (rawState === "online" ? undefined : localErrors[account.id]);
    const effectiveLastSyncAt =
      lastSyncAtByAccount[account.id] ?? localLastSyncAt[account.id];

    return resolveAccountSyncStatus({
      account,
      syncState: effectiveState,
      syncError: effectiveError,
      lastSyncAt: effectiveLastSyncAt,
    });
  };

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
          : `自动收信频率已保存：${nextSecs === 0 ? "仅手动" : formatSyncInterval(nextSecs)}`,
      });
      onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setSavingInterval(false);
    }
  };

  const handleSyncNow = async (account: Account) => {
    if (syncingAccountId !== null) return;
    const oneTimeCred = credentialDraft.trim();
    setSyncingAccountId(account.id);
    setLocalErrors((prev) => {
      if (!(account.id in prev)) return prev;
      const next = { ...prev };
      delete next[account.id];
      return next;
    });
    try {
      const result = await invoke<SyncResult>("sync_account", {
        accountId: account.id,
        credential: oneTimeCred === "" ? null : oneTimeCred,
      });
      if (oneTimeCred !== "") {
        setLastCredentialDraft(oneTimeCred);
        setCredentialDraft("");
      }
      setLocalLastSyncAt((prev) => ({ ...prev, [account.id]: Date.now() }));
      onSynced(result, account.id);
    } catch (e) {
      const msg = String(e);
      setLocalErrors((prev) => ({ ...prev, [account.id]: msg }));
      onSyncFailed?.(account.id, msg);
      onError(msg);
    } finally {
      setSyncingAccountId(null);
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

  const focusCredentialInput = () => {
    setEditingCredential(true);
    window.setTimeout(() => {
      credInputRef.current?.focus();
    }, 0);
  };

  if (accounts.length === 0) {
    return (
      <section className="settings-group settings-empty-card" data-testid="account-empty-state">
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

  // ---- Detail 视图 ----
  if (detailAccount) {
    const hue = avatarHue(detailAccount.email);
    const hasSaved = detailAccount.secretRef !== null;
    const status = getAccountStatus(detailAccount);
    const display = getAccountDisplayText(detailAccount);
    const showCredentialForm = !hasSaved || status.isReauth || editingCredential;
    const canSyncNow = !status.isSyncing && (hasSaved || credentialDraft.trim().length > 0);
    const followDefault = isAccountFollowDefaultInterval(detailAccount.id);

    return (
      <div className="settings-stack acct-detail" data-testid="account-detail">
        <div className="acct-detail-nav">
          <button
            type="button"
            className="acct-back-btn"
            data-testid="account-detail-back"
            aria-label="返回账户列表"
            onClick={handleBackToList}
          >
            <ChevronLeft size={16} strokeWidth={2.2} aria-hidden="true" />
            <span>返回账户列表</span>
          </button>
        </div>

        {/* 账户头部 */}
        <section className="settings-group acct-detail-head-card">
          <div className="acct-detail-head">
            <span
              className="acct-detail-avatar"
              aria-hidden="true"
              style={{
                background: `var(--avatar-${hue}-bg)`,
                color: `var(--avatar-${hue}-ink)`,
              }}
            >
              {avatarInitial(display.primary)}
            </span>
            <div className="acct-detail-head-copy">
              <div className="acct-detail-name-row">
                <h3 className="acct-detail-title">{display.primary}</h3>
                <span
                  className={`acct-status-badge acct-status-${status.tone}`}
                  data-testid="account-detail-status"
                >
                  <StatusGlyph status={status} size={12} />
                  <span>{status.label}</span>
                </span>
              </div>
              <p className="acct-detail-meta">
                {display.secondary ? `${display.secondary} · ` : ""}
                {PROVIDER_LABELS[detailAccount.provider] ?? detailAccount.provider}
              </p>
            </div>
          </div>

          {status.needsAttention && status.detail && (
            <div
              className={`acct-attention-bar acct-attention-${status.tone}`}
              role="alert"
              data-testid="account-attention-bar"
            >
              <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
              <span className="acct-attention-text">{status.detail}</span>
              {status.isError ? (
                <button
                  type="button"
                  className="acct-attention-action"
                  disabled={status.isSyncing}
                  onClick={() => void handleSyncNow(detailAccount)}
                >
                  重试同步
                </button>
              ) : (
                <button
                  type="button"
                  className="acct-attention-action"
                  onClick={focusCredentialInput}
                >
                  {status.isReauth ? "重新登录" : "填写授权码"}
                </button>
              )}
            </div>
          )}
        </section>

        {/* 高频操作区：立即同步 / 自动收信频率 / 授权与凭据 */}
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">立即同步</div>
              <div className="settings-row-desc">
                {status.isSyncing
                  ? "正在连接服务器拉取新邮件…"
                  : status.tone === "ok"
                    ? `最近同步：${status.label}`
                    : status.label}
              </div>
            </div>
            <button
              type="button"
              className="btn-primary acct-sync-now-btn"
              data-testid="account-sync-now"
              disabled={!canSyncNow}
              onClick={() => void handleSyncNow(detailAccount)}
            >
              <RefreshCw
                size={14}
                strokeWidth={2.1}
                aria-hidden="true"
                className={status.isSyncing ? "spin" : undefined}
              />
              <span>{status.isSyncing ? "同步中…" : "立即同步"}</span>
            </button>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">自动收信频率</div>
              <div className="settings-row-desc" data-testid="account-sync-mode">
                {detailAccount.syncMode === "idle" ? "实时推送（IDLE）" : "定时轮询"}
              </div>
            </div>
            <select
              className="settings-select settings-select-wide"
              aria-label="自动收信频率"
              data-testid="account-sync-interval-select"
              title={
                detailAccount.syncMode === "idle"
                  ? "实时推送（IDLE）断开或不支持时，按此频率兜底检查"
                  : "控制后台定时检查新邮件的频率；选择「仅手动」后仅点击收件箱刷新"
              }
              disabled={savingInterval}
              value={followDefault ? "follow" : String(detailAccount.pollIntervalSecs)}
              onChange={(e) => void handleIntervalChange(detailAccount, e.target.value)}
            >
              <option value="follow">
                {`跟随通用（${formatSyncInterval(defaultInterval)}）`}
              </option>
              {SYNC_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.secs} value={String(opt.secs)}>
                  {opt.secs === 0 ? "仅手动" : opt.label}
                </option>
              ))}
              {!followDefault && !isPresetSyncInterval(detailAccount.pollIntervalSecs) && (
                <option value={String(detailAccount.pollIntervalSecs)}>
                  {formatSyncInterval(detailAccount.pollIntervalSecs)}
                </option>
              )}
            </select>
          </div>

          {!showCredentialForm ? (
            <div className="settings-action-row" data-testid="account-credential-summary">
              <span className="settings-row-icon settings-row-icon-ok" aria-hidden="true">
                <KeyRound size={15} strokeWidth={1.9} />
              </span>
              <div className="settings-row-copy">
                <div className="settings-row-title">授权与凭据</div>
                <div className="settings-row-desc">授权码已保存在系统钥匙串</div>
              </div>
              <button
                type="button"
                className="settings-row-action"
                data-testid="account-change-credential-btn"
                onClick={() => setEditingCredential(true)}
              >
                更换授权码
              </button>
            </div>
          ) : (
            <div className="settings-sync-row" data-testid="account-credential-editor">
              <SyncPanel
                key={detailAccount.id}
                account={detailAccount}
                hideSyncButton
                credentialValue={credentialDraft}
                onCredentialChange={setCredentialDraft}
                lastCredentialValue={lastCredentialDraft}
                onLastCredentialChange={setLastCredentialDraft}
                onSynced={onSynced}
                onError={onError}
                onNotice={onNotice}
                onChanged={onChanged}
                onSaved={() => setEditingCredential(false)}
                onCancel={
                  hasSaved && !status.isReauth ? () => setEditingCredential(false) : undefined
                }
                inputRef={credInputRef}
              />
            </div>
          )}
        </section>

        {/* 高级设置（默认折叠：IMAP / SMTP / 用户名 / DKIM） */}
        <section className="settings-group acct-advanced">
          <button
            type="button"
            className="acct-disclosure-toggle"
            data-testid="account-advanced-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            <span className="settings-row-icon settings-row-icon-neutral" aria-hidden="true">
              <SlidersHorizontal size={15} strokeWidth={1.9} />
            </span>
            <span className="acct-disclosure-copy">
              <span className="settings-row-title">高级设置</span>
              <span className="settings-row-desc">IMAP / SMTP 服务器、用户名与 DKIM 签名</span>
            </span>
            <span className="acct-disclosure-chevron" aria-hidden="true">
              {advancedOpen ? (
                <ChevronDown size={16} strokeWidth={2} />
              ) : (
                <ChevronRight size={16} strokeWidth={2} />
              )}
            </span>
          </button>

          {advancedOpen && (
            <div className="acct-advanced-body" data-testid="account-advanced-panel">
              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <UserRound size={14} strokeWidth={1.9} aria-hidden="true" />
                  登录用户名
                </span>
                <span className="settings-kv-val settings-endpoint-host">
                  {detailAccount.username}
                </span>
              </div>

              <div className="settings-kv-row">
                <span className="settings-kv-key-with-icon">
                  <Inbox size={14} strokeWidth={1.9} aria-hidden="true" />
                  收件服务器 (IMAP)
                </span>
                <span className="settings-kv-val settings-kv-endpoint">
                  <code className="settings-endpoint-host tabular">
                    {detailAccount.server.imapHost}:{detailAccount.server.imapPort}
                  </code>
                  <span className="settings-proto-tag">
                    {TLS_LABELS[detailAccount.server.imapTls]}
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
                    {detailAccount.server.smtpHost}:{detailAccount.server.smtpPort}
                  </code>
                  <span className="settings-proto-tag">
                    {TLS_LABELS[detailAccount.server.smtpTls]}
                  </span>
                </span>
              </div>

              <DkimPanel
                key={detailAccount.id}
                account={detailAccount}
                onNotice={onNotice}
                embedded
              />
            </div>
          )}
        </section>

        {/* 替身地址与发件别名（#29） */}
        <AccountAliasesSection
          accountId={detailAccount.id}
          primaryEmail={detailAccount.email}
        />

        {/* 底部危险操作区 */}
        <div className="settings-block acct-danger-zone" data-testid="account-danger-zone">
          <h4 className="settings-group-label">危险操作</h4>
          <section className="settings-group">
            {hasSaved && (
              <div className="settings-action-row">
                <div className="settings-row-copy">
                  <div className="settings-row-title">忘记凭据</div>
                  <div className="settings-row-desc">
                    仅从系统钥匙串移除授权码，保留本地邮件；之后需要重新输入才能同步或发信。
                  </div>
                </div>
                <button
                  type="button"
                  className="settings-row-action settings-row-action-danger"
                  onClick={() => setForgetTarget(detailAccount)}
                >
                  忘记凭据
                </button>
              </div>
            )}

            <div className="settings-action-row">
              <div className="settings-row-copy">
                <div className="settings-row-title">删除账户</div>
                <div className="settings-row-desc">
                  删除本地缓存邮件、授权码与 DKIM 私钥；服务器上的邮件不会被删除。
                </div>
              </div>
              <button
                type="button"
                className="settings-row-action settings-row-action-danger acct-danger-delete"
                onClick={() => setDeleteTarget(detailAccount)}
              >
                <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
                <span>删除账户</span>
              </button>
            </div>
          </section>
        </div>

        <ConfirmDialog
          open={forgetTarget !== null}
          onOpenChange={(open) => {
            if (!open) setForgetTarget(null);
          }}
          title="确认忘记凭据？"
          description={
            forgetTarget
              ? `将从系统钥匙串移除 ${forgetTarget.email} 的授权码，之后需要重新输入才能自动同步或发信。`
              : ""
          }
          confirmLabel="确认移除"
          danger
          testId="forget-credential-confirm"
          onConfirm={() => {
            if (forgetTarget) {
              void forget(forgetTarget);
              setForgetTarget(null);
            }
          }}
        />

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

  // ---- Master 列表视图 ----
  return (
    <div className="settings-stack acct-master" data-testid="account-master-list">
      <div className="settings-block">
        <div className="settings-list-head">
          <h4 className="settings-group-label">已连接账户（{accounts.length}）</h4>
          <button type="button" className="settings-add-btn" onClick={onAddAccount}>
            <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>添加账户</span>
          </button>
        </div>

        <section className="settings-group">
          <ul className="acct-master-list" aria-label="已连接账户">
            {accounts.map((account) => {
              const hue = avatarHue(account.email);
              const display = getAccountDisplayText(account);
              const status = getAccountStatus(account);
              const active = selectedId === account.id;
              return (
                <li
                  key={account.id}
                  className={active ? "acct-master-item acct-master-item-active" : "acct-master-item"}
                  data-testid="account-item"
                >
                  <button
                    ref={(el) => {
                      rowRefs.current[account.id] = el;
                    }}
                    type="button"
                    className="acct-master-row"
                    aria-label={account.email}
                    title={status.detail ? `${status.label}：${status.detail}` : undefined}
                    onClick={() => handleOpenDetail(account)}
                  >
                    <span
                      className="acct-master-avatar"
                      aria-hidden="true"
                      style={{
                        background: `var(--avatar-${hue}-bg)`,
                        color: `var(--avatar-${hue}-ink)`,
                      }}
                    >
                      {avatarInitial(display.primary)}
                    </span>

                    <span className="acct-master-copy">
                      <span className="acct-master-primary">{display.primary}</span>
                      {display.secondary && (
                        <span className="acct-master-secondary">{display.secondary}</span>
                      )}
                    </span>

                    <span
                      className={`acct-master-status acct-status-${status.tone}`}
                      data-testid={`account-status-${account.id}`}
                    >
                      <StatusGlyph status={status} size={13} />
                      <span className="acct-master-status-text">{status.label}</span>
                    </span>

                    <ChevronRight
                      size={16}
                      strokeWidth={2}
                      className="acct-master-chevron"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}

export default AccountList;
