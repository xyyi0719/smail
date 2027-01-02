import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  CloudDownload,
  CloudUpload,
  Download,
  FolderInput,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from "./icons";
import type { Account, Folder, ProviderKind } from "../types";
import { PROVIDER_LABELS } from "../types";
import { dismissToast, showToast } from "../toast";
import {
  ALL_SYNC_SETTING_CATEGORIES,
  applySyncedAppSettings,
  collectSyncableAppSettings,
  SYNC_SETTING_ITEMS,
  type SyncSettingCategory,
} from "../settingsSync";

const JIANGUO_BASE = "https://dav.jianguoyun.com/dav/";
const VAULT_STATUS_KEY = "smail.vault.status";
const VAULT_GROUPS_KEY = "smail.vault.groups.v1";
const EMPTY_ACCOUNTS: Account[] = [];

interface LocalVaultGroupState {
  groups: string[];
  accountGroups: Record<string, string>;
}

function loadLocalVaultGroups(): LocalVaultGroupState {
  try {
    const raw = window.localStorage.getItem(VAULT_GROUPS_KEY);
    if (!raw) return { groups: [], accountGroups: {} };
    const parsed = JSON.parse(raw) as Partial<LocalVaultGroupState>;
    const groups = Array.isArray(parsed.groups)
      ? parsed.groups.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
      : [];
    const accountGroups: Record<string, string> = {};
    if (parsed.accountGroups && typeof parsed.accountGroups === "object") {
      for (const [k, v] of Object.entries(parsed.accountGroups)) {
        if (typeof v === "string" && v.trim()) {
          accountGroups[k.toLowerCase()] = v.trim();
        }
      }
    }
    return { groups, accountGroups };
  } catch {
    return { groups: [], accountGroups: {} };
  }
}

function saveLocalVaultGroups(next: LocalVaultGroupState): void {
  try {
    window.localStorage.setItem(VAULT_GROUPS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export interface VaultSyncStatus {
  kind: "upload" | "import";
  at: number;
  baseUrl: string;
  username: string;
  remoteDir: string;
  accountCount: number;
  ciphertextBytes?: number;
}

/** 读取本机记录的最近一次云端同步元信息（绝不含应用密码或主密码）。 */
export function loadVaultSyncStatus(): VaultSyncStatus | null {
  try {
    const raw = window.localStorage.getItem(VAULT_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VaultSyncStatus>;
    if (
      (parsed.kind !== "upload" && parsed.kind !== "import") ||
      typeof parsed.at !== "number" ||
      typeof parsed.baseUrl !== "string" ||
      typeof parsed.username !== "string" ||
      typeof parsed.remoteDir !== "string" ||
      typeof parsed.accountCount !== "number"
    ) {
      return null;
    }
    return {
      kind: parsed.kind,
      at: parsed.at,
      baseUrl: parsed.baseUrl,
      username: parsed.username,
      remoteDir: parsed.remoteDir,
      accountCount: parsed.accountCount,
      ciphertextBytes:
        typeof parsed.ciphertextBytes === "number" ? parsed.ciphertextBytes : undefined,
    };
  } catch {
    return null;
  }
}

function saveVaultSyncStatus(status: VaultSyncStatus): void {
  try {
    window.localStorage.setItem(VAULT_STATUS_KEY, JSON.stringify(status));
  } catch {
    // localStorage 不可用时退化为内存态
  }
}

function clearVaultSyncStatus(): void {
  try {
    window.localStorage.removeItem(VAULT_STATUS_KEY);
  } catch {
    // ignore
  }
}

function formatSyncTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatRemotePath(remoteDir: string): string {
  const dir = remoteDir.replace(/^\/+|\/+$/g, "");
  return dir ? `${dir}/smail-vault.bin` : "smail-vault.bin";
}

interface UploadResult {
  accountCount: number;
  ciphertextBytes: number;
  persisted?: boolean;
}
interface QuickUploadResult {
  accountCount: number;
  ciphertextBytes: number;
  baseUrl: string;
  username: string;
  remoteDir: string;
}
interface SyncUploadResult {
  accountCount: number;
  uploadedCount: number;
  ciphertextBytes: number;
  persisted: boolean;
  baseUrl: string;
  username: string;
  remoteDir: string;
}
interface ImportResult {
  imported: number;
  skippedExisting: string[];
  withoutCredential: string[];
  persisted?: boolean;
  groups?: string[];
  accountGroups?: Record<string, string>;
  appSettings?: unknown;
}
interface QuickImportResult {
  imported: number;
  skippedExisting: string[];
  withoutCredential: string[];
  baseUrl: string;
  username: string;
  remoteDir: string;
  groups?: string[];
  accountGroups?: Record<string, string>;
  appSettings?: unknown;
}
interface RemoteAccountPreview {
  email: string;
  provider: string;
  displayName: string | null;
  group: string | null;
  existsLocally: boolean;
}
interface RemotePreview {
  exists: boolean;
  updatedAtMs: number | null;
  groups: string[];
  accounts: RemoteAccountPreview[];
  hasAppSettings?: boolean;
}
interface VaultConnectionStatus {
  connected: boolean;
  persisted: boolean;
  baseUrl: string | null;
  username: string | null;
  remoteDir: string | null;
}

interface ImportPreviewDto {
  fileCount: number;
  messageCount: number;
  corruptedFiles: string[];
  sampleSubjects: string[];
}

interface ImportMailResultDto {
  imported: number;
  skippedDuplicates: number;
  failedCount: number;
  errors: string[];
  targetFolderId: string;
  targetFolderName: string;
}

interface ExportMailResultDto {
  exported: number;
  incompleteCount: number;
  outputPath: string;
}

interface Props {
  accounts?: Account[];
  onImported?: () => void;
  onStatusChange?: (status: VaultSyncStatus | null) => void;
}

/**
 * 账户配置备份与迁移（WebDAV + 客户端端到端加密）与 EML / MBOX 历史邮件迁移（#36）。
 */
export default function VaultSyncPanel({
  accounts = EMPTY_ACCOUNTS,
  onImported,
  onStatusChange,
}: Props = {}) {
  const [status, setStatus] = useState<VaultSyncStatus | null>(() => loadVaultSyncStatus());
  const [baseUrl, setBaseUrl] = useState(() => status?.baseUrl || JIANGUO_BASE);
  const [username, setUsername] = useState(() => status?.username || "");
  const [appPassword, setAppPassword] = useState("");
  const [remoteDir, setRemoteDir] = useState(() =>
    status ? status.remoteDir : "smail",
  );
  const [passphrase, setPassphrase] = useState("");
  const [conn, setConn] = useState<VaultConnectionStatus | null>(null);
  const [connLoading, setConnLoading] = useState(true);
  const [busy, setBusy] = useState<
    "upload" | "quick" | "quick_import" | "import" | "preview" | "sync_upload" | null
  >(null);

  // 分组与选择性同步弹窗状态（仅存分组名与邮箱映射，绝不含任何密码或授权码）
  const [groupState, setGroupState] = useState<LocalVaultGroupState>(() =>
    loadLocalVaultGroups(),
  );
  const [newGroupInput, setNewGroupInput] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const groupInputRef = useRef<HTMLInputElement | null>(null);
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const [syncDialogMode, setSyncDialogMode] = useState<"upload" | "pull" | null>(null);
  const [remotePreview, setRemotePreview] = useState<RemotePreview | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [selectedLocalEmails, setSelectedLocalEmails] = useState<string[]>(() =>
    accounts.map((a) => a.email.toLowerCase()),
  );
  const [selectedRemoteEmails, setSelectedRemoteEmails] = useState<string[]>([]);
  const [selectedSyncCategories, setSelectedSyncCategories] = useState<SyncSettingCategory[]>(
    () => [...ALL_SYNC_SETTING_CATEGORIES],
  );
  const isMobileOs =
    typeof navigator !== "undefined" &&
    /android|iphone|ipad|ipod/i.test(navigator.userAgent || "");
  const setMessage = (next: { kind: "ok" | "warn" | "err"; text: string } | null) => {
    if (next) {
      showToast({
        kind: next.kind === "err" ? "error" : next.kind,
        text: next.text,
        id: "vault-message",
        testId: "vault-message",
      });
    } else {
      dismissToast("vault-message");
    }
  };

  // #36 历史邮件 EML / MBOX 导入导出状态
  const [migAccountId, setMigAccountId] = useState<string>(() => accounts[0]?.id ?? "");
  const [migFolders, setMigFolders] = useState<Folder[]>([]);
  const [exportFolderId, setExportFolderId] = useState<string>("");
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);
  const [importPreview, setImportPreview] = useState<ImportPreviewDto | null>(null);
  const [migBusy, setMigBusy] = useState<"preview" | "import" | "export" | null>(null);
  const setMigMessage = (next: { kind: "ok" | "warn" | "err"; text: string } | null) => {
    if (next) {
      showToast({
        kind: next.kind === "err" ? "error" : next.kind,
        text: next.text,
        id: "migration-feedback",
        testId: "migration-feedback",
      });
    } else {
      dismissToast("migration-feedback");
    }
  };

  useEffect(() => {
    if (!migAccountId && accounts[0]) {
      setMigAccountId(accounts[0].id);
    }
  }, [accounts, migAccountId]);

  useEffect(() => {
    if (!migAccountId) {
      setMigFolders([]);
      setExportFolderId("");
      return;
    }
    let disposed = false;
    void invoke<Folder[]>("list_folders", { accountId: migAccountId })
      .then((list) => {
        if (disposed || !Array.isArray(list)) return;
        setMigFolders(list);
        setExportFolderId((curr) =>
          list.some((f) => f.id === curr) ? curr : (list[0]?.id ?? ""),
        );
      })
      .catch(() => {
        if (!disposed) setMigFolders([]);
      });
    return () => {
      disposed = true;
    };
  }, [migAccountId]);

  const handlePickImportFiles = async () => {
    setMigMessage(null);
    try {
      const picked = await openFileDialog({
        title: "选择要导入的 EML 或 MBOX 邮件文件",
        multiple: true,
        filters: [{ name: "邮件文件 (EML / MBOX)", extensions: ["eml", "mbox"] }],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (paths.length === 0) return;
      setSelectedImportPaths(paths);
      setMigBusy("preview");
      const preview = await invoke<ImportPreviewDto>("preview_mail_import", { paths });
      setImportPreview(preview);
    } catch (e) {
      setMigMessage({ kind: "err", text: `预览文件失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  const handleConfirmMailImport = async () => {
    if (!migAccountId || selectedImportPaths.length === 0) return;
    setMigBusy("import");
    setMigMessage(null);
    try {
      const res = await invoke<ImportMailResultDto>("import_mail_files", {
        accountId: migAccountId,
        folderName: "本地归档",
        paths: selectedImportPaths,
      });
      const parts = [`已导入 ${res.imported} 封邮件至「${res.targetFolderName}」`];
      if (res.skippedDuplicates > 0) {
        parts.push(`跳过 ${res.skippedDuplicates} 封重复邮件`);
      }
      if (res.failedCount > 0) {
        parts.push(`${res.failedCount} 封损坏或无法解析（${res.errors.slice(0, 2).join("；")}）`);
      }
      setMigMessage({
        kind: res.failedCount > 0 ? "warn" : "ok",
        text: parts.join("；") + "。导入仅保存在本机，不会自动上传至任何邮箱服务器。",
      });
      setSelectedImportPaths([]);
      setImportPreview(null);
      onImported?.();
    } catch (e) {
      setMigMessage({ kind: "err", text: `导入失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  const handleExportMbox = async () => {
    if (!migAccountId || !exportFolderId) return;
    setMigBusy("export");
    setMigMessage(null);
    try {
      const folder = migFolders.find((f) => f.id === exportFolderId);
      const safeName = (folder?.name || folder?.rawName || "mail-export")
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 48);
      const targetPath = await saveFileDialog({
        title: "导出文件夹邮件为 MBOX",
        defaultPath: `${safeName}.mbox`,
        filters: [{ name: "MBOX 归档", extensions: ["mbox"] }],
      });
      if (!targetPath) return;
      const res = await invoke<ExportMailResultDto>("export_folder_mbox", {
        accountId: migAccountId,
        folderId: exportFolderId,
        targetPath,
      });
      const suffix =
        res.incompleteCount > 0
          ? `；其中 ${res.incompleteCount} 封尚未在本机下载完整正文（仅导出邮件头与摘要，请先打开或同步完整正文后再备份）`
          : "";
      setMigMessage({
        kind: res.incompleteCount > 0 ? "warn" : "ok",
        text: `已导出 ${res.exported} 封邮件至 ${res.outputPath}${suffix}。`,
      });
    } catch (e) {
      setMigMessage({ kind: "err", text: `导出失败：${String(e)}` });
    } finally {
      setMigBusy(null);
    }
  };

  useEffect(() => {
    let disposed = false;
    void invoke<VaultConnectionStatus>("vault_connection_status")
      .then((res) => {
        if (disposed || !res) return;
        setConn(res);
        if (res.connected) {
          if (res.baseUrl) setBaseUrl((prev) => prev || res.baseUrl!);
          if (res.username) setUsername((prev) => prev || res.username!);
          if (res.remoteDir != null) setRemoteDir((prev) => prev || res.remoteDir!);
        }
      })
      .catch(() => {
        if (!disposed) {
          setConn({
            connected: false,
            persisted: false,
            baseUrl: null,
            username: null,
            remoteDir: null,
          });
        }
      })
      .finally(() => {
        if (!disposed) setConnLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const canSubmit =
    baseUrl.trim() !== "" &&
    username.trim() !== "" &&
    appPassword.trim() !== "" &&
    passphrase.trim() !== "" &&
    busy === null;

  const params = () => ({
    baseUrl: baseUrl.trim(),
    username: username.trim(),
    appPassword: appPassword.trim(),
    remoteDir: remoteDir.trim(),
  });

  const commitStatus = (next: VaultSyncStatus) => {
    saveVaultSyncStatus(next);
    setStatus(next);
    onStatusChange?.(next);
  };

  const handleClearStatus = () => {
    clearVaultSyncStatus();
    setStatus(null);
    setConn({
      connected: false,
      persisted: false,
      baseUrl: null,
      username: null,
      remoteDir: null,
    });
    setMessage(null);
    onStatusChange?.(null);
    void invoke("vault_clear_connection").catch(() => undefined);
  };

  // 本机账号列表变化时保留用户手动勾选态；仅首次加载账号或新增账号时自动纳入，绝不覆盖用户主动清空
  const seenLocalEmailsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const valid = accounts.map((a) => a.email.toLowerCase());
    const validSet = new Set(valid);
    const newlyAdded = valid.filter((e) => !seenLocalEmailsRef.current.has(e));
    seenLocalEmailsRef.current = validSet;
    setSelectedLocalEmails((prev) => {
      const kept = prev.filter((e) => validSet.has(e));
      const next = newlyAdded.length > 0 ? Array.from(new Set([...kept, ...newlyAdded])) : kept;
      if (prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
        return prev;
      }
      return next;
    });
  }, [accounts]);

  const mergeSyncedGroups = (
    incomingGroups?: string[],
    incomingMap?: Record<string, string>,
  ) => {
    if (!incomingGroups?.length && (!incomingMap || Object.keys(incomingMap).length === 0)) {
      return;
    }
    setGroupState((prev) => {
      const mergedGroups = [...prev.groups];
      for (const g of incomingGroups ?? []) {
        const trimmed = g.trim();
        if (trimmed && !mergedGroups.includes(trimmed)) mergedGroups.push(trimmed);
      }
      const mergedMap = { ...prev.accountGroups };
      for (const [email, g] of Object.entries(incomingMap ?? {})) {
        const trimmed = g.trim();
        if (trimmed) {
          mergedMap[email.toLowerCase()] = trimmed;
          if (!mergedGroups.includes(trimmed)) mergedGroups.push(trimmed);
        }
      }
      const next = { groups: mergedGroups, accountGroups: mergedMap };
      saveLocalVaultGroups(next);
      return next;
    });
  };

  const fetchRemotePreview = async (opts?: { silent?: boolean }) => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const preview = await invoke<RemotePreview>("vault_preview_remote");
      if (!preview || !Array.isArray(preview.accounts)) {
        setRemotePreview(null);
        return;
      }
      setRemotePreview(preview);
      const remoteGroupMap: Record<string, string> = {};
      for (const acc of preview.accounts) {
        if (acc.group) remoteGroupMap[acc.email.toLowerCase()] = acc.group;
      }
      mergeSyncedGroups(preview.groups, remoteGroupMap);
      // 默认全选云端所有账号，方便一键拉取；用户可按需取消勾选
      setSelectedRemoteEmails(preview.accounts.map((a) => a.email.toLowerCase()));
    } catch (e) {
      const errText = String(e);
      setRemoteError(errText);
      if (!opts?.silent) {
        setMessage({ kind: "err", text: `读取云端列表失败：${errText}` });
      }
    } finally {
      setRemoteLoading(false);
    }
  };

  useEffect(() => {
    if (!conn?.connected) {
      setRemotePreview(null);
      setRemoteError(null);
      setSelectedRemoteEmails([]);
      setSyncDialogMode(null);
    }
  }, [conn?.connected]);

  const openUploadDialog = () => {
    // 每次打开上传弹窗默认全选所有本机账号与全部分区设置，收起新建分组输入框，并静默同步远端分组名
    setSelectedLocalEmails(accounts.map((a) => a.email.toLowerCase()));
    setSelectedSyncCategories([...ALL_SYNC_SETTING_CATEGORIES]);
    setCreatingGroup(false);
    setNewGroupInput("");
    setSyncDialogMode("upload");
    if (conn?.connected && !remotePreview && !remoteLoading) {
      void fetchRemotePreview({ silent: true });
    }
  };

  const openPullDialog = () => {
    // 每次打开拉取弹窗默认全选云端所有账号与全部分区设置并自动刷新云端最新列表
    if (remotePreview?.accounts) {
      setSelectedRemoteEmails(remotePreview.accounts.map((a) => a.email.toLowerCase()));
    }
    setSelectedSyncCategories([...ALL_SYNC_SETTING_CATEGORIES]);
    setSyncDialogMode("pull");
    void fetchRemotePreview({ silent: true });
  };

  const toggleSyncCategory = (cat: SyncSettingCategory) => {
    setSelectedSyncCategories((prev) =>
      prev.includes(cat) ? prev.filter((item) => item !== cat) : [...prev, cat],
    );
  };

  const toggleAllSyncCategories = () => {
    setSelectedSyncCategories((prev) =>
      prev.length === ALL_SYNC_SETTING_CATEGORIES.length ? [] : [...ALL_SYNC_SETTING_CATEGORIES],
    );
  };

  const describeSelectedCategories = (cats: readonly SyncSettingCategory[]): string => {
    if (cats.length === 0) return "";
    return SYNC_SETTING_ITEMS.filter((item) => cats.includes(item.id))
      .map((item) => item.label)
      .join("、");
  };

  const updateGroupState = (updater: (prev: LocalVaultGroupState) => LocalVaultGroupState) => {
    setGroupState((prev) => {
      const next = updater(prev);
      saveLocalVaultGroups(next);
      return next;
    });
  };

  const handleAddGroup = () => {
    const raw = (groupInputRef.current?.value ?? newGroupInput).trim().slice(0, 24);
    if (!raw) {
      groupInputRef.current?.focus();
      setMessage({ kind: "warn", text: "请先输入分组名称。" });
      return;
    }
    const existing = Array.from(
      new Set([
        ...groupState.groups,
        ...(remotePreview?.groups ?? []),
        ...Object.values(groupState.accountGroups).filter(Boolean),
      ]),
    );
    if (existing.includes(raw)) {
      setNewGroupInput("");
      setMessage({ kind: "warn", text: `分组「${raw}」已存在。` });
      return;
    }
    updateGroupState((prev) => ({
      ...prev,
      groups: [...prev.groups, raw],
    }));
    setNewGroupInput("");
    setCreatingGroup(false);
    if (modalBodyRef.current) {
      modalBodyRef.current.scrollTop = 0;
    }
    setMessage({ kind: "ok", text: `已新建分组「${raw}」。` });
  };

  const handleRemoveGroup = (name: string) => {
    updateGroupState((prev) => {
      const nextMap: Record<string, string> = {};
      for (const [email, g] of Object.entries(prev.accountGroups)) {
        if (g !== name) nextMap[email] = g;
      }
      return {
        groups: prev.groups.filter((g) => g !== name),
        accountGroups: nextMap,
      };
    });
  };

  const handleAssignAccountGroup = (email: string, groupName: string) => {
    const lower = email.toLowerCase();
    updateGroupState((prev) => {
      const nextMap = { ...prev.accountGroups };
      if (!groupName) {
        delete nextMap[lower];
      } else {
        nextMap[lower] = groupName;
      }
      return { ...prev, accountGroups: nextMap };
    });
  };

  const toggleEmailSelection = (
    email: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
  ) => {
    const lower = email.toLowerCase();
    setter((prev) =>
      prev.includes(lower) ? prev.filter((item) => item !== lower) : [...prev, lower],
    );
  };

  const toggleGroupSelection = (
    emails: string[],
    selected: string[],
    setter: React.Dispatch<React.SetStateAction<string[]>>,
  ) => {
    const lowers = emails.map((e) => e.toLowerCase());
    const allChecked = lowers.every((e) => selected.includes(e));
    setter((prev) =>
      allChecked
        ? prev.filter((e) => !lowers.includes(e))
        : Array.from(new Set([...prev, ...lowers])),
    );
  };

  const handleConfirmUpload = async () => {
    const allLocal = accounts.map((a) => a.email.toLowerCase());
    if (
      allLocal.length > 0 &&
      selectedLocalEmails.length === 0 &&
      selectedSyncCategories.length === 0
    ) {
      setMessage({ kind: "warn", text: "请先勾选至少一个邮箱账号或应用设置项。" });
      return;
    }
    const hasCustomGroups =
      groupState.groups.length > 0 || Object.keys(groupState.accountGroups).length > 0;
    const isAccountSubset =
      allLocal.length > 0 && selectedLocalEmails.length < allLocal.length;
    const isCategorySubset =
      selectedSyncCategories.length < ALL_SYNC_SETTING_CATEGORIES.length;

    if ((allLocal.length > 0 && (hasCustomGroups || isAccountSubset)) || isCategorySubset) {
      await handleSyncSelectedUpload();
      return;
    }

    setBusy("quick");
    setMessage(null);
    try {
      const appSettings = collectSyncableAppSettings(selectedSyncCategories);
      const r = await invoke<QuickUploadResult>(
        "vault_quick_upload",
        appSettings ? { appSettings } : undefined,
      );
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      const catText = describeSelectedCategories(selectedSyncCategories);
      setMessage({
        kind: "ok",
        text: `已上传 ${r.accountCount} 个账户${catText ? `与${catText}` : ""}（密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。`,
      });
      setSyncDialogMode(null);
      void fetchRemotePreview({ silent: true });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleSyncSelectedUpload = async () => {
    if (
      accounts.length > 0 &&
      selectedLocalEmails.length === 0 &&
      selectedSyncCategories.length === 0
    ) {
      setMessage({ kind: "warn", text: "请先勾选至少一个邮箱账号或应用设置项。" });
      return;
    }
    setBusy("sync_upload");
    setMessage(null);
    try {
      const accountGroupsPayload: Record<string, string | null> = {};
      for (const acc of accounts) {
        const lower = acc.email.toLowerCase();
        accountGroupsPayload[lower] = groupState.accountGroups[lower] ?? null;
      }
      const appSettings = collectSyncableAppSettings(selectedSyncCategories);
      const r = await invoke<SyncUploadResult>("vault_sync_upload", {
        selectedEmails: accounts.length > 0 ? selectedLocalEmails : null,
        accountGroups: accountGroupsPayload,
        groups: groupState.groups,
        mergeRemote: true,
        ...(appSettings ? { appSettings } : {}),
      });
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      const catText = describeSelectedCategories(selectedSyncCategories);
      const headText =
        r.uploadedCount > 0
          ? `已上传 ${r.uploadedCount} 个选中账户${catText ? `与${catText}` : ""}`
          : `已上传${catText || "应用设置"}`;
      setMessage({
        kind: "ok",
        text: `${headText}（合并后云端共 ${r.accountCount} 个账户，密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。`,
      });
      setSyncDialogMode(null);
      void fetchRemotePreview({ silent: true });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleQuickImport = async (explicitEmails?: string[]) => {
    const emailsToPull = explicitEmails ?? null;
    if (
      explicitEmails &&
      explicitEmails.length === 0 &&
      selectedSyncCategories.length === 0
    ) {
      setMessage({ kind: "warn", text: "请先勾选至少一个云端邮箱账号或应用设置项。" });
      return;
    }
    setBusy("quick_import");
    setMessage(null);
    try {
      const r = await invoke<QuickImportResult>("vault_quick_import", {
        selectedEmails: emailsToPull,
      });
      mergeSyncedGroups(r.groups, r.accountGroups);
      const settingsSynced =
        selectedSyncCategories.length > 0 && r.appSettings != null
          ? applySyncedAppSettings(r.appSettings, selectedSyncCategories)
          : false;
      commitStatus({
        kind: "import",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.imported + r.skippedExisting.length,
      });
      const parts: string[] = [];
      if (!explicitEmails || explicitEmails.length > 0) {
        parts.push(
          r.imported > 0
            ? `已从云端拉取并导入 ${r.imported} 个新账户`
            : "云端所选账户均已在本机存在（无需重复导入）",
        );
      }
      if (settingsSynced) {
        parts.push(`已同步${describeSelectedCategories(selectedSyncCategories)}`);
      }
      if (parts.length === 0) {
        parts.push("已完成同步检查（云端暂无所选设置项）");
      }
      if (r.skippedExisting.length > 0) {
        parts.push(`跳过 ${r.skippedExisting.length} 个本机已存在账户`);
      }
      if (r.withoutCredential.length > 0) {
        parts.push(
          `其中 ${r.withoutCredential.join("、")} 的授权码未写入本机钥匙串，请在账户设置补填`,
        );
      }
      setMessage({
        kind: r.withoutCredential.length > 0 ? "warn" : "ok",
        text: parts.join("；") + "。",
      });
      setSyncDialogMode(null);
      onImported?.();
      void fetchRemotePreview({ silent: true });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleUpload = async () => {
    setBusy("upload");
    setMessage(null);
    const current = params();
    try {
      const r = await invoke<UploadResult>("vault_upload", {
        params: current,
        passphrase,
        appSettings: collectSyncableAppSettings(),
      });
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      setConn({
        connected: true,
        persisted: Boolean(r.persisted),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
      });
      setMessage({
        kind: "ok",
        text: `已上传 ${r.accountCount} 个账户（密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。换设备后用同样的主密码「下载」即可恢复。`,
      });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async () => {
    setBusy("import");
    setMessage(null);
    const current = params();
    try {
      const r = await invoke<ImportResult>("vault_import", {
        params: current,
        passphrase,
      });
      mergeSyncedGroups(r.groups, r.accountGroups);
      const settingsSynced =
        r.appSettings != null ? applySyncedAppSettings(r.appSettings) : false;
      commitStatus({
        kind: "import",
        at: Date.now(),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
        accountCount: r.imported + r.skippedExisting.length,
      });
      setConn({
        connected: true,
        persisted: Boolean(r.persisted),
        baseUrl: current.baseUrl,
        username: current.username,
        remoteDir: current.remoteDir,
      });
      const parts = [`已导入 ${r.imported} 个账户`];
      if (settingsSynced) {
        parts.push("已同步应用设置与联系人");
      }
      if (r.skippedExisting.length > 0) {
        parts.push(`跳过 ${r.skippedExisting.length} 个本机已存在的账户（${r.skippedExisting.join("、")}）`);
      }
      if (r.withoutCredential.length > 0) {
        parts.push(
          `其中 ${r.withoutCredential.join("、")} 的授权码没能写入本机钥匙串，请在账户设置里重新填写`,
        );
      }
      setMessage({
        kind: r.withoutCredential.length > 0 ? "warn" : "ok",
        text: parts.join("；") + "。",
      });
      onImported?.();
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-stack" data-testid="vault-sync-panel">
      {/* 顶部概览与状态卡 */}
      <section className="settings-group" data-testid="vault-status-card">
        <div className="vault-hero">
          <span
            className={
              status
                ? "settings-row-icon settings-row-icon-ok vault-hero-icon"
                : "settings-row-icon settings-row-icon-brand vault-hero-icon"
            }
            aria-hidden="true"
          >
            {status ? (
              <ShieldCheck size={18} strokeWidth={1.9} />
            ) : (
              <CloudUpload size={18} strokeWidth={1.9} />
            )}
          </span>
          <div className="vault-hero-copy">
            <div className="vault-hero-title-row">
              <h3 className="vault-hero-title">端到端加密账户同步</h3>
              <span
                className={
                  status
                    ? "settings-pill settings-pill-ok"
                    : "settings-pill settings-pill-neutral"
                }
                data-testid="vault-status-pill"
              >
                {status ? (
                  <>
                    <ShieldCheck size={11} strokeWidth={2.2} aria-hidden="true" />
                    {status.kind === "upload" ? "已备份到云端" : "已从云端恢复"}
                  </>
                ) : (
                  "未备份"
                )}
              </span>
            </div>
            <p className="vault-hero-desc">
              端到端加密同步账户配置与授权码至 WebDAV。
            </p>
          </div>
          {(status || conn?.connected) && (
            <button
              type="button"
              className="settings-row-action"
              data-testid="vault-clear-connection-btn"
              onClick={handleClearStatus}
            >
              {conn?.connected ? "退出登录" : "清除记录"}
            </button>
          )}
        </div>

        {(status || conn?.connected) && (
          <div className="vault-status-meta" data-testid="vault-status-meta">
            {status && (
              <div className="settings-kv-row">
                <span className="settings-kv-key">最近同步</span>
                <span className="settings-kv-val tabular">
                  {status.kind === "upload"
                    ? `已上传 ${status.accountCount} 个账户${
                        status.ciphertextBytes != null
                          ? `（${(status.ciphertextBytes / 1024).toFixed(1)} KB）`
                          : ""
                      }`
                    : `已同步 ${status.accountCount} 个账户`}
                  {" · "}
                  {formatSyncTime(status.at)}
                </span>
              </div>
            )}
            <div className="settings-kv-row">
              <span className="settings-kv-key">云端位置</span>
              <span className="settings-kv-val settings-kv-mono">
                {status?.username ?? conn?.username ?? "—"} ·{" "}
                {formatRemotePath(status?.remoteDir ?? conn?.remoteDir ?? "smail")}
              </span>
            </div>
            {conn?.connected ? (
              <div className="vault-status-actions">
                <div className="vault-quick-btn-row">
                  <button
                    type="button"
                    className="btn-primary vault-quick-btn"
                    data-testid="vault-quick-upload"
                    onClick={openUploadDialog}
                    disabled={busy !== null}
                  >
                    <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
                    {busy === "quick" || busy === "sync_upload" ? "上传中…" : "上传现有设置"}
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn vault-quick-btn"
                    data-testid="vault-quick-import"
                    onClick={openPullDialog}
                    disabled={busy !== null}
                  >
                    <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
                    {busy === "quick_import" ? "拉取中…" : "从云端拉取设置"}
                  </button>
                </div>
                <span className="vault-status-hint">
                  {conn.persisted
                    ? "凭据已托管系统钥匙串，点击上传或拉取时可按分组勾选账号"
                    : "仅本次会话有效（系统钥匙串不可用）"}
                </span>
              </div>
            ) : (
              status &&
              !connLoading && (
                <p className="vault-status-relogin-hint">
                  在下方填写密码登录一次后，即可免密同步（一键上传或从云端拉取最新账号）。
                </p>
              )
            )}
          </div>
        )}
      </section>

      {conn?.connected && syncDialogMode !== null && (() => {
        const allGroupNames = Array.from(
          new Set([
            ...groupState.groups,
            ...(remotePreview?.groups ?? []),
            ...Object.values(groupState.accountGroups).filter(Boolean),
          ]),
        );

        const groupByBucket = <T,>(
          items: T[],
          getGroup: (item: T) => string | null,
          opts: { includeEmptyGroups: boolean; flatLabelWhenNoGroups: string },
        ): Array<{ name: string; label: string; isCustomGroup: boolean; items: T[] }> => {
          if (allGroupNames.length === 0) {
            return items.length > 0
              ? [
                  {
                    name: "",
                    label: opts.flatLabelWhenNoGroups,
                    isCustomGroup: false,
                    items,
                  },
                ]
              : [];
          }
          const buckets = new Map<string, T[]>();
          for (const g of allGroupNames) {
            buckets.set(g, []);
          }
          const ungrouped: T[] = [];
          for (const item of items) {
            const g = getGroup(item)?.trim() || "";
            if (g) {
              const list = buckets.get(g) ?? [];
              list.push(item);
              buckets.set(g, list);
            } else {
              ungrouped.push(item);
            }
          }
          const result: Array<{
            name: string;
            label: string;
            isCustomGroup: boolean;
            items: T[];
          }> = [];
          for (const [name, list] of buckets.entries()) {
            if (list.length > 0 || opts.includeEmptyGroups) {
              result.push({ name, label: name, isCustomGroup: true, items: list });
            }
          }
          if (ungrouped.length > 0) {
            result.push({
              name: "",
              label: "未分组",
              isCustomGroup: false,
              items: ungrouped,
            });
          }
          return result;
        };

        const remoteAccounts = remotePreview?.accounts ?? [];
        const remoteNewEmails = remoteAccounts
          .filter((a) => !a.existsLocally)
          .map((a) => a.email.toLowerCase());
        const remoteNewCount = remoteNewEmails.length;
        const allRemoteEmails = remoteAccounts.map((a) => a.email.toLowerCase());
        const allLocalEmails = accounts.map((a) => a.email.toLowerCase());
        const allLocalSelected =
          allLocalEmails.length > 0 &&
          allLocalEmails.every((e) => selectedLocalEmails.includes(e));
        const allRemoteSelected =
          allRemoteEmails.length > 0 &&
          allRemoteEmails.every((e) => selectedRemoteEmails.includes(e));

        const remoteBuckets = groupByBucket(remoteAccounts, (a) => a.group, {
          includeEmptyGroups: false,
          flatLabelWhenNoGroups: "全部云端账号",
        });
        const localBuckets = groupByBucket(
          accounts,
          (a) => groupState.accountGroups[a.email.toLowerCase()] ?? null,
          {
            includeEmptyGroups: true,
            flatLabelWhenNoGroups: "全部本机账号",
          },
        );

        const isPull = syncDialogMode === "pull";
        const allCategoriesChecked =
          selectedSyncCategories.length === ALL_SYNC_SETTING_CATEGORIES.length;
        const someCategoriesChecked =
          selectedSyncCategories.length > 0 && !allCategoriesChecked;

        const renderSyncSettingsCard = () => (
          <div className="vault-group-card vault-settings-card" data-testid="vault-sync-settings-card">
            <div className="vault-group-card-head">
              <label className="vault-group-check">
                <input
                  type="checkbox"
                  className="vault-checkbox"
                  data-testid="vault-sync-app-settings-checkbox"
                  checked={allCategoriesChecked}
                  ref={(el) => {
                    if (el) el.indeterminate = someCategoriesChecked;
                  }}
                  onChange={toggleAllSyncCategories}
                />
                <span className="vault-group-name">应用设置与数据</span>
                <span className="vault-group-count tabular">
                  {selectedSyncCategories.length} / {ALL_SYNC_SETTING_CATEGORIES.length} 项
                </span>
              </label>
            </div>
            <ul className="vault-account-checklist">
              {SYNC_SETTING_ITEMS.map((item) => {
                const checked = selectedSyncCategories.includes(item.id);
                return (
                  <li key={item.id} className="vault-account-item">
                    <label className="vault-account-check">
                      <input
                        type="checkbox"
                        className="vault-checkbox"
                        data-testid={`vault-sync-cat-${item.id}`}
                        checked={checked}
                        onChange={() => toggleSyncCategory(item.id)}
                      />
                      <span className="vault-account-info">
                        <span className="vault-account-email">{item.label}</span>
                        <span className="vault-account-meta">{item.hint}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        );

        return (
          <Dialog.Root
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen && busy === null) {
                setSyncDialogMode(null);
              }
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay
                className="vault-modal-backdrop"
                data-testid="vault-sync-modal-backdrop"
              />
              <Dialog.Content
                className="vault-modal"
                aria-describedby={undefined}
                data-testid={isPull ? "vault-pull-modal" : "vault-upload-modal"}
              >
                <div className="vault-modal-head">
                  <Dialog.Title className="vault-modal-title">
                    {isPull ? "从云端拉取设置" : "上传现有设置"}
                  </Dialog.Title>
                <div className="vault-modal-head-ops">
                  {isPull && (
                    <button
                      type="button"
                      className="ais-compact-btn"
                      data-testid="vault-refresh-remote"
                      disabled={remoteLoading || busy !== null}
                      onClick={() => void fetchRemotePreview()}
                    >
                      <RefreshCw
                        size={12}
                        className={remoteLoading ? "ais-spin" : undefined}
                        aria-hidden="true"
                      />
                      {remoteLoading ? "读取中…" : "刷新"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="vault-modal-close"
                    aria-label="关闭弹窗"
                    disabled={busy !== null}
                    onClick={() => setSyncDialogMode(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {isPull ? (
                <>
                  <div className="vault-modal-body" data-testid="vault-remote-pane">
                    {remoteLoading && !remotePreview ? (
                      <p className="vault-empty-hint">正在从云端读取并解密账号清单…</p>
                    ) : remoteError ? (
                      <p className="vault-empty-hint">
                        读取云端列表失败：{remoteError}
                      </p>
                    ) : !remotePreview?.exists || remoteAccounts.length === 0 ? (
                      <p className="vault-empty-hint">
                        云端尚无备份账号，请先点击「上传现有设置」上传一份。
                      </p>
                    ) : (
                      <>
                        <div className="vault-selection-bar">
                          <span className="vault-selection-summary tabular">
                            已选 {selectedRemoteEmails.length} / {remoteAccounts.length} 个
                          </span>
                          <div className="vault-selection-ops">
                            {remoteNewCount > 0 && (
                              <button
                                type="button"
                                className="vault-link-btn"
                                onClick={() => setSelectedRemoteEmails(remoteNewEmails)}
                              >
                                只选新增（{remoteNewCount}）
                              </button>
                            )}
                            <button
                              type="button"
                              className="vault-link-btn"
                              onClick={() =>
                                setSelectedRemoteEmails(
                                  allRemoteSelected ? [] : allRemoteEmails,
                                )
                              }
                            >
                              {allRemoteSelected ? "清空选择" : "全选"}
                            </button>
                          </div>
                        </div>

                        <div className="vault-group-list">
                          {remoteBuckets.map((bucket) => {
                            const emails = bucket.items.map((a) => a.email.toLowerCase());
                            const checkedCount = emails.filter((e) =>
                              selectedRemoteEmails.includes(e),
                            ).length;
                            const allChecked =
                              emails.length > 0 && checkedCount === emails.length;
                            const someChecked =
                              checkedCount > 0 && checkedCount < emails.length;
                            return (
                              <div
                                key={bucket.label}
                                className="vault-group-card"
                                data-testid={`vault-remote-group-${bucket.label}`}
                              >
                                <div className="vault-group-card-head">
                                  <label className="vault-group-check">
                                    <input
                                      type="checkbox"
                                      className="vault-checkbox"
                                      checked={allChecked}
                                      ref={(el) => {
                                        if (el) el.indeterminate = someChecked;
                                      }}
                                      onChange={() =>
                                        toggleGroupSelection(
                                          emails,
                                          selectedRemoteEmails,
                                          setSelectedRemoteEmails,
                                        )
                                      }
                                    />
                                    <span className="vault-group-name">{bucket.label}</span>
                                    <span className="vault-group-count tabular">
                                      {bucket.items.length} 个账号
                                    </span>
                                  </label>
                                </div>
                                <ul className="vault-account-checklist">
                                  {bucket.items.map((acc) => {
                                    const lower = acc.email.toLowerCase();
                                    const checked = selectedRemoteEmails.includes(lower);
                                    const providerLabel =
                                      PROVIDER_LABELS[acc.provider as ProviderKind] ??
                                      acc.provider;
                                    return (
                                      <li key={acc.email} className="vault-account-item">
                                        <label className="vault-account-check">
                                          <input
                                            type="checkbox"
                                            className="vault-checkbox"
                                            checked={checked}
                                            onChange={() =>
                                              toggleEmailSelection(
                                                acc.email,
                                                setSelectedRemoteEmails,
                                              )
                                            }
                                          />
                                          <span className="vault-account-info">
                                            <span className="vault-account-email">
                                              {acc.email}
                                            </span>
                                            <span className="vault-account-meta">
                                              {providerLabel}
                                            </span>
                                          </span>
                                        </label>
                                        <span
                                          className={
                                            acc.existsLocally
                                              ? "settings-pill settings-pill-neutral"
                                              : "settings-pill settings-pill-ok"
                                          }
                                        >
                                          {acc.existsLocally ? "本机已有" : "云端新增"}
                                        </span>
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            );
                          })}
                        </div>
                        {renderSyncSettingsCard()}
                      </>
                    )}
                  </div>
                  <div className="vault-modal-foot">
                    <span className="vault-status-hint">
                      仅补齐本机缺失账号，远程图片与通知按设备独立保留。
                    </span>
                    <div className="vault-modal-foot-btns">
                      <button
                        type="button"
                        className="vault-secondary-btn"
                        disabled={busy !== null}
                        onClick={() => setSyncDialogMode(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        data-testid="vault-pull-selected-btn"
                        disabled={
                          busy !== null ||
                          remoteLoading ||
                          (selectedRemoteEmails.length === 0 &&
                            selectedSyncCategories.length === 0)
                        }
                        onClick={() => void handleQuickImport(selectedRemoteEmails)}
                      >
                        <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
                        {busy === "quick_import"
                          ? "拉取中…"
                          : selectedRemoteEmails.length > 0
                            ? `确认拉取（${selectedRemoteEmails.length}）`
                            : "确认拉取设置"}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="vault-modal-body" ref={modalBodyRef} data-testid="vault-local-pane">
                    <div className="vault-group-bar">
                      <div className="vault-selection-bar">
                        <span className="vault-selection-summary tabular">
                          {accounts.length > 0
                            ? `已选 ${selectedLocalEmails.length} / ${accounts.length} 个`
                            : "本机暂无账号"}
                        </span>
                        <div className="vault-selection-ops">
                          {!creatingGroup && (
                            <button
                              type="button"
                              className="vault-link-btn"
                              data-testid="vault-toggle-new-group-btn"
                              onClick={() => {
                                setCreatingGroup(true);
                                window.setTimeout(() => groupInputRef.current?.focus(), 0);
                              }}
                            >
                              + 新建分组
                            </button>
                          )}
                          {accounts.length > 0 && (
                            <button
                              type="button"
                              className="vault-link-btn"
                              onClick={() =>
                                setSelectedLocalEmails(allLocalSelected ? [] : allLocalEmails)
                              }
                            >
                              {allLocalSelected ? "清空选择" : "全选"}
                            </button>
                          )}
                        </div>
                      </div>
                      {creatingGroup && (
                        <div className="vault-group-create-row">
                          <input
                            ref={groupInputRef}
                            type="text"
                            className="settings-input vault-group-input"
                            aria-label="新建备份分组"
                            data-testid="vault-new-group-input"
                            placeholder="输入分组名（如 工作 / 个人）"
                            value={newGroupInput}
                            onChange={(e) => setNewGroupInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                handleAddGroup();
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                setCreatingGroup(false);
                                setNewGroupInput("");
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="vault-secondary-btn vault-add-group-btn"
                            data-testid="vault-add-group-btn"
                            onClick={handleAddGroup}
                          >
                            <Plus size={14} aria-hidden="true" />
                            确定
                          </button>
                          <button
                            type="button"
                            className="vault-secondary-btn vault-add-group-btn"
                            onClick={() => {
                              setCreatingGroup(false);
                              setNewGroupInput("");
                            }}
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>

                    {accounts.length === 0 ? (
                      <p className="vault-empty-hint">
                        当前直接上传本机已保存的账户配置至云端。
                      </p>
                    ) : (
                      <div className="vault-group-list">
                        {localBuckets.map((bucket) => {
                          const emails = bucket.items.map((a) => a.email.toLowerCase());
                          const checkedCount = emails.filter((e) =>
                            selectedLocalEmails.includes(e),
                          ).length;
                          const allChecked =
                            emails.length > 0 && checkedCount === emails.length;
                          const someChecked =
                            checkedCount > 0 && checkedCount < emails.length;
                          return (
                            <div
                              key={bucket.label}
                              className="vault-group-card"
                              data-testid={`vault-local-group-${bucket.label}`}
                            >
                              <div className="vault-group-card-head">
                                <label className="vault-group-check">
                                  <input
                                    type="checkbox"
                                    className="vault-checkbox"
                                    disabled={emails.length === 0}
                                    checked={allChecked}
                                    ref={(el) => {
                                      if (el) el.indeterminate = someChecked;
                                    }}
                                    onChange={() =>
                                      toggleGroupSelection(
                                        emails,
                                        selectedLocalEmails,
                                        setSelectedLocalEmails,
                                      )
                                    }
                                  />
                                  <span className="vault-group-name">{bucket.label}</span>
                                  <span className="vault-group-count tabular">
                                    {bucket.items.length} 个账号
                                  </span>
                                </label>
                                {bucket.isCustomGroup && (
                                  <button
                                    type="button"
                                    className="vault-group-head-del"
                                    aria-label={`删除分组 ${bucket.name}`}
                                    title="删除分组（组内账号将归入未分组）"
                                    onClick={() => handleRemoveGroup(bucket.name)}
                                  >
                                    <X size={13} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                              {bucket.items.length === 0 ? (
                                <p className="vault-group-empty">
                                  暂无账号，可在下方将邮箱分配至此分组
                                </p>
                              ) : (
                                <ul className="vault-account-checklist">
                                  {bucket.items.map((acc) => {
                                    const lower = acc.email.toLowerCase();
                                    const checked = selectedLocalEmails.includes(lower);
                                    const currentGroup = groupState.accountGroups[lower] ?? "";
                                    return (
                                      <li key={acc.id} className="vault-account-item">
                                        <label className="vault-account-check">
                                          <input
                                            type="checkbox"
                                            className="vault-checkbox"
                                            checked={checked}
                                            onChange={() =>
                                              toggleEmailSelection(
                                                acc.email,
                                                setSelectedLocalEmails,
                                              )
                                            }
                                          />
                                          <span className="vault-account-info">
                                            <span className="vault-account-email">
                                              {acc.email}
                                            </span>
                                            <span className="vault-account-meta">
                                              {PROVIDER_LABELS[acc.provider] ?? acc.provider}
                                            </span>
                                          </span>
                                        </label>
                                        {allGroupNames.length > 0 && (
                                          <select
                                            className="settings-select vault-group-select"
                                            aria-label={`${acc.email} 所属分组`}
                                            data-testid={`vault-assign-group-${lower}`}
                                            value={currentGroup}
                                            onChange={(e) =>
                                              handleAssignAccountGroup(acc.email, e.target.value)
                                            }
                                          >
                                            <option value="">不分组</option>
                                            {allGroupNames.map((g) => (
                                              <option key={g} value={g}>
                                                {g}
                                              </option>
                                            ))}
                                          </select>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {renderSyncSettingsCard()}
                  </div>
                  <div className="vault-modal-foot">
                    <span className="vault-status-hint">
                      自动保留云端其他设备的账号与未勾选设置，互不覆盖。
                    </span>
                    <div className="vault-modal-foot-btns">
                      <button
                        type="button"
                        className="vault-secondary-btn"
                        disabled={busy !== null}
                        onClick={() => setSyncDialogMode(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        data-testid="vault-upload-selected-btn"
                        disabled={
                          busy !== null ||
                          (accounts.length > 0 &&
                            selectedLocalEmails.length === 0 &&
                            selectedSyncCategories.length === 0)
                        }
                        onClick={() => void handleConfirmUpload()}
                      >
                        <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
                        {busy === "quick" || busy === "sync_upload"
                          ? "上传中…"
                          : accounts.length > 0 && selectedLocalEmails.length > 0
                            ? `确认上传（${selectedLocalEmails.length}）`
                            : "确认上传"}
                      </button>
                    </div>
                  </div>
                </>
              )}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        );
      })()}

      {!conn?.connected && (
      <form
        className="settings-stack"
        data-testid="vault-config-form"
        onSubmit={(e) => e.preventDefault()}
      >
        {/* 分组一：WebDAV 服务凭据 */}
        <div className="settings-block">
          <h4 className="settings-group-label">WebDAV 服务</h4>
          <section className="settings-group vault-section-pad">
            <div className="vault-form-grid">
              <label className="field">
                <span>坚果云账号（邮箱）</span>
                <input
                  type="email"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="off"
                />
              </label>

              <label className="field">
                <span>应用密码</span>
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder="第三方应用密码，非登录密码"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              <label className="field">
                <span>服务端地址</span>
                <input
                  type="url"
                  className="vault-mono-input"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={JIANGUO_BASE}
                  spellCheck={false}
                />
              </label>

              <label className="field">
                <span>远端目录</span>
                <input
                  type="text"
                  className="vault-mono-input"
                  value={remoteDir}
                  onChange={(e) => setRemoteDir(e.target.value)}
                  placeholder="smail"
                  spellCheck={false}
                />
              </label>
            </div>
          </section>
        </div>

        {/* 分组二：端到端加密主密码 */}
        <div className="settings-block">
          <h4 className="settings-group-label">端到端加密</h4>
          <section className="settings-group vault-section-pad">
            <label className="field">
              <span>主密码（端到端加密密钥）</span>
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="用于加解密同步密文，请妥善记忆"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <div className="vault-security-note">
              <Lock size={13} strokeWidth={2} aria-hidden="true" />
              <span>
                主密码不上传服务端；登录成功后凭据仅托管于本机系统钥匙串（供一键「上传现有设置」），遗忘主密码后密文无法解开；本机已有同邮箱账户不会被覆盖。
              </span>
            </div>
          </section>
        </div>

        {/* 底部操作条 */}
        <div className="vault-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleUpload()}
            disabled={!canSubmit}
          >
            <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
            {busy === "upload" ? "上传中…" : "上传到坚果云"}
          </button>
          <button
            type="button"
            className="vault-secondary-btn"
            onClick={() => void handleImport()}
            disabled={!canSubmit}
          >
            <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
            {busy === "import" ? "下载中…" : "从这里下载"}
          </button>
        </div>
      </form>
      )}

      {/* #36 历史邮件 EML / MBOX 导入与导出（桌面端专属；移动端聚焦云端同步） */}
      {!isMobileOs && (
      <div className="settings-block" data-testid="mail-migration-section">
        <h4 className="settings-group-label">历史邮件迁移（EML / MBOX）</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">目标账号</div>
              <div className="settings-row-desc">
                导入邮件仅存于本机「本地归档」，不上传服务器。
              </div>
            </div>
            <select
              className="settings-select"
              aria-label="迁移目标账号"
              data-testid="migration-account-select"
              value={migAccountId}
              disabled={accounts.length === 0}
              onChange={(e) => setMigAccountId(e.target.value)}
            >
              {accounts.length === 0 ? (
                <option value="">请先添加至少一个账号</option>
              ) : (
                accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.email}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">导入邮件（.eml / .mbox）</div>
              <div className="settings-row-desc">
                自动去重，损坏文件单独提示。
              </div>
            </div>
            <button
              type="button"
              className="vault-secondary-btn"
              data-testid="migration-pick-import-btn"
              disabled={!migAccountId || migBusy !== null}
              onClick={() => void handlePickImportFiles()}
            >
              <FolderInput size={14} strokeWidth={1.9} aria-hidden="true" />
              {migBusy === "preview" ? "扫描中…" : "选择文件…"}
            </button>
          </div>

          {importPreview && (
            <div className="settings-action-row settings-action-row-stack" data-testid="migration-preview-box">
              <div className="settings-row-copy">
                <div className="settings-row-title">
                  预览：已选 {importPreview.fileCount} 个文件，检测到 {importPreview.messageCount} 封可导入邮件
                </div>
                {importPreview.sampleSubjects.length > 0 && (
                  <div className="settings-row-desc">
                    样例主题：{importPreview.sampleSubjects.join(" / ")}
                  </div>
                )}
                {importPreview.corruptedFiles.length > 0 && (
                  <div className="settings-row-desc">
                    异常文件：{importPreview.corruptedFiles.join("；")}
                  </div>
                )}
                <div className="ai-inline-row">
                  <button
                    type="button"
                    className="vault-primary-btn"
                    data-testid="migration-confirm-import-btn"
                    disabled={migBusy !== null || importPreview.messageCount === 0}
                    onClick={() => void handleConfirmMailImport()}
                  >
                    {migBusy === "import" ? "导入中…" : "确认导入到本地归档"}
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn"
                    disabled={migBusy !== null}
                    onClick={() => {
                      setImportPreview(null);
                      setSelectedImportPaths([]);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="settings-action-row settings-action-row-stack">
            <div className="settings-row-copy">
              <div className="settings-row-title">导出邮件（.mbox）</div>
              <div className="settings-row-desc">
                仅导出邮件内容，不含授权码或应用配置。
              </div>
              <div className="ai-inline-row">
                <select
                  className="settings-select"
                  aria-label="选择导出文件夹"
                  data-testid="migration-export-folder-select"
                  value={exportFolderId}
                  disabled={migFolders.length === 0}
                  onChange={(e) => setExportFolderId(e.target.value)}
                >
                  {migFolders.length === 0 ? (
                    <option value="">暂无可导出文件夹</option>
                  ) : (
                    migFolders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name || f.rawName}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="vault-secondary-btn"
                  data-testid="migration-export-btn"
                  disabled={!migAccountId || !exportFolderId || migBusy !== null}
                  onClick={() => void handleExportMbox()}
                >
                  <Download size={14} strokeWidth={1.9} aria-hidden="true" />
                  {migBusy === "export" ? "导出中…" : "导出 MBOX…"}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
      )}

    </div>
  );
}
