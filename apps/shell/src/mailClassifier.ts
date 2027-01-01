/**
 * 邮件智能分类引擎（#16）与「AI 已读」本地标记（#15）：
 * - 区分 6 类：往来（personal）、交易（transaction）、通知（notification）、订阅（subscription）、推广（promotion）、未分类（uncategorized）；
 * - 严格按优先级判定：手动单封纠错 > 用户自定义规则 > 本地启发式规则；
 * - 同域订单、验证码与促销精确区分，绝不因仅含退订链接就判为推广；
 * - 绝不移动服务器文件夹、绝不偷偷修改服务器已读状态。
 */

import { FLAG_ANSWERED, isUnread, type Message } from "./types";

export type MailCategory =
  | "personal"
  | "transaction"
  | "notification"
  | "subscription"
  | "promotion"
  | "uncategorized";

export type ReplyNeedLevel = "actionable" | "uncertain" | "none";

export interface ReplyNeedEvaluation {
  level: ReplyNeedLevel;
  reason: string;
}

export interface ReplyNeedOptions {
  /** 当前账号邮箱，用于识别纯抄送与同域同事往来。 */
  accountEmail?: string | null;
  /** 已知用户已回复的邮件 ID 集合。 */
  repliedMessageIds?: Set<string>;
}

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

const BULK_SENDER_PATTERN =
  /(?:^|[\s<"'._-])(no-?reply|donotreply|do-not-reply|mailer-daemon|notification|notifications|system|bounce|robot|auto|alert|alerts|postmaster|marketing|promo|promotions|ads|ad|edm|campaign|newsletter|digest|bulk)@/i;

const PROMO_SENDER_PATTERN =
  /(?:^|[\s<"'._-])(marketing|promo|promotions|ads|ad|edm|campaign|deals|offers)@/i;

const PROMO_TEXT_PATTERN =
  /(\[ad\]|\(ad\)|【广告】|\[广告\]|广告|推广|营销|\bedm\b|活动邀请|限时|福利|优惠|领券|促销|新品发布|专属邀请|限时折扣|优惠券|立减|满减|双11|黑五|特惠|秒杀|\bpromo\b|\bdiscount\b|sale\s*%|\bcoupon\b|limited\s+offer|special\s+offer)/i;

const PERSONAL_DOMAIN_PATTERN =
  /^(gmail\.com|qq\.com|163\.com|126\.com|foxmail\.com|outlook\.com|hotmail\.com|icloud\.com|me\.com|sina\.com|sohu\.com|aliyun\.com|139\.com|189\.cn|wo\.cn|yahoo\.com|live\.com|yeah\.net|proton\.me|protonmail\.com)$/i;

const HUMAN_CORRESPONDENCE_PATTERN =
  /(\?|？|请|麻烦|确认|反馈|回复|报价|合同|会议|评审|同步|安排|跟进|截止|方案|审批|审核|你好|您好|\bplease\b|\bconfirm\b|\breview\b|\breply\b|\bschedule\b|\bmeeting\b|\bquote\b|\bproposal\b|\bdeadline\b|\bhi\b|\bhello\b|\bthanks\b)/i;

const AUTO_REPLY_PATTERN =
  /(automatic reply|auto-?reply|out of office|自动回复|休假回复|离开办公室|autoreply)/i;

const DIRECT_REPLY_REQUEST_PATTERN =
  /(\?|？|请(?:问|确认|回复|查收|审核|审批|反馈|尽快|于|在.*前|帮忙|提供|评估|安排|跟进)|麻烦|需要您|需要你|能否|是否方便|方便.*吗|待回复|待确认|截止|deadline|before\s+\w+|please\s+(?:reply|confirm|review|send|check|advise|respond|update|let\s+me\s+know)|could\s+you|can\s+you|would\s+you|need\s+your|awaiting\s+your|rsvp|urgent|asap|报价|合同|评审|排期)/i;

/** 对单封邮件执行分类：手动纠错 > 用户规则 > 本地启发式。 */
export function classifyMessage(
  msg: Message,
  options?: {
    accountId?: string | null;
    accountEmail?: string | null;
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
  const senderDomain = extractDomain(from);
  const accountDomain = options?.accountEmail
    ? extractDomain(options.accountEmail.toLowerCase())
    : "";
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

  // 3. 推广 / 广告 / 营销（必须有明确广告或促销信号，绝不因仅含退订链接就归入推广）
  if (PROMO_TEXT_PATTERN.test(text) || PROMO_SENDER_PATTERN.test(from)) {
    return {
      category: "promotion",
      source: "heuristic",
      reason: "包含明确广告、活动邀请或营销促销信号",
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

  // 5. 常规个人/工作往来：必须具备真实人工往来信号，避免把群发或未知商业邮件误归往来
  const isBulk = BULK_SENDER_PATTERN.test(from);
  const isReplyOrForward = /^(re:|fwd:|fw:|回复:|转发:)/i.test(subject.trim());
  const isPersonalDomain = Boolean(
    senderDomain && PERSONAL_DOMAIN_PATTERN.test(senderDomain),
  );
  const isColleague = Boolean(
    senderDomain && accountDomain && senderDomain === accountDomain,
  );
  const hasHumanSignal = HUMAN_CORRESPONDENCE_PATTERN.test(text);

  if (
    from.includes("@") &&
    !isBulk &&
    (isReplyOrForward || isPersonalDomain || isColleague || hasHumanSignal)
  ) {
    return {
      category: "personal",
      source: "heuristic",
      reason: isReplyOrForward
        ? "识别为人工回复或转发往来"
        : isColleague
          ? "识别为同域同事往来邮件"
          : "具备明确个人或工作往来信号",
    };
  }

  return {
    category: "uncategorized",
    source: "heuristic",
    reason: "缺少明确人工往来信号，暂归未分类",
  };
}

/**
 * 评估单封邮件是否需要回复（#100）：
 * - 区分 actionable（明确待回复）、uncertain（待确认）、none（无需回复）；
 * - 不再一刀切依赖未读状态：已读但含明确提问/截止请求的往来邮件仍可识别；
 * - 广告/订阅/通知/交易、已回复、自动回复直接排除；纯抄送自动降级。
 */
export function evaluateReplyNeed(
  msg: Message,
  classification: ClassificationResult,
  options?: ReplyNeedOptions,
): ReplyNeedEvaluation {
  if (
    classification.category === "promotion" ||
    classification.category === "subscription" ||
    classification.category === "notification" ||
    classification.category === "transaction"
  ) {
    return {
      level: "none",
      reason: `属于「${MAIL_CATEGORY_LABELS[classification.category]}」，通常无需回复`,
    };
  }

  if (
    (msg.flags & FLAG_ANSWERED) !== 0 ||
    options?.repliedMessageIds?.has(msg.id)
  ) {
    return { level: "none", reason: "已标记回复" };
  }

  const from = messageFromText(msg);
  const text = `${msg.subject ?? ""} ${msg.snippet ?? ""}`;

  if (AUTO_REPLY_PATTERN.test(text)) {
    return { level: "none", reason: "自动回复邮件，无需跟进回复" };
  }

  if (BULK_SENDER_PATTERN.test(from)) {
    return { level: "none", reason: "批量或系统发件人，通常无需回复" };
  }

  const me = options?.accountEmail?.trim().toLowerCase() ?? "";
  const inTo = Boolean(
    me && (msg.to ?? []).some((a) => a.email.trim().toLowerCase() === me),
  );
  const inCc = Boolean(
    me && (msg.cc ?? []).some((a) => a.email.trim().toLowerCase() === me),
  );
  const ccOnly = inCc && !inTo;
  const hasDirectAsk = DIRECT_REPLY_REQUEST_PATTERN.test(text);

  if (classification.category === "personal") {
    if (ccOnly) {
      return hasDirectAsk
        ? {
            level: "uncertain",
            reason: "仅抄送给你，但含提问或请求，待确认是否需回复",
          }
        : { level: "none", reason: "仅抄送知会，通常无需回复" };
    }
    if (hasDirectAsk) {
      return {
        level: "actionable",
        reason: isUnread(msg)
          ? "往来邮件含明确请求或待确认事项"
          : "虽已读但仍含明确待回复请求",
      };
    }
    if (isUnread(msg)) {
      return {
        level: "uncertain",
        reason: "未读往来邮件，暂未识别到明确提问",
      };
    }
    return { level: "none", reason: "已读且无明显待回复请求" };
  }

  // uncategorized
  if (!ccOnly && hasDirectAsk) {
    return {
      level: "uncertain",
      reason: "未分类邮件但含请求或截止词，待确认",
    };
  }
  return { level: "none", reason: "未分类邮件，暂无明确待回复信号" };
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
