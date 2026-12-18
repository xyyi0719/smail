import { invoke } from "@tauri-apps/api/core";
import { Plus } from "lucide-react";
import type { Account, Notice, SyncResult } from "../types";
import { PROVIDER_LABELS, SYNC_MODE_LABELS, TLS_LABELS } from "../types";
import { avatarHue } from "../avatar";
import SyncPanel from "./SyncPanel";
import DkimPanel from "./DkimPanel";

interface Props {
  accounts: Account[];
  /** 当前选中的账户（App 里的 accountId）；找不到就退回第一个。 */
  selectedId: string | null;
  onSelect: (account: Account) => void;
  onDelete: (id: string) => void;
  onSynced: (result: SyncResult) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  /** 账户信息变了（凭据存进 / 删掉）之后重新拉一遍账户列表。 */
  onChanged: () => void;
  /** 打开「添加账户」弹层。 */
  onAddAccount: () => void;
}

/**
 * 设置里的「账户」页：**账户列表 + 选中账户的详情**（主从式）。
 *
 * 上一版把每个账户的授权码、同步、DKIM、删除全堆在一张卡里，账户一多
 * 就要滚很久。现在列表只放「谁」与「凭据状态」，选中谁，下面就显示谁的
 * 服务器、授权码与签名配置——与 WaftMail / 系统设置的「左选右配」一致。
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
  const selected = accounts.find((account) => account.id === selectedId) ?? accounts[0] ?? null;

  /**
   * 从系统凭据库里删掉这个账户的授权码。
   *
   * 删完要重新拉账户列表：`secretRef` 变了，「凭据已保存」得变成「未保存授权码」。
   */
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
      onNotice({ kind: "error", text: `忘记凭据失败：${String(e)}` });
    }
  };

  return (
    <div>
      <div className="settings-list-head">
        <p className="settings-card-hint">{accounts.length} 个账户</p>
        <button type="button" className="btn-primary" onClick={onAddAccount}>
          <Plus size={15} strokeWidth={2.2} aria-hidden="true" />
          添加账户
        </button>
      </div>

      {accounts.length === 0 ? (
        <p className="settings-empty">还没有账户。点右上角「添加账户」开始。</p>
      ) : (
        <ul className="account-list">
          {accounts.map((account) => {
            const active = selected?.id === account.id;
            return (
              <li
                key={account.id}
                className={active ? "account-item account-item-active" : "account-item"}
                data-testid="account-item"
              >
                <button
                  type="button"
                  className="account-row"
                  // 无障碍名就是邮箱本身：测试与读屏都靠它定位这一行。
                  aria-label={account.email}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(account)}
                >
                  <span
                    className="account-dot"
                    aria-hidden="true"
                    style={{ background: `var(--avatar-${avatarHue(account.email)}-ink)` }}
                  />
                  <span className="account-row-main">
                    <span className="account-email">{account.email}</span>
                    <span className="account-row-sub">
                      {PROVIDER_LABELS[account.provider] ?? account.provider} ·{" "}
                      {account.secretRef === null ? "未保存授权码" : "凭据已保存"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selected && (
        <section className="settings-card account-card">
          <header className="account-card-head">
            <div>
              <h3 className="account-card-title">{selected.email}</h3>
              <p className="account-card-sub">
                {PROVIDER_LABELS[selected.provider] ?? selected.provider} · 用户名{" "}
                {selected.username}
              </p>
            </div>
            <button
              type="button"
              className="btn-ghost btn-danger"
              onClick={() => onDelete(selected.id)}
            >
              删除账户
            </button>
          </header>

          <dl className="account-servers">
            <dt>IMAP</dt>
            <dd>
              {selected.server.imapHost}:{selected.server.imapPort}（
              {TLS_LABELS[selected.server.imapTls]}）
            </dd>
            <dt>SMTP</dt>
            <dd>
              {selected.server.smtpHost}:{selected.server.smtpPort}（
              {TLS_LABELS[selected.server.smtpTls]}）
            </dd>
            <dt>同步</dt>
            <dd>
              {SYNC_MODE_LABELS[selected.syncMode]}
              {selected.syncMode === "poll" ? ` · 每 ${selected.pollIntervalSecs} 秒` : ""}
            </dd>
          </dl>

          <div>
            <h4 className="account-section-title">授权码</h4>
            <SyncPanel
              account={selected}
              onSynced={onSynced}
              onError={onError}
              onNotice={onNotice}
              onChanged={onChanged}
            />
            {selected.secretRef !== null && (
              <button
                type="button"
                className="btn-ghost account-forget"
                onClick={() => void forget(selected)}
              >
                忘记凭据
              </button>
            )}
          </div>

          <div>
            <h4 className="account-section-title">邮件签名（DKIM）</h4>
            <DkimPanel account={selected} onNotice={onNotice} />
          </div>
        </section>
      )}
    </div>
  );
}

export default AccountList;
