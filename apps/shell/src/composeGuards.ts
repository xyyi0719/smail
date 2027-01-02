/**
 * 写信发送前防护（#23）：
 * 1. 检测正文或主题是否提到附件但实际未添加（自动跳过引用原文与签名块）；
 * 2. 延迟发送秒数偏好（0 = 关闭，10 秒 / 2 分钟 / 10 分钟，持久化到 localStorage）。
 */

const SEND_DELAY_KEY = "smail.sendDelaySeconds";
export type SendDelaySeconds = 0 | 10 | 120 | 600;
export const SEND_DELAY_OPTIONS: readonly SendDelaySeconds[] = [0, 10, 120, 600];

export function formatSendDelayOption(seconds: number): string {
  if (seconds <= 0) return "关闭";
  if (seconds < 60) return `${seconds} 秒`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem === 0 ? `${mins} 分钟` : `${mins} 分 ${rem} 秒`;
}

export function formatSendDelayCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe} 秒`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem === 0 ? `${mins} 分钟` : `${mins} 分 ${rem} 秒`;
}

const ATTACHMENT_PATTERN =
  /(附件|附带|附表|附档|见附|请查收文件|attached|attachment|enclosed)/i;

/** 去掉回复引用段落与标准签名块，只检查用户本次新写的内容。 */
export function stripQuotedAndSignature(bodyText: string): string {
  const lines = bodyText.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed === "--" ||
      trimmed.startsWith("-----原始邮件") ||
      trimmed.startsWith("---------- Forwarded") ||
      /^On .+ wrote:$/i.test(trimmed) ||
      /^在 .+ 写道[：:]$/.test(trimmed)
    ) {
      break;
    }
    if (trimmed.startsWith(">")) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

/** 若主题或新写正文提及附件但附件数为 0，返回命中的关键词，否则返回 null。 */
export function detectMissingAttachment(
  subject: string,
  bodyText: string,
  attachmentCount: number,
): string | null {
  if (attachmentCount > 0) return null;
  const freshText = `${subject}\n${stripQuotedAndSignature(bodyText)}`;
  const match = ATTACHMENT_PATTERN.exec(freshText);
  return match ? match[0] : null;
}

export function getSendDelaySeconds(): SendDelaySeconds {
  try {
    const raw = window.localStorage.getItem(SEND_DELAY_KEY);
    const num = Number(raw);
    if (num === 10 || num === 120 || num === 600) return num;
    if (num === 5 || num === 30) return 10;
    return 0;
  } catch {
    return 0;
  }
}

export function setSendDelaySeconds(seconds: SendDelaySeconds): void {
  try {
    window.localStorage.setItem(SEND_DELAY_KEY, String(seconds));
  } catch {
    // 忽略存储不可用
  }
}
