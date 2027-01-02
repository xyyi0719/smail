import { formatChineseDetailTime, pickTime } from "./time";
import type { ComposeSeed } from "./components/ComposePanel";
import type { Message, MessageBody } from "./types";
import { formatAddress } from "./types";

/**
 * 把消毒后的 HTML 正文安全地转成可读纯文本，供回复/转发引用。
 *
 * 使用 DOMParser 而不是把 HTML 塞进当前文档 DOM：不会触发脚本或外链加载。
 * jsdom / 浏览器都内置 DOMParser。
 */
function stripHtmlToPlainText(html: string): string {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    // 剔除 <style>/<script> 及显式隐藏的预读摘要，避免 CSS 源码或隐形文本混入回复引用。
    doc
      .querySelectorAll("style, script, [hidden], [style*='display:none'], [style*='display: none']")
      .forEach((el) => el.remove());
    doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    doc.querySelectorAll("p, div, li, tr").forEach((el) => {
      el.append("\n");
    });
    return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return html
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
}

/** 从邮件正文 DTO 提取可引用的纯文本（优先 textPlain，退回 htmlSafe 转纯文本）。 */
function extractQuoteBody(body: MessageBody | null): string {
  if (!body) return "";
  if (body.textPlain && body.textPlain.trim() !== "") {
    return body.textPlain.trim();
  }
  if (body.htmlSafe && body.htmlSafe.trim() !== "") {
    return stripHtmlToPlainText(body.htmlSafe);
  }
  return "";
}

/** 添加不重复的主题前缀（例如 Re: / Fwd:）。 */
function withSubjectPrefix(subject: string, prefix: "Re: " | "Fwd: "): string {
  if (subject.toLowerCase().startsWith(prefix.toLowerCase())) {
    return subject;
  }
  return `${prefix}${subject}`;
}

/** 构造回复 / 回复全部 / 转发的预填数据（含原邮件引用正文）。 */
export function buildReplySeed(
  kind: "reply" | "reply_all" | "forward",
  message: Message,
  body: MessageBody | null,
  accountEmail: string | null,
): ComposeSeed {
  const sender = message.from[0] ?? null;
  const rawSubject = message.subject ?? "";
  const timeText = formatChineseDetailTime(pickTime(message.dateSent, message.internalDate));
  const fromText = message.from.length > 0 ? message.from.map(formatAddress).join(", ") : "未知发件人";
  const toText = message.to.length > 0 ? message.to.map(formatAddress).join(", ") : "";
  const quotedContent = extractQuoteBody(body);

  if (kind === "forward") {
    const headerLines = [
      "---------- 转发邮件 ----------",
      `发件人：${fromText}`,
      ...(timeText ? [`时间：${timeText}`] : []),
      `主题：${rawSubject || "（无主题）"}`,
      ...(toText ? [`收件人：${toText}`] : []),
    ];
    const bodyText = `\n\n${headerLines.join("\n")}\n\n${quotedContent}`;
    return {
      subject: withSubjectPrefix(rawSubject, "Fwd: "),
      bodyText: quotedContent ? bodyText : `\n\n${headerLines.join("\n")}\n`,
    };
  }

  const quoteLines = quotedContent
    ? quotedContent
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
    : "";
  const replyHeader = timeText
    ? `在 ${timeText}，${fromText} 写道：`
    : `${fromText} 写道：`;
  const bodyText = quoteLines ? `\n\n${replyHeader}\n${quoteLines}` : `\n\n${replyHeader}\n`;

  if (kind === "reply_all") {
    const own = (accountEmail ?? "").toLowerCase();
    const to = [
      ...new Set([sender?.email ?? "", ...message.to.map((addr) => addr.email)]),
    ].filter((email) => email && email.toLowerCase() !== own);
    const cc = [
      ...new Set(message.cc.map((addr) => addr.email)),
    ].filter((email) => email && email.toLowerCase() !== own);
    return {
      to: to.join(", "),
      cc: cc.join(", "),
      subject: withSubjectPrefix(rawSubject, "Re: "),
      bodyText,
    };
  }

  return {
    to: sender?.email ?? "",
    subject: withSubjectPrefix(rawSubject, "Re: "),
    bodyText,
  };
}
