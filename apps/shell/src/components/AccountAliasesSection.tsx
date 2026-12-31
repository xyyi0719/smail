import { useEffect, useState } from "react";
import { Plus, Trash2 } from "./icons";
import {
  loadAliasesForAccount,
  saveAliasesForAccount,
  type AliasStatus,
  type EmailAlias,
} from "../preferences";

const STATUS_LABELS: Record<AliasStatus, string> = {
  send_receive: "可收发",
  forward_only: "仅转收",
  unverified: "未验证",
};

/**
 * 账号详情内嵌的「替身地址 / 别名」管理区块（#29）。
 * 区分「可收发 / 仅转收 / 未验证」，不允许任意冒充未授权地址发信，回复时自动沿用原收件身份。
 */
export default function AccountAliasesSection({
  accountId,
  primaryEmail,
}: {
  accountId: string;
  primaryEmail: string;
}) {
  const [aliases, setAliases] = useState<EmailAlias[]>(() =>
    loadAliasesForAccount(accountId),
  );
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [signature, setSignature] = useState("");
  const [status, setStatus] = useState<AliasStatus>("send_receive");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAliases(loadAliasesForAccount(accountId));
    setError(null);
  }, [accountId]);

  const commit = (next: EmailAlias[]) => {
    setAliases(next);
    saveAliasesForAccount(accountId, next);
  };

  const handleAdd = () => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("请输入有效的替身邮箱地址。");
      return;
    }
    if (cleanEmail === primaryEmail.trim().toLowerCase()) {
      setError("该地址已是主邮箱，无需重复添加为替身别名。");
      return;
    }
    if (aliases.some((a) => a.email.toLowerCase() === cleanEmail)) {
      setError("该替身地址已存在。");
      return;
    }
    setError(null);
    const next: EmailAlias[] = [
      ...aliases,
      {
        id: `alias-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        accountId,
        email: cleanEmail,
        displayName: displayName.trim(),
        signature: signature.trim(),
        status,
        isDefault: false,
      },
    ];
    commit(next);
    setEmail("");
    setDisplayName("");
    setSignature("");
    setStatus("send_receive");
  };

  const handleToggleDefault = (id: string) => {
    const target = aliases.find((a) => a.id === id);
    if (!target || target.status !== "send_receive") return;
    commit(
      aliases.map((a) => ({
        ...a,
        isDefault: a.id === id ? !a.isDefault : false,
      })),
    );
  };

  const handleRemove = (id: string) => {
    commit(aliases.filter((a) => a.id !== id));
  };

  return (
    <div className="settings-block" data-testid="account-aliases-section">
      <h4 className="settings-group-label">替身地址与发件别名</h4>
      <section className="settings-group">
        <div className="settings-action-row settings-action-row-stack">
          <div className="settings-row-copy">
            <div className="settings-row-title">已授权替身地址（{aliases.length}）</div>
            <div className="settings-row-desc">
              仅添加服务商已授权的别名；回复寄给替身地址的来信时自动沿用该身份，若别名仅转收或未验证将暂停发送并提醒，绝不静默改用主邮箱。普通别名不承诺隐藏邮件头中的所有真实信息。
            </div>

            {aliases.length > 0 && (
              <ul className="ai-client-list" data-testid="alias-list">
                {aliases.map((a) => (
                  <li key={a.id} className="ai-client-item">
                    <span>
                      <strong>{a.displayName ? `${a.displayName} <${a.email}>` : a.email}</strong>
                      {" · "}
                      {STATUS_LABELS[a.status]}
                      {a.isDefault ? " · 默认发件身份" : ""}
                    </span>
                    <div className="att-center-actions">
                      {a.status === "send_receive" && (
                        <button
                          type="button"
                          className="vault-secondary-btn"
                          onClick={() => handleToggleDefault(a.id)}
                        >
                          {a.isDefault ? "取消默认" : "设为默认"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="vault-secondary-btn"
                        aria-label={`删除别名 ${a.email}`}
                        onClick={() => handleRemove(a.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        删除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="ai-form-grid">
              <div className="ai-inline-row">
                <input
                  type="email"
                  className="settings-input"
                  aria-label="替身邮箱地址"
                  data-testid="alias-email-input"
                  placeholder="服务商已授权别名，如 shop@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input
                  type="text"
                  className="settings-input"
                  aria-label="别名显示名"
                  data-testid="alias-display-name-input"
                  placeholder="显示名（可选）"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
              <div className="ai-inline-row">
                <select
                  className="settings-select"
                  aria-label="别名状态"
                  data-testid="alias-status-select"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as AliasStatus)}
                >
                  <option value="send_receive">可收发（已授权发信）</option>
                  <option value="forward_only">仅转收（不可发信）</option>
                  <option value="unverified">未验证（暂停发信）</option>
                </select>
                <input
                  type="text"
                  className="settings-input"
                  aria-label="别名签名"
                  placeholder="专属签名（可选）"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                />
                <button
                  type="button"
                  className="vault-primary-btn"
                  data-testid="alias-add-btn"
                  onClick={handleAdd}
                >
                  <Plus size={13} aria-hidden="true" />
                  添加别名
                </button>
              </div>
              {error && (
                <div className="settings-row-desc" style={{ color: "var(--danger)" }}>
                  {error}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
