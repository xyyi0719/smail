/**
 * 邮件智能分类引擎（#16）与「AI 已读」本地标记（#15）：
 * - 区分 6 类：往来（personal）、交易（transaction）、通知（notification）、订阅（subscription）、推广（promotion）、未分类（uncategorized）；
 * - 严格按优先级判定：手动单封纠错 > 用户自定义规则 > 本地启发式规则；
 * - 同域订单、验证码与促销精确区分，绝不因仅含退订链接就判为推广；
 * - 绝不移动服务器文件夹、绝不偷偷修改服务器已读状态。
 */

import type { Message } from "./types";

export type MailCategory =
  | "personal"
  | "transaction"
  | "notification"
  | "subscription"
  | "promotion"
  | "uncategorized";

export const MAIL_CATEGORY_LABELS: Record<MailCategory, string> = {
  personal: "往来",
  transaction: "交易",
  notification: "通知",
  subscription: "订阅",
  promotion: "推广",
  uncategorized: "未分类",
};

export interface CategoryRule {
  id: string;
  name: string;
  enabled: boolean;
  category: MailCategory;
  matchFrom?: string;
  matchDomain?: string;
  matchAccountId?: string;
  matchSubject?: string;
  requireAttachment?: boolean;
  excludeSubject?: string;
}

export interface ClassificationResult {
  category: MailCategory;
  source: "manual" | "rule" | "heuristic";
  reason: string;
}

const RULES_KEY = "smail.category_rules";
const MANUAL_KEY = "smail.category_overrides";
const AI_READ_KEY = "smail.ai_read_ids";

export function loadCategoryRules(): CategoryRule[] {
  try {
    const raw = window.localStorage.getItem(RULES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CategoryRule[]) : [];
  } catch {
    return [];
  }
}

export function saveCategoryRules(rules: CategoryRule[]): void {
  try {
    window.localStorage.setItem(RULES_KEY, JSON.stringify(rules));
  } catch {
    // 忽略存储不可用
  }
}

export function loadManualCategoryOverrides(): Record<string, MailCategory> {
  try {
    const raw = window.localStorage.getItem(MANUAL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, MailCategory>)
      : {};
  } catch {
    return {};
  }
}

export function setManualCategoryOverride(
  messageId: string,
  category: MailCategory | null,
): Record<string, MailCategory> {
  const next = { ...loadManualCategoryOverrides() };
  if (category === null) {
    delete next[messageId];
  } else {
    next[messageId] = category;
  }
  try {
    window.localStorage.setItem(MANUAL_KEY, JSON.stringify(next));
  } catch {
    // 忽略
  }
  return next;
}

export function loadAiReadIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(AI_READ_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function markAiReadIds(ids: string[]): Set<string> {
  const next = loadAiReadIds();
  for (const id of ids) next.add(id);
  try {
    window.localStorage.setItem(AI_READ_KEY, JSON.stringify(Array.from(next)));
  } catch {
    // 忽略
  }
  return next;
}

function messageFromText(msg: Message): string {
  return (msg.from ?? [])
    .map((a) => `${a.name ?? ""} <${a.email}>`)
    .join(" ")
    .toLowerCase();
}

function extractDomain(from: string): string {
  const m = from.match(/@([a-z0-9.-]+)/i);
  return m ? m[1]!.toLowerCase() : "";
}

function matchesRule(
  msg: Message,
  rule: CategoryRule,
  accountId?: string | null,
): boolean {
  if (!rule.enabled) return false;
  const from = messageFromText(msg);
  const domain = extractDomain(from);
  const subject = (msg.subject || "").toLowerCase();

  if (
    rule.excludeSubject &&
    subject.includes(rule.excludeSubject.trim().toLowerCase())
  ) {
    return false;
  }
  if (rule.matchAccountId && accountId && rule.matchAccountId !== accountId) {
    return false;
  }
  if (rule.matchFrom && !from.includes(rule.matchFrom.trim().toLowerCase())) {
    return false;
  }
  if (
    rule.matchDomain &&
    domain !== rule.matchDomain.trim().toLowerCase() &&
    !domain.endsWith(`.${rule.matchDomain.trim().toLowerCase()}`)
  ) {
    return false;
  }
  if (
    rule.matchSubject &&
    !subject.includes(rule.matchSubject.trim().toLowerCase())
  ) {
    return false;
  }
  if (rule.requireAttachment && !msg.hasAttachment) {
    return false;
  }
  return Boolean(
    rule.matchFrom ||
      rule.matchDomain ||
      rule.matchSubject ||
      rule.matchAccountId ||
      rule.requireAttachment,
  );
}

/** 对单封邮件执行分类：手动纠错 > 用户规则 > 本地启发式。 */
export function classifyMessage(
  msg: Message,
  options?: {
    accountId?: string | null;
    rules?: CategoryRule[];
    overrides?: Record<string, MailCategory>;
  },
): ClassificationResult {
  const overrides = options?.overrides ?? loadManualCategoryOverrides();
  const manual = overrides[msg.id];
  if (manual) {
    return {
      category: manual,
      source: "manual",
      reason: "已按你的手动纠错固定分类（重新分析不覆盖）",
    };
  }

  const rules = options?.rules ?? loadCategoryRules();
  for (const rule of rules) {
    if (matchesRule(msg, rule, options?.accountId)) {
      return {
        category: rule.category,
        source: "rule",
        reason: `命中自定义规则「${rule.name}」`,
      };
    }
  }

  const subject = (msg.subject || "").toLowerCase();
  const snippet = (msg.snippet || "").toLowerCase();
  const from = messageFromText(msg);
  const text = `${subject} ${snippet}`;

  // 1. 交易 / 订单 / 账单 / 发票（优先于促销与退订链接）
  if (
    /(订单|发票|账单|收据|付款成功|退款|运单|快递|出票|invoice|receipt|order #|payment|refund|billing)/i.test(
      text,
    )
  ) {
    return {
      category: "transaction",
      source: "heuristic",
      reason: "识别为订单、发票或交易凭据",
    };
  }

  // 2. 通知 / 验证码 / 安全提醒 / 登录告警
  if (
    /(验证码|安全提醒|新设备登录|登录提醒|密码重置|两步验证|verification code|security alert|login alert|otp|2fa)/i.test(
      text,
    )
  ) {
    return {
      category: "notification",
      source: "heuristic",
      reason: "识别为验证码或账号安全通知",
    };
  }

  // 3. 推广 / 促销折扣（必须有明确促销信号，绝不因仅含退订链接就归入推广）
  if (
    /(限时折扣|优惠券|立减|满减|双11|黑五|特惠|秒杀|promo|discount|sale %|coupon|limited offer)/i.test(
      text,
    )
  ) {
    return {
      category: "promotion",
      source: "heuristic",
      reason: "包含明确促销或折扣信号",
    };
  }

  // 4. 订阅 / 周报 / 简报
  if (
    /(newsletter|digest|weekly|周刊|简报|订阅|日报|月报|substack)/i.test(
      `${from} ${text}`,
    )
  ) {
    return {
      category: "subscription",
      source: "heuristic",
      reason: "识别为定期简报或内容订阅",
    };
  }

  // 5. 常规个人/工作往来（含回复/转发或非 noreply 发件人）
  if (
    /^(re:|fwd:|回复:|转发:)/i.test(subject.trim()) ||
    (!/no-?reply|donotreply|mailer-daemon|notification@/i.test(from) && from.includes("@"))
  ) {
    return {
      category: "personal",
      source: "heuristic",
      reason: "识别为个人或工作往来邮件",
    };
  }

  return {
    category: "uncategorized",
    source: "heuristic",
    reason: "置信度不足，保留在正常收件流",
  };
}

/** 根据发件人邮箱一键创建「以后也这样分」规则（#16）。 */
export function addSenderCategoryRule(
  senderEmail: string,
  category: MailCategory,
): CategoryRule[] {
  const email = senderEmail.trim().toLowerCase();
  const rules = loadCategoryRules();
  const rule: CategoryRule = {
    id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: `${email} → ${MAIL_CATEGORY_LABELS[category]}`,
    enabled: true,
    category,
    matchFrom: email,
  };
  const next = [rule, ...rules];
  saveCategoryRules(next);
  return next;
}
