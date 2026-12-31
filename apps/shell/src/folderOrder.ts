import type { Folder } from "./types";

/** 侧栏虚拟「星标邮件」入口的固定 ID（当服务商未提供真实星标文件夹时自动补充）。 */
export const VIRTUAL_STARRED_ID = "__starred__";

export type NavFolderBucket = "primary" | "other";

export type NavFolderItem =
  | { kind: "folder"; id: string; folder: Folder; label: string }
  | { kind: "starred"; id: string; label: string };

export interface FolderOrderState {
  primaryIds: string[];
  otherIds: string[];
}

export interface FolderLayout {
  primary: NavFolderItem[];
  other: NavFolderItem[];
}

const ORDER_KEY_PREFIX = "smail.folderOrder.";

/**
 * 将常见 IMAP 系统文件夹英文原名规范化为中文展示名，保留服务器 `rawName` 与用户自定义子目录不变。
 *
 * 仅精确匹配顶层系统文件夹（或 `[Gmail]/...`），避免误伤用户自建的 `Projects/Drafts` 等同名子目录。
 */
export function displayFolderName(folder: Folder): string {
  const name = folder.name.trim();
  const raw = (folder.rawName ?? "").trim();
  const candidates = [raw, name].map((s) => s.toLowerCase());

  const matchesExact = (keys: readonly string[]): boolean =>
    candidates.some((c) => keys.includes(c));

  if (matchesExact(["inbox"])) return "收件箱";
  if (matchesExact(["drafts", "draft", "[gmail]/drafts"])) return "草稿箱";
  if (matchesExact(["outbox"])) return "发件箱";
  if (
    matchesExact([
      "sent",
      "sent items",
      "sent mail",
      "sent messages",
      "[gmail]/sent mail",
    ])
  ) {
    return "已发送";
  }
  if (
    matchesExact([
      "trash",
      "deleted",
      "deleted items",
      "deleted messages",
      "bin",
      "[gmail]/trash",
    ])
  ) {
    return "已删除";
  }
  if (matchesExact(["junk", "spam", "junk e-mail", "junk email", "[gmail]/spam"])) {
    return "垃圾邮件";
  }
  if (matchesExact(["archive", "archives", "[gmail]/all mail"])) return "归档";
  if (matchesExact(["starred", "flagged", "[gmail]/starred"])) return "星标邮件";

  return folder.name;
}

/**
 * 默认主列表顺序（#30：首屏直接展示收件箱、星标、草稿箱、发件箱、已发送、已删除、订阅邮件）：
 * 0 收件箱 → 1 星标邮件 → 2 草稿箱 → 3 发件箱 → 4 已发送 → 5 已删除 → 6 订阅邮件；
 * 返回 `null` 的其余文件夹统一归入「其他 N 个文件夹」。
 */
export function defaultFolderRank(folder: Folder): number | null {
  const label = displayFolderName(folder).toLowerCase();
  const raw = (folder.rawName ?? "").trim().toLowerCase();
  if (label === "收件箱" || label.includes("收件") || raw === "inbox") return 0;
  if (label.includes("星标") || raw === "starred" || raw === "flagged") return 1;
  if (label.includes("草稿") || raw === "drafts" || raw === "draft") return 2;
  if (label === "发件箱" || raw === "outbox") return 3;
  if (
    label === "已发送" ||
    label.includes("已发") ||
    raw === "sent" ||
    raw === "sent items" ||
    raw === "sent mail" ||
    raw === "sent messages" ||
    raw === "[gmail]/sent mail"
  ) {
    return 4;
  }
  if (
    label.includes("已删除") ||
    label.includes("垃圾桶") ||
    label.includes("废纸篓") ||
    raw === "trash" ||
    raw === "deleted" ||
    raw === "deleted items" ||
    raw === "deleted messages"
  ) {
    return 5;
  }
  if (label.includes("订阅") || raw === "subscriptions") return 6;
  return null;
}

/** 判断文件夹是否为「已发送」（用于列表行突出显示收件人）。 */
export function isSentFolder(folder: Folder | null | undefined): boolean {
  if (!folder) return false;
  return defaultFolderRank(folder) === 4;
}

/** 按默认规则与用户自定义顺序构建侧栏文件夹分组。 */
export function buildFolderLayout(
  folders: Folder[],
  saved: FolderOrderState | null,
): FolderLayout {
  const allItems = new Map<string, NavFolderItem>();
  const defaultPrimary: Array<{ rank: number; item: NavFolderItem }> = [];
  const defaultOther: NavFolderItem[] = [];
  let hasRealStarred = false;

  for (const folder of folders) {
    const label = displayFolderName(folder);
    const rank = defaultFolderRank(folder);
    const item: NavFolderItem = { kind: "folder", id: folder.id, folder, label };
    allItems.set(item.id, item);
    if (rank === 1) hasRealStarred = true;
    if (rank !== null) {
      defaultPrimary.push({ rank, item });
    } else {
      defaultOther.push(item);
    }
  }

  if (!hasRealStarred && folders.length > 0) {
    const starredItem: NavFolderItem = {
      kind: "starred",
      id: VIRTUAL_STARRED_ID,
      label: "星标邮件",
    };
    allItems.set(starredItem.id, starredItem);
    defaultPrimary.push({ rank: 1, item: starredItem });
  }

  defaultPrimary.sort((a, b) => a.rank - b.rank);

  if (!saved) {
    return {
      primary: defaultPrimary.map((entry) => entry.item),
      other: defaultOther,
    };
  }

  const placed = new Set<string>();
  const primary: NavFolderItem[] = [];
  const other: NavFolderItem[] = [];

  for (const id of saved.primaryIds) {
    const item = allItems.get(id);
    if (item && !placed.has(id)) {
      primary.push(item);
      placed.add(id);
    }
  }
  for (const id of saved.otherIds) {
    const item = allItems.get(id);
    if (item && !placed.has(id)) {
      other.push(item);
      placed.add(id);
    }
  }

  // 新增但尚未记录顺序的文件夹按默认归属补入末尾。
  for (const { item } of defaultPrimary) {
    if (!placed.has(item.id)) {
      primary.push(item);
      placed.add(item.id);
    }
  }
  for (const item of defaultOther) {
    if (!placed.has(item.id)) {
      other.push(item);
      placed.add(item.id);
    }
  }

  return { primary, other };
}

/** 拖拽移动某个文件夹项到目标分组/位置，返回新的持久化顺序状态。 */
export function moveNavItem(
  layout: FolderLayout,
  sourceId: string,
  targetBucket: NavFolderBucket,
  targetId?: string,
): FolderOrderState {
  const primaryIds = layout.primary.map((item) => item.id).filter((id) => id !== sourceId);
  const otherIds = layout.other.map((item) => item.id).filter((id) => id !== sourceId);
  const list = targetBucket === "primary" ? primaryIds : otherIds;

  if (targetId && targetId !== sourceId) {
    const idx = list.indexOf(targetId);
    if (idx >= 0) {
      list.splice(idx, 0, sourceId);
    } else {
      list.push(sourceId);
    }
  } else {
    list.push(sourceId);
  }

  return { primaryIds, otherIds };
}

/** 读取某个账户保存的文件夹自定义顺序。 */
export function loadFolderOrder(accountId: string | null): FolderOrderState | null {
  if (!accountId) return null;
  try {
    const raw = window.localStorage.getItem(ORDER_KEY_PREFIX + accountId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FolderOrderState>;
    if (!Array.isArray(parsed.primaryIds) || !Array.isArray(parsed.otherIds)) {
      return null;
    }
    return {
      primaryIds: parsed.primaryIds.filter((v): v is string => typeof v === "string"),
      otherIds: parsed.otherIds.filter((v): v is string => typeof v === "string"),
    };
  } catch {
    return null;
  }
}

/** 保存某个账户的文件夹自定义顺序。 */
export function saveFolderOrder(accountId: string, order: FolderOrderState): void {
  try {
    window.localStorage.setItem(ORDER_KEY_PREFIX + accountId, JSON.stringify(order));
  } catch {
    // localStorage 不可用时退化为内存态
  }
}

/** 清除某个账户的文件夹自定义顺序，恢复默认规则。 */
export function clearFolderOrder(accountId: string): void {
  try {
    window.localStorage.removeItem(ORDER_KEY_PREFIX + accountId);
  } catch {
    // ignore
  }
}
