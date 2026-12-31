import type { Message } from "./types";
import { isUnread } from "./types";
import { pickTime } from "./time";

export interface MessageThread {
  /** 代表最新一封用于列表展示的邮件。 */
  head: Message;
  /** 会话内全部邮件（按时间倒序）。 */
  members: Message[];
  /** 会话内未读数。 */
  unreadCount: number;
}

const THREAD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** 去掉 Re:/Fwd:/回复:/转发: 等主题前缀，保留归一化后的核心主题。 */
export function normalizeThreadSubject(raw: string | null | undefined): string {
  let s = (raw ?? "").trim();
  for (let i = 0; i < 6; i += 1) {
    const next = s
      .replace(/^(re|fwd|fw|回复|答复|转发)\s*[:：]\s*/i, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  return s.toLowerCase();
}

function participantSet(msg: Message): Set<string> {
  const set = new Set<string>();
  for (const a of [...msg.from, ...msg.to, ...msg.cc]) {
    if (a.email) set.add(a.email.trim().toLowerCase());
  }
  return set;
}

function sharesParticipant(a: Set<string>, b: Set<string>): boolean {
  for (const email of a) {
    if (b.has(email)) return true;
  }
  return false;
}

/**
 * 将已按时间倒序排列的邮件按会话折叠（#22）。
 *
 * 保守合并原则：必须同时满足「非空归一化主题相同」「存在共同参与人」且「时间间隔在 30 天内」，
 * 防止两封毫无关系的同主题系统通知被强行合并。
 */
export function groupMessagesIntoThreads(ordered: Message[]): MessageThread[] {
  const threads: Array<{
    normSubject: string;
    participants: Set<string>;
    latestMs: number;
    members: Message[];
  }> = [];

  for (const msg of ordered) {
    const norm = normalizeThreadSubject(msg.subject);
    const parts = participantSet(msg);
    const ts = pickTime(msg.dateSent, msg.internalDate) ?? 0;

    let matched: (typeof threads)[number] | undefined;
    if (norm.length >= 2) {
      matched = threads.find(
        (t) =>
          t.normSubject === norm &&
          Math.abs(t.latestMs - ts) <= THREAD_WINDOW_MS &&
          sharesParticipant(t.participants, parts),
      );
    }

    if (matched) {
      matched.members.push(msg);
      for (const p of parts) matched.participants.add(p);
    } else {
      threads.push({
        normSubject: norm,
        participants: parts,
        latestMs: ts,
        members: [msg],
      });
    }
  }

  return threads.map((t) => ({
    head: t.members[0]!,
    members: t.members,
    unreadCount: t.members.filter(isUnread).length,
  }));
}
