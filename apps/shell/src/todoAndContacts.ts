/**
 * 本机轻量持久化模块：
 * - #19 邮件转待办（保留原信定位信息，随时回跳）
 * - #32 通讯录联系人与分组（供写信快速填入）
 */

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
}

export interface ContactItem {
  id: string;
  name: string;
  email: string;
  group: string;
}

const TODOS_KEY = "smail.todos";
const CONTACTS_KEY = "smail.contacts";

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

export function addTodoFromMessage(item: Omit<MailTodo, "id" | "done" | "createdAt">): MailTodo[] {
  const current = loadTodos();
  if (current.some((t) => t.messageId === item.messageId)) {
    return current;
  }
  const next: MailTodo[] = [
    {
      ...item,
      id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      done: false,
      createdAt: Date.now(),
    },
    ...current,
  ];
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
}

export function upsertContact(input: { name: string; email: string; group?: string }): ContactItem[] {
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) return loadContacts();
  const name = input.name.trim() || email.split("@")[0] || email;
  const group = (input.group ?? "").trim() || "默认";
  const current = loadContacts();
  const idx = current.findIndex((c) => c.email.toLowerCase() === email);
  const next = [...current];
  if (idx >= 0) {
    next[idx] = { ...next[idx]!, name, group };
  } else {
    next.unshift({
      id: `ct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      email,
      group,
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
