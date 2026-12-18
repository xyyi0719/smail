import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CloudUpload, Info, Mail, X } from "lucide-react";
import type { Account, Notice, SyncResult } from "../types";
import AccountList from "./AccountList";
import VaultSyncPanel from "./VaultSyncPanel";

type Tab = "accounts" | "backup" | "about";

const TABS: Array<{ id: Tab; label: string; icon: typeof Mail }> = [
  { id: "accounts", label: "账户", icon: Mail },
  { id: "backup", label: "备份与迁移", icon: CloudUpload },
  { id: "about", label: "关于", icon: Info },
];

/** `app_info` 的返回（与 Rust 侧 `cmd::app_info` 对应）。 */
interface AppInfo {
  name: string;
  version: string;
  platform: string;
  dataDir: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: Account[];
  accountId: string | null;
  onSelectAccount: (account: Account) => void;
  onDeleteAccount: (id: string) => void;
  onSynced: (result: SyncResult) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  /** 账户信息变了（凭据存进 / 删掉、导入备份）之后重新拉一遍账户列表。 */
  onChanged: () => void;
  /** 打开「添加账户」弹层。 */
  onAddAccount: () => void;
}

/**
 * 设置：居中模态，左导航 + 右内容（参考 WaftMail / macOS 系统设置）。
 *
 * ## 为什么是模态
 *
 * 上一版是右侧非模态抽屉（开着还能点列表）。换成模态是因为设置是一个
 * 「整页任务」：左导航 + 多个分区，模态的焦点陷阱与 Esc 才符合预期；
 * 授权码这类输入也不再需要「边看列表边填」。
 *
 * 模态开着时主界面被 Radix 标成 `aria-hidden` 并锁指针——所以
 * 单元测试脚手架**不再默认打开设置**（要操作设置的用例自己调 `openSettings`）。
 */
export default function SettingsModal({
  open,
  onOpenChange,
  accounts,
  accountId,
  onSelectAccount,
  onDeleteAccount,
  onSynced,
  onError,
  onNotice,
  onChanged,
  onAddAccount,
}: Props) {
  const [tab, setTab] = useState<Tab>("accounts");
  const [info, setInfo] = useState<AppInfo | null>(null);

  // 「关于」页要用到版本与数据目录：切到那一页再问后端。
  useEffect(() => {
    if (!open || tab !== "about") return;
    let disposed = false;
    void invoke<AppInfo>("app_info")
      .then((result) => {
        if (!disposed) setInfo(result);
      })
      .catch(() => {
        // 读不到就留空：版本信息不是关键路径，不该弹错误。
      });
    return () => {
      disposed = true;
    };
  }, [open, tab]);

  const title = TABS.find((item) => item.id === tab)?.label ?? "设置";

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content className="settings-modal" aria-describedby={undefined}>
          <nav className="settings-nav" aria-label="设置">
            <div className="settings-nav-list">
              {TABS.map((item) => {
                const Icon = item.icon;
                const active = item.id === tab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={
                      active ? "settings-nav-item settings-nav-item-active" : "settings-nav-item"
                    }
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                  >
                    <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </div>
            <p className="settings-nav-foot">Xremail · {accounts.length} 个账户</p>
          </nav>

          <div className="settings-main">
            <header className="settings-head">
              <Dialog.Title className="settings-title">{title}</Dialog.Title>
              <Dialog.Close className="settings-close" aria-label="关闭设置">
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            </header>

            <div className="settings-body">
              {tab === "accounts" && (
                <AccountList
                  accounts={accounts}
                  selectedId={accountId}
                  onSelect={onSelectAccount}
                  onDelete={onDeleteAccount}
                  onSynced={onSynced}
                  onError={onError}
                  onNotice={onNotice}
                  onChanged={onChanged}
                  onAddAccount={onAddAccount}
                />
              )}

              {tab === "backup" && (
                <section className="settings-card">
                  <h3 className="settings-card-title">备份与迁移</h3>
                  <p className="settings-card-hint">
                    把本机全部账户（含授权码）用主密码加密后传到 WebDAV，换一台机器再取回来。
                    主密码不上传、不保存，忘了就解不开了。
                  </p>
                  <VaultSyncPanel onImported={onChanged} />
                </section>
              )}

              {tab === "about" && (
                <section className="settings-card">
                  <h3 className="settings-card-title">关于 Xremail</h3>
                  <dl className="about-list">
                    <dt>版本</dt>
                    <dd>{info?.version ?? "—"}</dd>
                    <dt>平台</dt>
                    <dd>{info?.platform ?? "—"}</dd>
                    <dt>数据目录</dt>
                    <dd>{info?.dataDir ?? "（应用沙箱内）"}</dd>
                  </dl>
                  <p className="settings-card-hint">
                    邮件正文、附件与搜索索引默认只保存在本机；授权码存在系统钥匙串里，不进应用自己的数据库。
                  </p>
                </section>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
