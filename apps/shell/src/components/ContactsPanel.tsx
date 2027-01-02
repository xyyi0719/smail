import { useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2, Users } from "./icons";
import {
  deleteContact,
  loadContacts,
  subscribeContacts,
  upsertContact,
  type ContactItem,
} from "../todoAndContacts";
import { showToast } from "../toast";

/**
 * 设置 → 通讯录面板（#32）：
 * 维护本机联系人姓名、邮箱与分组，写信页收件人输入框自动提供联想补全。
 */
export default function ContactsPanel() {
  const [contacts, setContacts] = useState<ContactItem[]>(() => loadContacts());
  useEffect(() => subscribeContacts(() => setContacts(loadContacts())), []);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [group, setGroup] = useState("");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q),
    );
  }, [contacts, query]);

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = email.trim();
    if (!cleaned.includes("@")) {
      showToast({
        kind: "error",
        text: "请输入包含 @ 的有效邮箱地址",
        id: "contacts-error",
        testId: "contacts-error",
      });
      return;
    }
    setContacts(upsertContact({ name, email: cleaned, group }));
    setName("");
    setEmail("");
    setGroup("");
    showToast({
      kind: "ok",
      text: "联系人已保存",
      id: "contacts-notice",
      testId: "contacts-notice",
    });
  };

  return (
    <div className="settings-stack" data-testid="contacts-panel">
      <div className="settings-block">
        <h4 className="settings-group-label">新增联系人</h4>
        <section className="settings-group">
          <form className="contacts-add-form" onSubmit={handleAdd}>
            <input
              type="text"
              aria-label="联系人姓名"
              placeholder="姓名（选填）"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              type="email"
              aria-label="联系人邮箱"
              placeholder="邮箱地址，如 alice@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <input
              type="text"
              aria-label="联系人分组"
              placeholder="分组（如 同事）"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
            <button type="submit" className="btn-primary contacts-add-btn">
              <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
              保存
            </button>
          </form>
        </section>
      </div>

      <div className="settings-block">
        <h4 className="settings-group-label">已保存联系人（{contacts.length}）</h4>
        <section className="settings-group">
          <div className="contacts-search-row">
            <Search size={14} strokeWidth={2} aria-hidden="true" />
            <input
              type="text"
              aria-label="搜索联系人"
              placeholder="按姓名、邮箱或分组筛选…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {visible.length === 0 ? (
            <div className="contacts-empty">
              <Users size={22} strokeWidth={1.6} aria-hidden="true" />
              <span>
                {contacts.length === 0
                  ? "还没有联系人，添加后写信时会自动联想补全。"
                  : "没有匹配的联系人"}
              </span>
            </div>
          ) : (
            <ul className="contacts-list">
              {visible.map((c) => (
                <li key={c.id} className="contacts-row">
                  <div className="contacts-row-info">
                    <div className="contacts-row-name">
                      <span>{c.name}</span>
                      <span className="contacts-group-pill">{c.group}</span>
                    </div>
                    <div className="contacts-row-email">{c.email}</div>
                  </div>
                  <button
                    type="button"
                    className="settings-inline-icon-btn"
                    aria-label={`删除联系人 ${c.email}`}
                    title="删除联系人"
                    onClick={() => setContacts(deleteContact(c.id))}
                  >
                    <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
