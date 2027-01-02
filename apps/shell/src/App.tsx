import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as tauriEvent from "@tauri-apps/api/event";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  Archive,
  CheckSquare,
  ChevronDown,
  CloudUpload,
  Columns2,
  Columns3,
  Flag,
  FolderInput,
  Mail,
  MailOpen,
  Plus,
  RefreshCw,
  Robot,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Square,
  Star,
  Trash2,
} from "./components/icons";
import FolderNav from "./components/FolderNav";
import MobileTabBar from "./components/MobileTabBar";
import MobileSelectSheet from "./components/MobileSelectSheet";
import MobileSearch from "./components/MobileSearch";
import MobileMailboxSheet from "./components/MobileMailboxSheet";
import ComposePanel, {
  type ComposeSeed,
  type RedockComposePayload,
} from "./components/ComposePanel";
import ConfirmDialog from "./components/ConfirmDialog";
import MessageList from "./components/MessageList";
import MessageView from "./components/MessageView";
import HeaderSearch, { type SearchHit } from "./components/HeaderSearch";
import MoveFolderMenu from "./components/MoveFolderMenu";
import SettingsModal, { type SettingsTab } from "./components/SettingsModal";
import AttachmentCenterModal from "./components/AttachmentCenterModal";
import TodoModal from "./components/TodoModal";
import SubscriptionsModal from "./components/SubscriptionsModal";
import OnboardingGuide from "./components/OnboardingGuide";
import AiSidebar from "./components/AiSidebar";
import BriefingPinnedCard from "./components/BriefingPinnedCard";
import HomeBriefingModal from "./components/HomeBriefingModal";
import {
  cancelPendingBriefingRefresh,
  ensureDailyRollover,
  getBriefingSnapshot,
  loadBriefingPrefs,
  markBriefingPopupShown,
  refreshBriefing,
  scheduleDebouncedBriefingRefresh,
  shouldAutoPopupBriefing,
  subscribeBriefingPrefs,
  subscribeBriefingState,
  type AutoBriefingPrefs,
  type BriefingItem,
  type BriefingSnapshot,
} from "./briefingEngine";
import {
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
} from "./headerSanitizer";
import AppLockOverlay from "./components/AppLockOverlay";
import ToastViewport from "./components/ToastViewport";
import { dismissToast, showToast, type ToastAction } from "./toast";
import {
  loadDesktopPrefs,
  resolveReplyIdentity,
  resolveStartupTarget,
  subscribeDesktopPrefs,
} from "./preferences";
import { getSearchShortcutKeycap } from "./shortcutsPlatform";
import {
  isAutoCheckUpdateEnabled,
  runSharedUpdateCheck,
  shouldRunStartupAutoCheck,
} from "./components/UpdatePanel";
import AddAccountModal from "./components/AddAccountModal";
import ShortcutsDialog from "./components/ShortcutsDialog";
import { Skeleton } from "./components/ui/skeleton";
import { useNarrow } from "./useNarrow";
import {
  HOLD_SHORTCUT_DELAY_MS,
  isHoldShortcutTriggerKey,
  isMacPlatform,
  loadHoldShortcutEnabled,
  subscribeHoldShortcutEnabled,
} from "./shortcutsPlatform";
import { markdownToPlainReply } from "./markdown";
import { buildReplySeed } from "./quote";
import { getResolvedLocale, loadAppearance, subscribeAppearance } from "./appearance";
import { isAiMasterEnabled, subscribeAiMaster } from "./aiMaster";
import { getFlagTexts } from "./i18n";
import { loadAttachmentLimits } from "./attachmentLimits";
import {
  defaultFolderRank,
  displayFolderName,
  findInboxFolder,
  findJunkFolder,
  folderFullPath,
  folderShortName,
  isJunkFolder,
  isTrashFolder,
  loadFolderRoleOverrides,
  VIRTUAL_STARRED_ID,
  type FolderRole,
  type FolderRoleOverrides,
} from "./folderOrder";
import {
  isAutoCloseOnAccountSwitchEnabled,
  loadListPaneWidth,
  MAX_LIST_PANE_WIDTH,
  MIN_LIST_PANE_WIDTH,
  saveListPaneWidth,
  subscribeReadingPrefs,
} from "./readingPrefs";
import { groupMessagesIntoThreads } from "./threading";
import {
  deleteLastSyncAt,
  loadLastSyncAtByAccount,
  persistLastSyncAt,
} from "./accountStatus";
import {
  addTodoFromMessage,
  loadTodos,
  removeTodo,
  toggleTodoDone,
  updateTodoItem,
  upsertBriefingTodo,
  type MailTodo,
} from "./todoAndContacts";
import {
  loadNotificationSettings,
  shouldShowInAppNewMailNotice,
} from "./efficiency";
import type {
  Account,
  FlagIntentResult,
  FlagTarget,
  Folder,
  MailFilter,
  Message,
  MessageBody,
  NewMailEventPayload,
  Notice,
  SyncResult,
  SyncState,
  TransferIntentResult,
} from "./types";
import {
  describeFlagIntent,
  describeTransferIntent,
  findArchiveFolder,
  isStarred,
  isUnread,
} from "./types";
import "./tailwind.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./components/SettingsModal.css";

const ACCOUNT_EVENTS = [
  "account://added",
  "account://updated",
  "account://removed",
] as const;

const SYNC_EVENT = "sync://state-changed";
const SYNC_ERROR_EVENT = "sync://error";
const NEW_MAIL_EVENT = "sync://new-mail";
const OPS_CHANGED_EVENT = "operations://changed";
const SYNC_DONE_STATE = "online";
const NEW_MAIL_AGG_WINDOW_MS = 1_500;

/** Rust 侧 `AppEvent` 采用 adjacent tagging + snake_case 字段。 */
type SyncStateEvent = {
  payload?: { account_id?: string; state?: SyncState };
};
type SyncErrorEvent = {
  payload?: { account_id?: string; message?: string };
};
type OpsChangedEvent = {
  payload?: { account_id?: string };
};

function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("accounts");
  const [settingsDetailAccountId, setSettingsDetailAccountId] = useState<string | null>(null);
  const [settingsDirectDetail, setSettingsDirectDetail] = useState(false);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsHoldOpen, setShortcutsHoldOpen] = useState(false);
  const holdShortcutTimerRef = useRef<number | null>(null);
  const shortcutsHoldOpenRef = useRef(false);
  shortcutsHoldOpenRef.current = shortcutsHoldOpen;
  const mac = isMacPlatform();
  const [holdShortcutEnabled, setHoldShortcutEnabled] = useState(() =>
    loadHoldShortcutEnabled(mac),
  );
  useEffect(
    () =>
      subscribeHoldShortcutEnabled(() => {
        setHoldShortcutEnabled(loadHoldShortcutEnabled(mac));
      }),
    [mac],
  );
  const clearHoldShortcutTimer = useCallback(() => {
    if (holdShortcutTimerRef.current !== null) {
      window.clearTimeout(holdShortcutTimerRef.current);
      holdShortcutTimerRef.current = null;
    }
  }, []);
  const dismissHoldShortcuts = useCallback(() => {
    clearHoldShortcutTimer();
    setShortcutsHoldOpen(false);
  }, [clearHoldShortcutTimer]);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(false);
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [aiMasterEnabled, setAiMasterEnabled] = useState(() => isAiMasterEnabled());
  const [autoBriefingPrefs, setAutoBriefingPrefs] = useState<AutoBriefingPrefs>(() =>
    loadBriefingPrefs(),
  );
  const [briefingSnapshot, setBriefingSnapshot] = useState<BriefingSnapshot | null>(() =>
    getBriefingSnapshot(),
  );
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [aiSidebarOpen, setAiSidebarOpen] = useState(false);
  const aiMasterEnabledRef = useRef(aiMasterEnabled);
  aiMasterEnabledRef.current = aiMasterEnabled;
  const autoBriefingPrefsRef = useRef(autoBriefingPrefs);
  autoBriefingPrefsRef.current = autoBriefingPrefs;

  useEffect(
    () =>
      subscribeAiMaster(() => {
        const next = isAiMasterEnabled();
        setAiMasterEnabled(next);
        if (!next) {
          cancelPendingBriefingRefresh();
          setBriefingOpen(false);
          setAiSidebarOpen(false);
        }
      }),
    [],
  );
  useEffect(
    () =>
      subscribeBriefingPrefs(() => {
        const next = loadBriefingPrefs();
        setAutoBriefingPrefs(next);
        if (!next.enabled) {
          cancelPendingBriefingRefresh();
        }
      }),
    [],
  );
  useEffect(
    () =>
      subscribeBriefingState(() => {
        setBriefingSnapshot(getBriefingSnapshot());
      }),
    [],
  );
  const [todos, setTodos] = useState<MailTodo[]>(() => loadTodos());
  const todosRef = useRef(todos);
  todosRef.current = todos;
  const [composeInitialDraftId, setComposeInitialDraftId] = useState<string | null>(null);
  const [composeRedockSnapshot, setComposeRedockSnapshot] =
    useState<RedockComposePayload | null>(null);
  const [composeCloseSeq, setComposeCloseSeq] = useState(0);
  const [pendingRedock, setPendingRedock] = useState<RedockComposePayload | null>(null);
  const composeDirtyRef = useRef(false);
  const composeAccountIdRef = useRef<string | null>(null);
  const composeDraftIdRef = useRef<string | null>(null);
  const composeSaveHandlerRef = useRef<(() => Promise<string | null>) | null>(null);
  const [appLocked, setAppLocked] = useState(false);
  const [desktopPrefs, setDesktopPrefs] = useState(() => loadDesktopPrefs());
  const startupAppliedRef = useRef(false);
  const settingsBackRef = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    const syncClose = (b: string) => {
      void invoke("set_close_behavior", { behavior: b }).catch(() => undefined);
    };
    syncClose(desktopPrefs.closeBehavior);
    return subscribeDesktopPrefs(() => {
      const next = loadDesktopPrefs();
      setDesktopPrefs(next);
      syncClose(next.closeBehavior);
    });
  }, []);

  const triggerAppLock = useCallback((nextLocked: boolean) => {
    setAppLocked(nextLocked);
    void invoke("set_app_lock_state", { locked: nextLocked }).catch(() => undefined);
  }, []);

  // #37 跨窗口应用锁同步 + 闲置自动锁定 + 离开切后台自动锁定 + #96 独立窗「放回右栏」接管与现场保护
  useEffect(() => {
    let unlistenLock: UnlistenFn | null = null;
    let unlistenRedock: UnlistenFn | null = null;
    const emitRedockResult = async (requestId: string | undefined, accepted: boolean, reason?: string) => {
      if (!requestId) return;
      try {
        if (typeof tauriEvent.emit === "function") {
          await tauriEvent.emit("app://redock-compose-result", { requestId, accepted, reason });
        }
      } catch {
        // 测试 mock 未提供 emit 时忽略
      }
    };
    void listen<{ locked: boolean }>("app://lock-state", (ev) => {
      setAppLocked(Boolean(ev.payload?.locked));
    }).then((fn) => {
      unlistenLock = fn;
    });
    void listen<RedockComposePayload>("app://redock-compose", (ev) => {
      const payload = ev.payload;
      if (!payload?.accountId) return;
      void invoke("focus_main_window").catch(() => undefined);
      const currentComposeId = composeAccountIdRef.current;
      const isSameDraft =
        payload.draftId !== null &&
        payload.draftId !== undefined &&
        payload.draftId === composeDraftIdRef.current;
      if (currentComposeId && composeDirtyRef.current && !isSameDraft) {
        setPendingRedock(payload);
        return;
      }
      setComposeSeed(null);
      setComposeInitialDraftId(payload.draftId ?? null);
      setComposeRedockSnapshot(payload);
      setComposeAccountId(payload.accountId);
      void emitRedockResult(payload.requestId, true);
    }).then((fn) => {
      unlistenRedock = fn;
    });
    return () => {
      unlistenLock?.();
      unlistenRedock?.();
    };
  }, []);

  useEffect(() => {
    if (!desktopPrefs.appLockEnabled || desktopPrefs.appLockIdleMinutes <= 0 || appLocked) {
      return;
    }
    const ms = desktopPrefs.appLockIdleMinutes * 60 * 1000;
    let timer = window.setTimeout(() => triggerAppLock(true), ms);
    let lastResetAt = Date.now();
    // 1 秒节流，避免 mousemove 每秒 60~250 次反复销毁/重建定时器
    const reset = () => {
      const now = Date.now();
      if (now - lastResetAt < 1000) return;
      lastResetAt = now;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => triggerAppLock(true), ms);
    };
    window.addEventListener("mousemove", reset, { passive: true });
    window.addEventListener("keydown", reset, { passive: true });
    window.addEventListener("mousedown", reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousemove", reset);
      window.removeEventListener("keydown", reset);
      window.removeEventListener("mousedown", reset);
    };
  }, [desktopPrefs.appLockEnabled, desktopPrefs.appLockIdleMinutes, appLocked, triggerAppLock]);

  const handleOpenMessageInNewWindow = useCallback(async (target: Message) => {
    const accId = target.accountId || activeScopeRef.current.accountId;
    if (!accId) return;
    const qs = new URLSearchParams({
      window: "reader",
      accountId: accId,
      folderId: target.folderId,
      uid: String(target.uid),
    }).toString();
    await invoke("open_detached_window", {
      label: `reader-${target.uid}-${target.folderId.slice(0, 8)}`,
      title: target.subject?.trim() || "阅读邮件 · Smail",
      urlPath: `index.html?${qs}`,
      width: 860,
      height: 680,
    }).catch((e) => setError(String(e)));
  }, []);
  const [threadMode, setThreadMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("smail.threadMode") === "true";
    } catch {
      return false;
    }
  });
  const toggleThreadMode = useCallback(() => {
    setThreadMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("smail.threadMode", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const narrow = useNarrow();

  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mailboxSheetOpen, setMailboxSheetOpen] = useState(false);
  const [filter, setFilter] = useState<MailFilter>("all");
  /** 多选批量态：已勾选的唯一消息 id 集合（跨文件夹星标列表下避免同 UID 误伤）。 */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  /** 显式进入选择模式（不依赖悬停，窄屏与桌面端常驻「选择」入口可直接切换）。 */
  const [selectionMode, setSelectionMode] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);

  const [layout, setLayout] = useState<"3col" | "2col">(() => {
    try {
      return window.localStorage.getItem("smail.layout") === "2col" ? "2col" : "3col";
    } catch {
      return "3col";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("smail.layout", layout);
    } catch {
      // localStorage 不可用时退化为内存态
    }
  }, [layout]);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("smail.sidebarCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [listPaneWidth, setListPaneWidth] = useState<number | null>(() => loadListPaneWidth());
  const [resizingList, setResizingList] = useState(false);
  const listPaneRef = useRef<HTMLElement | null>(null);
  useEffect(
    () =>
      subscribeReadingPrefs(() => {
        setListPaneWidth(loadListPaneWidth());
      }),
    [],
  );
  const handleStartListResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || narrow || layout !== "3col") return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth =
        listPaneRef.current?.getBoundingClientRect().width ?? listPaneWidth ?? 380;
      const sidebarW = sidebarCollapsed ? 64 : 240;
      const rightRailW = aiMasterEnabled ? 52 : 0;
      const maxAllowed = Math.max(
        MIN_LIST_PANE_WIDTH,
        Math.min(MAX_LIST_PANE_WIDTH, window.innerWidth - sidebarW - rightRailW - 320),
      );
      let latestWidth = Math.round(startWidth);
      setResizingList(true);
      document.body.classList.add("is-col-resizing");

      const onMove = (e: PointerEvent) => {
        const next = Math.round(
          Math.min(maxAllowed, Math.max(MIN_LIST_PANE_WIDTH, startWidth + (e.clientX - startX))),
        );
        latestWidth = next;
        setListPaneWidth(next);
      };
      const onEnd = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        document.body.classList.remove("is-col-resizing");
        setResizingList(false);
        saveListPaneWidth(latestWidth);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    },
    [narrow, layout, listPaneWidth, sidebarCollapsed, aiMasterEnabled],
  );
  const handleResetListWidth = useCallback(() => {
    setListPaneWidth(null);
    saveListPaneWidth(null);
  }, []);
  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("smail.sidebarCollapsed", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const setError = useCallback((next: string | null) => {
    if (next) {
      showToast({
        kind: "error",
        text: `操作失败：${next}`,
        id: "app-error",
        testId: "app-error",
      });
    } else {
      dismissToast("app-error");
    }
  }, []);
  const setAttachmentError = useCallback((next: string | null) => {
    if (next) {
      showToast({
        kind: "error",
        text: `附件：${next}`,
        id: "attachment-error",
        testId: "attachment-error",
      });
    } else {
      dismissToast("attachment-error");
    }
  }, []);
  const [syncStates, setSyncStates] = useState<Record<string, SyncState>>({});
  const [syncErrors, setSyncErrors] = useState<Record<string, string>>({});
  const [lastSyncAtByAccount, setLastSyncAtByAccount] = useState<Record<string, number>>(() =>
    loadLastSyncAtByAccount(),
  );

  const recordLastSyncAt = useCallback((targetAccountId: string, epochMs: number = Date.now()) => {
    setLastSyncAtByAccount((prev) => persistLastSyncAt(prev, targetAccountId, epochMs));
  }, []);

  const [accountId, setAccountId] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [foldersAccountId, setFoldersAccountId] = useState<string | null>(null);
  const [foldersByAccount, setFoldersByAccount] = useState<Record<string, Folder[]>>({});
  const [folderCountsByAccount, setFolderCountsByAccount] = useState<
    Record<string, Record<string, number>>
  >({});
  const [folderTotalsByAccount, setFolderTotalsByAccount] = useState<
    Record<string, Record<string, number>>
  >({});
  const [folderRolesByAccount, setFolderRolesByAccount] = useState<
    Record<string, FolderRoleOverrides>
  >({});
  const [emptyConfirm, setEmptyConfirm] = useState<{
    accountId: string;
    accountEmail: string;
    folder: Folder;
    role: FolderRole;
    count: number;
    uids: number[];
  } | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [starredView, setStarredView] = useState(false);
  const [starredCount, setStarredCount] = useState(0);
  const [unifiedInboxView, setUnifiedInboxView] = useState(false);
  const [unifiedInboxCount, setUnifiedInboxCount] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [message, setMessage] = useState<Message | null>(null);
  const [syncingAccountIds, setSyncingAccountIds] = useState<Set<string>>(() => new Set());
  const syncingAccountsRef = useRef<Set<string>>(new Set());
  const manualSyncSuppressRef = useRef<Map<string, number>>(new Map());
  const newMailAggRef = useRef<{ count: number; timer: number | null }>({
    count: 0,
    timer: null,
  });
  const syncing = syncingAccountIds.size > 0;
  const currentAccountSyncing = Boolean(accountId && syncingAccountIds.has(accountId));

  const [composeAccountId, setComposeAccountId] = useState<string | null>(null);
  const [composeSeed, setComposeSeed] = useState<ComposeSeed | null>(null);
  useEffect(() => {
    composeAccountIdRef.current = composeAccountId;
  }, [composeAccountId]);
  useEffect(() => {
    composeDraftIdRef.current = composeRedockSnapshot?.draftId ?? composeInitialDraftId ?? null;
  }, [composeRedockSnapshot, composeInitialDraftId]);
  const [pendingOpen, setPendingOpen] = useState<SearchHit | null>(null);

  /** 当前打开邮件的正文缓存（仅用于快捷键 r/a/f 引用原正文）。 */
  const activeBodyRef = useRef<MessageBody | null>(null);
  /** 用户在阅读当前邮件期间主动标为未读时记下其 key，防止 1s 自动已读立刻翻回去。 */
  const manualUnreadKeyRef = useRef<string | null>(null);
  const starredCountSeqRef = useRef(0);
  const unifiedCountSeqRef = useRef(0);
  const accountEpochRef = useRef(0);
  const accountsRef = useRef<Account[] | null>(null);
  accountsRef.current = accounts;
  const folderCountSeqRef = useRef<Record<string, number>>({});
  const folderCountsByAccountRef = useRef<Record<string, Record<string, number>>>({});
  folderCountsByAccountRef.current = folderCountsByAccount;
  const folderTotalsByAccountRef = useRef<Record<string, Record<string, number>>>({});
  folderTotalsByAccountRef.current = folderTotalsByAccount;
  const foldersByAccountRef = useRef<Record<string, Folder[]>>({});
  foldersByAccountRef.current = foldersByAccount;
  const messageRef = useRef<Message | null>(null);
  messageRef.current = message;
  const pendingOpenRef = useRef<SearchHit | null>(null);
  pendingOpenRef.current = pendingOpen;
  /** 记录上一次非空/当前 accountId，用于识别真正的跨账号切换。 */
  const prevAccountIdRef = useRef<string | null>(null);
  const activeScopeRef = useRef<{
    accountId: string | null;
    folderId: string | null;
    starredView: boolean;
    unifiedInboxView: boolean;
  }>({
    accountId: null,
    folderId: null,
    starredView: false,
    unifiedInboxView: false,
  });
  activeScopeRef.current = { accountId, folderId, starredView, unifiedInboxView };
  const handleBodyChange = useCallback((body: MessageBody | null) => {
    activeBodyRef.current = body;
  }, []);

  const clearOpenMessage = useCallback(() => {
    messageRef.current = null;
    setMessage(null);
    activeBodyRef.current = null;
    manualUnreadKeyRef.current = null;
    setAttachmentError(null);
  }, []);

  const nextFolderCountSeq = useCallback((targetAccountId: string, targetFolderId: string) => {
    const key = `${targetAccountId}\0${targetFolderId}`;
    const seq = (folderCountSeqRef.current[key] ?? 0) + 1;
    folderCountSeqRef.current[key] = seq;
    return seq;
  }, []);

  const recordFolderCount = useCallback(
    (
      targetAccountId: string,
      targetFolderId: string,
      unreadCount: number,
      seq?: number,
      totalCount?: number,
    ) => {
      if (!targetAccountId || !targetFolderId) return;
      const key = `${targetAccountId}\0${targetFolderId}`;
      if (seq !== undefined && folderCountSeqRef.current[key] !== seq) return;
      const current = folderCountsByAccountRef.current[targetAccountId];
      if (!current || current[targetFolderId] !== unreadCount) {
        folderCountsByAccountRef.current = {
          ...folderCountsByAccountRef.current,
          [targetAccountId]: { ...(current ?? {}), [targetFolderId]: unreadCount },
        };
        setFolderCountsByAccount((prev) => {
          const prevAcc = prev[targetAccountId];
          if (prevAcc && prevAcc[targetFolderId] === unreadCount) return prev;
          return {
            ...prev,
            [targetAccountId]: { ...(prevAcc ?? {}), [targetFolderId]: unreadCount },
          };
        });
      }
      if (totalCount !== undefined) {
        const currentTotal = folderTotalsByAccountRef.current[targetAccountId];
        if (!currentTotal || currentTotal[targetFolderId] !== totalCount) {
          folderTotalsByAccountRef.current = {
            ...folderTotalsByAccountRef.current,
            [targetAccountId]: { ...(currentTotal ?? {}), [targetFolderId]: totalCount },
          };
          setFolderTotalsByAccount((prev) => {
            const prevAcc = prev[targetAccountId];
            if (prevAcc && prevAcc[targetFolderId] === totalCount) return prev;
            return {
              ...prev,
              [targetAccountId]: { ...(prevAcc ?? {}), [targetFolderId]: totalCount },
            };
          });
        }
      }
    },
    [],
  );

  const handleSelectAccount = useCallback((targetAccountId: string) => {
    setStarredView(false);
    setUnifiedInboxView(false);
    setAccountId(targetAccountId);
  }, []);

  const refreshFolderCount = useCallback(
    async (targetAccountId: string, targetFolderId: string, expectedEpoch?: number) => {
      if (!targetAccountId || !targetFolderId) return;
      const seq = nextFolderCountSeq(targetAccountId, targetFolderId);
      try {
        const items = await invoke<Message[]>("list_messages", {
          accountId: targetAccountId,
          folderId: targetFolderId,
        });
        if (expectedEpoch !== undefined && accountEpochRef.current !== expectedEpoch) {
          return;
        }
        recordFolderCount(
          targetAccountId,
          targetFolderId,
          items.filter((m) => isUnread(m)).length,
          seq,
          items.length,
        );
      } catch {
        // 后台文件夹计数刷新失败不打断主流程
      }
    },
    [nextFolderCountSeq, recordFolderCount],
  );

  const refreshAllFolderCounts = useCallback(
    async (targetAccountId: string, folderList?: Folder[], expectedEpoch?: number) => {
      if (!targetAccountId) return;
      try {
        const raw = await invoke<
          Record<string, { total: number; unread: number } | number> | null
        >("list_folder_counts", {
          accountId: targetAccountId,
        });
        if (expectedEpoch !== undefined && accountEpochRef.current !== expectedEpoch) {
          return;
        }
        if (raw && typeof raw === "object") {
          const nextUnread: Record<string, number> = {
            ...(folderCountsByAccountRef.current[targetAccountId] ?? {}),
          };
          const nextTotals: Record<string, number> = {
            ...(folderTotalsByAccountRef.current[targetAccountId] ?? {}),
          };
          const knownFolders = folderList ?? foldersByAccountRef.current[targetAccountId] ?? [];
          for (const f of knownFolders) {
            nextUnread[f.id] = 0;
            nextTotals[f.id] = 0;
          }
          for (const [fid, val] of Object.entries(raw)) {
            if (typeof val === "number") {
              nextUnread[fid] = Number(val ?? 0);
              nextTotals[fid] = Number(val ?? 0);
            } else if (val && typeof val === "object") {
              nextUnread[fid] = Number(val.unread ?? 0);
              nextTotals[fid] = Number(val.total ?? 0);
            }
          }
          folderCountsByAccountRef.current = {
            ...folderCountsByAccountRef.current,
            [targetAccountId]: nextUnread,
          };
          folderTotalsByAccountRef.current = {
            ...folderTotalsByAccountRef.current,
            [targetAccountId]: nextTotals,
          };
          setFolderCountsByAccount((prev) => ({
            ...prev,
            [targetAccountId]: nextUnread,
          }));
          setFolderTotalsByAccount((prev) => ({
            ...prev,
            [targetAccountId]: nextTotals,
          }));
          return;
        }
      } catch {
        // 旧版/测试后端未实现 list_folder_counts 时平滑降级为逐文件夹查询
      }
      const knownFolders = folderList ?? foldersByAccountRef.current[targetAccountId] ?? [];
      for (const folder of knownFolders) {
        if (defaultFolderRank(folder) === 1) continue;
        void refreshFolderCount(targetAccountId, folder.id, expectedEpoch);
      }
    },
    [refreshFolderCount],
  );

  const messageMatchesList = useCallback((target: Message, list: Message[]) => {
    return list.some(
      (item) =>
        item.accountId === target.accountId &&
        item.folderId === target.folderId &&
        item.uid === target.uid,
    );
  }, []);

  const showNotice = useCallback((next: Notice, action?: ToastAction) => {
    showToast({
      kind: next.kind,
      text: next.text,
      action,
      id: "app-notice",
      testId: "app-notice",
    });
  }, []);

  /**
   * 聚合短窗口内的多账号新邮件到达提示，单条气泡展示「收到 N 封新邮件」，不刷屏且不泄露隐私。
   */
  const pushNewMailNotice = useCallback(
    (added: number) => {
      if (added <= 0) return;
      const bucket = newMailAggRef.current;
      bucket.count += added;
      if (bucket.timer !== null) {
        window.clearTimeout(bucket.timer);
      }
      const total = bucket.count;
      showNotice({ kind: "ok", text: `收到 ${total} 封新邮件` });
      bucket.timer = window.setTimeout(() => {
        newMailAggRef.current.count = 0;
        newMailAggRef.current.timer = null;
      }, NEW_MAIL_AGG_WINDOW_MS);
    },
    [showNotice],
  );

  useEffect(() => {
    return () => {
      if (newMailAggRef.current.timer !== null) {
        window.clearTimeout(newMailAggRef.current.timer);
        newMailAggRef.current.timer = null;
      }
    };
  }, []);

  const activeAccount = useMemo(
    () => accounts?.find((account) => account.id === accountId) ?? null,
    [accounts, accountId],
  );
  const accountEmail = activeAccount?.email ?? null;
  const accountEmailsById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const acc of accounts ?? []) {
      map[acc.id] = acc.email;
    }
    return map;
  }, [accounts]);
  const pendingTodoCount = useMemo(() => todos.filter((t) => !t.done).length, [todos]);

  const unreadCount = useMemo(
    () => messages.filter((item) => isUnread(item)).length,
    [messages],
  );

  const accountTitle = useMemo(() => {
    if (!activeAccount) return "邮件";
    return activeAccount.displayName || activeAccount.email;
  }, [activeAccount]);

  const starredItemId = useMemo(() => {
    const realStarred = folders.find((f) => defaultFolderRank(f) === 1);
    return realStarred ? realStarred.id : VIRTUAL_STARRED_ID;
  }, [folders]);

  const folderCounts = useMemo(() => {
    const next: Record<string, number> = accountId
      ? { ...(folderCountsByAccount[accountId] ?? {}) }
      : {};
    next[starredItemId] = starredCount;
    return next;
  }, [accountId, folderCountsByAccount, starredItemId, starredCount]);

  const accountTotalCount = useMemo(() => {
    if (!accountId) return undefined;
    const perFolder = folderTotalsByAccount[accountId];
    if (!perFolder) return undefined;
    let total = 0;
    for (const count of Object.values(perFolder)) {
      if (Number.isFinite(count) && count > 0) total += count;
    }
    return total;
  }, [accountId, folderTotalsByAccount]);

  const activeFolderRoles = useMemo(
    () => (accountId ? (folderRolesByAccount[accountId] ?? loadFolderRoleOverrides(accountId)) : {}),
    [accountId, folderRolesByAccount],
  );

  const currentFolder = useMemo(
    () => (unifiedInboxView || starredView ? null : (folders.find((f) => f.id === folderId) ?? null)),
    [folders, folderId, starredView, unifiedInboxView],
  );

  const inInboxView = useMemo(
    () =>
      Boolean(
        currentFolder &&
          defaultFolderRank(currentFolder, accountId, activeFolderRoles) === 0,
      ),
    [currentFolder, accountId, activeFolderRoles],
  );

  const showPinnedBriefing =
    aiMasterEnabled && autoBriefingPrefs.enabled && (inInboxView || unifiedInboxView);

  const inJunkView = useMemo(
    () => Boolean(currentFolder && isJunkFolder(currentFolder, accountId, activeFolderRoles)),
    [currentFolder, accountId, activeFolderRoles],
  );

  const inTrashView = useMemo(
    () => Boolean(currentFolder && isTrashFolder(currentFolder, accountId, activeFolderRoles)),
    [currentFolder, accountId, activeFolderRoles],
  );

  const openMessageIsJunk = useMemo(() => {
    if (!message) return false;
    const msgAccId = message.accountId || accountId;
    if (!msgAccId) return false;
    const msgFolders = msgAccId === accountId ? folders : (foldersByAccount[msgAccId] ?? []);
    const msgFolder = msgFolders.find((f) => f.id === message.folderId);
    const roles = folderRolesByAccount[msgAccId] ?? loadFolderRoleOverrides(msgAccId);
    return isJunkFolder(msgFolder, msgAccId, roles);
  }, [message, accountId, folders, foldersByAccount, folderRolesByAccount]);

  const [appearance, setAppearance] = useState(() => loadAppearance());
  useEffect(() => subscribeAppearance(() => setAppearance(loadAppearance())), []);
  const flagTexts = getFlagTexts(appearance.flagStyle, getResolvedLocale(appearance));
  const FlagIcon = appearance.flagStyle === "flag" ? Flag : Star;

  const folderName = useMemo(() => {
    if (unifiedInboxView) return "所有收件箱";
    if (starredView) return flagTexts.folderLabel;
    return currentFolder ? folderShortName(currentFolder) : null;
  }, [currentFolder, starredView, unifiedInboxView]);

  const folderFullTitle = useMemo(() => {
    if (unifiedInboxView) return "所有收件箱";
    if (starredView) return flagTexts.folderLabel;
    return currentFolder ? folderFullPath(currentFolder) : null;
  }, [currentFolder, starredView, unifiedInboxView]);

  const refresh = useCallback(async () => {
    try {
      setAccounts(await invoke<Account[]>("list_accounts"));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const refreshStarredCount = useCallback(async (targetAccountId: string) => {
    const epoch = accountEpochRef.current;
    const seq = ++starredCountSeqRef.current;
    try {
      const items = await invoke<Message[]>("list_starred_messages", {
        accountId: targetAccountId,
      });
      if (
        accountEpochRef.current === epoch &&
        starredCountSeqRef.current === seq &&
        activeScopeRef.current.accountId === targetAccountId
      ) {
        setStarredCount(items.filter((m) => isUnread(m)).length);
      }
    } catch {
      // 星标计数刷新失败不打断主流程
    }
  }, []);

  const refreshUnifiedInboxCount = useCallback(async () => {
    if ((accountsRef.current?.length ?? 0) < 2) {
      unifiedCountSeqRef.current += 1;
      setUnifiedInboxCount(0);
      return;
    }
    const seq = ++unifiedCountSeqRef.current;
    try {
      const items = await invoke<Message[]>("list_unified_inbox");
      if (
        unifiedCountSeqRef.current === seq &&
        (accountsRef.current?.length ?? 0) >= 2
      ) {
        setUnifiedInboxCount(items.filter((m) => isUnread(m)).length);
      }
    } catch {
      // 后台所有收件箱计数刷新失败不打断主流程
    }
  }, []);

  useEffect(() => {
    if (!accounts || accounts.length < 2) {
      unifiedCountSeqRef.current += 1;
      setUnifiedInboxCount(0);
      return;
    }
    void refreshUnifiedInboxCount();
  }, [accounts, refreshUnifiedInboxCount]);

  const reloadMessages = useCallback(
    async (targetAccountId: string, targetFolderId: string) => {
      if (unifiedInboxView) {
        const seq = ++unifiedCountSeqRef.current;
        const next = await invoke<Message[]>("list_unified_inbox");
        if (
          unifiedCountSeqRef.current === seq &&
          (accountsRef.current?.length ?? 0) >= 2
        ) {
          setUnifiedInboxCount(next.filter((m) => isUnread(m)).length);
        }
        if (!activeScopeRef.current.unifiedInboxView) return null;
        setMessages(next);
        return next;
      }
      if (starredView) {
        const epoch = accountEpochRef.current;
        const countSeq = starredCountSeqRef.current;
        const next = await invoke<Message[]>("list_starred_messages", {
          accountId: targetAccountId,
        });
        if (
          accountEpochRef.current !== epoch ||
          activeScopeRef.current.accountId !== targetAccountId ||
          !activeScopeRef.current.starredView
        ) {
          return null;
        }
        setMessages(next);
        if (starredCountSeqRef.current === countSeq) {
          setStarredCount(next.filter((m) => isUnread(m)).length);
        }
        return next;
      }
      const epoch = accountEpochRef.current;
      const seq = nextFolderCountSeq(targetAccountId, targetFolderId);
      const next = await invoke<Message[]>("list_messages", {
        accountId: targetAccountId,
        folderId: targetFolderId,
      });
      if (
        accountEpochRef.current !== epoch ||
        activeScopeRef.current.accountId !== targetAccountId ||
        activeScopeRef.current.folderId !== targetFolderId ||
        activeScopeRef.current.starredView ||
        activeScopeRef.current.unifiedInboxView
      ) {
        return null;
      }
      setMessages(next);
      recordFolderCount(
        targetAccountId,
        targetFolderId,
        next.filter((m) => isUnread(m)).length,
        seq,
        next.length,
      );
      return next;
    },
    [starredView, unifiedInboxView, nextFolderCountSeq, recordFolderCount],
  );

  // 自动选中首个账户；当前账户被删除后回退到下一个账户（或置空）。
  useEffect(() => {
    if (accounts === null) return;
    if (accounts.length === 0) {
      if (accountId !== null) setAccountId(null);
      return;
    }
    if (accountId === null || !accounts.some((one) => one.id === accountId)) {
      setAccountId(accounts[0]!.id);
    }
  }, [accounts, accountId]);

  useEffect(() => {
    if (
      pendingOpen &&
      pendingOpen.accountId === accountId &&
      pendingOpen.folderId === folderId
    ) {
      return;
    }
    // 只有当 folders 确实属于当前 accountId 时才兜底选收件箱，避免跨账号跳转原信时用旧账号的 folders 冲掉目标 folderId。
    if (
      foldersAccountId === accountId &&
      folders.length > 0 &&
      (folderId === null || !folders.some((f) => f.id === folderId))
    ) {
      const inbox = folders.find(
        (f) => f.name.includes("收件") || f.name.toLowerCase() === "inbox",
      );
      setFolderId(inbox?.id ?? folders[0]!.id);
    }
  }, [folders, foldersAccountId, folderId, accountId, pendingOpen]);

  useEffect(() => {
    void refresh();
    void loadAttachmentLimits((cmd) => invoke<unknown>(cmd));
  }, [refresh]);

  // 订阅账户事件。
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    for (const name of ACCOUNT_EVENTS) {
      void listen(name, () => {
        void refresh();
      })
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch((e) => setError(String(e)));
    }

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [refresh]);

  const runBriefingRefresh = useCallback(async () => {
    if (!aiMasterEnabledRef.current || !autoBriefingPrefsRef.current.enabled) {
      return;
    }
    setBriefingLoading(true);
    try {
      const snap = await refreshBriefing({
        accounts: accountsRef.current ?? [],
        todos: todosRef.current,
        currentAccountId: activeScopeRef.current.accountId,
      });
      setBriefingSnapshot(snap);
    } finally {
      setBriefingLoading(false);
    }
  }, []);

  // 冷启动恢复缓存 + 增量追平刷新 + 每日首次打开自动弹窗 + 本地跨日滚动重置
  useEffect(() => {
    if (!aiMasterEnabled || !autoBriefingPrefs.enabled) {
      cancelPendingBriefingRefresh();
      return;
    }
    const rolled = ensureDailyRollover();
    const cached = getBriefingSnapshot();
    if (rolled || !cached) {
      setBriefingSnapshot(null);
    } else {
      setBriefingSnapshot(cached);
    }
    void runBriefingRefresh();

    if (shouldAutoPopupBriefing(aiMasterEnabled, autoBriefingPrefs)) {
      markBriefingPopupShown();
      setBriefingOpen(true);
    }

    let midnightTimer = 0;
    const scheduleNextMidnight = () => {
      window.clearTimeout(midnightTimer);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
      const delay = Math.max(5_000, next.getTime() - now.getTime());
      midnightTimer = window.setTimeout(() => {
        checkRollover();
        scheduleNextMidnight();
      }, delay);
    };
    const checkRollover = () => {
      if (!aiMasterEnabledRef.current || !autoBriefingPrefsRef.current.enabled) return;
      if (ensureDailyRollover()) {
        void runBriefingRefresh();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) checkRollover();
    };
    scheduleNextMidnight();
    window.addEventListener("focus", checkRollover);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(midnightTimer);
      window.removeEventListener("focus", checkRollover);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [aiMasterEnabled, autoBriefingPrefs.enabled, autoBriefingPrefs.firstOpenPopup, runBriefingRefresh]);

  const handleToggleBriefingItemDone = useCallback(
    (item: BriefingItem, nextDone: boolean) => {
      if (item.kind === "due_today" && item.todoId) {
        setTodos(updateTodoItem(item.todoId, { done: nextDone }));
        return;
      }
      const next = upsertBriefingTodo({
        messageId: item.messageId,
        accountId: item.accountId,
        folderId: item.folderId,
        uid: item.uid,
        title: item.subject,
        sender: item.sender,
        kind: item.todoKind ?? "todo",
        itemKey: item.todoItemKey ?? item.kind,
        source: "briefing",
        dueAt: item.dueAt,
        done: nextDone,
      });
      setTodos(next);
    },
    [],
  );

  // 订阅同步状态 / 同步错误 / 操作队列变更事件。
  useEffect(() => {
    let disposed = false;
    let pendingVisibleRefresh = false;
    const unlisteners: UnlistenFn[] = [];

    const flushVisibleRefresh = () => {
      void invoke("set_app_background", { background: document.hidden }).catch(() => undefined);
      if (document.hidden || !pendingVisibleRefresh) return;
      pendingVisibleRefresh = false;
      void refresh();
      const scope = activeScopeRef.current;
      if (scope.accountId) {
        void refreshStarredCount(scope.accountId);
      }
    };
    document.addEventListener("visibilitychange", flushVisibleRefresh);

    const register = <T,>(eventName: string, handler: (event: { payload: T }) => void) => {
      void listen<T>(eventName, handler)
        .then((disposeListener) => {
          if (disposed) disposeListener();
          else unlisteners.push(disposeListener);
        })
        .catch((e) => setError(String(e)));
    };

    register<SyncStateEvent>(SYNC_EVENT, (event) => {
      const accId = event.payload?.payload?.account_id;
      const state = event.payload?.payload?.state;
      if (accId && state) {
        setSyncStates((prev) => ({ ...prev, [accId]: state }));
        if (state === SYNC_DONE_STATE) {
          recordLastSyncAt(accId, Date.now());
          setSyncErrors((prev) => {
            if (!(accId in prev)) return prev;
            const next = { ...prev };
            delete next[accId];
            return next;
          });
          if (document.hidden) {
            // 窗口在后台/熄屏时延迟 UI 列表与角标拉取，切回前台时合并刷新一次，显著降耗
            pendingVisibleRefresh = true;
            return;
          }
          const scope = activeScopeRef.current;
          if (scope.accountId && accId === scope.accountId) {
            void refreshStarredCount(scope.accountId);
            const accFolders = foldersByAccountRef.current[scope.accountId] ?? [];
            const inbox = accFolders.find((f) => defaultFolderRank(f) === 0);
            if (
              inbox &&
              (scope.starredView || scope.unifiedInboxView || scope.folderId !== inbox.id)
            ) {
              void refreshFolderCount(scope.accountId, inbox.id);
            }
          }
        }
      }
      if (!state || state === SYNC_DONE_STATE) {
        if (document.hidden) {
          pendingVisibleRefresh = true;
          return;
        }
        void refresh();
        if (aiMasterEnabledRef.current && autoBriefingPrefsRef.current.enabled) {
          scheduleDebouncedBriefingRefresh(() => runBriefingRefresh(), 1200);
        }
        const scope = activeScopeRef.current;
        if (!accId && scope.accountId) {
          void refreshStarredCount(scope.accountId);
          const accFolders = foldersByAccountRef.current[scope.accountId] ?? [];
          const inbox = accFolders.find((f) => defaultFolderRank(f) === 0);
          if (
            inbox &&
            (scope.starredView || scope.unifiedInboxView || scope.folderId !== inbox.id)
          ) {
            void refreshFolderCount(scope.accountId, inbox.id);
          }
        }
      }
    });

    register<NewMailEventPayload>(NEW_MAIL_EVENT, (event) => {
      const payload = event.payload;
      if (!payload || !payload.accountId || typeof payload.added !== "number" || payload.added <= 0) {
        return;
      }
      if (
        payload.source === "manual" &&
        (manualSyncSuppressRef.current.get(payload.accountId) ?? 0) > Date.now()
      ) {
        return;
      }
      const settings = loadNotificationSettings();
      if (
        !shouldShowInAppNewMailNotice(settings, {
          accountId: payload.accountId,
          focused: Boolean(payload.focused),
          systemNotified: Boolean(payload.systemNotified),
        })
      ) {
        return;
      }
      pushNewMailNotice(payload.added);
    });

    register<SyncErrorEvent>(SYNC_ERROR_EVENT, (event) => {
      const accId = event.payload?.payload?.account_id;
      const msg = event.payload?.payload?.message;
      if (accId && msg) {
        setSyncErrors((prev) => ({ ...prev, [accId]: msg }));
      }
    });

    register<OpsChangedEvent>(OPS_CHANGED_EVENT, (event) => {
      const accId = event.payload?.payload?.account_id;
      const scope = activeScopeRef.current;
      if (scope.unifiedInboxView) {
        const seq = ++unifiedCountSeqRef.current;
        void invoke<Message[]>("list_unified_inbox")
          .then((items) => {
            if (
              unifiedCountSeqRef.current === seq &&
              (accountsRef.current?.length ?? 0) >= 2
            ) {
              setUnifiedInboxCount(items.filter((m) => isUnread(m)).length);
            }
            if (activeScopeRef.current.unifiedInboxView) {
              setMessages(items);
            }
          })
          .catch(() => undefined);
        if (scope.accountId && (!accId || accId === scope.accountId)) {
          void refreshStarredCount(scope.accountId);
          const accFolders = foldersByAccountRef.current[scope.accountId] ?? [];
          const inbox = accFolders.find((f) => defaultFolderRank(f) === 0);
          if (inbox) {
            void refreshFolderCount(scope.accountId, inbox.id);
          }
          if (scope.folderId && scope.folderId !== inbox?.id) {
            void refreshFolderCount(scope.accountId, scope.folderId);
          }
        }
      } else {
        if ((accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        if (accId && accId === scope.accountId) {
          if (scope.starredView) {
            const epoch = accountEpochRef.current;
            const countSeq = starredCountSeqRef.current;
            void invoke<Message[]>("list_starred_messages", { accountId: accId })
              .then((items) => {
                if (
                  accountEpochRef.current === epoch &&
                  activeScopeRef.current.accountId === accId &&
                  activeScopeRef.current.starredView
                ) {
                  setMessages(items);
                  if (starredCountSeqRef.current === countSeq) {
                    setStarredCount(items.filter((m) => isUnread(m)).length);
                  }
                }
              })
              .catch(() => undefined);
            const accFolders = foldersByAccountRef.current[accId] ?? [];
            const inbox = accFolders.find((f) => defaultFolderRank(f) === 0);
            if (inbox) {
              void refreshFolderCount(accId, inbox.id);
            }
            if (scope.folderId && scope.folderId !== inbox?.id) {
              void refreshFolderCount(accId, scope.folderId);
            }
          } else if (scope.folderId) {
            const targetFolderId = scope.folderId;
            const epoch = accountEpochRef.current;
            const seq = nextFolderCountSeq(accId, targetFolderId);
            void invoke<Message[]>("list_messages", {
              accountId: accId,
              folderId: targetFolderId,
            })
              .then((items) => {
                recordFolderCount(
                  accId,
                  targetFolderId,
                  items.filter((m) => isUnread(m)).length,
                  seq,
                  items.length,
                );
                if (
                  accountEpochRef.current === epoch &&
                  activeScopeRef.current.accountId === accId &&
                  activeScopeRef.current.folderId === targetFolderId &&
                  !activeScopeRef.current.starredView &&
                  !activeScopeRef.current.unifiedInboxView
                ) {
                  setMessages(items);
                }
              })
              .catch(() => undefined);
            void refreshStarredCount(accId);
            void refreshAllFolderCounts(accId);
          } else {
            void refreshStarredCount(accId);
            void refreshAllFolderCounts(accId);
          }
        }
      }
    });

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", flushVisibleRefresh);
      for (const unlisten of unlisteners) unlisten();
    };
  }, [
    refresh,
    refreshStarredCount,
    refreshUnifiedInboxCount,
    refreshFolderCount,
    refreshAllFolderCounts,
    nextFolderCountSeq,
    recordFolderCount,
    recordLastSyncAt,
    pushNewMailNotice,
  ]);

  useEffect(() => {
    const prevAccountId = prevAccountIdRef.current;
    prevAccountIdRef.current = accountId;
    accountEpochRef.current += 1;
    starredCountSeqRef.current += 1;
    setStarredCount(0);
    if (!accountId) {
      setStarredView(false);
      setUnifiedInboxView(false);
      setFolders([]);
      setFoldersAccountId(null);
      setFolderId(null);
      setMessages([]);
      clearOpenMessage();
      setSelectedIds(new Set());
      return;
    }
    if (prevAccountId && prevAccountId !== accountId) {
      setStarredView(false);
      setUnifiedInboxView(false);
      if (isAutoCloseOnAccountSwitchEnabled()) {
        clearOpenMessage();
      }
    }
    void refreshStarredCount(accountId);
    const epoch = accountEpochRef.current;
    let cancelled = false;
    void invoke<Folder[]>("list_folders", { accountId })
      .then((nextFolders) => {
        if (cancelled || accountEpochRef.current !== epoch) return;
        setFolders(nextFolders);
        setFoldersAccountId(accountId);
        setFoldersByAccount((prev) => ({ ...prev, [accountId]: nextFolders }));
        // 一次性聚合刷新该账号下所有系统与自定义文件夹计数，保证始终稳定可见、不再点开才出现或切走消失。
        void refreshAllFolderCounts(accountId, nextFolders, epoch);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, refreshStarredCount, refreshAllFolderCounts, clearOpenMessage]);

  // #48：当关闭「切账号自动关闭正文」导致阅读区保留了另一账号邮件时，确保能拿到该邮件所属账号的文件夹列表。
  const openMessageAccountId = message?.accountId ?? null;
  useEffect(() => {
    if (!openMessageAccountId || openMessageAccountId === accountId) return;
    if (openMessageAccountId in foldersByAccount) return;
    let cancelled = false;
    void invoke<Folder[]>("list_folders", { accountId: openMessageAccountId })
      .then((nextFolders) => {
        if (cancelled) return;
        setFoldersByAccount((prev) => ({ ...prev, [openMessageAccountId]: nextFolders }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [openMessageAccountId, accountId, foldersByAccount]);

  useEffect(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
    setBatchMoveOpen(false);
    const isPendingMessage = (target: Message) => {
      const pending = pendingOpenRef.current;
      return Boolean(
        pending &&
          pending.accountId === target.accountId &&
          pending.folderId === target.folderId &&
          pending.uid === target.uid,
      );
    };
    let cancelled = false;
    if (unifiedInboxView) {
      const seq = ++unifiedCountSeqRef.current;
      void invoke<Message[]>("list_unified_inbox")
        .then((items) => {
          if (
            unifiedCountSeqRef.current === seq &&
            (accountsRef.current?.length ?? 0) >= 2
          ) {
            setUnifiedInboxCount(items.filter((m) => isUnread(m)).length);
          }
          if (cancelled || !activeScopeRef.current.unifiedInboxView) return;
          setMessages(items);
          const current = messageRef.current;
          if (
            current &&
            accountId &&
            current.accountId === accountId &&
            !isPendingMessage(current) &&
            (items.length === 0 || !messageMatchesList(current, items))
          ) {
            clearOpenMessage();
          }
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
      return () => {
        cancelled = true;
      };
    }
    if (!accountId) {
      setMessages([]);
      clearOpenMessage();
      return;
    }
    if (starredView) {
      const currentBefore = messageRef.current;
      if (
        currentBefore &&
        currentBefore.accountId === accountId &&
        !isStarred(currentBefore) &&
        !isPendingMessage(currentBefore)
      ) {
        clearOpenMessage();
      }
      const epoch = accountEpochRef.current;
      const countSeq = starredCountSeqRef.current;
      void invoke<Message[]>("list_starred_messages", { accountId })
        .then((items) => {
          if (
            !cancelled &&
            accountEpochRef.current === epoch &&
            activeScopeRef.current.accountId === accountId &&
            activeScopeRef.current.starredView
          ) {
            setMessages(items);
            if (starredCountSeqRef.current === countSeq) {
              setStarredCount(items.filter((m) => isUnread(m)).length);
            }
            const current = messageRef.current;
            if (
              current &&
              current.accountId === accountId &&
              !isPendingMessage(current) &&
              (items.length === 0 || !messageMatchesList(current, items))
            ) {
              clearOpenMessage();
            }
          }
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
      return () => {
        cancelled = true;
      };
    }
    if (!folderId) {
      setMessages([]);
      if (messageRef.current?.accountId === accountId) {
        clearOpenMessage();
      }
      return;
    }
    // #66：同账号内切换普通文件夹时，提前清空不属于目标文件夹的已打开邮件，避免慢网期间短暂残留旧正文与操作按钮。
    const currentBefore = messageRef.current;
    if (
      currentBefore &&
      currentBefore.accountId === accountId &&
      currentBefore.folderId !== folderId &&
      !isPendingMessage(currentBefore)
    ) {
      clearOpenMessage();
    }
    const epoch = accountEpochRef.current;
    const seq = nextFolderCountSeq(accountId, folderId);
    void invoke<Message[]>("list_messages", { accountId, folderId })
      .then((items) => {
        // 无论是否切走，真实查回的文件夹计数始终有效，避免切走文件夹时计数被丢弃或失步。
        recordFolderCount(
          accountId,
          folderId,
          items.filter((m) => isUnread(m)).length,
          seq,
          items.length,
        );
        if (
          cancelled ||
          accountEpochRef.current !== epoch ||
          activeScopeRef.current.accountId !== accountId ||
          activeScopeRef.current.folderId !== folderId ||
          activeScopeRef.current.starredView ||
          activeScopeRef.current.unifiedInboxView
        ) {
          return;
        }
        setMessages(items);
        const current = messageRef.current;
        if (
          current &&
          current.accountId === accountId &&
          !isPendingMessage(current) &&
          (items.length === 0 || !messageMatchesList(current, items))
        ) {
          clearOpenMessage();
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [
    accountId,
    folderId,
    starredView,
    unifiedInboxView,
    clearOpenMessage,
    messageMatchesList,
    nextFolderCountSeq,
    recordFolderCount,
  ]);

  // 切邮件时清掉上一封的附件错误。
  useEffect(() => {
    setAttachmentError(null);
  }, [message?.uid]);

  const handleOpenHit = useCallback((hit: SearchHit) => {
    activeScopeRef.current = {
      accountId: hit.accountId,
      folderId: hit.folderId,
      starredView: false,
      unifiedInboxView: false,
    };
    pendingOpenRef.current = hit;
    setSettingsOpen(false);
    setAttachmentsOpen(false);
    setTodosOpen(false);
    setStarredView(false);
    setUnifiedInboxView(false);
    setFilter("all");
    setPendingOpen(hit);
    setAccountId(hit.accountId);
    setFolderId(hit.folderId);
  }, []);

  const handleJumpToMessage = useCallback(
    (target: { accountId: string; folderId: string; uid: number }) => {
      handleOpenHit({
        messageId: `${target.accountId}:${target.folderId}:${target.uid}`,
        accountId: target.accountId,
        folderId: target.folderId,
        uid: target.uid,
        subject: "",
        from: "",
        snippet: "",
        dateSent: null,
      });
    },
    [handleOpenHit],
  );

  const handleAddTodo = useCallback(
    (target: Message) => {
      const sender = target.from[0];
      const next = addTodoFromMessage({
        messageId: target.id,
        accountId: target.accountId,
        folderId: target.folderId,
        uid: target.uid,
        title: sanitizeDisplaySubject(target.subject, "（无主题邮件）"),
        sender: sanitizeDisplaySender(sender?.name, sender?.email, "未知发件人"),
      });
      setTodos(next);
      showNotice({ kind: "ok", text: "已加入待办事项" });
    },
    [showNotice],
  );

  useEffect(() => {
    if (
      !pendingOpen ||
      accountId !== pendingOpen.accountId ||
      folderId !== pendingOpen.folderId ||
      messages.length === 0
    ) {
      return;
    }
    const found = messages.find(
      (item) =>
        item.accountId === pendingOpen.accountId &&
        item.folderId === pendingOpen.folderId &&
        item.uid === pendingOpen.uid,
    );
    if (found) {
      setMessage(found);
      setPendingOpen(null);
    }
  }, [pendingOpen, accountId, folderId, messages]);

  const handleDeleteAccount = useCallback(
    async (id: string) => {
      try {
        await invoke<boolean>("delete_account", { id });
        setLastSyncAtByAccount((prev) => deleteLastSyncAt(prev, id));
        setSyncStates((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setSyncErrors((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        showNotice({ kind: "ok", text: "账户已删除" });
        await refresh();
      } catch (e) {
        setError(String(e));
      }
    },
    [refresh, showNotice],
  );

  const handleSynced = useCallback(
    async (
      result: SyncResult,
      syncedAccountId?: string,
      options?: { quiet?: boolean },
    ) => {
      const targetId = syncedAccountId ?? activeScopeRef.current.accountId;
      if (targetId) {
        recordLastSyncAt(targetId, Date.now());
        setSyncStates((prev) => ({ ...prev, [targetId]: "online" }));
        setSyncErrors((prev) => {
          if (!(targetId in prev)) return prev;
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      }
      const {
        accountId: currentAccountId,
        folderId: currentFolderId,
        starredView: isStarredView,
        unifiedInboxView: isUnifiedView,
      } = activeScopeRef.current;
      if (currentAccountId) {
        const epoch = accountEpochRef.current;
        const nextFolders = await invoke<Folder[]>("list_folders", {
          accountId: currentAccountId,
        });
        if (
          accountEpochRef.current === epoch &&
          activeScopeRef.current.accountId === currentAccountId
        ) {
          setFolders(nextFolders);
          setFoldersByAccount((prev) => ({ ...prev, [currentAccountId]: nextFolders }));
        }
        const inbox = nextFolders.find((f) => defaultFolderRank(f) === 0);
        if (isUnifiedView) {
          const seq = ++unifiedCountSeqRef.current;
          const items = await invoke<Message[]>("list_unified_inbox");
          if (
            unifiedCountSeqRef.current === seq &&
            (accountsRef.current?.length ?? 0) >= 2
          ) {
            setUnifiedInboxCount(items.filter((m) => isUnread(m)).length);
          }
          if (activeScopeRef.current.unifiedInboxView) {
            setMessages(items);
          }
          void refreshStarredCount(currentAccountId);
          if (inbox) {
            void refreshFolderCount(currentAccountId, inbox.id);
          }
        } else {
          if ((accountsRef.current?.length ?? 0) >= 2) {
            void refreshUnifiedInboxCount();
          }
          if (isStarredView) {
            const countSeq = starredCountSeqRef.current;
            const items = await invoke<Message[]>("list_starred_messages", {
              accountId: currentAccountId,
            });
            if (
              accountEpochRef.current === epoch &&
              activeScopeRef.current.accountId === currentAccountId &&
              activeScopeRef.current.starredView
            ) {
              setMessages(items);
              if (starredCountSeqRef.current === countSeq) {
                setStarredCount(items.filter((m) => isUnread(m)).length);
              }
            }
            if (inbox) {
              void refreshFolderCount(currentAccountId, inbox.id);
            }
            if (currentFolderId && currentFolderId !== inbox?.id) {
              void refreshFolderCount(currentAccountId, currentFolderId);
            }
          } else if (currentFolderId) {
            const seq = nextFolderCountSeq(currentAccountId, currentFolderId);
            const items = await invoke<Message[]>("list_messages", {
              accountId: currentAccountId,
              folderId: currentFolderId,
            });
            if (
              accountEpochRef.current === epoch &&
              activeScopeRef.current.accountId === currentAccountId &&
              activeScopeRef.current.folderId === currentFolderId &&
              !activeScopeRef.current.starredView &&
              !activeScopeRef.current.unifiedInboxView
            ) {
              setMessages(items);
              recordFolderCount(
                currentAccountId,
                currentFolderId,
                items.filter((m) => isUnread(m)).length,
                seq,
                items.length,
              );
            }
            void refreshStarredCount(currentAccountId);
            if (inbox && inbox.id !== currentFolderId) {
              void refreshFolderCount(currentAccountId, inbox.id);
            }
          } else {
            void refreshStarredCount(currentAccountId);
            if (inbox) {
              void refreshFolderCount(currentAccountId, inbox.id);
            }
          }
        }
      }
      if (!options?.quiet) {
        showNotice({
          kind: "ok",
          text: `同步完成：${result.folders} 个文件夹，新增 ${result.added} 封`,
        });
      }
    },
    [
      showNotice,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      refreshFolderCount,
      nextFolderCountSeq,
      recordFolderCount,
      recordLastSyncAt,
    ],
  );

  const handleSyncFailed = useCallback((targetAccountId: string, message: string) => {
    setSyncStates((prev) =>
      prev[targetAccountId] === "reauth_required"
        ? prev
        : { ...prev, [targetAccountId]: "failed" },
    );
    setSyncErrors((prev) => ({ ...prev, [targetAccountId]: message }));
  }, []);

  const handleError = useCallback((msg: string) => setError(msg), []);
  const handleAttachmentError = useCallback((msg: string) => setAttachmentError(msg), []);
  const handleNotice = useCallback((n: Notice) => showNotice(n), [showNotice]);

  const handleSyncAccount = useCallback(
    async (
      targetAccountId: string,
      options?: { quiet?: boolean },
    ): Promise<SyncResult | null> => {
      if (!targetAccountId || syncingAccountsRef.current.has(targetAccountId)) {
        return null;
      }
      syncingAccountsRef.current.add(targetAccountId);
      setSyncingAccountIds(new Set(syncingAccountsRef.current));
      setSyncStates((prev) => ({ ...prev, [targetAccountId]: "syncing" }));
      if (options?.quiet) {
        manualSyncSuppressRef.current.set(targetAccountId, Date.now() + 30_000);
      }
      try {
        const result = await invoke<SyncResult>("sync_account", {
          accountId: targetAccountId,
          credential: null,
        });
        setSyncStates((prev) => ({ ...prev, [targetAccountId]: "online" }));
        recordLastSyncAt(targetAccountId, Date.now());
        setSyncErrors((prev) => {
          if (!(targetAccountId in prev)) return prev;
          const next = { ...prev };
          delete next[targetAccountId];
          return next;
        });
        if (targetAccountId === activeScopeRef.current.accountId) {
          await handleSynced(result, targetAccountId, options);
        } else {
          if (activeScopeRef.current.unifiedInboxView) {
            const seq = ++unifiedCountSeqRef.current;
            const items = await invoke<Message[]>("list_unified_inbox").catch(() => null);
            if (items) {
              if (
                unifiedCountSeqRef.current === seq &&
                (accountsRef.current?.length ?? 0) >= 2
              ) {
                setUnifiedInboxCount(items.filter((m) => isUnread(m)).length);
              }
              if (activeScopeRef.current.unifiedInboxView) {
                setMessages(items);
              }
            }
          }
          await refresh();
          if (!options?.quiet) {
            showNotice({
              kind: "ok",
              text: `同步完成：${result.folders} 个文件夹，新增 ${result.added} 封`,
            });
          }
        }
        return result;
      } catch (e) {
        setSyncStates((prev) => ({ ...prev, [targetAccountId]: "failed" }));
        setSyncErrors((prev) => ({ ...prev, [targetAccountId]: String(e) }));
        setError(String(e));
        return null;
      } finally {
        if (options?.quiet) {
          manualSyncSuppressRef.current.set(targetAccountId, Date.now() + 800);
        }
        syncingAccountsRef.current.delete(targetAccountId);
        setSyncingAccountIds(new Set(syncingAccountsRef.current));
      }
    },
    [handleSynced, refresh, showNotice, recordLastSyncAt],
  );

  const handleSync = useCallback(async () => {
    if (!accountId) return;
    const liveOn = loadDesktopPrefs().liveActivityEnabled;
    if (liveOn) {
      void invoke("update_live_activity_status", {
        phase: "syncing",
        text: "正在收信…",
        tooltip: "Smail · 正在收信",
      }).catch(() => undefined);
    }
    const result = await handleSyncAccount(accountId, { quiet: true });
    const inboxAdded = Math.max(0, result?.inboxAdded ?? 0);
    if (inboxAdded > 0) {
      pushNewMailNotice(inboxAdded);
    }
    if (liveOn) {
      void invoke("update_live_activity_status", {
        phase: "idle",
        text: inboxAdded > 0 ? `收到 ${inboxAdded} 封新邮件` : "状态：就绪",
        tooltip: inboxAdded > 0 ? `Smail · 收到 ${inboxAdded} 封新邮件` : "Smail",
      }).catch(() => undefined);
    }
  }, [accountId, handleSyncAccount, pushNewMailNotice]);

  const handleVaultImported = useCallback(async () => {
    try {
      const latest = await invoke<Account[]>("list_accounts");
      refresh();
      if (Array.isArray(latest) && latest.length > 0) {
        await Promise.all(
          latest.map((acc) => handleSyncAccount(acc.id, { quiet: true })),
        );
      }
    } catch {
      refresh();
    }
  }, [handleSyncAccount, refresh]);

  const handleSyncAllAccounts = useCallback(async () => {
    const list = accountsRef.current ?? [];
    if (list.length === 0) return;
    const liveOn = loadDesktopPrefs().liveActivityEnabled;
    if (liveOn) {
      void invoke("update_live_activity_status", {
        phase: "syncing",
        text: "正在收信…",
        tooltip: "Smail · 正在同步全部邮箱",
      }).catch(() => undefined);
    }
    const results = await Promise.all(
      list.map((acc) => handleSyncAccount(acc.id, { quiet: true })),
    );
    const totalInboxAdded = results.reduce(
      (sum, item) => sum + Math.max(0, item?.inboxAdded ?? 0),
      0,
    );
    if (totalInboxAdded > 0) {
      pushNewMailNotice(totalInboxAdded);
    }
    if (liveOn) {
      void invoke("update_live_activity_status", {
        phase: "idle",
        text: totalInboxAdded > 0 ? `收到 ${totalInboxAdded} 封新邮件` : "状态：就绪",
        tooltip:
          totalInboxAdded > 0
            ? `Smail · 收到 ${totalInboxAdded} 封新邮件`
            : "Smail",
      }).catch(() => undefined);
    }
  }, [handleSyncAccount, pushNewMailNotice]);

  const ordered = useMemo(
    () =>
      [...messages]
        .filter((item) => {
          if (filter === "unread") return isUnread(item);
          if (filter === "starred") return isStarred(item);
          return true;
        })
        .sort((a, b) => {
          const timeA = a.dateSent ?? a.internalDate ?? 0;
          const timeB = b.dateSent ?? b.internalDate ?? 0;
          if (timeB !== timeA) return timeB - timeA;
          return b.uid - a.uid;
        }),
    [messages, filter],
  );

  const { displayedMessages, threadCounts } = useMemo(() => {
    if (!threadMode) {
      return { displayedMessages: ordered, threadCounts: null as Record<string, number> | null };
    }
    const threads = groupMessagesIntoThreads(ordered);
    const counts: Record<string, number> = {};
    for (const t of threads) {
      if (t.members.length > 1) counts[t.head.id] = t.members.length;
    }
    return {
      displayedMessages: threads.map((t) => t.head),
      threadCounts: counts,
    };
  }, [ordered, threadMode]);

  const handleSetFlag = useCallback(
    async (
      target: Message,
      flag: FlagTarget,
      value: boolean,
      options?: { silent?: boolean },
    ) => {
      const targetKey = `${target.accountId}:${target.folderId}:${target.uid}`;
      if (flag === "seen") {
        if (!value) {
          manualUnreadKeyRef.current = targetKey;
        } else if (manualUnreadKeyRef.current === targetKey) {
          manualUnreadKeyRef.current = null;
        }
      }
      try {
        const result = await invoke<FlagIntentResult>("set_message_flag", {
          accountId: target.accountId,
          folderId: target.folderId,
          uid: target.uid,
          flag,
          value,
        });
        if (!options?.silent) {
          const prevValue = !value;
          const undoAction: ToastAction = {
            label: "撤销",
            onClick: () => {
              void (async () => {
                try {
                  if (flag === "seen" && !prevValue) {
                    manualUnreadKeyRef.current = `${target.accountId}:${target.folderId}:${target.uid}`;
                  } else if (flag === "seen" && prevValue) {
                    manualUnreadKeyRef.current = null;
                  }
                  await invoke<FlagIntentResult>("set_message_flag", {
                    accountId: target.accountId,
                    folderId: target.folderId,
                    uid: target.uid,
                    flag,
                    value: prevValue,
                  });
                  const scope = activeScopeRef.current;
                  if (
                    scope.accountId &&
                    (scope.folderId || scope.starredView || scope.unifiedInboxView)
                  ) {
                    const restored = await reloadMessages(scope.accountId, scope.folderId ?? "");
                    if (restored) {
                      setMessage((prev) =>
                        prev && prev.id === target.id
                          ? (restored.find((m) => m.id === target.id) ?? prev)
                          : prev,
                      );
                    }
                  }
                  void refreshFolderCount(target.accountId, target.folderId);
                  if (scope.accountId) void refreshStarredCount(scope.accountId);
                  if ((accountsRef.current?.length ?? 0) >= 2) void refreshUnifiedInboxCount();
                  showNotice({ kind: "ok", text: "已撤销" });
                } catch (err) {
                  setError(String(err));
                }
              })();
            },
          };
          showNotice(describeFlagIntent(result), undoAction);
        }
      } catch (e) {
        if (!options?.silent) {
          setError(String(e));
        }
        return;
      }

      if (flag === "flagged" && activeScopeRef.current.accountId === target.accountId) {
        if (isStarred(target) !== value && isUnread(target)) {
          starredCountSeqRef.current += 1;
          setStarredCount((prev) => Math.max(0, prev + (value ? 1 : -1)));
        }
        void refreshStarredCount(target.accountId);
      }
      if (flag === "seen" && isUnread(target) === value) {
        const delta = value ? -1 : 1;
        const prevFolderUnread =
          folderCountsByAccountRef.current[target.accountId]?.[target.folderId];
        if (prevFolderUnread !== undefined) {
          recordFolderCount(
            target.accountId,
            target.folderId,
            Math.max(0, prevFolderUnread + delta),
          );
        }
        if (isStarred(target) && activeScopeRef.current.accountId === target.accountId) {
          starredCountSeqRef.current += 1;
          setStarredCount((prev) => Math.max(0, prev + delta));
          void refreshStarredCount(target.accountId);
        }
        if ((accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
      }

      try {
        const next = await reloadMessages(target.accountId, target.folderId);
        if (next) {
          setMessage((prev) => {
            if (!prev || prev.id !== target.id) return prev;
            return next.find((m) => m.id === target.id) ?? prev;
          });
        } else {
          // 跨账号保留阅读时，当前列表属于另一账号：直接在已打开正文状态上更新本地 flags。
          const bit = flag === "flagged" ? 4 : 1;
          setMessage((prev) => {
            if (!prev || prev.id !== target.id) return prev;
            return {
              ...prev,
              flags: value ? prev.flags | bit : prev.flags & ~bit,
            };
          });
        }
      } catch (e) {
        if (!options?.silent) {
          setError(String(e));
        }
      }
    },
    [reloadMessages, refreshStarredCount, showNotice],
  );

  // 打开未读邮件停留 1 秒自动标记为已读（快速切换邮件会取消计时，手动标未读不重复翻回）。
  useEffect(() => {
    if (!message) {
      manualUnreadKeyRef.current = null;
      return;
    }
    const key = `${message.accountId}:${message.folderId}:${message.uid}`;
    if (manualUnreadKeyRef.current && manualUnreadKeyRef.current !== key) {
      manualUnreadKeyRef.current = null;
    }
    if (!isUnread(message) || manualUnreadKeyRef.current === key) {
      return;
    }
    const target = message;
    const delay = loadAppearance().markReadDelayMs;
    if (delay < 0) return;
    const timer = window.setTimeout(() => {
      if (manualUnreadKeyRef.current === key) return;
      void handleSetFlag(target, "seen", true, { silent: true });
    }, delay);
    return () => {
      window.clearTimeout(timer);
    };
  }, [message, handleSetFlag]);

  const handleToggleStar = useCallback(
    (target: Message) => handleSetFlag(target, "flagged", !isStarred(target)),
    [handleSetFlag],
  );

  const handleToggleSeen = useCallback(
    (target: Message) => handleSetFlag(target, "seen", isUnread(target)),
    [handleSetFlag],
  );

  /** 移除某批邮件后的选中态衔接：三栏模式下自动切到下一封，两栏/窄屏返回列表。 */
  const advanceAfterRemoval = useCallback(
    (removedIds: string[], nextList: Message[]) => {
      if (message && removedIds.includes(message.id)) {
        if (narrow || layout === "2col") {
          setMessage(null);
        } else {
          const prevIdx = ordered.findIndex((item) => item.id === message.id);
          const candidate =
            ordered.slice(prevIdx + 1).find((item) => !removedIds.includes(item.id)) ??
            ordered
              .slice(0, Math.max(0, prevIdx))
              .reverse()
              .find((item) => !removedIds.includes(item.id));
          setMessage(
            candidate ? (nextList.find((item) => item.id === candidate.id) ?? null) : null,
          );
        }
      }
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const id of removedIds) next.delete(id);
        return next;
      });
    },
    [message, narrow, layout, ordered],
  );

  const undoMovedMessages = useCallback(
    async (
      records: Array<{
        accountId: string;
        sourceFolderId: string;
        destinationFolderId: string;
        messages: Message[];
      }>,
      successText: string,
    ) => {
      try {
        let movedBack = 0;
        for (const rec of records) {
          if (rec.messages.length === 0) continue;
          const resolveDestUids = async (): Promise<number[]> => {
            const destItems = await invoke<Message[]>("list_messages", {
              accountId: rec.accountId,
              folderId: rec.destinationFolderId,
            }).catch(() => [] as Message[]);
            const matched: number[] = [];
            const usedIds = new Set<string>();
            for (const orig of rec.messages) {
              const found =
                destItems.find((m) => !usedIds.has(m.id) && m.id === orig.id) ??
                (orig.messageId
                  ? destItems.find((m) => !usedIds.has(m.id) && m.messageId === orig.messageId)
                  : undefined) ??
                destItems.find(
                  (m) =>
                    !usedIds.has(m.id) &&
                    m.subject === orig.subject &&
                    m.dateSent === orig.dateSent,
                );
              if (found) {
                usedIds.add(found.id);
                matched.push(found.uid);
              }
            }
            return matched;
          };

          let uidsToRestore = await resolveDestUids();
          if (uidsToRestore.length === 0) {
            await invoke("sync_account", { accountId: rec.accountId }).catch(() => undefined);
            uidsToRestore = await resolveDestUids();
          }
          if (uidsToRestore.length === 0) {
            uidsToRestore = rec.messages.map((m) => m.uid);
          }
          const res = await invoke<TransferIntentResult>("move_messages", {
            accountId: rec.accountId,
            folderId: rec.destinationFolderId,
            uids: uidsToRestore,
            destinationFolderId: rec.sourceFolderId,
          });
          if (res.applied > 0 || res.queued) {
            movedBack += uidsToRestore.length;
          }
        }
        const scope = activeScopeRef.current;
        if (scope.accountId && (scope.folderId || scope.starredView || scope.unifiedInboxView)) {
          await reloadMessages(scope.accountId, scope.folderId ?? "");
        }
        for (const rec of records) {
          void refreshFolderCount(rec.accountId, rec.sourceFolderId);
          void refreshFolderCount(rec.accountId, rec.destinationFolderId);
        }
        if (scope.accountId) {
          void refreshStarredCount(scope.accountId);
        }
        if ((accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        showNotice({ kind: "ok", text: movedBack > 0 ? successText : "已尝试撤销操作" });
      } catch (e) {
        setError(String(e));
      }
    },
    [
      reloadMessages,
      refreshFolderCount,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      showNotice,
    ],
  );

  const handleMoveMessages = useCallback(
    async (targets: Message[], destination: Folder) => {
      if (targets.length === 0) return;
      const groups = new Map<
        string,
        { accountId: string; folderId: string; uids: number[]; items: Message[] }
      >();
      for (const item of targets) {
        const key = `${item.accountId}\0${item.folderId}`;
        const existing = groups.get(key);
        if (existing) {
          existing.uids.push(item.uid);
          existing.items.push(item);
        } else {
          groups.set(key, {
            accountId: item.accountId,
            folderId: item.folderId,
            uids: [item.uid],
            items: [item],
          });
        }
      }
      try {
        let lastResult: TransferIntentResult | null = null;
        const undoRecords: Array<{
          accountId: string;
          sourceFolderId: string;
          destinationFolderId: string;
          messages: Message[];
        }> = [];
        for (const group of groups.values()) {
          lastResult = await invoke<TransferIntentResult>("move_messages", {
            accountId: group.accountId,
            folderId: group.folderId,
            uids: group.uids,
            destinationFolderId: destination.id,
          });
          if (lastResult.applied > 0 || lastResult.queued) {
            undoRecords.push({
              accountId: group.accountId,
              sourceFolderId: group.folderId,
              destinationFolderId: destination.id,
              messages: group.items,
            });
          }
        }
        if (lastResult) {
          const undoAction: ToastAction | undefined =
            undoRecords.length > 0
              ? {
                  label: "撤销",
                  onClick: () => {
                    void undoMovedMessages(undoRecords, "已撤销，邮件已移回原文件夹");
                  },
                }
              : undefined;
          showNotice(
            describeTransferIntent(lastResult, `移动到「${destination.name}」`),
            undoAction,
          );
        }
        const removedIds = targets.map((item) => item.id);
        const affectsCurrentList =
          unifiedInboxView ||
          targets.some(
            (item) =>
              item.accountId === accountId &&
              (starredView || item.folderId === folderId),
          );
        if (affectsCurrentList && accountId && (folderId || starredView || unifiedInboxView)) {
          const next = await reloadMessages(accountId, folderId ?? "");
          if (next) advanceAfterRemoval(removedIds, next);
        } else if (message && removedIds.includes(message.id)) {
          // 跨账号保留阅读的邮件已被移走：更新打开邮件的 folderId，保持与服务器一致。
          setMessage((prev) =>
            prev && removedIds.includes(prev.id)
              ? { ...prev, folderId: destination.id }
              : prev,
          );
        }
        if (accountId && targets.some((item) => item.accountId === accountId)) {
          await refreshStarredCount(accountId);
        }
        if (!(affectsCurrentList && unifiedInboxView) && (accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        for (const group of groups.values()) {
          if (starredView || unifiedInboxView || group.folderId !== folderId) {
            void refreshFolderCount(group.accountId, group.folderId);
          }
          if (destination.id !== folderId || starredView || unifiedInboxView) {
            void refreshFolderCount(group.accountId, destination.id);
          }
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [
      accountId,
      folderId,
      starredView,
      unifiedInboxView,
      message,
      reloadMessages,
      advanceAfterRemoval,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      refreshFolderCount,
      showNotice,
    ],
  );

  const handleDeleteMessages = useCallback(
    async (targets: Message[]) => {
      if (targets.length === 0) return;
      const groups = new Map<
        string,
        { accountId: string; folderId: string; uids: number[]; items: Message[] }
      >();
      for (const item of targets) {
        const key = `${item.accountId}\0${item.folderId}`;
        const existing = groups.get(key);
        if (existing) {
          existing.uids.push(item.uid);
          existing.items.push(item);
        } else {
          groups.set(key, {
            accountId: item.accountId,
            folderId: item.folderId,
            uids: [item.uid],
            items: [item],
          });
        }
      }
      try {
        let lastResult: TransferIntentResult | null = null;
        const undoRecords: Array<{
          accountId: string;
          sourceFolderId: string;
          destinationFolderId: string;
          messages: Message[];
        }> = [];
        for (const group of groups.values()) {
          lastResult = await invoke<TransferIntentResult>("delete_messages", {
            accountId: group.accountId,
            folderId: group.folderId,
            uids: group.uids,
          });
          if (lastResult.applied > 0 || lastResult.queued) {
            const accFolders =
              group.accountId === accountId
                ? folders
                : (foldersByAccount[group.accountId] ?? []);
            const roles =
              folderRolesByAccount[group.accountId] ?? loadFolderRoleOverrides(group.accountId);
            const trashFolder = accFolders.find((f) =>
              isTrashFolder(f, group.accountId, roles),
            );
            if (trashFolder && trashFolder.id !== group.folderId) {
              undoRecords.push({
                accountId: group.accountId,
                sourceFolderId: group.folderId,
                destinationFolderId: trashFolder.id,
                messages: group.items,
              });
            }
          }
        }
        if (lastResult) {
          const undoAction: ToastAction | undefined =
            undoRecords.length > 0
              ? {
                  label: "撤销",
                  onClick: () => {
                    void undoMovedMessages(undoRecords, "已撤销删除，邮件已恢复到原文件夹");
                  },
                }
              : undefined;
          showNotice(describeTransferIntent(lastResult, "删除"), undoAction);
        }
        const removedIds = targets.map((item) => item.id);
        const affectsCurrentList =
          unifiedInboxView ||
          targets.some(
            (item) =>
              item.accountId === accountId &&
              (starredView || item.folderId === folderId),
          );
        if (affectsCurrentList && accountId && (folderId || starredView || unifiedInboxView)) {
          const next = await reloadMessages(accountId, folderId ?? "");
          if (next) advanceAfterRemoval(removedIds, next);
        } else if (message && removedIds.includes(message.id)) {
          clearOpenMessage();
        }
        if (accountId && targets.some((item) => item.accountId === accountId)) {
          await refreshStarredCount(accountId);
        }
        if (!(affectsCurrentList && unifiedInboxView) && (accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        for (const group of groups.values()) {
          if (starredView || unifiedInboxView || group.folderId !== folderId) {
            void refreshFolderCount(group.accountId, group.folderId);
          }
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [
      accountId,
      folderId,
      starredView,
      unifiedInboxView,
      message,
      reloadMessages,
      advanceAfterRemoval,
      clearOpenMessage,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      refreshFolderCount,
      showNotice,
    ],
  );

  const handleArchiveMessages = useCallback(
    async (targets: Message[]) => {
      if (targets.length === 0) return;
      const targetAccountId = targets[0]!.accountId;
      const targetFolders =
        targetAccountId === accountId
          ? folders
          : (foldersByAccount[targetAccountId] ?? []);
      const archiveFolder = findArchiveFolder(targetFolders);
      const movable = archiveFolder
        ? targets.filter((item) => item.folderId !== archiveFolder.id)
        : [];
      if (archiveFolder && movable.length > 0) {
        await handleMoveMessages(movable, archiveFolder);
      } else {
        showNotice({
          kind: "info",
          text: "当前账户未识别到「归档」文件夹，请使用「移动到」选择目标文件夹",
        });
        if (selectedIds.size > 0) setBatchMoveOpen(true);
      }
    },
    [accountId, folders, foldersByAccount, handleMoveMessages, showNotice, selectedIds.size],
  );

  const handleMarkJunk = useCallback(
    async (targets: Message[]) => {
      if (targets.length === 0) return;
      const groups = new Map<
        string,
        { accountId: string; folderId: string; destinationFolderId: string; uids: number[] }
      >();
      const movable: Message[] = [];
      const destByMessageId = new Map<string, string>();
      let missingJunkCount = 0;

      for (const item of targets) {
        const targetFolders =
          item.accountId === accountId
            ? folders
            : (foldersByAccount[item.accountId] ?? []);
        const roles =
          folderRolesByAccount[item.accountId] ?? loadFolderRoleOverrides(item.accountId);
        const junkFolder = findJunkFolder(targetFolders, item.accountId, roles);
        if (!junkFolder) {
          missingJunkCount += 1;
          continue;
        }
        if (item.folderId === junkFolder.id) continue;
        movable.push(item);
        destByMessageId.set(item.id, junkFolder.id);
        const key = `${item.accountId}\0${item.folderId}\0${junkFolder.id}`;
        const existing = groups.get(key);
        if (existing) existing.uids.push(item.uid);
        else {
          groups.set(key, {
            accountId: item.accountId,
            folderId: item.folderId,
            destinationFolderId: junkFolder.id,
            uids: [item.uid],
          });
        }
      }

      if (movable.length === 0) {
        if (missingJunkCount > 0) {
          showNotice({
            kind: "info",
            text: "未识别到「垃圾箱」文件夹，请在侧栏右键对应文件夹选择「设为垃圾箱」",
          });
        }
        return;
      }

      try {
        const combined: TransferIntentResult = {
          queued: false,
          applied: 0,
          retryable: 0,
          failed: 0,
          uncertain: 0,
          message: null,
        };
        const undoRecords: Array<{
          accountId: string;
          sourceFolderId: string;
          destinationFolderId: string;
          messages: Message[];
        }> = [];
        for (const group of groups.values()) {
          const res = await invoke<TransferIntentResult>("move_messages", {
            accountId: group.accountId,
            folderId: group.folderId,
            uids: group.uids,
            destinationFolderId: group.destinationFolderId,
          });
          combined.queued = combined.queued || res.queued;
          combined.applied += res.applied;
          combined.retryable += res.retryable;
          combined.failed += res.failed;
          combined.uncertain += res.uncertain;
          if (!combined.message && res.message) combined.message = res.message;
          if (res.applied > 0 || res.queued) {
            undoRecords.push({
              accountId: group.accountId,
              sourceFolderId: group.folderId,
              destinationFolderId: group.destinationFolderId,
              messages: movable.filter(
                (m) =>
                  m.accountId === group.accountId &&
                  m.folderId === group.folderId &&
                  group.uids.includes(m.uid),
              ),
            });
          }
        }
        const undoAction: ToastAction | undefined =
          undoRecords.length > 0
            ? {
                label: "撤销",
                onClick: () => {
                  void undoMovedMessages(undoRecords, "已撤销，邮件已移回原文件夹");
                },
              }
            : undefined;
        if (
          combined.uncertain === 0 &&
          combined.failed === 0 &&
          combined.retryable === 0 &&
          combined.applied > 0
        ) {
          const suffix =
            missingJunkCount > 0
              ? `（另有 ${missingJunkCount} 封因未设置垃圾箱跳过）`
              : "";
          showNotice(
            {
              kind: missingJunkCount > 0 ? "info" : "ok",
              text:
                movable.length === 1
                  ? `已移到垃圾箱${suffix}`
                  : `已将 ${movable.length} 封邮件移到垃圾箱${suffix}`,
            },
            undoAction,
          );
        } else {
          showNotice(describeTransferIntent(combined, "移到垃圾箱"), undoAction);
        }
        const removedIds = movable.map((item) => item.id);
        const affectsCurrentList =
          unifiedInboxView ||
          movable.some(
            (item) =>
              item.accountId === accountId &&
              (starredView || item.folderId === folderId),
          );
        if (affectsCurrentList && accountId && (folderId || starredView || unifiedInboxView)) {
          const next = await reloadMessages(accountId, folderId ?? "");
          if (next) advanceAfterRemoval(removedIds, next);
        } else if (message && destByMessageId.has(message.id)) {
          const nextFolderId = destByMessageId.get(message.id)!;
          setMessage((prev) =>
            prev && destByMessageId.has(prev.id)
              ? { ...prev, folderId: nextFolderId }
              : prev,
          );
        }
        if (accountId && movable.some((item) => item.accountId === accountId)) {
          await refreshStarredCount(accountId);
        }
        if (!(affectsCurrentList && unifiedInboxView) && (accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        for (const group of groups.values()) {
          if (starredView || unifiedInboxView || group.folderId !== folderId) {
            void refreshFolderCount(group.accountId, group.folderId);
          }
          if (group.destinationFolderId !== folderId || starredView || unifiedInboxView) {
            void refreshFolderCount(group.accountId, group.destinationFolderId);
          }
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [
      accountId,
      folderId,
      folders,
      foldersByAccount,
      folderRolesByAccount,
      starredView,
      unifiedInboxView,
      message,
      reloadMessages,
      advanceAfterRemoval,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      refreshFolderCount,
      showNotice,
    ],
  );

  const handleNotJunk = useCallback(
    async (targets: Message[]) => {
      if (targets.length === 0) return;
      const groups = new Map<
        string,
        { accountId: string; folderId: string; destinationFolderId: string; uids: number[] }
      >();
      const movable: Message[] = [];
      const destByMessageId = new Map<string, string>();
      let missingInboxCount = 0;

      for (const item of targets) {
        const targetFolders =
          item.accountId === accountId
            ? folders
            : (foldersByAccount[item.accountId] ?? []);
        const inboxFolder = findInboxFolder(targetFolders);
        if (!inboxFolder) {
          missingInboxCount += 1;
          continue;
        }
        if (item.folderId === inboxFolder.id) continue;
        movable.push(item);
        destByMessageId.set(item.id, inboxFolder.id);
        const key = `${item.accountId}\0${item.folderId}\0${inboxFolder.id}`;
        const existing = groups.get(key);
        if (existing) existing.uids.push(item.uid);
        else {
          groups.set(key, {
            accountId: item.accountId,
            folderId: item.folderId,
            destinationFolderId: inboxFolder.id,
            uids: [item.uid],
          });
        }
      }

      if (movable.length === 0) {
        if (missingInboxCount > 0) {
          showNotice({
            kind: "info",
            text: "未识别到「收件箱」文件夹，请使用「移动到」选择目标文件夹",
          });
        }
        return;
      }

      try {
        const combined: TransferIntentResult = {
          queued: false,
          applied: 0,
          retryable: 0,
          failed: 0,
          uncertain: 0,
          message: null,
        };
        const undoGroups: Array<{
          accountId: string;
          folderId: string;
          destinationFolderId: string;
          uids: number[];
        }> = [];
        for (const group of groups.values()) {
          const res = await invoke<TransferIntentResult>("move_messages", {
            accountId: group.accountId,
            folderId: group.folderId,
            uids: group.uids,
            destinationFolderId: group.destinationFolderId,
          });
          combined.queued = combined.queued || res.queued;
          combined.applied += res.applied;
          combined.retryable += res.retryable;
          combined.failed += res.failed;
          combined.uncertain += res.uncertain;
          if (!combined.message && res.message) combined.message = res.message;
          if (res.applied > 0) undoGroups.push(group);
        }
        const undoAction: ToastAction | undefined =
          undoGroups.length > 0
            ? {
                label: "撤销",
                onClick: () => {
                  void undoMovedMessages(
                    undoGroups.map((group) => ({
                      accountId: group.accountId,
                      sourceFolderId: group.folderId,
                      destinationFolderId: group.destinationFolderId,
                      messages: movable.filter(
                        (m) =>
                          m.accountId === group.accountId &&
                          m.folderId === group.folderId &&
                          group.uids.includes(m.uid),
                      ),
                    })),
                    "已撤销，邮件已移回垃圾箱",
                  );
                },
              }
            : undefined;
        if (
          combined.uncertain === 0 &&
          combined.failed === 0 &&
          combined.retryable === 0 &&
          combined.applied > 0
        ) {
          const suffix =
            missingInboxCount > 0
              ? `（另有 ${missingInboxCount} 封因未识别收件箱跳过）`
              : "";
          showNotice(
            {
              kind: missingInboxCount > 0 ? "info" : "ok",
              text:
                movable.length === 1
                  ? `已移回收件箱${suffix}`
                  : `已将 ${movable.length} 封邮件移回收件箱${suffix}`,
            },
            undoAction,
          );
        } else {
          showNotice(describeTransferIntent(combined, "移回收件箱"), undoAction);
        }
        const removedIds = movable.map((item) => item.id);
        const affectsCurrentList =
          unifiedInboxView ||
          movable.some(
            (item) =>
              item.accountId === accountId &&
              (starredView || item.folderId === folderId),
          );
        if (affectsCurrentList && accountId && (folderId || starredView || unifiedInboxView)) {
          const next = await reloadMessages(accountId, folderId ?? "");
          if (next) advanceAfterRemoval(removedIds, next);
        } else if (message && destByMessageId.has(message.id)) {
          const nextFolderId = destByMessageId.get(message.id)!;
          setMessage((prev) =>
            prev && destByMessageId.has(prev.id)
              ? { ...prev, folderId: nextFolderId }
              : prev,
          );
        }
        if (accountId && movable.some((item) => item.accountId === accountId)) {
          await refreshStarredCount(accountId);
        }
        if (!(affectsCurrentList && unifiedInboxView) && (accountsRef.current?.length ?? 0) >= 2) {
          void refreshUnifiedInboxCount();
        }
        for (const group of groups.values()) {
          if (starredView || unifiedInboxView || group.folderId !== folderId) {
            void refreshFolderCount(group.accountId, group.folderId);
          }
          if (group.destinationFolderId !== folderId || starredView || unifiedInboxView) {
            void refreshFolderCount(group.accountId, group.destinationFolderId);
          }
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [
      accountId,
      folderId,
      folders,
      foldersByAccount,
      starredView,
      unifiedInboxView,
      message,
      reloadMessages,
      advanceAfterRemoval,
      refreshStarredCount,
      refreshUnifiedInboxCount,
      refreshFolderCount,
      showNotice,
    ],
  );

  const handleRequestEmptyFolder = useCallback(
    async (targetFolder: Folder, role: FolderRole) => {
      if (!accountId) return;
      const accEmail = accountEmailsById[accountId] ?? activeAccount?.email ?? accountId;
      try {
        const items = await invoke<Message[]>("list_messages", {
          accountId,
          folderId: targetFolder.id,
        });
        if (items.length === 0) {
          showNotice({
            kind: "info",
            text: role === "junk" ? "垃圾箱已为空" : "已删除文件夹已为空",
          });
          return;
        }
        setEmptyConfirm({
          accountId,
          accountEmail: accEmail,
          folder: targetFolder,
          role,
          count: items.length,
          uids: items.map((m) => m.uid),
        });
      } catch (e) {
        setError(String(e));
      }
    },
    [accountId, accountEmailsById, activeAccount, showNotice],
  );

  const handleConfirmEmptyFolder = useCallback(async () => {
    const target = emptyConfirm;
    if (!target || target.uids.length === 0) return;
    const label = target.role === "junk" ? "垃圾箱" : "已删除";
    try {
      const result = await invoke<TransferIntentResult>("delete_messages", {
        accountId: target.accountId,
        folderId: target.folder.id,
        uids: target.uids,
      });
      if (
        result.uncertain === 0 &&
        result.failed === 0 &&
        result.retryable === 0 &&
        result.applied > 0
      ) {
        showNotice({
          kind: "ok",
          text: `已清空「${label}」（${target.uids.length} 封）`,
        });
      } else {
        showNotice(describeTransferIntent(result, `清空${label}`));
      }
      if (
        message &&
        message.accountId === target.accountId &&
        message.folderId === target.folder.id
      ) {
        clearOpenMessage();
      }
      const scope = activeScopeRef.current;
      if (
        scope.accountId === target.accountId &&
        (scope.folderId === target.folder.id || scope.starredView || scope.unifiedInboxView)
      ) {
        await reloadMessages(scope.accountId, scope.folderId ?? "");
      }
      void refreshFolderCount(target.accountId, target.folder.id);
      void refreshStarredCount(target.accountId);
      setSelectedIds(new Set());
      setSelectionMode(false);
    } catch (e) {
      setError(String(e));
    }
  }, [
    emptyConfirm,
    message,
    clearOpenMessage,
    reloadMessages,
    refreshFolderCount,
    refreshStarredCount,
    showNotice,
  ]);

  const handleBatchFlag = useCallback(
    async (flag: FlagTarget, value: boolean) => {
      if (!accountId || !folderId || selectedIds.size === 0) return;
      const targets = messages.filter((m) => selectedIds.has(m.id));
      if (targets.length === 0) return;
      if (flag === "seen" && !value && message && selectedIds.has(message.id)) {
        manualUnreadKeyRef.current = `${message.accountId}:${message.folderId}:${message.uid}`;
      }
      let failed = 0;
      for (const target of targets) {
        try {
          await invoke<FlagIntentResult>("set_message_flag", {
            accountId: target.accountId,
            folderId: target.folderId,
            uid: target.uid,
            flag,
            value,
          });
        } catch {
          failed += 1;
        }
      }
      const next = await reloadMessages(accountId, folderId).catch(() => null);
      if (next && message) {
        setMessage(next.find((m) => m.id === message.id) ?? message);
      }
      if (flag === "flagged") {
        await refreshStarredCount(accountId);
      }
      const label =
        flag === "seen" ? (value ? "标为已读" : "标为未读") : value ? "加星标" : "取消星标";
      const undoBatchAction: ToastAction | undefined =
        targets.length - failed > 0
          ? {
              label: "撤销",
              onClick: () => {
                void (async () => {
                  for (const target of targets) {
                    try {
                      await invoke<FlagIntentResult>("set_message_flag", {
                        accountId: target.accountId,
                        folderId: target.folderId,
                        uid: target.uid,
                        flag,
                        value: !value,
                      });
                    } catch {
                      // 忽略单封恢复失败
                    }
                  }
                  const restored = await reloadMessages(accountId, folderId).catch(() => null);
                  if (restored && message) {
                    setMessage(restored.find((m) => m.id === message.id) ?? message);
                  }
                  if (flag === "flagged") await refreshStarredCount(accountId);
                  if ((accountsRef.current?.length ?? 0) >= 2) void refreshUnifiedInboxCount();
                  showNotice({ kind: "ok", text: `已撤销：恢复 ${targets.length} 封邮件状态` });
                })();
              },
            }
          : undefined;
      showNotice(
        failed > 0
          ? { kind: "warn", text: `${label}：${targets.length - failed} 封成功，${failed} 封失败` }
          : { kind: "ok", text: `已将 ${targets.length} 封邮件${label}` },
        undoBatchAction,
      );
      setSelectedIds(new Set());
    },
    [accountId, folderId, selectedIds, messages, message, reloadMessages, refreshStarredCount, showNotice],
  );

  const handleMarkAllVisibleRead = useCallback(async () => {
    if (!accountId || !folderId) return;
    const targets = ordered.filter(isUnread);
    if (targets.length === 0) return;
    const changed: Message[] = [];
    let failed = 0;
    for (const target of targets) {
      try {
        await invoke<FlagIntentResult>("set_message_flag", {
          accountId: target.accountId,
          folderId: target.folderId,
          uid: target.uid,
          flag: "seen",
          value: true,
        });
        changed.push(target);
      } catch {
        failed += 1;
      }
    }
    const next = await reloadMessages(accountId, folderId).catch(() => null);
    if (next && message) {
      setMessage(next.find((m) => m.id === message.id) ?? message);
    }
    const scopeLabel = filter === "all" ? "当前已加载列表" : "当前筛选结果";
    const undoAction =
      changed.length > 0
        ? {
            label: "撤销",
            onClick: () => {
              void (async () => {
                for (const item of changed) {
                  try {
                    await invoke<FlagIntentResult>("set_message_flag", {
                      accountId: item.accountId,
                      folderId: item.folderId,
                      uid: item.uid,
                      flag: "seen",
                      value: false,
                    });
                  } catch {
                    // 忽略单条恢复失败
                  }
                }
                const restored = await reloadMessages(accountId, folderId).catch(() => null);
                if (restored && message) {
                  setMessage(restored.find((m) => m.id === message.id) ?? message);
                }
                showNotice({ kind: "ok", text: `已撤销：恢复 ${changed.length} 封邮件为未读` });
              })();
            },
          }
        : undefined;
    showNotice(
      failed > 0
        ? {
            kind: "warn",
            text: `${scopeLabel}：已将 ${changed.length} 封标为已读，${failed} 封失败`,
          }
        : { kind: "ok", text: `已将${scopeLabel}全部 ${changed.length} 封未读标为已读` },
      undoAction,
    );
  }, [accountId, folderId, ordered, filter, message, reloadMessages, showNotice]);

  const handleToggleCheck = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleAllChecks = useCallback(() => {
    setSelectedIds((prev) => {
      if (prev.size > 0 && prev.size === ordered.length) {
        return new Set();
      }
      return new Set(ordered.map((item) => item.id));
    });
  }, [ordered]);

  const handleReply = useCallback(
    (kind: "reply" | "reply_all" | "forward", body: MessageBody | null) => {
      if (!message) return;
      const targetAccountId = message.accountId || accountId;
      if (!targetAccountId) return;
      const replyEmail = accountEmailsById[targetAccountId] ?? accountEmail;
      const baseSeed = buildReplySeed(kind, message, body, replyEmail);
      const idRes =
        kind !== "forward" && replyEmail
          ? resolveReplyIdentity(
              targetAccountId,
              replyEmail,
              [...message.to, ...message.cc].map((a) => a.email),
            )
          : null;
      setComposeInitialDraftId(null);
      setComposeRedockSnapshot(null);
      setComposeSeed({
        ...baseSeed,
        ...(idRes?.alias && idRes.canSend ? { fromAlias: idRes.alias.email } : {}),
        ...(idRes?.warning ? { identityWarning: idRes.warning } : {}),
        ...(idRes && !idRes.canSend ? { identityBlocked: true } : {}),
      });
      setComposeAccountId(targetAccountId);
    },
    [message, accountId, accountEmail, accountEmailsById],
  );

  /** 列表右键菜单触发的回复 / 回复全部 / 转发（不要求先打开该封邮件）。 */
  const handleQuickReply = useCallback(
    async (target: Message, kind: "reply" | "reply_all" | "forward") => {
      let body: MessageBody | null = null;
      if (
        message &&
        message.accountId === target.accountId &&
        message.folderId === target.folderId &&
        message.uid === target.uid &&
        activeBodyRef.current
      ) {
        body = activeBodyRef.current;
      } else {
        body = await invoke<MessageBody | null>("open_message", {
          accountId: target.accountId,
          folderId: target.folderId,
          uid: target.uid,
        }).catch(() => null);
      }
      const replyEmail = accountEmailsById[target.accountId] ?? accountEmail;
      const baseSeed = buildReplySeed(kind, target, body, replyEmail);
      const idRes =
        kind !== "forward" && replyEmail
          ? resolveReplyIdentity(
              target.accountId,
              replyEmail,
              [...target.to, ...target.cc].map((a) => a.email),
            )
          : null;
      setComposeInitialDraftId(null);
      setComposeRedockSnapshot(null);
      setComposeSeed({
        ...baseSeed,
        ...(idRes?.alias && idRes.canSend ? { fromAlias: idRes.alias.email } : {}),
        ...(idRes?.warning ? { identityWarning: idRes.warning } : {}),
        ...(idRes && !idRes.canSend ? { identityBlocked: true } : {}),
      });
      setComposeAccountId(target.accountId);
    },
    [message, accountEmail, accountEmailsById],
  );

  // Android 系统返回键 / 侧滑返回手势统一拦截（由 MainActivity.kt 调用 window.__smailHandleBack）：
  // 严格按最顶层浮层 → 抽屉/搜索/多选 → 邮件详情逐级返回，仅在根收件箱列表时返回 false 交由系统退至后台。
  useEffect(() => {
    const win = window as Window & {
      __smailHandleBack?: () => boolean;
      __smailCloseSelectSheet?: () => boolean;
    };
    win.__smailHandleBack = () => {
      if (win.__smailCloseSelectSheet?.()) return true;
      if (appLocked) return true;
      if (onboardingOpen) {
        setOnboardingOpen(false);
        return true;
      }
      if (addAccountOpen) {
        setAddAccountOpen(false);
        return true;
      }
      if (settingsOpen) {
        if (settingsBackRef.current?.()) return true;
        setSettingsOpen(false);
        setSettingsDetailAccountId(null);
        return true;
      }
      if (attachmentsOpen) {
        setAttachmentsOpen(false);
        return true;
      }
      if (todosOpen) {
        setTodosOpen(false);
        return true;
      }
      if (briefingOpen) {
        setBriefingOpen(false);
        return true;
      }
      if (subscriptionsOpen) {
        setSubscriptionsOpen(false);
        return true;
      }
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return true;
      }
      if (composeAccountId) {
        setComposeCloseSeq((n) => n + 1);
        return true;
      }
      if (aiSidebarOpen) {
        setAiSidebarOpen(false);
        return true;
      }
      if (mobileSearchOpen) {
        setMobileSearchOpen(false);
        return true;
      }
      if (mailboxSheetOpen) {
        setMailboxSheetOpen(false);
        return true;
      }
      if (selectionMode || selectedIds.size > 0) {
        setSelectionMode(false);
        setSelectedIds(new Set());
        return true;
      }
      if (message !== null) {
        setMessage(null);
        return true;
      }
      return false;
    };
    return () => {
      delete win.__smailHandleBack;
    };
  }, [
    appLocked,
    onboardingOpen,
    addAccountOpen,
    settingsOpen,
    attachmentsOpen,
    todosOpen,
    briefingOpen,
    subscriptionsOpen,
    shortcutsOpen,
    composeAccountId,
    aiSidebarOpen,
    mobileSearchOpen,
    mailboxSheetOpen,
    selectionMode,
    selectedIds.size,
    message,
  ]);

  // #20 首次加载账号后按用户自定义启动页定位（目标账号被删或 AI 停用时自动回退）
  useEffect(() => {
    if (startupAppliedRef.current || !accounts || accounts.length === 0) return;
    startupAppliedRef.current = true;
    const target = resolveStartupTarget(loadDesktopPrefs(), {
      accountIds: accounts.map((a) => a.id),
      aiEnabled: isAiMasterEnabled(),
    });
    if (target.kind === "unified" && accounts.length >= 2) {
      setUnifiedInboxView(true);
      setStarredView(false);
    } else if (target.kind === "account_inbox" && target.accountId) {
      setAccountId(target.accountId);
      setUnifiedInboxView(false);
    } else if (target.kind === "todo") {
      setTodosOpen(true);
    } else if (target.kind === "briefing") {
      setBriefingOpen(true);
    }
  }, [accounts]);

  const openCompose = useCallback(() => {
    if (!accountId) return;
    setComposeSeed(null);
    setComposeInitialDraftId(null);
    setComposeRedockSnapshot(null);
    setComposeAccountId(accountId);
  }, [accountId]);

  const openSettingsTab = useCallback(
    (tab: SettingsTab, targetAccountId?: string, directDetail = true) => {
      if (targetAccountId) {
        setAccountId(targetAccountId);
        setSettingsDetailAccountId(targetAccountId);
      } else {
        setSettingsDetailAccountId(null);
      }
      setSettingsDirectDetail(directDetail);
      setSettingsTab(tab);
      setSettingsOpen(true);
    },
    [],
  );

  // 启动后延迟静默检查 GitHub 新版本（失败完全静默，不打扰日常使用）。
  useEffect(() => {
    if (!isAutoCheckUpdateEnabled()) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      if (disposed || !shouldRunStartupAutoCheck()) return;
      void runSharedUpdateCheck()
        .then((res) => {
          if (!disposed && res?.hasUpdate) {
            showNotice({
              kind: "info",
              text: `发现新版本 v${res.latestVersion}，可在「设置 → 关于」中下载更新`,
            });
          }
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, []);

  const scrollToIndex = (index: number) => {
    const row = document.querySelectorAll('[data-testid="message-item"]')[index];
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  };

  // =========================================================================
  // 键盘快捷键（PRD F8）：焦点在输入类元素或打开模态时全部失效。
  // =========================================================================
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editable =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (editable) return;
      if (settingsOpen || addAccountOpen || shortcutsOpen) return;

      if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        toggleSidebarCollapsed();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.querySelector<HTMLInputElement>(".topbar-search-form input")?.focus();
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const currentIndex =
        message === null ? -1 : ordered.findIndex((m) => m.uid === message.uid);

      switch (event.key) {
        case "j":
        case "ArrowDown": {
          const next = ordered[currentIndex + 1] ?? ordered[0];
          if (next) {
            event.preventDefault();
            setMessage(next);
            scrollToIndex(ordered.indexOf(next));
          }
          return;
        }
        case "k":
        case "ArrowUp": {
          const prev = currentIndex <= 0 ? null : ordered[currentIndex - 1];
          if (prev) {
            event.preventDefault();
            setMessage(prev);
            scrollToIndex(ordered.indexOf(prev));
          }
          return;
        }
        case "Enter":
        case "o": {
          if (message === null && ordered[0]) {
            event.preventDefault();
            setMessage(ordered[0]);
          }
          return;
        }
        case "x": {
          if (message !== null) {
            event.preventDefault();
            handleToggleCheck(message.id);
          }
          return;
        }
        case "s": {
          if (message !== null) {
            event.preventDefault();
            void handleToggleStar(message);
          }
          return;
        }
        case "u": {
          if (message !== null) {
            event.preventDefault();
            void handleToggleSeen(message);
          }
          return;
        }
        case "r": {
          if (message !== null && accountId !== null) {
            event.preventDefault();
            handleReply("reply", activeBodyRef.current);
          }
          return;
        }
        case "a": {
          if (message !== null && accountId !== null) {
            event.preventDefault();
            handleReply("reply_all", activeBodyRef.current);
          }
          return;
        }
        case "f": {
          if (message !== null && accountId !== null) {
            event.preventDefault();
            handleReply("forward", activeBodyRef.current);
          }
          return;
        }
        case "e": {
          if (accountId && folderId) {
            const targets =
              selectedIds.size > 0
                ? messages.filter((item) => selectedIds.has(item.id))
                : message
                  ? [message]
                  : [];
            if (targets.length > 0) {
              event.preventDefault();
              void handleArchiveMessages(targets);
            }
          }
          return;
        }
        case "#":
        case "Delete": {
          if (accountId && folderId) {
            const targets =
              selectedIds.size > 0
                ? messages.filter((item) => selectedIds.has(item.id))
                : message
                  ? [message]
                  : [];
            if (targets.length > 0) {
              event.preventDefault();
              void handleDeleteMessages(targets);
            }
          }
          return;
        }
        case "c": {
          if (accountId !== null) {
            event.preventDefault();
            setComposeSeed(null);
            setComposeInitialDraftId(null);
            setComposeRedockSnapshot(null);
            setComposeAccountId(accountId);
          }
          return;
        }
        case "R": {
          if (event.shiftKey && accountId !== null) {
            event.preventDefault();
            if (unifiedInboxView) {
              void handleSyncAllAccounts();
            } else {
              void handleSync();
            }
          }
          return;
        }
        case "?": {
          event.preventDefault();
          setShortcutsOpen(true);
          return;
        }
        case "Escape": {
          if (event.defaultPrevented) return;
          if (batchMoveOpen) {
            event.preventDefault();
            setBatchMoveOpen(false);
          } else if (composeAccountId !== null) {
            event.preventDefault();
            setComposeCloseSeq((n) => n + 1);
          } else if (selectedIds.size > 0) {
            event.preventDefault();
            setSelectedIds(new Set());
          } else if (message !== null) {
            event.preventDefault();
            setMessage(null);
          }
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    ordered,
    messages,
    message,
    accountId,
    folderId,
    selectedIds,
    batchMoveOpen,
    composeAccountId,
    settingsOpen,
    addAccountOpen,
    shortcutsOpen,
    handleToggleCheck,
    handleToggleStar,
    handleToggleSeen,
    handleReply,
    handleArchiveMessages,
    handleDeleteMessages,
    unifiedInboxView,
    handleSync,
    handleSyncAllAccounts,
  ]);

  // 桌面端长按修饰键临时呼出快捷键速查（Mac 默认关闭避免系统双弹窗；Win/Linux 默认左 Alt）。
  const canHoldShortcut =
    holdShortcutEnabled &&
    !narrow &&
    !settingsOpen &&
    !addAccountOpen &&
    !attachmentsOpen &&
    !todosOpen &&
    composeAccountId === null &&
    !shortcutsOpen;

  useEffect(() => {
    if (!canHoldShortcut) {
      dismissHoldShortcuts();
      return;
    }

    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      return (
        el !== null &&
        typeof el.tagName === "string" &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      );
    };

    const releaseKey = mac ? "Meta" : "Alt";

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) {
        dismissHoldShortcuts();
        return;
      }
      if (isHoldShortcutTriggerKey(event, mac)) {
        if (event.repeat) return;
        if (holdShortcutTimerRef.current !== null || shortcutsHoldOpenRef.current) {
          return;
        }
        holdShortcutTimerRef.current = window.setTimeout(() => {
          holdShortcutTimerRef.current = null;
          setShortcutsHoldOpen(true);
        }, HOLD_SHORTCUT_DELAY_MS);
        return;
      }
      dismissHoldShortcuts();
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === releaseKey) {
        dismissHoldShortcuts();
      }
    };

    const onPointerDown = () => {
      dismissHoldShortcuts();
    };

    const onBlur = () => {
      dismissHoldShortcuts();
    };

    const onVisibilityChange = () => {
      if (document.hidden || document.visibilityState === "hidden") {
        dismissHoldShortcuts();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearHoldShortcutTimer();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [canHoldShortcut, mac, clearHoldShortcutTimer, dismissHoldShortcuts]);

  const composeAccount = useMemo(
    () => accounts?.find((account) => account.id === composeAccountId) ?? null,
    [accounts, composeAccountId],
  );

  const batchTargetMessages = useMemo(
    () => messages.filter((item) => selectedIds.has(item.id)),
    [messages, selectedIds],
  );
  const selectedCount = batchTargetMessages.length;
  const visibleUnreadCount = useMemo(() => ordered.filter(isUnread).length, [ordered]);
  const allChecked = ordered.length > 0 && selectedCount === ordered.length;

  return (
    <main className="app-shell" data-mobile-search={mobileSearchOpen ? "true" : undefined}>
      <SettingsModal
        open={settingsOpen}
        onOpenChange={(nextOpen) => {
          setSettingsOpen(nextOpen);
          if (!nextOpen) {
            setSettingsDetailAccountId(null);
            setSettingsDirectDetail(false);
          }
        }}
        onOpenOnboarding={() => setOnboardingOpen(true)}
        onOpenAttachments={() => setAttachmentsOpen(true)}
        onLockNow={() => triggerAppLock(true)}
        onRegisterBackHandler={(handler) => {
          settingsBackRef.current = handler;
        }}
        initialTab={settingsTab}
        initialDetailAccountId={settingsDetailAccountId}
        openDirectlyInDetail={settingsDirectDetail}
        accounts={accounts ?? []}
        accountId={accountId}
        syncStates={syncStates}
        syncErrors={syncErrors}
        lastSyncAtByAccount={lastSyncAtByAccount}
        onSelectAccount={(account) => handleSelectAccount(account.id)}
        onDeleteAccount={(id) => void handleDeleteAccount(id)}
        onSynced={handleSynced}
        onSyncFailed={handleSyncFailed}
        onError={handleError}
        onNotice={handleNotice}
        onChanged={refresh}
        onVaultImported={() => void handleVaultImported()}
        onAddAccount={() => setAddAccountOpen(true)}
      />

      <AddAccountModal
        open={addAccountOpen}
        onOpenChange={setAddAccountOpen}
        onCreated={(account, credentialSaved) => {
          void refresh();
          if (account?.id) setAccountId(account.id);
          if (credentialSaved && account?.id) {
            showNotice(
              { kind: "ok", text: `已添加 ${account.email} 并保存授权码` },
              {
                label: "立即同步",
                onClick: () => {
                  void handleSyncAccount(account.id);
                },
              },
            );
          }
        }}
        onError={handleError}
      />

      <ShortcutsDialog
        open={shortcutsOpen || shortcutsHoldOpen}
        temporary={!shortcutsOpen && shortcutsHoldOpen}
        mac={mac}
        onOpenChange={(open) => {
          if (open) {
            setShortcutsOpen(true);
          } else {
            setShortcutsOpen(false);
            dismissHoldShortcuts();
          }
        }}
      />

      <AttachmentCenterModal
        open={attachmentsOpen}
        onOpenChange={setAttachmentsOpen}
        accounts={accounts ?? []}
        onJumpToMessage={handleJumpToMessage}
        onError={handleError}
      />

      <TodoModal
        open={todosOpen}
        onOpenChange={setTodosOpen}
        todos={todos}
        onToggleDone={(id) => setTodos(toggleTodoDone(id))}
        onRemove={(id) => setTodos(removeTodo(id))}
        onJumpToMessage={handleJumpToMessage}
        onTodosChange={setTodos}
      />

      {subscriptionsOpen && (
        <SubscriptionsModal
          open={subscriptionsOpen}
          onOpenChange={setSubscriptionsOpen}
          messages={messages}
        />
      )}

      <OnboardingGuide
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        hasAccounts={(accounts?.length ?? 0) > 0}
        onOpenAddAccount={() => {
          setOnboardingOpen(false);
          setAddAccountOpen(true);
        }}
        onTriggerSync={() => void handleSync()}
        onOpenCompose={openCompose}
      />

      {briefingOpen && (
        <HomeBriefingModal
          open={briefingOpen}
          onOpenChange={setBriefingOpen}
          accountId={accountId}
          accountEmail={accountEmail}
          accounts={accounts ?? []}
          todos={todos}
          messages={messages}
          onOpenMessage={(msg) => setMessage(msg)}
          onAddTodo={handleAddTodo}
          onToggleTodoItem={handleToggleBriefingItemDone}
          onJumpToMessage={handleJumpToMessage}
          onOpenSubscriptions={() => setSubscriptionsOpen(true)}
          onNotice={showNotice}
          onMarkMessagesRead={async (msgs) => {
            for (const m of msgs) {
              await handleSetFlag(m, "seen", true, { silent: true });
            }
            showNotice({ kind: "ok", text: `已将 ${msgs.length} 封邮件标为已读。` });
          }}
        />
      )}

      <AiSidebar
        open={aiSidebarOpen}
        onClose={() => setAiSidebarOpen(false)}
        accountId={message?.accountId || accountId}
        message={message}
        body={activeBodyRef.current}
        accounts={accounts ?? []}
        onInsertReply={(replyText) => {
          const targetAccount = message?.accountId || accountId;
          if (!targetAccount) return;
          setComposeInitialDraftId(null);
          setComposeRedockSnapshot(null);
          setComposeSeed({
            to: message?.from?.[0]?.email ?? "",
            subject: message?.subject
              ? message.subject.startsWith("Re:")
                ? message.subject
                : `Re: ${message.subject}`
              : "",
            bodyText: markdownToPlainReply(replyText),
          });
          setComposeAccountId(targetAccount);
        }}
        onOpenAiSettings={() => openSettingsTab("ai")}
        onJumpToMessage={handleJumpToMessage}
        onMailMutated={async (mutatedAccountId) => {
          const scope = activeScopeRef.current;
          const targetAcc = mutatedAccountId || scope.accountId;
          if (scope.accountId) {
            void reloadMessages(scope.accountId, scope.folderId ?? "");
          }
          if (targetAcc) {
            void refreshStarredCount(targetAcc);
            const accFolders = foldersByAccountRef.current[targetAcc] ?? [];
            for (const f of accFolders) {
              void refreshFolderCount(targetAcc, f.id);
            }
          }
          if ((accountsRef.current?.length ?? 0) >= 2) {
            void refreshUnifiedInboxCount();
          }
        }}
        onAddTodoFromAgent={(item) => {
          const next = addTodoFromMessage({
            messageId: item.messageId,
            accountId: item.accountId,
            folderId: item.folderId,
            uid: item.uid,
            title: item.title,
            sender: item.sender,
            dueAt: item.dueAt ?? null,
          });
          setTodos(next);
          showNotice({ kind: "ok", text: `已添加待办：${item.title}` });
        }}
        onNotice={showNotice}
      />

      <ConfirmDialog
        open={emptyConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setEmptyConfirm(null);
        }}
        title={emptyConfirm?.role === "junk" ? "清空垃圾箱" : "清空已删除"}
        description={
          emptyConfirm
            ? `确认永久清空账号「${emptyConfirm.accountEmail}」中的「${displayFolderName(emptyConfirm.folder)}」？当前共 ${emptyConfirm.count} 封邮件，清空后将永久删除，无法撤销。`
            : ""
        }
        confirmLabel="确认永久清空"
        danger
        testId="empty-folder-dialog"
        onConfirm={() => handleConfirmEmptyFolder()}
      />

      {/* ---- 骨架屏 ---- */}
      {accounts === null ? (
        <div className="workspace" aria-label="加载中">
          <aside className="sidebar">
            <Skeleton className="m-2 h-8 w-3/4" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="mt-3 h-7 w-4/5" />
            <Skeleton className="mt-2 h-7 w-2/3" />
          </aside>
          <section className="list">
            <Skeleton className="m-3 h-9 w-auto" />
            <Skeleton className="mx-3 mb-2 h-14 w-auto" />
            <Skeleton className="mx-3 mb-2 h-14 w-auto" />
            <Skeleton className="mx-3 mb-2 h-14 w-auto" />
          </section>
          <section className="reader-pane">
            <Skeleton className="m-6 h-8 w-2/3" />
            <Skeleton className="mx-6 h-24 w-5/6" />
          </section>
        </div>
      ) : accounts.length === 0 ? (
        /* ---- 0 账户首启欢迎页 ---- */
        <section className="welcome-screen" data-testid="welcome-screen">
          <div className="welcome-card">
            <div className="welcome-mark" aria-hidden="true">
              <Mail size={28} strokeWidth={1.7} />
            </div>
            <h1 className="welcome-title">欢迎使用 Smail</h1>
            <p className="welcome-desc">
              简洁、隐私优先的多端邮件客户端。邮件与索引默认仅保存在本机，授权码由系统钥匙串托管。
            </p>
            <div className="welcome-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => setAddAccountOpen(true)}
              >
                <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
                添加邮箱账户
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => openSettingsTab("backup")}
              >
                <CloudUpload size={16} strokeWidth={1.9} aria-hidden="true" />
                从 WebDAV 备份恢复
              </button>
            </div>
          </div>
          {/* 隐藏测试钩子无必要；提供设置入口便于无障碍操作 */}
          <button
            type="button"
            className="btn-ghost"
            style={{
              position: "fixed",
              right: 16,
              bottom: "calc(16px + var(--navbottom-h, 0px))",
            }}
            data-testid="settings-toggle"
            aria-label="账户与设置"
            onClick={() => openSettingsTab("accounts", undefined, false)}
          >
            账户与设置
          </button>
        </section>
      ) : (
        <>
          {/* ---- 移动端顶部 ---- */}
          {narrow && !mobileSearchOpen && message === null && (
            <div className="mob-head">
              <div className="mob-head-top">
                <h1 className="mob-title">邮件</h1>
                {unreadCount > 0 && <span className="mob-unread-badge">未读 {unreadCount}</span>}
                <button
                  type="button"
                  className="mob-round-btn"
                  aria-label="搜索邮件"
                  onClick={() => setMobileSearchOpen(true)}
                >
                  <Search size={20} strokeWidth={2} />
                </button>
              </div>
              <div className="mob-filterbar">
                <button
                  type="button"
                  className="mob-mailbox"
                  aria-label="切换邮箱与文件夹"
                  onClick={() => setMailboxSheetOpen(true)}
                >
                  {folderName ?? "全部邮箱"}
                  <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <div className="mob-filterbar-right">
                  <button
                    type="button"
                    className={filter === "unread" ? "mob-filter mob-filter-on" : "mob-filter"}
                    aria-pressed={filter === "unread"}
                    onClick={() => setFilter((prev) => (prev === "unread" ? "all" : "unread"))}
                  >
                    <SlidersHorizontal size={14} strokeWidth={2} aria-hidden="true" />
                    未读
                  </button>
                  <button
                    type="button"
                    className="mob-refresh-btn"
                    aria-label="刷新"
                    disabled={!accountId || currentAccountSyncing}
                    onClick={() => void handleSync()}
                  >
                    <RefreshCw
                      size={18}
                      strokeWidth={1.9}
                      className={currentAccountSyncing ? "spin" : undefined}
                    />
                  </button>
                </div>
              </div>
            </div>
          )}

          {narrow && mobileSearchOpen && (
            <MobileSearch
              onOpen={(hit) => {
                setMobileSearchOpen(false);
                handleOpenHit(hit);
              }}
              onClose={() => setMobileSearchOpen(false)}
              onError={handleError}
            />
          )}

          {narrow && mailboxSheetOpen && (
            <MobileMailboxSheet
              accounts={accounts}
              folders={folders}
              accountId={accountId}
              folderId={folderId}
              starredActive={starredView}
              unifiedInboxActive={unifiedInboxView}
              unifiedInboxCount={unifiedInboxCount}
              accountTotalCount={accountTotalCount}
              counts={folderCounts}
              folderRoles={activeFolderRoles}
              todoCount={pendingTodoCount}
              onSelectAccount={(account) => {
                handleSelectAccount(account.id);
                setMailboxSheetOpen(false);
              }}
              onSelectFolder={(folder) => {
                activeScopeRef.current = {
                  accountId,
                  folderId: folder.id,
                  starredView: false,
                  unifiedInboxView: false,
                };
                setUnifiedInboxView(false);
                setStarredView(false);
                setFolderId(folder.id);
                setFilter("all");
                setMailboxSheetOpen(false);
                if (accountId && defaultFolderRank(folder) === 0) {
                  void handleSync();
                }
              }}
              onSelectStarred={() => {
                setUnifiedInboxView(false);
                setStarredView(true);
                setFilter("all");
                setMailboxSheetOpen(false);
              }}
              onSelectUnifiedInbox={() => {
                activeScopeRef.current = {
                  accountId,
                  folderId,
                  starredView: false,
                  unifiedInboxView: true,
                };
                setStarredView(false);
                setUnifiedInboxView(true);
                setFilter("all");
                setMailboxSheetOpen(false);
                void handleSyncAllAccounts();
              }}
              onOpenAttachments={() => {
                setMailboxSheetOpen(false);
                setAttachmentsOpen(true);
              }}
              onOpenTodos={() => {
                setMailboxSheetOpen(false);
                setTodosOpen(true);
              }}
              onClose={() => setMailboxSheetOpen(false)}
            />
          )}

          <div
            className={[
              "workspace",
              sidebarCollapsed ? "workspace-sidebar-collapsed" : "",
              !narrow && aiMasterEnabled ? "workspace-with-right-rail" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            style={
              !narrow && layout === "3col" && listPaneWidth !== null
                ? ({ "--list-w": `${listPaneWidth}px` } as React.CSSProperties)
                : undefined
            }
            data-testid="mail-layout"
            data-mobile-view={
              message !== null || (composeAccountId !== null && composeAccount !== null)
                ? "detail"
                : "list"
            }
            data-layout={layout}
          >
            {!narrow && (
              <FolderNav
                title={accountTitle}
                subtitle=""
                accountTotalCount={accountTotalCount}
                folders={folders}
                selectedId={folderId}
                starredActive={starredView}
                unifiedInboxActive={unifiedInboxView}
                unifiedInboxCount={unifiedInboxCount}
                unifiedInboxSyncing={syncing}
                counts={folderCounts}
                onSelect={(folder) => {
                  activeScopeRef.current = {
                    accountId,
                    folderId: folder.id,
                    starredView: false,
                    unifiedInboxView: false,
                  };
                  setUnifiedInboxView(false);
                  setStarredView(false);
                  setFolderId(folder.id);
                  setFilter("all");
                  if (accountId && defaultFolderRank(folder) === 0) {
                    void handleSync();
                  }
                }}
                onSelectStarred={() => {
                  setUnifiedInboxView(false);
                  setStarredView(true);
                  setFilter("all");
                }}
                onSelectUnifiedInbox={() => {
                  activeScopeRef.current = {
                    accountId,
                    folderId,
                    starredView: false,
                    unifiedInboxView: true,
                  };
                  setStarredView(false);
                  setUnifiedInboxView(true);
                  setFilter("all");
                  void handleSyncAllAccounts();
                }}
                onOpenAttachments={() => setAttachmentsOpen(true)}
                onOpenTodos={() => setTodosOpen(true)}
                todoCount={pendingTodoCount}
                onCompose={openCompose}
                composeDisabled={!accountId}
                onSync={() => void handleSync()}
                syncing={currentAccountSyncing}
                syncDisabled={!accountId}
                onEmptyFolder={(folder, role) => void handleRequestEmptyFolder(folder, role)}
                folderRoles={activeFolderRoles}
                onFolderRolesChange={(next) => {
                  if (!accountId) return;
                  setFolderRolesByAccount((prev) => ({ ...prev, [accountId]: next }));
                }}
                accounts={accounts}
                accountId={accountId}
                syncStates={syncStates}
                syncErrors={syncErrors}
                onSelectAccount={(account) => handleSelectAccount(account.id)}
                onOpenSettings={() => openSettingsTab("accounts", undefined, false)}
                onOpenAccountSettings={(account) => openSettingsTab("accounts", account.id)}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapse={toggleSidebarCollapsed}
              />
            )}

            <section className="list" ref={listPaneRef} aria-label="邮件列表">
              {!narrow && layout === "3col" && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整邮件列表与阅读区宽度"
                  data-testid="list-pane-resizer"
                  title="拖动调整列表与阅读区宽度，双击恢复默认"
                  className={
                    resizingList ? "list-resizer list-resizer-active" : "list-resizer"
                  }
                  onPointerDown={handleStartListResize}
                  onDoubleClick={handleResetListWidth}
                />
              )}
              {!narrow && (
                <div className="list-head">
                  <HeaderSearch onOpen={handleOpenHit} onError={handleError} />
                  <button
                    type="button"
                    className="layout-toggle-btn"
                    data-testid="layout-toggle"
                    aria-label={layout === "3col" ? "切换为两栏" : "切换为三栏"}
                    title={
                      layout === "3col"
                        ? "切换为两栏（点开邮件后整页显示）"
                        : "切换为三栏（列表与正文并排）"
                    }
                    onClick={() => setLayout(layout === "3col" ? "2col" : "3col")}
                  >
                    {layout === "3col" ? (
                      <>
                        <Columns2 size={15} strokeWidth={1.9} aria-hidden="true" />
                        <span>两栏</span>
                      </>
                    ) : (
                      <>
                        <Columns3 size={15} strokeWidth={1.9} aria-hidden="true" />
                        <span>三栏</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {(selectedCount > 0 || selectionMode) && accountId && folderId ? (
                <div className="list-batch-bar" data-testid="batch-toolbar">
                  <button
                    type="button"
                    className="batch-check"
                    aria-label={allChecked ? "取消全选" : "全选"}
                    onClick={handleToggleAllChecks}
                  >
                    {allChecked ? (
                      <CheckSquare size={16} strokeWidth={2} />
                    ) : (
                      <Square size={16} strokeWidth={2} />
                    )}
                  </button>
                  <span className="batch-count">已选 {selectedCount} 封</span>
                  <div className="batch-actions">
                    <button
                      type="button"
                      className="tool-btn tool-btn-sm"
                      title="批量归档"
                      aria-label="批量归档"
                      onClick={() => void handleArchiveMessages(batchTargetMessages)}
                    >
                      <Archive size={14} strokeWidth={1.9} />
                    </button>
                    {inJunkView ? (
                      <button
                        type="button"
                        className="tool-btn tool-btn-sm"
                        title="不是垃圾邮件（移回收件箱）"
                        aria-label="不是垃圾邮件"
                        onClick={() => void handleNotJunk(batchTargetMessages)}
                      >
                        <ShieldCheck size={14} strokeWidth={1.9} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="tool-btn tool-btn-sm"
                        title="移到垃圾箱"
                        aria-label="移到垃圾箱"
                        onClick={() => void handleMarkJunk(batchTargetMessages)}
                      >
                        <ShieldAlert size={14} strokeWidth={1.9} />
                      </button>
                    )}
                    <div className="move-menu-anchor">
                      <button
                        type="button"
                        className="tool-btn tool-btn-sm"
                        title="批量移动到"
                        aria-label="批量移动到"
                        aria-expanded={batchMoveOpen}
                        onClick={() => setBatchMoveOpen((prev) => !prev)}
                      >
                        <FolderInput size={14} strokeWidth={1.9} />
                      </button>
                      {batchMoveOpen && (
                        <MoveFolderMenu
                          folders={folders}
                          currentFolderId={folderId}
                          align="right"
                          onSelect={(dest) =>
                            void handleMoveMessages(batchTargetMessages, dest)
                          }
                          onClose={() => setBatchMoveOpen(false)}
                        />
                      )}
                    </div>
                    <button
                      type="button"
                      className="tool-btn tool-btn-sm"
                      title="批量标为已读"
                      aria-label="批量标为已读"
                      onClick={() => void handleBatchFlag("seen", true)}
                    >
                      <MailOpen size={14} strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-btn-sm"
                      title="批量标为未读"
                      aria-label="批量标为未读"
                      onClick={() => void handleBatchFlag("seen", false)}
                    >
                      <Mail size={14} strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-btn-sm"
                      title={flagTexts.batchAddLabel}
                      aria-label={flagTexts.batchAddLabel}
                      onClick={() => void handleBatchFlag("flagged", true)}
                    >
                      <FlagIcon size={14} strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-btn-sm tool-btn-danger"
                      title="批量删除"
                      aria-label="批量删除"
                      onClick={() => void handleDeleteMessages(batchTargetMessages)}
                    >
                      <Trash2 size={14} strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      className="batch-cancel"
                      onClick={() => {
                        setSelectedIds(new Set());
                        setSelectionMode(false);
                      }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div className="list-caption">
                  <div className="list-caption-row">
                    <span className="list-count">
                      <span
                        className="list-count-title"
                        title={folderFullTitle ?? folderName ?? "邮件"}
                      >
                        {folderName ?? "邮件"}
                      </span>
                      {messages.length > 0 && (
                        <span className="list-count-num">{messages.length} 封</span>
                      )}
                    </span>
                    {((accountId && folderId) || unifiedInboxView) && (
                      <div className="list-caption-actions">
                        {(inJunkView || inTrashView) && currentFolder && (
                          <button
                            type="button"
                            className="list-action-btn list-action-btn-danger"
                            data-testid="empty-folder-btn"
                            disabled={messages.length === 0}
                            onClick={() =>
                              void handleRequestEmptyFolder(
                                currentFolder,
                                inJunkView ? "junk" : "trash",
                              )
                            }
                          >
                            {inJunkView ? "清空垃圾箱" : "清空已删除"}
                          </button>
                        )}
                        <button
                          type="button"
                          className={
                            threadMode ? "list-action-btn list-action-btn-active" : "list-action-btn"
                          }
                          data-testid="thread-mode-toggle"
                          aria-pressed={threadMode}
                          title={threadMode ? "当前按会话折叠，点击切回逐封" : "按会话折叠同主题来往邮件"}
                          onClick={toggleThreadMode}
                        >
                          会话
                        </button>
                        <button
                          type="button"
                          className="list-action-btn"
                          aria-label="进入批量选择"
                          title="批量选择邮件"
                          disabled={displayedMessages.length === 0}
                          onClick={() => setSelectionMode(true)}
                        >
                          选择
                        </button>
                        <button
                          type="button"
                          className="list-action-btn"
                          data-testid="mark-all-read-btn"
                          aria-label="全部标为已读"
                          title={
                            visibleUnreadCount > 0
                              ? `将${filter === "all" ? "当前已加载" : "当前筛选下"} ${visibleUnreadCount} 封未读标为已读`
                              : "当前列表没有未读邮件"
                          }
                          disabled={visibleUnreadCount === 0}
                          onClick={() => void handleMarkAllVisibleRead()}
                        >
                          全部已读
                          {visibleUnreadCount > 0 && (
                            <span className="list-action-badge tabular">{visibleUnreadCount}</span>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                  {((accountId && folderId) || unifiedInboxView) && !narrow && (
                    <div className="list-caption-filters">
                      <div className="list-filters" role="group" aria-label="邮件筛选">
                        {(
                          [
                            ["all", "全部"],
                            ["unread", "未读"],
                            ["starred", flagTexts.filterLabel],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className={
                              filter === value
                                ? "list-filter-btn list-filter-btn-active"
                                : "list-filter-btn"
                            }
                            aria-pressed={filter === value}
                            onClick={() => setFilter(value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {showPinnedBriefing && (
                <BriefingPinnedCard
                  snapshot={briefingSnapshot}
                  loading={briefingLoading}
                  todos={todos}
                  accounts={accounts ?? []}
                  multiAccount={unifiedInboxView || (accounts?.length ?? 0) > 1}
                  onRefresh={() => void runBriefingRefresh()}
                  onOpenFullModal={() => setBriefingOpen(true)}
                  onToggleItemDone={handleToggleBriefingItemDone}
                  onJumpToMessage={handleJumpToMessage}
                />
              )}

              {((accountId && folderId) || unifiedInboxView) && (
                <MessageList
                  ordered={displayedMessages}
                  selectedUid={message?.uid ?? null}
                  selectedId={message?.id ?? null}
                  onSelect={setMessage}
                  onToggleStar={handleToggleStar}
                  onQuickToggleSeen={handleToggleSeen}
                  onQuickArchive={(item) => handleArchiveMessages([item])}
                  onQuickDelete={(item) => handleDeleteMessages([item])}
                  onQuickMarkJunk={(item) => handleMarkJunk([item])}
                  onQuickNotJunk={(item) => handleNotJunk([item])}
                  folders={folders}
                  currentFolderId={unifiedInboxView ? null : folderId}
                  isJunkView={inJunkView}
                  onMove={(item, dest) => handleMoveMessages([item], dest)}
                  onReply={handleQuickReply}
                  onOpenInNewWindow={handleOpenMessageInNewWindow}
                  onBatchFlag={handleBatchFlag}
                  onBatchArchive={() => handleArchiveMessages(batchTargetMessages)}
                  onBatchMarkJunk={() => handleMarkJunk(batchTargetMessages)}
                  onBatchNotJunk={() => handleNotJunk(batchTargetMessages)}
                  onBatchMove={(dest) => handleMoveMessages(batchTargetMessages, dest)}
                  onBatchDelete={() => handleDeleteMessages(batchTargetMessages)}
                  selectedIds={selectedIds}
                  selectionMode={selectionMode}
                  onToggleCheck={handleToggleCheck}
                  filter={filter}
                  onClearFilter={() => setFilter("all")}
                  accountEmail={accountEmail}
                  accountEmailsById={unifiedInboxView ? accountEmailsById : null}
                  threadCounts={threadCounts}
                />
              )}

              {accountId && !folderId && (
                <div className="list-empty">
                  <p className="list-empty-title">还没有文件夹</p>
                  <p className="list-empty-hint">
                    首次同步成功后，收件箱等文件夹会出现在这里。
                  </p>
                  {activeAccount?.secretRef ? (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={currentAccountSyncing}
                      onClick={() => void handleSync()}
                    >
                      {currentAccountSyncing ? "同步中…" : "立即同步"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => openSettingsTab("accounts", accountId)}
                    >
                      前往填写授权码
                    </button>
                  )}
                </div>
              )}
            </section>

            <section className="reader-pane" aria-label="邮件正文">
              {!narrow && composeAccountId && composeAccount ? (
                <ComposePanel
                  key={`docked-${composeRedockSnapshot?.requestId ?? composeAccount.id}`}
                  accountId={composeAccount.id}
                  accountEmail={composeAccount.email}
                  seed={composeSeed}
                  initialDraftId={composeInitialDraftId}
                  initialSnapshot={composeRedockSnapshot}
                  docked
                  closeRequestSeq={composeCloseSeq}
                  onDirtyChange={(isDirty) => {
                    composeDirtyRef.current = isDirty;
                  }}
                  registerSaveHandler={(fn) => {
                    composeSaveHandlerRef.current = fn;
                  }}
                  onClose={() => {
                    composeDirtyRef.current = false;
                    setComposeAccountId(null);
                    setComposeInitialDraftId(null);
                    setComposeRedockSnapshot(null);
                  }}
                  onSent={(text, options) => {
                    showNotice({ kind: "ok", text });
                    if (!options?.keepOpen) {
                      composeDirtyRef.current = false;
                      setComposeAccountId(null);
                      setComposeInitialDraftId(null);
                      setComposeRedockSnapshot(null);
                    }
                  }}
                />
              ) : message && (message.accountId || accountId) ? (
                <MessageView
                  accountId={message.accountId || accountId!}
                  folderId={message.folderId}
                  folders={
                    message.accountId && message.accountId !== accountId
                      ? (foldersByAccount[message.accountId] ?? [])
                      : folders
                  }
                  message={message}
                  onToggleSeen={handleToggleSeen}
                  onError={handleError}
                  onAttachmentError={handleAttachmentError}
                  onBack={() => setMessage(null)}
                  accountEmail={accountEmailsById[message.accountId] ?? accountEmail}
                  isJunk={openMessageIsJunk}
                  onToggleStar={() => void handleToggleStar(message)}
                  onArchive={(item) => handleArchiveMessages([item])}
                  onMarkJunk={(item) => handleMarkJunk([item])}
                  onNotJunk={(item) => handleNotJunk([item])}
                  onMove={(item, dest) => handleMoveMessages([item], dest)}
                  onDelete={(item) => handleDeleteMessages([item])}
                  onReply={handleReply}
                  onAddTodo={handleAddTodo}
                  onOpenInNewWindow={handleOpenMessageInNewWindow}
                  onNotice={(text) => showNotice({ kind: "ok", text })}
                  onBodyChange={handleBodyChange}
                />
              ) : (
                <div className="reader-empty" data-testid="reading-empty">
                  <Mail size={44} strokeWidth={1.1} aria-hidden="true" />
                  <p className="reader-empty-title">选择一封邮件</p>
                  <p className="reader-empty-hint">
                    按 <kbd>{getSearchShortcutKeycap()}</kbd> 搜索，<kbd>c</kbd> 写邮件，<kbd>?</kbd> 查看全部快捷键。
                  </p>
                </div>
              )}
            </section>

            {!narrow && aiMasterEnabled && (
              <aside
                className="right-ai-rail"
                data-testid="right-ai-rail"
                aria-label="AI 快捷入口"
              >
                <div className="right-ai-rail-top">
                  <button
                    type="button"
                    className={
                      briefingOpen
                        ? "right-ai-rail-btn right-ai-rail-btn-active"
                        : "right-ai-rail-btn"
                    }
                    data-testid="home-briefing-btn"
                    aria-label="今日简报"
                    aria-pressed={briefingOpen}
                    title="今日简报"
                    onClick={() => setBriefingOpen(true)}
                  >
                    <Sparkle
                      size={18}
                      active={briefingOpen}
                      activeWeight="duotone"
                      aria-hidden="true"
                    />
                    <span className="right-ai-rail-label">简报</span>
                  </button>
                  <button
                    type="button"
                    className={
                      aiSidebarOpen
                        ? "right-ai-rail-btn right-ai-rail-btn-active"
                        : "right-ai-rail-btn"
                    }
                    data-testid="ai-sidebar-toggle-btn"
                    aria-label="AI 助手"
                    aria-pressed={aiSidebarOpen}
                    title="AI 助手"
                    onClick={() => setAiSidebarOpen((v) => !v)}
                  >
                    <Robot
                      size={18}
                      active={aiSidebarOpen}
                      activeWeight="duotone"
                      aria-hidden="true"
                    />
                    <span className="right-ai-rail-label">AI</span>
                  </button>
                </div>
              </aside>
            )}
          </div>

          {narrow && (
            <MobileTabBar
              onHome={() => setMessage(null)}
              onSettings={() => openSettingsTab("accounts", undefined, false)}
              onCompose={openCompose}
              composeDisabled={!accountId}
            />
          )}

          {narrow && composeAccountId && composeAccount && (
            <ComposePanel
              key={`mobile-${composeRedockSnapshot?.requestId ?? composeAccount.id}`}
              accountId={composeAccount.id}
              accountEmail={composeAccount.email}
              seed={composeSeed}
              initialDraftId={composeInitialDraftId}
              initialSnapshot={composeRedockSnapshot}
              closeRequestSeq={composeCloseSeq}
              onDirtyChange={(isDirty) => {
                composeDirtyRef.current = isDirty;
              }}
              registerSaveHandler={(fn) => {
                composeSaveHandlerRef.current = fn;
              }}
              onClose={() => {
                composeDirtyRef.current = false;
                setComposeAccountId(null);
                setComposeInitialDraftId(null);
                setComposeRedockSnapshot(null);
              }}
              onSent={(text, options) => {
                showNotice({ kind: "ok", text });
                if (!options?.keepOpen) {
                  composeDirtyRef.current = false;
                  setComposeAccountId(null);
                  setComposeInitialDraftId(null);
                  setComposeRedockSnapshot(null);
                }
              }}
            />
          )}

          <ConfirmDialog
            open={pendingRedock !== null}
            onOpenChange={(open) => {
              if (!open && pendingRedock) {
                const reqId = pendingRedock.requestId;
                setPendingRedock(null);
                if (reqId && typeof tauriEvent.emit === "function") {
                  void tauriEvent
                    .emit("app://redock-compose-result", {
                      requestId: reqId,
                      accepted: false,
                      reason: "cancelled",
                    })
                    .catch(() => undefined);
                }
              }
            }}
            title="右栏还有未保存的草稿"
            description="放回这份草稿会替换主窗口右栏当前正在编辑的内容。原草稿会先保存到草稿箱，你可以稍后继续编辑。"
            confirmLabel="保存原草稿并放回"
            cancelLabel="保留当前草稿"
            testId="redock-conflict-confirm"
            autoFocusCancel
            onConfirm={async () => {
              const next = pendingRedock;
              setPendingRedock(null);
              if (!next) return;
              try {
                await composeSaveHandlerRef.current?.();
              } catch {
                // 即使保存失败仍继续保护用户选择或提示，此处先继续放回并提示
              }
              setComposeSeed(null);
              setComposeInitialDraftId(next.draftId ?? null);
              setComposeRedockSnapshot(next);
              setComposeAccountId(next.accountId);
              if (next.requestId && typeof tauriEvent.emit === "function") {
                void tauriEvent
                  .emit("app://redock-compose-result", {
                    requestId: next.requestId,
                    accepted: true,
                  })
                  .catch(() => undefined);
              }
            }}
          />
        </>
      )}

      <MobileSelectSheet />
      <AppLockOverlay locked={appLocked} onUnlocked={() => triggerAppLock(false)} />
      <ToastViewport />
    </main>
  );
}

export default App;
