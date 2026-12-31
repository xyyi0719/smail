import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Copy,
  Globe,
  Info,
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
    subtitle: "",
    icon: Info,
  },
];

const CHANGELOG_ENTRIES: Array<{ version: string; items: string[] }> = [
  {
    version: "0.4.1",
    items: [
      "更换微笑折痕蓝点版新 Logo，全端图标统一更新",
      "修复内联签名图片（cid / data:image）与字体样式显示",
      "Windows 安装程序默认简体中文，优先安装到非系统盘（D:/E:）",
      "关于页支持从 GitHub 检查更新并一键静默更新",
    ],
  },
  {
    version: "0.4.0",
    items: [
      "左侧栏升级为「写信 / 收信」双按钮，支持指针拖拽自定义文件夹顺序",
      "新增跨文件夹「星标邮件」视图与网页表格样式修复",
      "新增品牌域名 Logo 头像缓存、WebDAV 一键同步与代理设置",
    ],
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
  const [expandedChangelog, setExpandedChangelog] = useState<string>("0.4.1");
  const [aboutDrawer, setAboutDrawer] = useState<"privacy" | "diagnostics" | null>(null);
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
                {currentTab.subtitle && (
                  <p className="settings-subtitle">{currentTab.subtitle}</p>
                )}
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
                  <div className="about-clean" data-testid="about-panel">
                    <div className="about-clean-hero">
                      <img
                        src="/favicon.svg"
                        alt="Smail"
                        className="about-clean-logo"
                        width={60}
                        height={60}
                      />
                      <h3 className="about-clean-name">{info?.name || "Smail"}</h3>
                      <p className="about-clean-tagline">
                        把几个邮箱放在一起，安静地读信、写信。
                      </p>
                      <p className="about-clean-version tabular" data-testid="about-version">
                        版本 {info?.version ?? "—"}
                      </p>
                    </div>

                    <UpdatePanel currentVersion={info?.version} />

                    <section className="about-changelog" aria-label="更新日志">
                      <h4 className="about-section-title">更新日志</h4>
                      <div className="about-changelog-list">
                        {CHANGELOG_ENTRIES.map((entry) => {
                          const openEntry = expandedChangelog === entry.version;
                          const isCurrent = info?.version === entry.version;
                          return (
                            <div key={entry.version} className="about-changelog-item">
                              <button
                                type="button"
                                className="about-changelog-toggle"
                                aria-expanded={openEntry}
                                onClick={() =>
                                  setExpandedChangelog(openEntry ? "" : entry.version)
                                }
                              >
                                <span className="about-changelog-ver tabular">
                                  {entry.version}
                                </span>
                                {isCurrent && (
                                  <span className="about-changelog-current">当前版本</span>
                                )}
                                <span className="about-changelog-chevron" aria-hidden="true">
                                  {openEntry ? (
                                    <ChevronDown size={14} strokeWidth={2} />
                                  ) : (
                                    <ChevronRight size={14} strokeWidth={2} />
                                  )}
                                </span>
                              </button>
                              {openEntry && (
                                <ul className="about-changelog-bullets">
                                  {entry.items.map((text) => (
                                    <li key={text}>{text}</li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>

                    <div className="about-footer-links">
                      <button
                        type="button"
                        className="about-text-link"
                        onClick={() =>
                          void openUrl("https://github.com/xyyi0719/smail/issues").catch(
                            () => undefined,
                          )
                        }
                      >
                        反馈问题
                      </button>
                      <span className="about-link-sep" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        className="about-text-link"
                        aria-expanded={aboutDrawer === "privacy"}
                        onClick={() =>
                          setAboutDrawer((prev) => (prev === "privacy" ? null : "privacy"))
                        }
                      >
                        隐私说明
                      </button>
                      <span className="about-link-sep" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        className="about-text-link"
                        aria-expanded={aboutDrawer === "diagnostics"}
                        onClick={() =>
                          setAboutDrawer((prev) =>
                            prev === "diagnostics" ? null : "diagnostics",
                          )
                        }
                      >
                        诊断信息
                      </button>
                    </div>

                    {aboutDrawer === "privacy" && (
                      <section className="about-drawer" data-testid="about-privacy-drawer">
                        <p>
                          你的邮件、附件与全文索引只保存在本机，不经过任何第三方中转服务器。
                        </p>
                        <p>
                          授权码交给系统钥匙串保管；检查更新时只向 GitHub 查询版本号，不会上传你的邮件或账号信息。
                        </p>
                      </section>
                    )}

                    {aboutDrawer === "diagnostics" && (
                      <section className="about-drawer" data-testid="about-diagnostics-drawer">
                        <div className="about-diag-row">
                          <span className="about-diag-key">平台</span>
                          <span className="about-diag-val">{info?.platform ?? "—"}</span>
                        </div>
                        <div className="about-diag-row">
                          <span className="about-diag-key">数据目录</span>
                          <span className="about-diag-val settings-kv-mono">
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
                    )}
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
