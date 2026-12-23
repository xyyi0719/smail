import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronRight, Copy, FileKey2 } from "lucide-react";
import type { Account, DkimConfig, Notice } from "../types";
import "./DkimPanel.css";

interface Props {
  account: Account;
  onNotice: (notice: Notice) => void;
}

/**
 * 账户的 DKIM 配置面板（对应命令 `get_dkim_config` / `set_dkim_config` / `clear_dkim_config`）。
 *
 * ## 私钥只进不出
 *
 * - 私钥输入框是 `type="password"`，保存成功后立刻清空；
 * - `get_dkim_config` 返回值里不包含私钥，已配置时只显示 selector@domain 与 DNS TXT 记录。
 */
function DkimPanel({ account, onNotice }: Props) {
  const [config, setConfig] = useState<DkimConfig | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [selector, setSelector] = useState("");
  const [domain, setDomain] = useState("");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedDns, setCopiedDns] = useState(false);

  const load = useCallback(async () => {
    try {
      const current = await invoke<DkimConfig | null>("get_dkim_config", {
        accountId: account.id,
      });
      setConfig(current);
      if (current) {
        setSelector(current.selector);
        setDomain(current.domain);
      } else {
        setSelector("");
        setDomain("");
      }
    } catch (e) {
      onNotice({ kind: "error", text: `读取 DKIM 配置失败：${String(e)}` });
    } finally {
      setLoaded(true);
    }
  }, [account.id, onNotice]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const saved = await invoke<DkimConfig>("set_dkim_config", {
        accountId: account.id,
        selector: selector.trim(),
        domain: domain.trim(),
        privateKeyPem,
      });
      setConfig(saved);
      // 私钥已写入系统钥匙串，立刻清空组件内明文。
      setPrivateKeyPem("");
      onNotice({
        kind: "ok",
        text: `DKIM 已配置：${saved.selector}@${saved.domain}`,
      });
    } catch (e) {
      onNotice({ kind: "error", text: `保存 DKIM 配置失败：${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await invoke<boolean>("clear_dkim_config", { accountId: account.id });
      setConfig(null);
      setSelector("");
      setDomain("");
      setPrivateKeyPem("");
      onNotice({ kind: "info", text: "已清除 DKIM 配置，发信不再签名" });
    } catch (e) {
      onNotice({ kind: "error", text: `清除 DKIM 配置失败：${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const copyRecord = async () => {
    if (!config?.dnsRecord || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(config.dnsRecord);
      setCopiedDns(true);
      window.setTimeout(() => setCopiedDns(false), 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  // 首次加载完成之前不渲染，避免闪烁「未配置」。
  if (!loaded) {
    return null;
  }

  return (
    <section className="settings-group dkim-panel">
      <details className="dkim-details">
        <summary className="dkim-summary">
          <span
            className={
              config !== null
                ? "settings-row-icon settings-row-icon-ok"
                : "settings-row-icon settings-row-icon-neutral"
            }
            aria-hidden="true"
          >
            <FileKey2 size={15} strokeWidth={1.9} />
          </span>

          <span className="dkim-summary-copy">
            <span className="dkim-summary-top">
              <span className="dkim-summary-title">自定义域名发信签名</span>
              <span
                className={
                  config !== null
                    ? "settings-pill settings-pill-ok"
                    : "settings-pill settings-pill-neutral"
                }
              >
                {config !== null ? "已启用" : "未配置"}
              </span>
            </span>
            <span className="dkim-status" data-testid="dkim-status">
              {config === null
                ? "DKIM：未配置（发出的邮件不带签名）"
                : `DKIM：已配置 ${config.selector}@${config.domain}（${config.headerAlg}）`}
            </span>
          </span>

          <span className="dkim-summary-right">
            <span className="dkim-summary-cta">配置 DKIM 签名</span>
            <ChevronRight size={15} strokeWidth={2} className="dkim-chevron" aria-hidden="true" />
          </span>
        </summary>

        <div className="dkim-body">
          {config !== null && config.dnsName !== null && (
            <div className="dkim-dns" data-testid="dkim-dns">
              <div className="dkim-dns-head">
                <span>
                  DNS TXT 记录名：<code>{config.dnsName}</code>
                </span>
                {config.dnsRecord && (
                  <button
                    type="button"
                    className="dkim-copy-btn"
                    onClick={() => void copyRecord()}
                  >
                    {copiedDns ? (
                      <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                    ) : (
                      <Copy size={12} strokeWidth={2} aria-hidden="true" />
                    )}
                    {copiedDns ? "已复制" : "复制记录"}
                  </button>
                )}
              </div>
              <code className="dkim-record">{config.dnsRecord}</code>
            </div>
          )}

          <div className="dkim-grid">
            <div className="dkim-field">
              <label className="dkim-label" htmlFor={`dkim-selector-${account.id}`}>
                选择器（<code>&lt;selector&gt;._domainkey</code>）
              </label>
              <input
                id={`dkim-selector-${account.id}`}
                type="text"
                className="sync-input"
                value={selector}
                autoComplete="off"
                onChange={(e) => setSelector(e.target.value)}
                placeholder="例如 default"
              />
            </div>

            <div className="dkim-field">
              <label className="dkim-label" htmlFor={`dkim-domain-${account.id}`}>
                签名域名（<code>d=</code>）
              </label>
              <input
                id={`dkim-domain-${account.id}`}
                type="text"
                className="sync-input"
                value={domain}
                autoComplete="off"
                onChange={(e) => setDomain(e.target.value)}
                placeholder="例如 example.com"
              />
            </div>
          </div>

          <div className="dkim-field">
            <label className="dkim-label" htmlFor={`dkim-key-${account.id}`}>
              私钥 PEM（PKCS#8 或 PKCS#1，未加密；仅存入系统钥匙串）
            </label>
            <input
              id={`dkim-key-${account.id}`}
              type="password"
              className="sync-input dkim-key"
              value={privateKeyPem}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setPrivateKeyPem(e.target.value)}
              placeholder="-----BEGIN PRIVATE KEY-----"
            />
          </div>

          <div className="dkim-actions">
            <button
              type="button"
              className="account-save-dkim"
              disabled={
                busy ||
                selector.trim() === "" ||
                domain.trim() === "" ||
                (privateKeyPem.trim() === "" && config === null)
              }
              onClick={() => void save()}
            >
              {busy ? "保存中…" : config === null ? "保存 DKIM 配置" : "更新 DKIM 配置"}
            </button>
            {config !== null && (
              <button
                type="button"
                className="account-clear-dkim"
                disabled={busy}
                onClick={() => void clear()}
              >
                清除 DKIM 配置
              </button>
            )}
          </div>

          {config !== null && (
            <p className="sync-hint">
              只想更换选择器或域名？留空私钥直接更新即可，系统钥匙串中的私钥不会被改动。
            </p>
          )}
        </div>
      </details>
    </section>
  );
}

export default DkimPanel;
