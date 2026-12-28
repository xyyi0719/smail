import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  CloudUpload,
  Copy,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Mail,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { Account, Notice, ProxySettings, SyncResult } from "../types";
import AccountList from "./AccountList";
import GeneralPanel from "./GeneralPanel";
import ProxyPanel from "./ProxyPanel";
import UpdatePanel from "./UpdatePanel";
import VaultSyncPanel, {
  loadVaultSyncStatus,
  type VaultSyncStatus,
} from "./VaultSyncPanel";

export type SettingsTab = "accounts" | "general" | "network" | "backup" | "about";

const TABS: Array<{
  id: SettingsTab;
  label: string;
  subtitle: string;
  icon: typeof Mail;
}> = [
  {
    id: "accounts",
    label: "账户",
    subtitle: "管理邮箱连接、系统钥匙串授权码与发信签名",
    icon: Mail,
  },
  {
    id: "general",
    label: "通用",
    subtitle: "发件人品牌 Logo、显示偏好与本地图标缓存",
    icon: SlidersHorizontal,
  },
  {
    id: "network",
    label: "网络与代理",
    subtitle: "配置 SOCKS5 / HTTP / HTTPS 代理与按邮箱类型分流",
    icon: Globe,
  },
  {
    id: "backup",
    label: "备份与迁移",
    subtitle: "通过 WebDAV 端到端加密同步多设备账户配置",
    icon: CloudUpload,
  },
  {
    id: "about",
    label: "关于",
    subtitle: "应用版本、本地存储位置与隐私设计",
    icon: Info,
  },
];

interface AppInfo {
  name: string;
  version: string;
  platform: string;
  dataDir: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  accounts: Account[];
  accountId: string | null;
  onSelectAccount: (account: Account) => void;
  onDeleteAccount: (id: string) => void;
  onSynced: (result: SyncResult) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  onChanged: () => void;
  onAddAccount: () => void;
  /** 模态打开期间把全局通知/错误直接挂载在设置内容区顶部，避免被遮罩挡住或被 aria-hidden 隐藏。 */
  feedback?: ReactNode;
}

/**
 * 偏好设置模态（左导航 + 右 Inset-Grouped 内容区）。
 * 支持指定 `initialTab`（如从 0 账户欢迎页直达「备份与迁移」）。
 */
export default function SettingsModal({
  open,
  onOpenChange,
  initialTab = "accounts",
  accounts,
  accountId,
  onSelectAccount,
  onDeleteAccount,
  onSynced,
  onError,
  onNotice,
  onChanged,
  onAddAccount,
  feedback,
}: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [copiedDir, setCopiedDir] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultSyncStatus | null>(() =>
    loadVaultSyncStatus(),
  );
  const [proxyActive, setProxyActive] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setCopiedDir(false);
    setVaultStatus(loadVaultSyncStatus());
    let disposed = false;
    void invoke<ProxySettings>("get_proxy_settings")
      .then((res) => {
        if (!disposed && res) setProxyActive(res.mode !== "off");
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== "about") return;
    let disposed = false;
    void invoke<AppInfo>("app_info")
      .then((result) => {
        if (!disposed) setInfo(result);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open, tab]);

  const currentTab = TABS.find((item) => item.id === tab) ?? TABS[0]!;

  const copyDataDir = async () => {
    if (!info?.dataDir || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(info.dataDir);
      setCopiedDir(true);
      window.setTimeout(() => setCopiedDir(false), 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-modal"
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest(".toast-stack")) {
              event.preventDefault();
            }
          }}
        >
          <nav className="settings-nav" aria-label="设置">
            <div className="settings-brand">
              <span className="settings-brand-mark" aria-hidden="true">
                <Mail size={15} strokeWidth={2.1} />
              </span>
              <span className="settings-brand-text">
                <span className="settings-brand-name">偏好设置</span>
                <span className="settings-brand-sub">Smail</span>
              </span>
            </div>

            <div className="settings-nav-list">
              {TABS.map((item) => {
                const Icon = item.icon;
                const active = item.id === tab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={item.label}
                    className={
                      active
                        ? "settings-nav-item settings-nav-item-active"
                        : "settings-nav-item"
                    }
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                  >
                    <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                    <span className="settings-nav-label">{item.label}</span>
                    {item.id === "accounts" && accounts.length > 0 && (
                      <span className="settings-nav-badge tabular" aria-hidden="true">
                        {accounts.length}
                      </span>
                    )}
                    {item.id === "network" && proxyActive && (
                      <span
                        className="settings-nav-dot"
                        title="已开启网络代理"
                        aria-hidden="true"
                      />
                    )}
                    {item.id === "backup" && vaultStatus && (
                      <span
                        className="settings-nav-dot"
                        title="已配置云端备份"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="settings-nav-foot">
              <ShieldCheck size={13} strokeWidth={2} aria-hidden="true" />
              <span>本地存储 · 钥匙串托管</span>
            </div>
          </nav>

          <div className="settings-main">
            <header className="settings-head">
              <div className="settings-head-copy">
                <Dialog.Title className="settings-title">{currentTab.label}</Dialog.Title>
                <p className="settings-subtitle">{currentTab.subtitle}</p>
              </div>
              <Dialog.Close className="settings-close" aria-label="关闭设置">
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            </header>

            {feedback && <div className="settings-feedback">{feedback}</div>}

            <div className="settings-body">
              <div className="settings-content-inner">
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

                {tab === "general" && <GeneralPanel />}

                {tab === "network" && (
                  <ProxyPanel onStatusChange={setProxyActive} />
                )}

                {tab === "backup" && (
                  <VaultSyncPanel
                    onImported={onChanged}
                    onStatusChange={setVaultStatus}
                  />
                )}

                {tab === "about" && (
                  <div className="settings-stack">
                    <section className="settings-group about-hero-card">
                      <div className="about-hero">
                        <span className="about-hero-mark" aria-hidden="true">
                          <Mail size={22} strokeWidth={1.9} />
                        </span>
                        <div className="about-hero-copy">
                          <div className="about-hero-title-row">
                            <h3 className="about-hero-name">{info?.name || "Smail"}</h3>
                            <span className="settings-pill settings-pill-neutral tabular">
                              v{info?.version ?? "—"}
                            </span>
                          </div>
                          <p className="about-hero-desc">
                            安静、本地优先的跨平台桌面邮件客户端
                          </p>
                        </div>
                      </div>
                    </section>

                    <UpdatePanel currentVersion={info?.version} />

                    <div className="settings-block">
                      <h4 className="settings-group-label">运行环境</h4>
                      <section className="settings-group">
                        <div className="settings-kv-row">
                          <span className="settings-kv-key">版本</span>
                          <span className="settings-kv-val tabular">{info?.version ?? "—"}</span>
                        </div>
                        <div className="settings-kv-row">
                          <span className="settings-kv-key">平台</span>
                          <span className="settings-kv-val">{info?.platform ?? "—"}</span>
                        </div>
                        <div className="settings-kv-row">
                          <span className="settings-kv-key">数据目录</span>
                          <span className="settings-kv-val settings-kv-mono">
                            <span>{info?.dataDir ?? "（应用沙箱内）"}</span>
                            {info?.dataDir && (
                              <button
                                type="button"
                                className="settings-inline-icon-btn"
                                aria-label="复制数据目录路径"
                                title={copiedDir ? "已复制" : "复制路径"}
                                onClick={() => void copyDataDir()}
                              >
                                {copiedDir ? (
                                  <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                                ) : (
                                  <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
                                )}
                              </button>
                            )}
                          </span>
                        </div>
                      </section>
                    </div>

                    <div className="settings-block">
                      <h4 className="settings-group-label">安全与隐私设计</h4>
                      <section className="settings-group">
                        <div className="settings-feature-row">
                          <span className="settings-row-icon settings-row-icon-brand" aria-hidden="true">
                            <HardDrive size={15} strokeWidth={1.9} />
                          </span>
                          <div className="settings-row-copy">
                            <div className="settings-row-title">数据仅保存在本机</div>
                            <div className="settings-row-desc">
                              邮件正文、附件与全文搜索索引默认落在本机数据库，不经任何中转服务器。
                            </div>
                          </div>
                        </div>
                        <div className="settings-feature-row">
                          <span className="settings-row-icon settings-row-icon-ok" aria-hidden="true">
                            <KeyRound size={15} strokeWidth={1.9} />
                          </span>
                          <div className="settings-row-copy">
                            <div className="settings-row-title">凭据托管于系统钥匙串</div>
                            <div className="settings-row-desc">
                              客户端授权码与 DKIM 私钥由操作系统安全凭据库保存，不写入应用数据库。
                            </div>
                          </div>
                        </div>
                        <div className="settings-feature-row">
                          <span className="settings-row-icon settings-row-icon-neutral" aria-hidden="true">
                            <ShieldCheck size={15} strokeWidth={1.9} />
                          </span>
                          <div className="settings-row-copy">
                            <div className="settings-row-title">HTML 邮件默认沙箱隔离</div>
                            <div className="settings-row-desc">
                              禁用脚本执行并拦截远程追踪图片，按需手动放行外部资源。
                            </div>
                          </div>
                        </div>
                      </section>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
