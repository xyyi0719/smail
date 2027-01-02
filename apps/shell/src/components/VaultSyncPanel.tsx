import { useEffect, useState } from "react";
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

  // 分组与选择性同步状态（仅存分组名与邮箱映射，绝不含任何密码或授权码）
  const [groupState, setGroupState] = useState<LocalVaultGroupState>(() =>
    loadLocalVaultGroups(),
  );
  const [newGroupInput, setNewGroupInput] = useState("");
  const [syncViewTab, setSyncViewTab] = useState<"remote" | "local">("remote");
  const [remotePreview, setRemotePreview] = useState<RemotePreview | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [selectedLocalEmails, setSelectedLocalEmails] = useState<string[]>(() =>
    accounts.map((a) => a.email.toLowerCase()),
  );
  const [selectedRemoteEmails, setSelectedRemoteEmails] = useState<string[]>([]);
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

  // 本机账号列表变化时自动同步默认勾选（新增账号默认勾选，已删账号移除；内容未变时保持引用避免重渲染循环）
  useEffect(() => {
    const valid = accounts.map((a) => a.email.toLowerCase());
    setSelectedLocalEmails((prev) => {
      const next =
        prev.length === 0
          ? valid
          : (() => {
              const kept = prev.filter((e) => valid.includes(e));
              return kept.length > 0 ? kept : valid;
            })();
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
      // 默认勾选云端尚未导入到本机的新账号；若全部本机已有则默认不勾，避免误重复
      const newOnes = preview.accounts
        .filter((a) => !a.existsLocally)
        .map((a) => a.email.toLowerCase());
      setSelectedRemoteEmails(newOnes);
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
      return;
    }
    void fetchRemotePreview({ silent: true });
  }, [conn?.connected]);

  const updateGroupState = (updater: (prev: LocalVaultGroupState) => LocalVaultGroupState) => {
    setGroupState((prev) => {
      const next = updater(prev);
      saveLocalVaultGroups(next);
      return next;
    });
  };

  const handleAddGroup = () => {
    const name = newGroupInput.trim().slice(0, 24);
    if (!name) return;
    if (groupState.groups.includes(name)) {
      setNewGroupInput("");
      return;
    }
    updateGroupState((prev) => ({
      ...prev,
      groups: [...prev.groups, name],
    }));
    setNewGroupInput("");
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

  const handleQuickUpload = async () => {
    const allLocal = accounts.map((a) => a.email.toLowerCase());
    const hasCustomGroups =
      groupState.groups.length > 0 || Object.keys(groupState.accountGroups).length > 0;
    const isSubset =
      allLocal.length > 0 &&
      selectedLocalEmails.length > 0 &&
      selectedLocalEmails.length < allLocal.length;

    if (hasCustomGroups || isSubset) {
      await handleSyncSelectedUpload();
      return;
    }

    setBusy("quick");
    setMessage(null);
    try {
      const r = await invoke<QuickUploadResult>("vault_quick_upload");
      commitStatus({
        kind: "upload",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.accountCount,
        ciphertextBytes: r.ciphertextBytes,
      });
      setMessage({
        kind: "ok",
        text: `已上传 ${r.accountCount} 个账户（密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。`,
      });
      void fetchRemotePreview({ silent: true });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleSyncSelectedUpload = async () => {
    if (accounts.length > 0 && selectedLocalEmails.length === 0) {
      setMessage({ kind: "warn", text: "请先勾选至少一个要上传的本机邮箱账号。" });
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
      const r = await invoke<SyncUploadResult>("vault_sync_upload", {
        selectedEmails: selectedLocalEmails.length > 0 ? selectedLocalEmails : null,
        accountGroups: accountGroupsPayload,
        groups: groupState.groups,
        mergeRemote: true,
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
      setMessage({
        kind: "ok",
        text: `已上传 ${r.uploadedCount} 个选中账户（合并后云端共 ${r.accountCount} 个账户，密文 ${(r.ciphertextBytes / 1024).toFixed(1)} KB）。`,
      });
      void fetchRemotePreview({ silent: true });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleQuickImport = async (explicitEmails?: string[]) => {
    const emailsToPull = explicitEmails ?? null;
    if (explicitEmails && explicitEmails.length === 0) {
      setMessage({ kind: "warn", text: "请先勾选至少一个要拉取的云端邮箱账号。" });
      return;
    }
    setBusy("quick_import");
    setMessage(null);
    try {
      const r = await invoke<QuickImportResult>("vault_quick_import", {
        selectedEmails: emailsToPull,
      });
      mergeSyncedGroups(r.groups, r.accountGroups);
      commitStatus({
        kind: "import",
        at: Date.now(),
        baseUrl: r.baseUrl,
        username: r.username,
        remoteDir: r.remoteDir,
        accountCount: r.imported + r.skippedExisting.length,
      });
      const parts = [
        r.imported > 0
          ? `已从云端拉取并导入 ${r.imported} 个新账户`
          : "云端所选账户均已在本机存在（无需重复导入）",
      ];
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
              将本机账户配置与授权码在本地加密后上传至坚果云等 WebDAV 服务，换设备时输入同一主密码即可一键恢复。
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
                    onClick={() => void handleQuickUpload()}
                    disabled={busy !== null}
                  >
                    <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
                    {busy === "quick" || busy === "sync_upload" ? "上传中…" : "上传现有设置"}
                  </button>
                  <button
                    type="button"
                    className="vault-secondary-btn vault-quick-btn"
                    data-testid="vault-quick-import"
                    onClick={() => void handleQuickImport()}
                    disabled={busy !== null}
                  >
                    <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
                    {busy === "quick_import" ? "拉取中…" : "从云端拉取设置"}
                  </button>
                </div>
                <span className="vault-status-hint">
                  {conn.persisted
                    ? "已保存登录凭据至系统钥匙串，支持免密一键上传与从云端拉取"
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

      {conn?.connected && (() => {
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
        ): Array<{ name: string; label: string; items: T[] }> => {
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
          const result: Array<{ name: string; label: string; items: T[] }> = [];
          for (const [name, list] of buckets.entries()) {
            if (list.length > 0) result.push({ name, label: name, items: list });
          }
          if (ungrouped.length > 0) {
            result.push({ name: "", label: "未分组", items: ungrouped });
          }
          return result;
        };

        const remoteAccounts = remotePreview?.accounts ?? [];
        const remoteNewCount = remoteAccounts.filter((a) => !a.existsLocally).length;
        const remoteBuckets = groupByBucket(remoteAccounts, (a) => a.group);
        const localBuckets = groupByBucket(
          accounts,
          (a) => groupState.accountGroups[a.email.toLowerCase()] ?? null,
        );

        return (
          <div className="settings-block" data-testid="vault-grouped-sync">
            <div className="vault-sync-head">
              <h4 className="settings-group-label">分组与选择性同步</h4>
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
                {remoteLoading ? "读取中…" : "刷新云端"}
              </button>
            </div>

            <section className="settings-group vault-section-pad">
              {/* 视图切换：云端拉取 vs 本机上传 */}
              <div className="vault-subtabs" role="tablist" aria-label="同步方向">
                <button
                  type="button"
                  role="tab"
                  aria-selected={syncViewTab === "remote"}
                  data-testid="vault-tab-remote"
                  className={
                    syncViewTab === "remote"
                      ? "vault-subtab vault-subtab-active"
                      : "vault-subtab"
                  }
                  onClick={() => setSyncViewTab("remote")}
                >
                  云端账号 · 选择拉取
                  <span className="vault-subtab-count tabular">
                    {remoteAccounts.length}
                    {remoteNewCount > 0 ? `（+${remoteNewCount} 新）` : ""}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={syncViewTab === "local"}
                  data-testid="vault-tab-local"
                  className={
                    syncViewTab === "local"
                      ? "vault-subtab vault-subtab-active"
                      : "vault-subtab"
                  }
                  onClick={() => setSyncViewTab("local")}
                >
                  本机账号 · 分组上传
                  <span className="vault-subtab-count tabular">
                    {selectedLocalEmails.length}/{accounts.length}
                  </span>
                </button>
              </div>

              {syncViewTab === "remote" ? (
                <div className="vault-sync-pane" data-testid="vault-remote-pane">
                  {remoteLoading && !remotePreview ? (
                    <p className="vault-empty-hint">正在从云端读取并解密账号清单…</p>
                  ) : remoteError ? (
                    <p className="vault-empty-hint">
                      读取云端列表失败：{remoteError}
                    </p>
                  ) : !remotePreview?.exists || remoteAccounts.length === 0 ? (
                    <p className="vault-empty-hint">
                      云端尚无备份账号，可切换到「本机账号 · 分组上传」先上传一份。
                    </p>
                  ) : (
                    <>
                      <div className="vault-group-list">
                        {remoteBuckets.map((bucket) => {
                          const emails = bucket.items.map((a) => a.email.toLowerCase());
                          const allChecked = emails.every((e) =>
                            selectedRemoteEmails.includes(e),
                          );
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
                                    checked={allChecked}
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
                      <div className="vault-pane-footer">
                        <button
                          type="button"
                          className="btn-primary"
                          data-testid="vault-pull-selected-btn"
                          disabled={busy !== null || selectedRemoteEmails.length === 0}
                          onClick={() => void handleQuickImport(selectedRemoteEmails)}
                        >
                          <CloudDownload size={15} strokeWidth={1.9} aria-hidden="true" />
                          {busy === "quick_import"
                            ? "拉取中…"
                            : `拉取选中账号（${selectedRemoteEmails.length}）`}
                        </button>
                        <span className="vault-status-hint">
                          本机已有的同邮箱不会被覆盖；另一台设备新增的账号会直接补齐并写入钥匙串。
                        </span>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="vault-sync-pane" data-testid="vault-local-pane">
                  {/* 可选分组管理：可建分组，也可以不建分组 */}
                  <div className="vault-group-bar">
                    <div className="ai-inline-row">
                      <input
                        type="text"
                        className="settings-input"
                        aria-label="新建备份分组"
                        data-testid="vault-new-group-input"
                        placeholder="可选：新建分组（如 工作 / 个人 / 测试）"
                        value={newGroupInput}
                        onChange={(e) => setNewGroupInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddGroup();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="vault-secondary-btn"
                        data-testid="vault-add-group-btn"
                        onClick={handleAddGroup}
                      >
                        <Plus size={14} aria-hidden="true" />
                        新建分组
                      </button>
                    </div>
                    {allGroupNames.length > 0 && (
                      <div className="vault-group-tags">
                        {allGroupNames.map((g) => (
                          <span key={g} className="vault-group-tag">
                            <span>{g}</span>
                            <button
                              type="button"
                              className="vault-group-tag-del"
                              aria-label={`删除分组 ${g}`}
                              onClick={() => handleRemoveGroup(g)}
                            >
                              <X size={11} aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {accounts.length === 0 ? (
                    <p className="vault-empty-hint">
                      本机暂无邮箱账号，可切到「云端账号 · 选择拉取」直接恢复。
                    </p>
                  ) : (
                    <>
                      <div className="vault-group-list">
                        {localBuckets.map((bucket) => {
                          const emails = bucket.items.map((a) => a.email.toLowerCase());
                          const allChecked = emails.every((e) =>
                            selectedLocalEmails.includes(e),
                          );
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
                                    checked={allChecked}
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
                              </div>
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
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          );
                        })}
                      </div>
                      <div className="vault-pane-footer">
                        <button
                          type="button"
                          className="btn-primary"
                          data-testid="vault-upload-selected-btn"
                          disabled={busy !== null || selectedLocalEmails.length === 0}
                          onClick={() => void handleSyncSelectedUpload()}
                        >
                          <CloudUpload size={15} strokeWidth={1.9} aria-hidden="true" />
                          {busy === "sync_upload"
                            ? "上传中…"
                            : `上传选中账号（${selectedLocalEmails.length}）`}
                        </button>
                        <span className="vault-status-hint">
                          上传时会自动保留云端里其他设备已上传的账号与分组，互不覆盖。
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          </div>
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

      {/* #36 历史邮件 EML / MBOX 导入与导出 */}
      <div className="settings-block" data-testid="mail-migration-section">
        <h4 className="settings-group-label">历史邮件迁移（EML / MBOX）</h4>
        <section className="settings-group">
          <div className="settings-action-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">目标账号</div>
              <div className="settings-row-desc">
                导入的邮件默认存放在该账号下的「本地归档」文件夹，仅保存在本机，绝不自动上传至任何邮箱服务器。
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
                自动跳过重复邮件（同主题不同内容不会被误合并），损坏文件单独报错不影响其他邮件。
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
                导出的 MBOX 文件可能包含敏感邮件正文与附件，请妥善保管；导出绝不混入邮箱授权码或应用配置。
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

    </div>
  );
}
