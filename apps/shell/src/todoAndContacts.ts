/**
 * 本机轻量持久化模块：
 * - #19 / #27 邮件转待办、稍后处理（Snooze）、等待回复追踪与提醒渠道
 * - #32 通讯录联系人、备注与分组展开去重
 */

export type TodoKind = "todo" | "snooze" | "waiting_reply";
export type TodoPriority = "low" | "normal" | "high";
export type TodoReminderChannel = "local" | "apple_reminders" | "self_email";

export interface MailTodo {
  id: string;
  messageId: string;
  accountId: string;
  folderId: string;
  uid: number;
  title: string;
  sender: string;
  done: boolean;
  createdAt: number;
  kind?: TodoKind;
  dueAt?: number | null;
  priority?: TodoPriority;
  note?: string;
  reminderChannel?: TodoReminderChannel;
  /** 简报/自动化条目的稳定去重键（与 `messageId` 共同构成唯一键）。 */
  itemKey?: string;
  /** 待办来源：手动添加或由简报联动创建。 */
  source?: "manual" | "briefing";
}

export interface ContactItem {
  id: string;
  name: string;
  email: string;
  group: string;
  note?: string;
}

const TODOS_KEY = "smail.todos";
const CONTACTS_KEY = "smail.contacts";
export const CONTACTS_CHANGED_EVENT = "smail:contacts-changed";

export function loadTodos(): MailTodo[] {
  try {
    const raw = window.localStorage.getItem(TODOS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as MailTodo[]) : [];
  } catch {
    return [];
  }
}

export function saveTodos(todos: MailTodo[]): void {
  try {
    window.localStorage.setItem(TODOS_KEY, JSON.stringify(todos));
  } catch {
    // ignore
  }
}

function todoDedupKey(item: {
  itemKey?: string;
  kind?: TodoKind;
}): string {
  return item.itemKey ?? item.kind ?? "todo";
}

export function findMatchingBriefingTodo(
  todos: MailTodo[],
  messageId: string,
  itemKey?: string,
  kind?: TodoKind,
): MailTodo | undefined {
  const targetKey = itemKey ?? kind ?? "todo";
  return todos.find(
    (t) => t.messageId === messageId && todoDedupKey(t) === targetKey,
  );
}

export function addTodoFromMessage(
  item: Omit<MailTodo, "id" | "done" | "createdAt">,
): MailTodo[] {
  const current = loadTodos();
  const targetKey = todoDedupKey(item);
  if (
    current.some(
      (t) => t.messageId === item.messageId && todoDedupKey(t) === targetKey,
    )
  ) {
    return current;
  }
  const next: MailTodo[] = [
    {
      ...item,
      kind: item.kind ?? "todo",
      priority: item.priority ?? "normal",
      reminderChannel: item.reminderChannel ?? "local",
      source: item.source ?? "manual",
      id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      done: false,
      createdAt: Date.now(),
    },
    ...current,
  ];
  saveTodos(next);
  return next;
}

/**
 * 简报条目与待办双向联动写入（Issue #89）：
 * 严格按 `(messageId, itemKey ?? kind)` 去重；已存在则原地更新完成状态与元数据，否则新增。
 */
export function upsertBriefingTodo(
  item: Omit<MailTodo, "id" | "done" | "createdAt"> & { done?: boolean },
): MailTodo[] {
  const current = loadTodos();
  const targetKey = todoDedupKey(item);
  const idx = current.findIndex(
    (t) => t.messageId === item.messageId && todoDedupKey(t) === targetKey,
  );
  if (idx >= 0) {
    const existing = current[idx]!;
    const updated: MailTodo = {
      ...existing,
      title: item.title,
      sender: item.sender,
      kind: item.kind ?? existing.kind ?? "todo",
      itemKey: item.itemKey ?? existing.itemKey,
      source: item.source ?? existing.source ?? "briefing",
      dueAt: item.dueAt !== undefined ? item.dueAt : existing.dueAt,
      done: typeof item.done === "boolean" ? item.done : existing.done,
    };
    const next = [...current];
    next[idx] = updated;
    saveTodos(next);
    return next;
  }
  const next: MailTodo[] = [
    {
      ...item,
      kind: item.kind ?? "todo",
      priority: item.priority ?? "normal",
      reminderChannel: item.reminderChannel ?? "local",
      source: item.source ?? "briefing",
      id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      done: item.done ?? false,
      createdAt: Date.now(),
    },
    ...current,
  ];
  saveTodos(next);
  return next;
}

export function updateTodoItem(
  id: string,
  patch: Partial<Pick<MailTodo, "title" | "dueAt" | "priority" | "note" | "reminderChannel" | "done" | "kind">>,
): MailTodo[] {
  const next = loadTodos().map((t) => (t.id === id ? { ...t, ...patch } : t));
  saveTodos(next);
  return next;
}

export function toggleTodoDone(id: string): MailTodo[] {
  const next = loadTodos().map((t) => (t.id === id ? { ...t, done: !t.done } : t));
  saveTodos(next);
  return next;
}

export function removeTodo(id: string): MailTodo[] {
  const next = loadTodos().filter((t) => t.id !== id);
  saveTodos(next);
  return next;
}

export function loadContacts(): ContactItem[] {
  try {
    const raw = window.localStorage.getItem(CONTACTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as ContactItem[]) : [];
  } catch {
    return [];
  }
}

export function saveContacts(contacts: ContactItem[]): void {
  try {
    window.localStorage.setItem(CONTACTS_KEY, JSON.stringify(contacts));
  } catch {
    // ignore
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CONTACTS_CHANGED_EVENT));
  }
}

export function subscribeContacts(listener: () => void): () => void {
  window.addEventListener(CONTACTS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(CONTACTS_CHANGED_EVENT, listener);
}

export function upsertContact(input: {
  name: string;
  email: string;
  group?: string;
  note?: string;
}): ContactItem[] {
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) return loadContacts();
  const name = input.name.trim() || email.split("@")[0] || email;
  const group = (input.group ?? "").trim() || "默认";
  const note = (input.note ?? "").trim() || undefined;
  const current = loadContacts();
  const idx = current.findIndex((c) => c.email.toLowerCase() === email);
  const next = [...current];
  if (idx >= 0) {
    next[idx] = { ...next[idx]!, name, group, note };
  } else {
    next.unshift({
      id: `ct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      email,
      group,
      note,
    });
  }
  saveContacts(next);
  return next;
}

export function deleteContact(id: string): ContactItem[] {
  const next = loadContacts().filter((c) => c.id !== id);
  saveContacts(next);
  return next;
}

/**
 * 展开指定分组的全部成员邮箱，并与已有收件人严格按邮箱去重（#32）：
 * - 同一邮箱不会重复投递；
 * - 同名不同邮箱各自独立保留，不自动合并。
 */
export function expandGroupRecipients(
  groupName: string,
  existingEmails: string[],
  contacts: ContactItem[] = loadContacts(),
): string[] {
  const seen = new Set(existingEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const result = existingEmails.map((e) => e.trim()).filter(Boolean);
  const target = groupName.trim().toLowerCase();
  for (const c of contacts) {
    if (c.group.trim().toLowerCase() !== target) continue;
    const lower = c.email.trim().toLowerCase();
    if (!lower || seen.has(lower)) continue;
    seen.add(lower);
    result.push(c.email.trim());
  }
  return result;
}
