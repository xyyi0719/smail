import { createElement, Fragment, type ReactNode } from "react";

/**
 * 零依赖安全 Markdown 解析与渲染模块（#90）：
 * - 绝不使用 `dangerouslySetInnerHTML`，杜绝 XSS；
 * - 原始 HTML 标签（如 `<script>`、`<img onerror=...>`、`<iframe>`）一律按纯文本转义显示；
 * - 链接仅放行 `https://`、`http://`、`mailto:`，拦截危险协议并退回纯文本；
 * - 绝不自动加载外部图片；
 * - 提供 `markdownToPlainReply` 与 `markdownToSafeReplyHtml` 供「放入回复」使用。
 */

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; value: string }
  | { type: "link"; label: InlineNode[]; href: string };

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "paragraph"; lines: InlineNode[][] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "codeblock"; lang: string; code: string }
  | { type: "table"; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "hr" };

const SAFE_URL_RE = /^(https?:\/\/|mailto:)/i;
const ASCII_CTRL_AND_WS_RE = /[\u0000-\u001f\u007f\s]+/g;

/**
 * 校验链接协议白名单：仅放行 `https://`、`http://`、`mailto:`。
 * 先剥离 ASCII 控制字符与空白再比对，防止 `java\tscript:` / ` data:` 等绕过。
 */
export function isSafeMarkdownUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const probe = trimmed.replace(ASCII_CTRL_AND_WS_RE, "");
  if (!SAFE_URL_RE.test(probe)) return null;
  // 若协议前缀内被插入了空白或控制字符（例如 "ht tp://"），直接拒绝。
  if (!SAFE_URL_RE.test(trimmed)) return null;
  return trimmed;
}

function appendText(nodes: InlineNode[], value: string): void {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === "text") {
    last.value += value;
  } else {
    nodes.push({ type: "text", value });
  }
}

/** 查找未转义的闭合分隔符（如 `**` 或 `__`）。 */
function findClosingDelimiter(input: string, delim: string, start: number): number {
  let idx = start;
  while (idx < input.length) {
    const found = input.indexOf(delim, idx);
    if (found === -1) return -1;
    if (input[found - 1] === "\\") {
      idx = found + 1;
      continue;
    }
    return found;
  }
  return -1;
}

/** 查找单个斜体闭合 `*`（跳过成对 `**` 与转义）。 */
function findClosingStar(input: string, start: number): number {
  let idx = start;
  while (idx < input.length) {
    const ch = input[idx];
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === "*") {
      if (input[idx + 1] === "*") {
        idx += 2;
        continue;
      }
      if (idx > start && !/\s/.test(input[idx - 1] ?? "")) {
        return idx;
      }
    }
    idx += 1;
  }
  return -1;
}

/** 读取 `[label](url)` 里的 `url`，支持一层括号配对。 */
function readLinkDestination(input: string, openParenIdx: number): { url: string; end: number } | null {
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < input.length && depth > 0) {
    const ch = input[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        const raw = input.slice(openParenIdx + 1, i).trim();
        // 支持可选标题：`https://example.com "title"`
        const spaceMatch = /^(\S+)\s+["'][\s\S]*["']$/.exec(raw);
        const url = spaceMatch ? (spaceMatch[1] ?? raw) : raw;
        return { url, end: i + 1 };
      }
    }
    i += 1;
  }
  return null;
}

/** 解析行内 Markdown 语法。 */
export function parseInlineMarkdown(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // 转义常见 Markdown 标点
    if (ch === "\\" && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!|>~]/.test(input[i + 1] ?? "")) {
      appendText(nodes, input[i + 1] ?? "");
      i += 2;
      continue;
    }

    // 行内代码 `code`
    if (ch === "`") {
      let tickCount = 1;
      while (input[i + tickCount] === "`") tickCount += 1;
      const fence = "`".repeat(tickCount);
      const close = input.indexOf(fence, i + tickCount);
      if (close !== -1) {
        const rawCode = input.slice(i + tickCount, close);
        nodes.push({ type: "code", value: rawCode });
        i = close + tickCount;
        continue;
      }
      appendText(nodes, fence);
      i += tickCount;
      continue;
    }

    // 外部图片语法 ![alt](url)：安全策略下绝不自动加载外部图片，退回纯文本
    if (ch === "!" && input[i + 1] === "[") {
      const closeBracket = input.indexOf("]", i + 2);
      if (closeBracket !== -1 && input[closeBracket + 1] === "(") {
        const dest = readLinkDestination(input, closeBracket + 1);
        if (dest) {
          const alt = input.slice(i + 2, closeBracket).trim();
          appendText(nodes, alt ? `[图片：${alt}]` : "[图片]");
          i = dest.end;
          continue;
        }
      }
    }

    // 链接 [text](url)
    if (ch === "[") {
      const closeBracket = input.indexOf("]", i + 1);
      if (closeBracket !== -1 && input[closeBracket + 1] === "(") {
        const dest = readLinkDestination(input, closeBracket + 1);
        if (dest) {
          const labelText = input.slice(i + 1, closeBracket);
          const safeUrl = isSafeMarkdownUrl(dest.url);
          if (safeUrl) {
            nodes.push({
              type: "link",
              label: parseInlineMarkdown(labelText),
              href: safeUrl,
            });
          } else {
            // 危险协议拦截：退回纯文本标签，绝不生成可点击链接
            appendText(nodes, labelText);
          }
          i = dest.end;
          continue;
        }
      }
    }

    // 粗体 **text**
    if (ch === "*" && input[i + 1] === "*") {
      const close = findClosingDelimiter(input, "**", i + 2);
      if (close !== -1 && close > i + 2) {
        nodes.push({
          type: "strong",
          children: parseInlineMarkdown(input.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    // 粗体 __text__（避免误匹配单词内部下划线）
    if (
      ch === "_" &&
      input[i + 1] === "_" &&
      (i === 0 || !/[A-Za-z0-9]/.test(input[i - 1] ?? ""))
    ) {
      const close = findClosingDelimiter(input, "__", i + 2);
      if (
        close !== -1 &&
        close > i + 2 &&
        (close + 2 >= input.length || !/[A-Za-z0-9]/.test(input[close + 2] ?? ""))
      ) {
        nodes.push({
          type: "strong",
          children: parseInlineMarkdown(input.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    // 斜体 *text*
    if (ch === "*" && input[i + 1] !== "*" && !/\s/.test(input[i + 1] ?? "")) {
      const close = findClosingStar(input, i + 1);
      if (close !== -1) {
        nodes.push({
          type: "em",
          children: parseInlineMarkdown(input.slice(i + 1, close)),
        });
        i = close + 1;
        continue;
      }
    }

    // 普通字符（包括 `<script>` 等原始 HTML 标签，全部原样作为 text 节点）
    appendText(nodes, ch ?? "");
    i += 1;
  }

  return nodes;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_OPEN_RE = /^```([A-Za-z0-9_+-]*)\s*$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^\s*\d+[.)]\s+(.*)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?\s*$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx] ?? "";
  const sep = lines[idx + 1] ?? "";
  if (!header.includes("|")) return false;
  if (!TABLE_SEP_RE.test(sep)) return false;
  return sep.includes("|") || splitTableRow(header).length === 1;
}

/** 解析块级 Markdown 文档。 */
export function parseMarkdown(md: string): BlockNode[] {
  const normalized = md.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // 空行跳过
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 围栏代码块（保留原文不做内联解析）
    const fenceMatch = FENCE_OPEN_RE.exec(line.trim());
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i] ?? "";
        if (/^```\s*$/.test(current.trim())) {
          i += 1;
          break;
        }
        codeLines.push(current);
        i += 1;
      }
      blocks.push({ type: "codeblock", lang, code: codeLines.join("\n") });
      continue;
    }

    // 标题
    const headingMatch = HEADING_RE.exec(line.trim());
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, (headingMatch[1] ?? "#").length)) as
        | 1
        | 2
        | 3
        | 4
        | 5
        | 6;
      blocks.push({
        type: "heading",
        level,
        children: parseInlineMarkdown(headingMatch[2] ?? ""),
      });
      i += 1;
      continue;
    }

    // 分隔线
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // 引用块
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const qMatch = BLOCKQUOTE_RE.exec(current);
        if (!qMatch) break;
        quoteLines.push(qMatch[1] ?? "");
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        blocks: parseMarkdown(quoteLines.join("\n")),
      });
      continue;
    }

    // 表格
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(line).map((cell) => parseInlineMarkdown(cell));
      i += 2; // 跳过表头与分隔行
      const rows: InlineNode[][][] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        if (!current.trim() || !current.includes("|")) break;
        const cells = splitTableRow(current);
        const normalizedCells: InlineNode[][] = [];
        for (let c = 0; c < headerCells.length; c += 1) {
          normalizedCells.push(parseInlineMarkdown(cells[c] ?? ""));
        }
        rows.push(normalizedCells);
        i += 1;
      }
      blocks.push({ type: "table", headers: headerCells, rows });
      continue;
    }

    // 无序列表
    if (UL_ITEM_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const m = UL_ITEM_RE.exec(current);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1] ?? ""));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // 有序列表
    if (OL_ITEM_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const m = OL_ITEM_RE.exec(current);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1] ?? ""));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // 普通段落
    const paraLines: InlineNode[][] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (!current.trim()) break;
      if (
        FENCE_OPEN_RE.test(current.trim()) ||
        HEADING_RE.test(current.trim()) ||
        HR_RE.test(current) ||
        BLOCKQUOTE_RE.test(current) ||
        UL_ITEM_RE.test(current) ||
        OL_ITEM_RE.test(current) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(parseInlineMarkdown(current));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}

function renderInlineNodes(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return createElement(Fragment, { key }, node.value);
      case "strong":
        return createElement("strong", { key }, renderInlineNodes(node.children, key));
      case "em":
        return createElement("em", { key }, renderInlineNodes(node.children, key));
      case "code":
        return createElement("code", { key, className: "ai-md-inline-code" }, node.value);
      case "link":
        return createElement(
          "a",
          {
            key,
            className: "ai-md-link",
            href: node.href,
            target: "_blank",
            rel: "noopener noreferrer",
          },
          renderInlineNodes(node.label, key),
        );
    }
  });
}

function renderBlockNodes(blocks: BlockNode[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b${idx}`;
    switch (block.type) {
      case "heading": {
        const tag = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
        return createElement(
          tag,
          { key, className: `ai-md-heading ai-md-h${block.level}` },
          renderInlineNodes(block.children, key),
        );
      }
      case "paragraph":
        return createElement(
          "p",
          { key, className: "ai-md-p" },
          block.lines.map((line, lIdx) =>
            createElement(
              Fragment,
              { key: `${key}-l${lIdx}` },
              lIdx > 0 ? createElement("br") : null,
              renderInlineNodes(line, `${key}-l${lIdx}`),
            ),
          ),
        );
      case "list": {
        const tag = block.ordered ? "ol" : "ul";
        return createElement(
          tag,
          {
            key,
            className: block.ordered ? "ai-md-list ai-md-ol" : "ai-md-list ai-md-ul",
          },
          block.items.map((item, iIdx) =>
            createElement("li", { key: `${key}-li${iIdx}` }, renderInlineNodes(item, `${key}-li${iIdx}`)),
          ),
        );
      }
      case "blockquote":
        return createElement(
          "blockquote",
          { key, className: "ai-md-blockquote" },
          renderBlockNodes(block.blocks, key),
        );
      case "codeblock":
        return createElement(
          "div",
          { key, className: "ai-md-code-wrap" },
          block.lang
            ? createElement("div", { className: "ai-md-code-lang" }, block.lang)
            : null,
          createElement(
            "pre",
            { className: "ai-md-pre" },
            createElement("code", null, block.code),
          ),
        );
      case "table":
        return createElement(
          "div",
          { key, className: "ai-md-table-wrap" },
          createElement(
            "table",
            { className: "ai-md-table" },
            createElement(
              "thead",
              null,
              createElement(
                "tr",
                null,
                block.headers.map((cell, cIdx) =>
                  createElement("th", { key: `${key}-th${cIdx}` }, renderInlineNodes(cell, `${key}-th${cIdx}`)),
                ),
              ),
            ),
            createElement(
              "tbody",
              null,
              block.rows.map((row, rIdx) =>
                createElement(
                  "tr",
                  { key: `${key}-tr${rIdx}` },
                  row.map((cell, cIdx) =>
                    createElement("td", { key: `${key}-td${rIdx}-${cIdx}` }, renderInlineNodes(cell, `${key}-td${rIdx}-${cIdx}`)),
                  ),
                ),
              ),
            ),
          ),
        );
      case "hr":
        return createElement("hr", { key, className: "ai-md-hr" });
    }
  });
}

/** 将 Markdown 安全渲染为 React 节点（零 `dangerouslySetInnerHTML`）。 */
export function renderMarkdownNodes(md: string): ReactNode {
  const blocks = parseMarkdown(md);
  return createElement("div", { className: "ai-md" }, renderBlockNodes(blocks, "md"));
}

function inlineToPlainText(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
        case "code":
          return node.value;
        case "strong":
        case "em":
          return inlineToPlainText(node.children);
        case "link": {
          const label = inlineToPlainText(node.label);
          if (!label || label === node.href) return node.href;
          return `${label} (${node.href})`;
        }
      }
    })
    .join("");
}

function blocksToPlainText(blocks: BlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        parts.push(inlineToPlainText(block.children));
        break;
      case "paragraph":
        parts.push(block.lines.map((line) => inlineToPlainText(line)).join("\n"));
        break;
      case "list":
        parts.push(
          block.items
            .map((item, idx) =>
              block.ordered
                ? `${idx + 1}. ${inlineToPlainText(item)}`
                : `- ${inlineToPlainText(item)}`,
            )
            .join("\n"),
        );
        break;
      case "blockquote":
        parts.push(blocksToPlainText(block.blocks));
        break;
      case "codeblock":
        parts.push(block.code);
        break;
      case "table": {
        const headerLine = block.headers.map((cell) => inlineToPlainText(cell)).join(" | ");
        const bodyLines = block.rows.map((row) =>
          row.map((cell) => inlineToPlainText(cell)).join(" | "),
        );
        parts.push([headerLine, ...bodyLines].join("\n"));
        break;
      }
      case "hr":
        parts.push("---");
        break;
    }
  }
  return parts.join("\n\n");
}

/**
 * 将 Markdown 转为适合放入纯文本邮件回复框的干净文本：
 * - 剥离 `**` / `__` / `#` / `>` / 围栏标记；
 * - 保留清晰空行分段、列表项符号与代码块原文。
 */
export function markdownToPlainReply(md: string): string {
  if (!md.trim()) return "";
  return blocksToPlainText(parseMarkdown(md));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inlineToSafeHtml(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return escapeHtml(node.value);
        case "strong":
          return `<strong>${inlineToSafeHtml(node.children)}</strong>`;
        case "em":
          return `<em>${inlineToSafeHtml(node.children)}</em>`;
        case "code":
          return `<code>${escapeHtml(node.value)}</code>`;
        case "link": {
          const label = inlineToPlainText(node.label);
          return label && label !== node.href
            ? `${escapeHtml(label)} (${escapeHtml(node.href)})`
            : escapeHtml(node.href);
        }
      }
    })
    .join("");
}

function blocksToSafeHtml(blocks: BlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        parts.push(`<p><strong>${inlineToSafeHtml(block.children)}</strong></p>`);
        break;
      case "paragraph":
        parts.push(`<p>${block.lines.map((line) => inlineToSafeHtml(line)).join("<br>")}</p>`);
        break;
      case "list": {
        const tag = block.ordered ? "ol" : "ul";
        const items = block.items
          .map((item) => `<li>${inlineToSafeHtml(item)}</li>`)
          .join("");
        parts.push(`<${tag}>${items}</${tag}>`);
        break;
      }
      case "blockquote":
        parts.push(`<blockquote>${blocksToSafeHtml(block.blocks)}</blockquote>`);
        break;
      case "codeblock":
        parts.push(`<pre><code>${escapeHtml(block.code)}</code></pre>`);
        break;
      case "table": {
        const headerLine = block.headers.map((cell) => inlineToSafeHtml(cell)).join(" | ");
        const bodyLines = block.rows.map((row) =>
          row.map((cell) => inlineToSafeHtml(cell)).join(" | "),
        );
        parts.push(`<p>${[headerLine, ...bodyLines].join("<br>")}</p>`);
        break;
      }
      case "hr":
        parts.push("<p>---</p>");
        break;
    }
  }
  return parts.join("");
}

/**
 * 将 Markdown 转为受控白名单安全 HTML：
 * 仅输出 `<p>/<br>/<strong>/<em>/<ul>/<ol>/<li>/<blockquote>/<pre><code>`，
 * 所有文本严格 HTML 转义，供富文本回复场景使用。
 */
export function markdownToSafeReplyHtml(md: string): string {
  if (!md.trim()) return "";
  return blocksToSafeHtml(parseMarkdown(md));
}
