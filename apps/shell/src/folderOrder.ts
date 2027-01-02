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

export type FolderRole = "trash" | "junk";

export interface FolderRoleOverrides {
  trash?: string;
  junk?: string;
}

export interface MyFolderTreeNode {
  key: string;
  label: string;
  fullPath: string;
  depth: number;
  /** 真实 IMAP 文件夹；仅作路径分组前缀时为 `null`。 */
  folder: Folder | null;
  /** 关联的导航项（支持被拖入「我的文件夹」的虚拟项）。 */
  item: NavFolderItem | null;
  children: MyFolderTreeNode[];
}

const ORDER_KEY_PREFIX = "smail.folderOrder.";
const MY_FOLDERS_OPEN_PREFIX = "smail.myFoldersOpen.";
const FOLDER_ROLES_PREFIX = "smail.folderRoles.";

const AUTO_TRASH_KEYS = [
  "trash",
  "deleted",
  "deleted items",
  "deleted messages",
  "bin",
  "[gmail]/trash",
  "已删除",
  "废纸篓",
  "回收站",
  "垃圾桶",
] as const;

const AUTO_JUNK_KEYS = [
  "junk",
  "spam",
  "junk e-mail",
  "junk email",
  "bulk mail",
  "[gmail]/spam",
  "垃圾邮件",
  "垃圾箱",
] as const;

const WRAPPER_CONTAINER_KEYS = [
  "其他文件夹",
  "其它文件夹",
  "other folders",
  "other",
] as const;

function matchesExactKey(folder: Folder, keys: readonly string[]): boolean {
  const name = folder.name.trim().toLowerCase();
  const raw = (folder.rawName ?? "").trim().toLowerCase();
  return keys.includes(name) || keys.includes(raw);
}

export function isAutoTrashFolder(folder: Folder): boolean {
  return matchesExactKey(folder, AUTO_TRASH_KEYS);
}

export function isAutoJunkFolder(folder: Folder): boolean {
  return matchesExactKey(folder, AUTO_JUNK_KEYS);
}

/** 读取某个账户手动指定的 Trash/Junk 文件夹 ID 映射。 */
export function loadFolderRoleOverrides(accountId: string | null): FolderRoleOverrides {
  if (!accountId) return {};
  try {
    const raw = window.localStorage.getItem(FOLDER_ROLES_PREFIX + accountId);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<FolderRoleOverrides>;
    const out: FolderRoleOverrides = {};
    if (typeof parsed.trash === "string" && parsed.trash.trim() !== "") {
      out.trash = parsed.trash;
    }
    if (typeof parsed.junk === "string" && parsed.junk.trim() !== "") {
      out.junk = parsed.junk;
    }
    return out;
  } catch {
    return {};
  }
}

/** 保存某个账户的手动 Trash/Junk 文件夹映射，同一文件夹不会同时绑定两个角色。 */
export function saveFolderRoleOverride(
  accountId: string,
  role: FolderRole,
  folderId: string | null,
): FolderRoleOverrides {
  const current = loadFolderRoleOverrides(accountId);
  const next: FolderRoleOverrides = { ...current };
  if (folderId) {
    next[role] = folderId;
    const other: FolderRole = role === "trash" ? "junk" : "trash";
    if (next[other] === folderId) {
      delete next[other];
    }
  } else {
    delete next[role];
  }
  try {
    if (!next.trash && !next.junk) {
      window.localStorage.removeItem(FOLDER_ROLES_PREFIX + accountId);
    } else {
      window.localStorage.setItem(FOLDER_ROLES_PREFIX + accountId, JSON.stringify(next));
    }
  } catch {
    // localStorage 不可用时退化为内存态
  }
  return next;
}

/** 判断文件夹是否为「已删除」（Trash），优先遵循按账号保存的手动指定。 */
export function isTrashFolder(
  folder: Folder | null | undefined,
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): boolean {
  if (!folder) return false;
  const eff = overrides ?? loadFolderRoleOverrides(accountId ?? null);
  if (eff.trash === folder.id) return true;
  if (eff.junk === folder.id) return false;
  return isAutoTrashFolder(folder);
}

/** 判断文件夹是否为「垃圾箱」（Junk/Spam），优先遵循按账号保存的手动指定。 */
export function isJunkFolder(
  folder: Folder | null | undefined,
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): boolean {
  if (!folder) return false;
  const eff = overrides ?? loadFolderRoleOverrides(accountId ?? null);
  if (eff.junk === folder.id) return true;
  if (eff.trash === folder.id) return false;
  return isAutoJunkFolder(folder);
}

/** 查找当前账户的「已删除」文件夹（手动指定优先）。 */
export function findTrashFolder(
  folders: Folder[],
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): Folder | null {
  const eff = overrides ?? loadFolderRoleOverrides(accountId ?? null);
  if (eff.trash) {
    const mapped = folders.find((f) => f.id === eff.trash);
    if (mapped) return mapped;
  }
  return folders.find((f) => f.id !== eff.junk && isAutoTrashFolder(f)) ?? null;
}

/** 查找当前账户的「垃圾箱」文件夹（手动指定优先）。 */
export function findJunkFolder(
  folders: Folder[],
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): Folder | null {
  const eff = overrides ?? loadFolderRoleOverrides(accountId ?? null);
  if (eff.junk) {
    const mapped = folders.find((f) => f.id === eff.junk);
    if (mapped) return mapped;
  }
  return folders.find((f) => f.id !== eff.trash && isAutoJunkFolder(f)) ?? null;
}

/** 查找当前账户的「收件箱」文件夹。 */
export function findInboxFolder(folders: Folder[]): Folder | null {
  return folders.find((f) => defaultFolderRank(f) === 0) ?? null;
}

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
  if (matchesExact(AUTO_TRASH_KEYS)) {
    return "已删除";
  }
  if (matchesExact(AUTO_JUNK_KEYS)) {
    return "垃圾箱";
  }
  if (matchesExact(["archive", "archives", "[gmail]/all mail"])) return "归档";
  if (matchesExact(["starred", "flagged", "[gmail]/starred"])) return "星标邮件";

  return folder.name;
}

/** 按文件夹真实分隔符（缺省回退 `/`）拆分路径层级。 */
export function getFolderSegments(folder: Folder): string[] {
  const delim = folder.delimiter && folder.delimiter.length > 0 ? folder.delimiter : "/";
  const rawPath = folder.name.trim();
  if (!rawPath) return [folder.rawName.trim() || folder.id];
  const parts = rawPath
    .split(delim)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [rawPath];
}

/** 返回用于悬停提示与语义区分的完整路径名。 */
export function folderFullPath(folder: Folder): string {
  const normalized = displayFolderName(folder);
  if (normalized !== folder.name) return normalized;
  return folder.name.trim() || folder.rawName;
}

/** 返回用于侧栏和列表顶栏显示的短名（不改变底层 `id` / `rawName` / 路径）。 */
export function folderShortName(folder: Folder): string {
  const normalized = displayFolderName(folder);
  if (normalized !== folder.name) return normalized;
  const segments = getFolderSegments(folder);
  return segments[segments.length - 1] ?? normalized;
}

export function isWrapperContainerName(name: string): boolean {
  return WRAPPER_CONTAINER_KEYS.includes(
    name.trim().toLowerCase() as (typeof WRAPPER_CONTAINER_KEYS)[number],
  );
}

/**
 * 默认主列表顺序（#64 / #65）：
 * 0 收件箱 → 1 星标邮件 → 2 草稿箱 → 3 发件箱 → 4 已发送 → 5 已删除 → 6 垃圾箱；
 * 返回 `null` 的其余文件夹（含订阅邮件与用户自建目录）统一归入「我的文件夹」。
 */
export function defaultFolderRank(
  folder: Folder,
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): number | null {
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
  if (isTrashFolder(folder, accountId, overrides)) return 5;
  if (isJunkFolder(folder, accountId, overrides)) return 6;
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
  accountId?: string | null,
  overrides?: FolderRoleOverrides,
): FolderLayout {
  const effOverrides = overrides ?? loadFolderRoleOverrides(accountId ?? null);
  const allItems = new Map<string, NavFolderItem>();
  const defaultPrimary: Array<{ rank: number; item: NavFolderItem }> = [];
  const defaultOther: NavFolderItem[] = [];
  let hasRealStarred = false;

  for (const folder of folders) {
    const label = displayFolderName(folder);
    const rank = defaultFolderRank(folder, accountId, effOverrides);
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

/**
 * 将「我的文件夹」扁平项构建为真实路径树：
 * - 优先使用 `folder.delimiter`，缺省回退 `/`；
 * - 纯容器型空父节点（如无邮件的 `其他文件夹` 且作为子路径前缀）自动折叠去重，
 *   有邮件或无子项的父文件夹始终保留可点击；
 * - 不同父级下的同名子文件夹（如 `Work/归档` 与 `Personal/归档`）保持独立路径与分组，绝不误合并。
 */
export function buildMyFolderTree(
  items: NavFolderItem[],
  counts?: Record<string, number>,
): { roots: MyFolderTreeNode[]; folderCount: number } {
  interface MutableNode {
    key: string;
    label: string;
    fullPath: string;
    folder: Folder | null;
    item: NavFolderItem | null;
    children: MutableNode[];
    childMap: Map<string, MutableNode>;
  }

  const roots: MutableNode[] = [];
  const rootMap = new Map<string, MutableNode>();

  const ensureNode = (
    list: MutableNode[],
    map: Map<string, MutableNode>,
    seg: string,
    fullPath: string,
    key: string,
  ): MutableNode => {
    let existing = map.get(seg);
    if (!existing) {
      existing = {
        key,
        label: seg,
        fullPath,
        folder: null,
        item: null,
        children: [],
        childMap: new Map(),
      };
      map.set(seg, existing);
      list.push(existing);
    }
    return existing;
  };

  for (const item of items) {
    if (item.kind !== "folder") {
      const key = `__item__:${item.id}`;
      const node: MutableNode = {
        key,
        label: item.label,
        fullPath: item.label,
        folder: null,
        item,
        children: [],
        childMap: new Map(),
      };
      roots.push(node);
      continue;
    }

    const folder = item.folder;
    const delim = folder.delimiter && folder.delimiter.length > 0 ? folder.delimiter : "/";
    const normalized = displayFolderName(folder);
    const segments = normalized !== folder.name ? [normalized] : getFolderSegments(folder);

    let list = roots;
    let map = rootMap;
    let pathAcc = "";
    let keyAcc = "";
    let current: MutableNode | null = null;

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!;
      pathAcc = i === 0 ? seg : `${pathAcc}${delim}${seg}`;
      keyAcc = i === 0 ? seg : `${keyAcc}\0${seg}`;
      current = ensureNode(list, map, seg, pathAcc, keyAcc);
      list = current.children;
      map = current.childMap;
    }

    if (current) {
      if (current.folder === null) {
        current.folder = folder;
        current.item = item;
        current.fullPath = folderFullPath(folder);
      } else {
        // 极端情况下同路径存在不同 folder.id，按独立节点保留，绝不吞并。
        const dupNode: MutableNode = {
          key: `${keyAcc}\0__id__:${folder.id}`,
          label: segments[segments.length - 1] ?? folder.name,
          fullPath: folderFullPath(folder),
          folder,
          item,
          children: [],
          childMap: new Map(),
        };
        roots.push(dupNode);
      }
    }
  }

  let folderCount = 0;

  const finalizeNodes = (nodes: MutableNode[], depth: number): MyFolderTreeNode[] => {
    const out: MyFolderTreeNode[] = [];
    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      const ownCount = node.folder ? (counts?.[node.folder.id] ?? 0) : 0;
      const shouldUnwrap =
        isWrapperContainerName(node.label) &&
        hasChildren &&
        (node.folder === null || ownCount === 0);

      if (shouldUnwrap) {
        out.push(...finalizeNodes(node.children, depth));
        continue;
      }

      if (node.folder !== null || node.item !== null) {
        folderCount += 1;
      }
      const children = finalizeNodes(node.children, depth + 1);
      out.push({
        key: node.folder ? `f:${node.folder.id}` : `g:${node.key}`,
        label: node.label,
        fullPath: node.fullPath,
        depth,
        folder: node.folder,
        item: node.item,
        children,
      });
    }
    return out;
  };

  return { roots: finalizeNodes(roots, 0), folderCount };
}

/** 按深度优先展开树节点，便于侧栏与移动端弹层统一缩进渲染。 */
export function flattenMyFolderTree(roots: MyFolderTreeNode[]): MyFolderTreeNode[] {
  const out: MyFolderTreeNode[] = [];
  const visit = (nodes: MyFolderTreeNode[]) => {
    for (const node of nodes) {
      out.push(node);
      if (node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(roots);
  return out;
}

/** 读取某个账户「我的文件夹」展开/折叠状态（默认折叠）。 */
export function loadMyFoldersOpen(accountId: string | null): boolean {
  if (!accountId) return false;
  try {
    return window.localStorage.getItem(MY_FOLDERS_OPEN_PREFIX + accountId) === "true";
  } catch {
    return false;
  }
}

/** 保存某个账户「我的文件夹」展开/折叠状态。 */
export function saveMyFoldersOpen(accountId: string, open: boolean): void {
  try {
    window.localStorage.setItem(MY_FOLDERS_OPEN_PREFIX + accountId, String(open));
  } catch {
    // ignore
  }
}

/** 拖拽移动某个文件夹项到目标分组/位置，返回新的持久化顺序状态。 */
export function moveNavItem(
  layout: FolderLayout,
  sourceId: string,
  targetBucket: NavFolderBucket,
  targetId?: string,
  insertAfter = false,
): FolderOrderState {
  const primaryIds = layout.primary.map((item) => item.id).filter((id) => id !== sourceId);
  const otherIds = layout.other.map((item) => item.id).filter((id) => id !== sourceId);
  const list = targetBucket === "primary" ? primaryIds : otherIds;

  if (targetId && targetId !== sourceId) {
    const idx = list.indexOf(targetId);
    if (idx >= 0) {
      list.splice(insertAfter ? idx + 1 : idx, 0, sourceId);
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
