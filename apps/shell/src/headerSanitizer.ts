/**
 * 邮件头展示层乱码防护（#101）：
 * - 对历史已同步入库、无法再从原始字节恢复的连续替换符（U+FFFD）主题或发件人显示名
 *   提供清晰占位或回退到发件人邮箱地址，避免乱码污染列表、简报、待回复与待办标题；
 * - 正常文本原样返回，不影响任何合法多语言标题。
 */

import type { Address } from "./types";

/** 历史入库乱码主题的展示占位文案。 */
export const GARBLED_SUBJECT_PLACEHOLDER = "主题编码异常（点击查看原信）";

/** 历史入库乱码发件人且无可用邮箱时的兜底文案。 */
export const GARBLED_SENDER_PLACEHOLDER = "发件人编码异常";

/**
 * 检测文本是否包含明显乱码替换符（U+FFFD）：
 * - 出现连续 2 个及以上 U+FFFD；或
 * - U+FFFD 占非空白字符比例达到 25% 及以上。
 */
export function hasGarbledReplacement(text: string | null | undefined): boolean {
  if (!text) return false;
  if (/\u{FFFD}{2,}/u.test(text)) return true;
  let total = 0;
  let replacement = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    total += 1;
    if (ch === "\u{FFFD}") replacement += 1;
  }
  return replacement > 0 && total > 0 && replacement / total >= 0.25;
}

/** 主题展示清洗：正常原样返回，空值给空主题提示，乱码给可理解占位。 */
export function sanitizeDisplaySubject(
  raw: string | null | undefined,
  emptyFallback = "（无主题）",
): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return emptyFallback;
  if (hasGarbledReplacement(trimmed)) return GARBLED_SUBJECT_PLACEHOLDER;
  return trimmed;
}

/** 发件人展示清洗：显示名乱码时优先回退为邮箱地址，避免污染界面。 */
export function sanitizeDisplaySender(
  name: string | null | undefined,
  email: string | null | undefined,
  emptyFallback = "未知发件人",
): string {
  const trimmedName = name?.trim() ?? "";
  const trimmedEmail = email?.trim() ?? "";
  if (trimmedName && !hasGarbledReplacement(trimmedName)) {
    return trimmedName;
  }
  if (trimmedEmail && !hasGarbledReplacement(trimmedEmail)) {
    return trimmedEmail;
  }
  if (trimmedName && hasGarbledReplacement(trimmedName)) {
    return GARBLED_SENDER_PLACEHOLDER;
  }
  return emptyFallback;
}

/** 列表短名清洗：正常显示名直接用，无显示名用邮箱本地部分，显示名乱码回退完整邮箱。 */
export function sanitizeSenderShortName(
  address: Address | null | undefined,
  emptyFallback = "（未知发件人）",
): string {
  if (!address) return emptyFallback;
  const trimmedName = address.name?.trim() ?? "";
  const trimmedEmail = address.email?.trim() ?? "";
  if (trimmedName && !hasGarbledReplacement(trimmedName)) {
    return trimmedName;
  }
  if (trimmedName && hasGarbledReplacement(trimmedName)) {
    return trimmedEmail && !hasGarbledReplacement(trimmedEmail)
      ? trimmedEmail
      : GARBLED_SENDER_PLACEHOLDER;
  }
  if (trimmedEmail && !hasGarbledReplacement(trimmedEmail)) {
    const at = trimmedEmail.indexOf("@");
    return at > 0 ? trimmedEmail.slice(0, at) : trimmedEmail;
  }
  return emptyFallback;
}
