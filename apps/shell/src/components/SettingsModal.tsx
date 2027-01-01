import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Copy,
  Globe,
  HardDrive,
  Info,
  LayoutGrid,
  Mail,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Users,
  X,
} from "./icons";
import type { Account, Notice, ProxySettings, SyncResult, SyncState } from "../types";
import AccountList from "./AccountList";
import ContactsPanel from "./ContactsPanel";
import AiSettingsPanel from "./AiSettingsPanel";
import GeneralPanel from "./GeneralPanel";
import NotificationsPanel from "./NotificationsPanel";
import ProxyPanel from "./ProxyPanel";
import StoragePanel from "./StoragePanel";
import { MANUAL_URL } from "./OnboardingGuide";
import UpdatePanel from "./UpdatePanel";
import VaultSyncPanel, {
  loadVaultSyncStatus,
  type VaultSyncStatus,
} from "./VaultSyncPanel";

export type SettingsTab =
  | "accounts"
  | "general"
  | "notifications"
  | "ai"
  | "contacts"
  | "network"
  | "backup"
  | "storage"
  | "about";

const TABS: Array<{
  id: SettingsTab;
  label: string;
  subtitle: string;
  keywords: string;
  icon: typeof Mail;
}> = [
  {
    id: "accounts",
    label: "账户",
    subtitle: "管理邮箱连接、系统钥匙串授权码、发信签名与替身别名",
    keywords: "账户 邮箱 授权码 签名 同步 imap smtp dkim 别名 替身 alias 发件身份",
    icon: Mail,
  },
  {
    id: "general",
    label: "通用",
    subtitle: "外观主题、启动页、窗口行为、应用锁、实时状态与阅读偏好",
    keywords:
      "通用 外观 主题 深色 浅色 字体 密度 延迟发送 撤回 头像 logo 启动页 托盘 退出 开机自启 时间格式 隐私 应用锁 锁定 touch id 灵动岛 菜单栏",
    icon: SlidersHorizontal,
  },
  {
    id: "notifications",
    label: "通知",
    subtitle: "按账号提醒、VIP 重要联系人、跨夜勿扰与锁屏隐私",
    keywords: "通知 提醒 vip 勿扰 免打扰 静音 dnd 角标 锁屏 摘要",
    icon: Bell,
  },
  {
    id: "ai",
    label: "MCP 与 AI",
    subtitle: "独立管理本地 MCP 工具接入，以及 AI 助手、今日简报与模型来源",
    keywords: "mcp ai agent cli codex claude api 模型 简报 今日简报 分类 工具接入 总开关",
    icon: Sparkle,
  },
  {
    id: "contacts",
    label: "通讯录",
    subtitle: "管理常用联系人与分组，写信时自动联想收件人",
    keywords: "通讯录 联系人 地址簿 分组 收件人",
    icon: Users,
  },
  {
    id: "network",
    label: "网络与代理",
    subtitle: "配置 SOCKS5 / HTTP / HTTPS 代理与按邮箱类型分流",
    keywords: "网络 代理 socks5 http https gmail 代理服务器",
    icon: Globe,
  },
  {
    id: "backup",
    label: "备份与迁移",
    subtitle: "通过 WebDAV 端到端加密同步账户，并支持 EML / MBOX 历史邮件导入导出",
    keywords: "备份 迁移 webdav 坚果云 同步 加密 eml mbox 导入 导出 归档 历史邮件",
    icon: CloudUpload,
  },
  {
    id: "storage",
    label: "用量与存储",
    subtitle: "分开查看邮箱服务器容量、本机缓存占用与 AI 用量统计",
    keywords: "用量 存储 空间 缓存 附件 清理 容量 配额 ai用量 token",
    icon: HardDrive,
  },
  {
    id: "about",
    label: "关于",
    subtitle: "版本信息、在线更新、隐私说明与诊断日志",
    keywords: "关于 版本 更新 检查更新 日志 隐私 诊断",
    icon: Info,
  },
];

const MOBILE_MENU_GROUPS: Array<{ title: string; ids: SettingsTab[] }> = [
  { title: "账号与通讯", ids: ["accounts", "contacts"] },
  { title: "外观与智能", ids: ["general", "notifications", "ai"] },
  { title: "连接与数据", ids: ["network", "backup", "storage"] },
  { title: "应用信息", ids: ["about"] },
];

const CHANGELOG_ENTRIES: Array<{ version: string; items: string[] }> = [
  {
    version: "0.5.1",
    items: [
      "重构「MCP 与 AI」设置页为两个独立总开关（MCP 置前、AI 置后，互不影响），并将「今日简报」归入 AI 总开关下；代理、勿扰、应用锁等关闭时自动收起下级配置",
      "修复「所有收件箱」与「星标邮件」按 UID 排序导致老邮件排前的 Bug，统一按收发时间倒序排列",
      "新增内置 S Agent 跨邮箱查信/分级审批、自动每日简报与收件箱置顶卡片、智能匹配添加邮箱、独立写信窗放回右栏与全站右上角浮层提示",
      "修复混合 UTF-8 / GBK 及多字节拆分邮件头乱码，优化系统钥匙串缓存/单飞与 Touch ID 优先验证",
      "升级移动端体验：支持安卓原生返回键栈、两级设置导航（一级保留底栏）、左右滑屏切页、自定义底部选择器并优化移动端应用图标左右留白",
      "精简发布产物：Windows 统一提供单一中文安装向导、移除冗余 .sig 附件展示，并新增 Android ARMv8 / ARMv7 独立包",
    ],
  },
  {
    version: "0.5.0",
    items: [
      "全新统一 Phosphor 图标体系与原生液态玻璃 / Mica 窗口材质，支持 5 套强调色、简繁英多语言（联动原生菜单与托盘）及星标 / 红旗样式切换",
      "新增 AI 生态与安全边界：支持本机 Agent CLI、自定义 OpenAI 兼容 API、仅限本机的本地 MCP 服务、AI 助手侧栏、今日简报与邮件智能分类，并提供独立 AI 总开关",
      "新增桌面多窗口（独立读信 / 独立写信）、跨窗口离开自动锁定（Touch ID / 系统验证 / 口令）、邮箱替身地址管理与防静默回退保护",
      "新增 EML / MBOX 历史邮件本地归档导入导出、三段式用量与存储统计（含本机缓存清理与 AI 用量统计）、偏好设置全局搜索、自定义启动页与关闭窗口行为",
      "增强效率管理：待办时间桶与 .ics 导出、自动回复过滤、滚动时间视图、通讯录分组、订阅退订管理、定时发送、通知勿扰、新手引导与中文使用手册",
      "深度优化 Steam 等响应式 HTML 邮件渲染，修复全部附件弹窗清晰度与打开弹窗导致滚动条复位等问题；菜单栏 / 托盘支持隐私安全实时收发状态",
    ],
  },
  {
    version: "0.4.3",
    items: [
      "新增账户与常见发件人离线彩色品牌 Logo，离线环境也能清晰识别发件方",
      "重构账户设置为左右主从视图并实时展示各账号同步状态，支持点击收件箱即刷新与自定义同步频率",
      "统一「我的文件夹」层级结构并清晰分离垃圾邮件与已删除，补齐分拣操作",
      "新增 Apple 中性选中配色、跨平台原生设置排版、极简侧栏数字计数与两行稳定列表顶栏",
      "支持长按 ⌘ / Ctrl 等修饰键呼出临时快捷键浮层（按平台展示对应键帽）",
      "优化更新检查限流/403/超时分类与冷却倒计时，修复自动计数、星标切号竞态、空文件夹阅读区残留与搜索框焦点边框等问题",
    ],
  },
  {
    version: "0.4.2",
    items: [
      "接入官方 Tauri 签名在线更新与实时下载进度条，支持应用内静默升级",
      "新增多账号「所有收件箱」汇总（回复自动沿用原收件账号）、会话折叠视图与跨邮箱「全部附件」中心",
      "新增邮件转待办、本地通讯录与写信补全、导出 .eml 原文及「用量与存储」面板",
      "支持深浅色主题、阅读字号与列表密度调节、侧栏收起与语义气泡美化、富文本「格式 Aa」与延迟发送保护",
      "接入 macOS Keychain 凭据存储与居中可拖动写信浮窗；移动端补齐聚合收件箱、星标实时计数、附件与待办入口",
      "修复 Steam 等固定宽度 HTML 表格溢出、发信自动关窗、跨文件夹多选与跨账号切换竞态等问题",
    ],
  },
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

export type SettingsPlatform = "macos" | "windows" | "linux";

/**
 * 识别当前运行平台，用于呈现平台原生的设置弹窗控件与布局节奏。
 */
export function detectPlatform(): SettingsPlatform {
  if (typeof navigator === "undefined") return "linux";
  const uaPlatform = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  const raw = uaPlatform || navigator.platform || navigator.userAgent || "";
  if (/mac/i.test(raw)) return "macos";
  if (/win/i.test(raw)) return "windows";
  return "linux";
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  initialDetailAccountId?: string | null;
  /** 移动端是否直达二级设置页（例如从欢迎页点「从 WebDAV 备份恢复」或直达账户详情）；false 时先落在保留底部 Dock 的一级设置菜单。 */
  openDirectlyInDetail?: boolean;
  accounts: Account[];
  accountId: string | null;
  syncStates?: Record<string, SyncState>;
  syncErrors?: Record<string, string>;
  lastSyncAtByAccount?: Record<string, number>;
  onSelectAccount: (account: Account) => void;
  onDeleteAccount: (id: string) => void;
  onSynced: (result: SyncResult, accountId?: string) => void;
  onSyncFailed?: (accountId: string, message: string) => void;
  onError: (message: string) => void;
  onNotice: (notice: Notice) => void;
  onChanged: () => void;
  onAddAccount: () => void;
  onOpenOnboarding?: () => void;
  onOpenAttachments?: () => void;
  onLockNow?: () => void;
  /** 移动端系统返回键钩子：若位于账户详情二级页则先返回账户列表。 */
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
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
  initialDetailAccountId = null,
  openDirectlyInDetail = false,
  accounts,
  accountId,
  syncStates,
  syncErrors,
  lastSyncAtByAccount,
  onSelectAccount,
  onDeleteAccount,
  onSynced,
  onSyncFailed,
  onError,
  onNotice,
  onChanged,
  onAddAccount,
  onOpenOnboarding,
  onOpenAttachments,
  onLockNow,
  onRegisterBackHandler,
  feedback,
}: Props) {
  const platform = detectPlatform();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [navFilter, setNavFilter] = useState("");
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [copiedDir, setCopiedDir] = useState(false);
  const [expandedChangelog, setExpandedChangelog] = useState<string>("0.5.0");
  const [aboutDrawer, setAboutDrawer] = useState<"privacy" | "diagnostics" | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultSyncStatus | null>(() =>
    loadVaultSyncStatus(),
  );
  const [proxyActive, setProxyActive] = useState(false);
  const [mobileLevel, setMobileLevel] = useState<"menu" | "detail">(() =>
    openDirectlyInDetail || Boolean(initialDetailAccountId) ? "detail" : "menu",
  );
  const [mobileGridOpen, setMobileGridOpen] = useState(false);
  const [swipeDragX, setSwipeDragX] = useState(0);
  const [slideDir, setSlideDir] = useState<"left" | "right" | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const escapeBackRef = useRef<(() => boolean) | null>(null);
  const touchSwipeRef = useRef<{
    x: number;
    y: number;
    t: number;
    axis: "x" | "y" | null;
    ignore: boolean;
  } | null>(null);

  // 移动端横向选项卡条自动把当前激活项滚入视野（例如从欢迎页直达「备份与迁移」或左右滑屏切页时）
  useEffect(() => {
    if (!open) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const btn = activeTabBtnRef.current;
        if (btn && typeof btn.scrollIntoView === "function") {
          btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [open, tab]);

  useEffect(() => {
    if (!slideDir) return;
    const timer = window.setTimeout(() => setSlideDir(null), 210);
    return () => window.clearTimeout(timer);
  }, [slideDir]);

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    if (!open) {
      onRegisterBackHandler(null);
      return;
    }
    onRegisterBackHandler(() => {
      if (mobileGridOpen) {
        setMobileGridOpen(false);
        return true;
      }
      if (tab === "accounts" && escapeBackRef.current?.()) {
        return true;
      }
      if (
        typeof window !== "undefined" &&
        window.innerWidth <= 760 &&
        mobileLevel === "detail" &&
        accounts.length > 0
      ) {
        setMobileLevel("menu");
        return true;
      }
      return false;
    });
    return () => onRegisterBackHandler(null);
  }, [open, tab, mobileGridOpen, mobileLevel, accounts.length, onRegisterBackHandler]);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setNavFilter("");
    setMobileLevel(
      openDirectlyInDetail || Boolean(initialDetailAccountId) || accounts.length === 0
        ? "detail"
        : "menu",
    );
    setMobileGridOpen(false);
    setSwipeDragX(0);
    setSlideDir(null);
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
  }, [open, initialTab, initialDetailAccountId, openDirectlyInDetail, accounts.length]);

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

  const visibleTabs = navFilter.trim()
    ? TABS.filter((item) => {
        const q = navFilter.trim().toLowerCase();
        return (
          item.label.toLowerCase().includes(q) ||
          item.subtitle.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q)
        );
      })
    : TABS;

  const currentTab = TABS.find((item) => item.id === tab) ?? TABS[0]!;
  const currentTabIdx = Math.max(
    0,
    visibleTabs.findIndex((item) => item.id === tab),
  );

  const switchTab = (nextId: SettingsTab, direction?: "left" | "right") => {
    setMobileGridOpen(false);
    setMobileLevel("detail");
    if (nextId === tab) return;
    if (direction) setSlideDir(direction);
    setTab(nextId);
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  };

  const handleBodyTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (typeof window !== "undefined" && window.innerWidth > 760) return;
    if (mobileLevel !== "detail" || mobileGridOpen || visibleTabs.length <= 1 || event.touches.length !== 1) return;
    const target = event.target as HTMLElement | null;
    const activeEl = document.activeElement;
    const touchingFocusedEditable =
      Boolean(target && activeEl && target.closest("input, textarea") === activeEl);
    const ignore = Boolean(
      touchingFocusedEditable ||
        target?.closest('input[type="range"], table, [data-no-swipe]') ||
        bodyScrollRef.current?.querySelector(".acct-back-btn"),
    );
    const touch = event.touches[0]!;
    touchSwipeRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      t: Date.now(),
      axis: null,
      ignore,
    };
  };

  const handleBodyTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const state = touchSwipeRef.current;
    if (!state || state.ignore || event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const dx = touch.clientX - state.x;
    const dy = touch.clientY - state.y;

    if (state.axis === null) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      state.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y";
    }
    if (state.axis !== "x") return;

    const atStart = currentTabIdx <= 0 && dx > 0;
    const atEnd = currentTabIdx >= visibleTabs.length - 1 && dx < 0;
    const factor = atStart || atEnd ? 0.24 : 0.65;
    const clamped = Math.max(-68, Math.min(68, dx * factor));
    setSwipeDragX(clamped);
  };

  const handleBodyTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const state = touchSwipeRef.current;
    touchSwipeRef.current = null;
    setSwipeDragX(0);
    if (!state || state.ignore || state.axis !== "x") return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - state.x;
    const dt = Date.now() - state.t;
    const triggered = Math.abs(dx) >= 52 || (Math.abs(dx) >= 28 && dt < 220);
    if (!triggered) return;

    if (dx < 0 && currentTabIdx < visibleTabs.length - 1) {
      switchTab(visibleTabs[currentTabIdx + 1]!.id, "left");
    } else if (dx > 0 && currentTabIdx > 0) {
      switchTab(visibleTabs[currentTabIdx - 1]!.id, "right");
    }
  };

  const handleBodyTouchCancel = () => {
    touchSwipeRef.current = null;
    setSwipeDragX(0);
  };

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

  const handleNavKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target || target.tagName !== "BUTTON") return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button.settings-nav-item"),
    );
    const idx = buttons.indexOf(target as HTMLButtonElement);
    if (idx < 0 || buttons.length === 0) return;

    let nextIdx = -1;
    if (event.key === "ArrowDown") {
      nextIdx = (idx + 1) % buttons.length;
    } else if (event.key === "ArrowUp") {
      nextIdx = (idx - 1 + buttons.length) % buttons.length;
    } else if (event.key === "Home") {
      nextIdx = 0;
    } else if (event.key === "End") {
      nextIdx = buttons.length - 1;
    }
    if (nextIdx >= 0) {
      event.preventDefault();
      buttons[nextIdx]?.focus();
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-modal"
          data-platform={platform}
          data-mob-level={mobileLevel}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            if (typeof window !== "undefined" && window.innerWidth <= 760) {
              event.preventDefault();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (tab === "accounts" && escapeBackRef.current?.()) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".toast-stack, .mob-select-backdrop")
            ) {
              event.preventDefault();
            }
          }}
        >
          <nav className="settings-nav" aria-label="设置">
            {platform === "macos" && (
              <div className="settings-mac-controls">
                <Dialog.Close
                  className="settings-mac-close"
                  data-testid="settings-mac-close"
                  aria-label="关闭设置"
                >
                  <X size={8} strokeWidth={3} aria-hidden="true" />
                </Dialog.Close>
              </div>
            )}

            <div className="settings-nav-search">
              <Search size={13} strokeWidth={2} aria-hidden="true" />
              <input
                type="text"
                aria-label="搜索设置项"
                data-testid="settings-search-input"
                placeholder="搜索设置（如 静音、启动页、EML）…"
                value={navFilter}
                onChange={(e) => {
                  const q = e.target.value;
                  setNavFilter(q);
                  const trimmed = q.trim().toLowerCase();
                  if (trimmed) {
                    const matched = TABS.filter(
                      (item) =>
                        item.label.toLowerCase().includes(trimmed) ||
                        item.subtitle.toLowerCase().includes(trimmed) ||
                        item.keywords.toLowerCase().includes(trimmed),
                    );
                    if (matched.length > 0 && !matched.some((m) => m.id === tab)) {
                      setTab(matched[0]!.id);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && visibleTabs[0]) {
                    setTab(visibleTabs[0].id);
                  } else if (e.key === "Escape" && navFilter) {
                    e.stopPropagation();
                    setNavFilter("");
                  }
                }}
              />
              {navFilter && (
                <button
                  type="button"
                  className="settings-inline-icon-btn"
                  data-testid="settings-search-clear"
                  aria-label="清除搜索"
                  onClick={() => setNavFilter("")}
                >
                  <X size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="settings-nav-row">
              <div className="settings-nav-list" onKeyDown={handleNavKeyDown}>
                {visibleTabs.length === 0 ? (
                  <div className="settings-nav-empty" data-testid="settings-search-empty">
                    <p>未找到匹配的设置项</p>
                    <button
                      type="button"
                      className="vault-secondary-btn"
                      onClick={() => setNavFilter("")}
                    >
                      清除搜索
                    </button>
                  </div>
                ) : (
                  visibleTabs.map((item) => {
                    const Icon = item.icon;
                    const active = item.id === tab;
                    return (
                      <button
                        key={item.id}
                        ref={active ? activeTabBtnRef : null}
                        type="button"
                        aria-label={item.label}
                        className={
                          active
                            ? "settings-nav-item settings-nav-item-active"
                            : "settings-nav-item"
                        }
                        aria-current={active ? "page" : undefined}
                        onClick={() => switchTab(item.id)}
                      >
                        <Icon
                          size={16}
                          active={active}
                          activeWeight="duotone"
                          aria-hidden="true"
                        />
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
                  })
                )}
              </div>

              {visibleTabs.length > 0 && (
                <button
                  type="button"
                  className={
                    mobileGridOpen
                      ? "settings-mob-grid-btn settings-mob-grid-btn-open"
                      : "settings-mob-grid-btn"
                  }
                  data-testid="settings-mob-grid-toggle"
                  aria-label={mobileGridOpen ? "收起全部设置分类" : "展开全部设置分类"}
                  aria-expanded={mobileGridOpen}
                  onClick={() => setMobileGridOpen((prev) => !prev)}
                >
                  <LayoutGrid size={17} active={mobileGridOpen} aria-hidden="true" />
                </button>
              )}
            </div>

            {mobileGridOpen && visibleTabs.length > 0 && (
              <div
                className="settings-mob-grid"
                data-testid="settings-mob-grid"
                role="region"
                aria-label="全部设置分类"
              >
                {visibleTabs.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === tab;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        active
                          ? "settings-mob-grid-card settings-mob-grid-card-active"
                          : "settings-mob-grid-card"
                      }
                      onClick={() => switchTab(item.id)}
                    >
                      <span className="settings-mob-grid-icon" aria-hidden="true">
                        <Icon size={18} active={active} activeWeight="duotone" />
                      </span>
                      <span className="settings-mob-grid-label">{item.label}</span>
                      {item.id === "accounts" && accounts.length > 0 && (
                        <span className="settings-mob-grid-meta tabular">{accounts.length}</span>
                      )}
                      {((item.id === "network" && proxyActive) ||
                        (item.id === "backup" && Boolean(vaultStatus))) && (
                        <span className="settings-mob-grid-dot" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="settings-nav-foot">
              <ShieldCheck size={13} strokeWidth={2} aria-hidden="true" />
              <span>本地存储 · 钥匙串托管</span>
            </div>
          </nav>

          <header className="settings-head">
            <div className="settings-head-copy">
              {mobileLevel === "detail" && accounts.length > 0 && (
                <button
                  type="button"
                  className="settings-mob-back"
                  data-testid="settings-mob-back"
                  aria-label="返回设置菜单"
                  onClick={() => {
                    setMobileGridOpen(false);
                    setMobileLevel("menu");
                  }}
                >
                  <ArrowLeft size={18} strokeWidth={2.1} aria-hidden="true" />
                </button>
              )}
              <span className="settings-mob-kicker" aria-hidden="true">
                {mobileLevel === "menu" ? "设置" : currentTab.label}
              </span>
              <Dialog.Title className="settings-title">{currentTab.label}</Dialog.Title>
              {mobileLevel === "detail" && visibleTabs.length > 1 && (
                <span
                  className="settings-mob-pager tabular"
                  data-testid="settings-mob-pager"
                  aria-hidden="true"
                >
                  {currentTabIdx + 1}/{visibleTabs.length}
                </span>
              )}
            </div>
            {platform !== "macos" && (
              <Dialog.Close
                className={
                  mobileLevel === "menu" && accounts.length > 0
                    ? "settings-close settings-close-hide-mob-menu"
                    : "settings-close"
                }
                data-testid="settings-close"
                aria-label="关闭设置"
              >
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>

          {/* 移动端一级设置首页（保留底部 Dock，分组展示全部设置分类，点入后才隐藏 Dock 进入二级页） */}
          <div className="settings-mob-menu" data-testid="settings-mob-menu">
            {visibleTabs.length === 0 ? (
              <div className="settings-nav-empty">
                <p>未找到匹配的设置项</p>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  onClick={() => setNavFilter("")}
                >
                  清除搜索
                </button>
              </div>
            ) : (
              MOBILE_MENU_GROUPS.map((group) => {
                const items = group.ids
                  .map((id) => visibleTabs.find((t) => t.id === id))
                  .filter((item): item is (typeof TABS)[number] => Boolean(item));
                if (items.length === 0) return null;
                return (
                  <section key={group.title} className="settings-mob-menu-section">
                    <h4 className="settings-group-label">{group.title}</h4>
                    <div className="settings-group">
                      {items.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="settings-mob-menu-row"
                            data-testid={`settings-mob-entry-${item.id}`}
                            onClick={() => switchTab(item.id)}
                          >
                            <span
                              className={`settings-mob-menu-icon settings-mob-menu-icon-${item.id}`}
                              aria-hidden="true"
                            >
                              <Icon size={18} weight="duotone" />
                            </span>
                            <span className="settings-mob-menu-copy">
                              <span className="settings-mob-menu-title">{item.label}</span>
                              {item.subtitle && (
                                <span className="settings-mob-menu-sub">{item.subtitle}</span>
                              )}
                            </span>
                            <span className="settings-mob-menu-right">
                              {item.id === "accounts" && accounts.length > 0 && (
                                <span className="settings-mob-menu-badge tabular">
                                  {accounts.length}
                                </span>
                              )}
                              {item.id === "network" && proxyActive && (
                                <span className="settings-mob-menu-pill">已开启</span>
                              )}
                              {item.id === "backup" && vaultStatus && (
                                <span className="settings-mob-menu-pill">已连接</span>
                              )}
                              <ChevronRight
                                size={16}
                                strokeWidth={2}
                                className="settings-mob-menu-chevron"
                                aria-hidden="true"
                              />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })
            )}
          </div>

          {mobileLevel === "menu" && accounts.length > 0 && (
            <nav
              className="tabbar settings-mob-dock"
              data-testid="settings-mob-dock"
              aria-label="主导航"
            >
              <button
                type="button"
                className="tabbar-item"
                onClick={() => onOpenChange(false)}
              >
                <Mail size={22} weight="regular" aria-hidden="true" />
                <span className="tabbar-label">首页</span>
              </button>
              <button
                type="button"
                className="tabbar-item tabbar-item-active"
                aria-current="page"
                onClick={() => setMobileLevel("menu")}
              >
                <Settings size={22} weight="fill" aria-hidden="true" />
                <span className="tabbar-label">设置</span>
              </button>
            </nav>
          )}

          <div className="settings-main">
            {feedback && <div className="settings-feedback">{feedback}</div>}

            <div
              className="settings-body"
              ref={bodyScrollRef}
              onTouchStart={handleBodyTouchStart}
              onTouchMove={handleBodyTouchMove}
              onTouchEnd={handleBodyTouchEnd}
              onTouchCancel={handleBodyTouchCancel}
            >
              <div
                className={
                  slideDir === "left"
                    ? "settings-content-inner settings-slide-from-right"
                    : slideDir === "right"
                      ? "settings-content-inner settings-slide-from-left"
                      : "settings-content-inner"
                }
                style={
                  swipeDragX !== 0
                    ? { transform: `translateX(${swipeDragX}px)`, transition: "none" }
                    : undefined
                }
              >
                {tab === "accounts" && (
                  <AccountList
                    accounts={accounts}
                    selectedId={accountId}
                    initialDetailId={initialDetailAccountId}
                    syncStates={syncStates}
                    syncErrors={syncErrors}
                    lastSyncAtByAccount={lastSyncAtByAccount}
                    scrollContainerRef={bodyScrollRef}
                    onRegisterEscapeBack={(handler) => {
                      escapeBackRef.current = handler;
                    }}
                    onSyncFailed={onSyncFailed}
                    onSelect={onSelectAccount}
                    onDelete={onDeleteAccount}
                    onSynced={onSynced}
                    onError={onError}
                    onNotice={onNotice}
                    onChanged={onChanged}
                    onAddAccount={onAddAccount}
                  />
                )}

                {tab === "general" && (
                  <GeneralPanel
                    accounts={accounts}
                    onChanged={onChanged}
                    onLockNow={
                      onLockNow
                        ? () => {
                            onOpenChange(false);
                            onLockNow();
                          }
                        : undefined
                    }
                  />
                )}

                {tab === "notifications" && (
                  <NotificationsPanel accounts={accounts} onNotice={onNotice} />
                )}

                {tab === "ai" && <AiSettingsPanel accounts={accounts} />}

                {tab === "contacts" && <ContactsPanel />}

                {tab === "network" && (
                  <ProxyPanel onStatusChange={setProxyActive} />
                )}

                {tab === "backup" && (
                  <VaultSyncPanel
                    accounts={accounts}
                    onImported={onChanged}
                    onStatusChange={setVaultStatus}
                  />
                )}

                {tab === "storage" && (
                  <StoragePanel
                    accounts={accounts}
                    onOpenAttachments={
                      onOpenAttachments
                        ? () => {
                            onOpenChange(false);
                            onOpenAttachments();
                          }
                        : undefined
                    }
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
                        data-testid="about-manual-link"
                        onClick={() =>
                          void openUrl(MANUAL_URL).catch(() => undefined)
                        }
                      >
                        使用手册
                      </button>
                      <span className="about-link-sep" aria-hidden="true">
                        ·
                      </span>
                      {onOpenOnboarding && (
                        <>
                          <button
                            type="button"
                            className="about-text-link"
                            data-testid="about-onboarding-link"
                            onClick={() => {
                              onOpenChange(false);
                              onOpenOnboarding();
                            }}
                          >
                            重看新手引导
                          </button>
                          <span className="about-link-sep" aria-hidden="true">
                            ·
                          </span>
                        </>
                      )}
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
