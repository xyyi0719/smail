import { useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { KeyRound, RefreshCw } from "lucide-react";
import type { Account, Notice, SyncResult } from "../types";

interface Props {
  account: Account;
  onSynced: (result: SyncResult, accountId?: string) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  /** 账户信息变了（凭据存进 / 删掉）之后重新拉一遍账户列表。 */
  onChanged: () => void;
  /** 由详情页统一展示「立即同步」主按钮时，隐藏行内重复的同步按钮。 */
  hideSyncButton?: boolean;
  /** 受控授权码输入值（与详情页「立即同步」共享一次性的内存态凭据）。 */
  credentialValue?: string;
  onCredentialChange?: (value: string) => void;
  /** 受控「刚用于本次同步的授权码」状态。 */
  lastCredentialValue?: string;
  onLastCredentialChange?: (value: string) => void;
  /** 保存成功后的可选回调（如收起更换授权码输入框）。 */
  onSaved?: () => void;
  /** 点击取消时的可选回调（仅在已有凭据并主动点击更换时出现）。 */
  onCancel?: () => void;
  /** 外部输入框 ref（如点击「重新登录 / 填写授权码」时聚焦）。 */
  inputRef?: RefObject<HTMLInputElement | null>;
}

/**
 * 同步与授权码子行：填授权码 → 立即同步或存入系统钥匙串。
 *
 * ## 凭据默认不落盘
 *
 * 授权码默认只在**这次同步**里用，用完即弃（只驻留内存）。
 * 显式点「保存授权码」后交给操作系统的钥匙串，不写进应用自己的数据库（SECURITY §2.1）。
 */
function SyncPanel({
  account,
  onSynced,
  onError,
  onNotice,
  onChanged,
  hideSyncButton = false,
  credentialValue,
  onCredentialChange,
  lastCredentialValue,
  onLastCredentialChange,
  onSaved,
  onCancel,
  inputRef,
}: Props) {
  const [innerCredential, setInnerCredential] = useState("");
  /**
   * 刚用过的那次授权码。
   * 同步成功后输入框会清空，另留一份在内存里方便用户随后一键存入系统钥匙串。
   */
  const [innerLastCredential, setInnerLastCredential] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);

  const credential = credentialValue ?? innerCredential;
  const lastCredential = lastCredentialValue ?? innerLastCredential;

  const setCredential = (value: string) => {
    if (onCredentialChange) onCredentialChange(value);
    else setInnerCredential(value);
  };

  const setLastCredential = (value: string) => {
    if (onLastCredentialChange) onLastCredentialChange(value);
    else setInnerLastCredential(value);
  };

  const run = async () => {
    setBusy(true);
    try {
      const result = await invoke<SyncResult>("sync_account", {
        accountId: account.id,
        // 输入框为空 ⇒ 传 null，后端从系统钥匙串读取已保存的授权码。
        credential: credential.trim() === "" ? null : credential,
      });
      setLastCredential(credential);
      setCredential("");
      onSynced(result, account.id);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const value = credential.trim() !== "" ? credential.trim() : lastCredential;
    if (value === "") {
      return;
    }
    setSaving(true);
    try {
      await invoke<void>("save_credential", {
        accountId: account.id,
        credential: value,
      });
      // 存完了立刻清空内存中的明文。
      setCredential("");
      setLastCredential("");
      onNotice({
        kind: "ok",
        text: "授权码已保存到系统凭据库，以后不用再输",
      });
      onChanged();
      onSaved?.();
    } catch (e) {
      const msg = String(e);
      onNotice({
        kind: "error",
        text: msg.startsWith("保存授权码失败") ? msg : `保存授权码失败：${msg}`,
      });
    } finally {
      setSaving(false);
    }
  };

  const hasSaved = account.secretRef !== null;
  const canSync = !busy && (credential.trim().length > 0 || hasSaved);
  const canSave = !busy && !saving && (credential.trim() !== "" || lastCredential !== "");

  return (
    <div className="sync-panel">
      <div className="sync-label-row">
        <label className="sync-label" htmlFor={`cred-${account.id}`}>
          IMAP 授权码
        </label>
        <span className="sync-label-note">默认仅本次同步有效，保存后写入系统钥匙串</span>
      </div>

      <div className="sync-control-row">
        <input
          ref={inputRef}
          id={`cred-${account.id}`}
          type="password"
          className="sync-input"
          value={credential}
          autoComplete="off"
          onChange={(e) => setCredential(e.target.value)}
          placeholder={hasSaved ? "输入新的客户端授权码" : "输入客户端授权码（如 16 位授权码）"}
        />
        <div className="sync-actions">
          {!hideSyncButton && (
            <button
              type="button"
              className="account-sync"
              disabled={!canSync}
              onClick={() => void run()}
            >
              <RefreshCw
                size={13}
                strokeWidth={2.1}
                aria-hidden="true"
                className={busy ? "spin" : undefined}
              />
              {busy ? "同步中…" : "同步"}
            </button>
          )}
          <button
            type="button"
            className="account-save-credential"
            aria-label="保存授权码到系统凭据库"
            title="保存授权码到系统凭据库（以后不用再输）"
            disabled={!canSave}
            onClick={() => void save()}
          >
            <KeyRound size={13} strokeWidth={2} aria-hidden="true" />
            {saving ? "保存中…" : "保存授权码"}
          </button>
          {onCancel && (
            <button
              type="button"
              className="settings-row-action acct-inline-cancel"
              disabled={saving}
              onClick={() => {
                setCredential("");
                setLastCredential("");
                onCancel();
              }}
            >
              取消
            </button>
          )}
        </div>
      </div>

      {lastCredential !== "" && credential.trim() === "" && (
        <p className="sync-hint">
          刚用该授权码同步成功——点击「保存授权码」可存入系统钥匙串，之后无需重复输入。
        </p>
      )}
    </div>
  );
}

export default SyncPanel;
