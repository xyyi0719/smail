/**
 * 极简富文本编辑器。
 *
 * ## 为什么自己写而不用现成的库
 *
 * 项目里**不许**引入新的前端依赖（除对话框插件外），而富文本库动辄
 * 几十 KB、还带一堆样式注入。所以这里用原生 `contentEditable` 加一条
 * 极简工具栏实现：加粗 / 斜体 / 下划线 / 无序列表 / 有序列表 / 链接。
 *
 * ## 安全边界在哪
 *
 * 后端会消毒 HTML（白名单：不允许 `img`、不允许 `style` / `on*`，
 * 链接只允许 `http/https/mailto`），但前端**也不能**当 sanitizer 用：
 *
 * - 编辑器里的内容会直接进 DOM，所以这里在**写入与读取两端**都过一遍
 *   `sanitizeHtml`；
 * - 粘贴一律按**纯文本**插入（`onPaste` 里 `preventDefault`），
 *   免得粘贴进来的 `onerror=` 之类的属性在编辑器里就执行了；
 * - 前端**不**用 `dangerouslySetInnerHTML` 渲染后端给的 HTML 做预览——
 *   预览只显示抽出来的纯文本。后端消毒过 ≠ 前端可以放心 innerHTML：
 *   一旦后端的白名单漏了一项，前端就会变成执行点。
 */
import { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  RemoveFormatting,
  Underline,
} from "lucide-react";

/** 允许出现在正文里的标签。 */
const ALLOWED_TAGS = new Set([
  "P",
  "BR",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "UL",
  "OL",
  "LI",
  "DIV",
  "SPAN",
  "A",
]);

/** 连内容一起丢掉的标签：里面的东西不是正文，是脚本或样式。 */
const DROPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "TEMPLATE",
  "NOSCRIPT",
]);

/** HTML 文本转义。 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 链接地址是否安全。
 *
 * 只放行 `http/https/mailto`：`javascript:` 与 `data:` 会让收件人点一下
 * 就执行代码——这正是后端白名单要挡的东西，前端不能自己放宽。
 */
function safeHref(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed === "") {
    return null;
  }
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : null;
}

/**
 * 用户填的链接补上协议。
 *
 * 「www.example.com」这种没写协议的，补成 `https://`——
 * 否则会被当成相对路径，收件人点了打不开。
 */
function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return safeHref(withScheme);
}

const FONT_SIZE_MAP: Record<string, string> = {
  "1": "12px",
  "2": "13px",
  "3": "14px",
  "4": "16px",
  "5": "18px",
  "6": "22px",
  "7": "26px",
};

const SAFE_COLOR_RE = /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-z]{3,20})$/i;
const SAFE_SIZE_RE = /^\d{1,2}(\.\d+)?(px|pt|em|rem|%)$/i;
const SAFE_ALIGN_SET = new Set(["left", "center", "right", "justify"]);

function sanitizeInlineStyle(raw: string): string {
  const kept: string[] = [];
  for (const part of raw.split(";")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (prop === "color" && SAFE_COLOR_RE.test(val)) {
      kept.push(`color:${val}`);
    } else if (prop === "font-size" && SAFE_SIZE_RE.test(val)) {
      kept.push(`font-size:${val}`);
    } else if (prop === "text-align" && SAFE_ALIGN_SET.has(val.toLowerCase())) {
      kept.push(`text-align:${val.toLowerCase()}`);
    }
  }
  return kept.join(";");
}

/** 把一个节点洗成白名单里的 HTML（保留安全字号、颜色与段落对齐样式）。 */
function sanitizeNode(node: Node): string {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    return escapeHtml(node.textContent ?? "");
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) {
    return "";
  }
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (DROPPED_TAGS.has(tag)) {
    return "";
  }
  const children = Array.from(element.childNodes)
    .map(sanitizeNode)
    .join("");

  // 兼容 execCommand("foreColor" / "fontSize") 生成的 <font color size>
  if (tag === "FONT") {
    const styles: string[] = [];
    const color = (element.getAttribute("color") ?? "").trim();
    if (SAFE_COLOR_RE.test(color)) styles.push(`color:${color}`);
    const size = (element.getAttribute("size") ?? "").trim();
    if (FONT_SIZE_MAP[size]) styles.push(`font-size:${FONT_SIZE_MAP[size]}`);
    const extra = sanitizeInlineStyle(element.getAttribute("style") ?? "");
    if (extra) styles.push(extra);
    if (styles.length === 0) return children;
    return `<span style="${escapeHtml(styles.join(";"))}">${children}</span>`;
  }

  if (!ALLOWED_TAGS.has(tag)) {
    // 不认识的标签：丢掉标签本身，留住里面的文字。
    return children;
  }
  if (tag === "BR") {
    return "<br>";
  }
  if (tag === "A") {
    const href = safeHref(element.getAttribute("href") ?? "");
    if (href === null) {
      return children;
    }
    return `<a href="${escapeHtml(href)}">${children}</a>`;
  }
  const lower = tag.toLowerCase();
  const styles: string[] = [];
  const cleanStyle = sanitizeInlineStyle(element.getAttribute("style") ?? "");
  if (cleanStyle) styles.push(cleanStyle);
  const alignAttr = (element.getAttribute("align") ?? "").trim().toLowerCase();
  if (SAFE_ALIGN_SET.has(alignAttr) && !cleanStyle.includes("text-align:")) {
    styles.push(`text-align:${alignAttr}`);
  }
  const styleAttr = styles.length > 0 ? ` style="${escapeHtml(styles.join(";"))}"` : "";
  return `<${lower}${styleAttr}>${children}</${lower}>`;
}

/**
 * 把一段 HTML 洗成白名单里的 HTML。
 *
 * 用 `DOMParser` 解析（解析出来的文档是**惰性**的：不会执行脚本、
 * 不会加载图片），再手工拼回字符串——所以不需要 `innerHTML` 去读。
 */
export function sanitizeHtml(html: string): string {
  if (html === "") {
    return "";
  }
  if (typeof DOMParser === "undefined") {
    // 没有 DOMParser 的环境（理论上不该有）：退化成纯文本。
    return escapeHtml(html);
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.body.childNodes).map(sanitizeNode).join("");
}

/**
 * 从 HTML 里抽出纯文本。
 *
 * 为什么必须始终有一份纯文本：有些客户端（以及大多数网关）只读
 * `text/plain`，没有它正文就是空的。
 */
export function htmlToPlainText(html: string): string {
  if (html === "") {
    return "";
  }
  if (typeof DOMParser === "undefined") {
    return html;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const lines: string[] = [];
  let line = "";

  const flush = () => {
    const trimmed = line.trim();
    if (trimmed !== "") {
      lines.push(trimmed);
    }
    line = "";
  };

  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 /* TEXT_NODE */) {
        line += child.textContent ?? "";
        continue;
      }
      if (child.nodeType !== 1 /* ELEMENT_NODE */) {
        continue;
      }
      const element = child as Element;
      const tag = element.tagName.toUpperCase();
      if (tag === "BR") {
        flush();
        continue;
      }
      if (tag === "UL" || tag === "OL") {
        const items = Array.from(element.children).filter(
          (child) => child.tagName.toUpperCase() === "LI",
        );
        items.forEach((item, index) => {
          line += tag === "OL" ? `${index + 1}. ` : "• ";
          walk(item);
          flush();
        });
        continue;
      }
      if (tag === "P" || tag === "DIV") {
        if (line.trim() !== "") {
          flush();
        }
        walk(element);
        if (line.trim() !== "") {
          flush();
        }
        continue;
      }
      walk(element);
    }
  };

  walk(doc.body);
  flush();
  return lines.join("\n");
}

/** 纯文本转成 HTML（每行一段）。 */
export function textToHtml(text: string): string {
  if (text === "") {
    return "";
  }
  return text
    .split("\n")
    .map((line) => `<p>${escapeHtml(line) === "" ? "<br>" : escapeHtml(line)}</p>`)
    .join("");
}

interface RichTextEditorProps {
  /** 编辑器里的 HTML（受控）。 */
  value: string;
  /** 内容变了（传出去的已经是消毒过的 HTML）。 */
  onChange: (html: string) => void;
}

/**
 * 富文本编辑器。
 *
 * ## React 与 contentEditable 的配合
 *
 * `contentEditable` 的内容**不能**交给 React 管：每次 setState 都会重写
 * DOM，光标就跳回开头，用户根本没法正常打字。
 *
 * 所以这里的做法是：
 *
 * - React 只管一个 `value` 字符串，DOM 由我们自己写；
 * - 只在「外面的值确实变了」时才写 DOM——自己刚写出去的值（`emittedRef`）
 *   直接跳过，这就是光标不跳的关键；
 * - 组件**不渲染任何子节点**（否则 React 会接管 children 并报警）。
 */
export default function RichTextEditor({ value, onChange }: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  /** 自己最后一次交出去的 HTML——用来分辨「外面的值变了」与「只是我自己的回声」。 */
  const emittedRef = useRef<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  /**
   * 把外面的值写进 DOM。
   *
   * 只在「不是自己刚写出去的」时写——否则每敲一个字 React 都会把
   * innerHTML 重写一遍，光标就跳了。
   */
  useEffect(() => {
    const node = editorRef.current;
    if (!node) {
      return;
    }
    if (emittedRef.current === value) {
      return;
    }
    const safe = sanitizeHtml(value);
    if (node.innerHTML !== safe) {
      node.innerHTML = safe;
    }
    emittedRef.current = safe;
  }, [value]);

  /** 读出编辑器里的 HTML（消毒后交给上层）。 */
  const emit = () => {
    const node = editorRef.current;
    if (!node) {
      return;
    }
    const html = sanitizeHtml(node.innerHTML);
    emittedRef.current = html;
    onChange(html);
  };

  /**
   * 执行一条编辑命令。
   *
   * `document.execCommand` 已经是废弃 API，但它是**唯一**不引入依赖
   * 就能做富文本编辑的办法：自己实现选区操作要处理跨节点选区、
   * undo 栈等一堆边界情况。
   */
  const runCommand = (command: string, argument?: string) => {
    const node = editorRef.current;
    if (!node) {
      return;
    }
    node.focus();
    if (typeof document.execCommand !== "function") {
      // 环境不支持（比如 jsdom）：内容不变，也不报错。
      return;
    }
    try {
      document.execCommand(command, false, argument);
    } catch {
      return;
    }
    emit();
  };

  /** 粘贴一律按纯文本插入。 */
  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text === "") {
      return;
    }
    event.preventDefault();
    runCommand("insertText", text);
  };

  /** 拖放也拦掉：不然能拖进来一整张带 `onerror` 的图片。 */
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
  };

  const applyLink = () => {
    const url = normalizeUrl(linkUrl);
    if (url === null) {
      setLinkError("链接只支持 http、https 或 mailto 开头的地址");
      return;
    }
    runCommand("createLink", url);
    setLinkOpen(false);
    setLinkUrl("");
    setLinkError(null);
  };

  /**
   * 工具栏按钮的 `onMouseDown` 要吃掉默认行为：
   * 不然鼠标按下就把焦点从编辑区挪走，选区丢了，加粗就没作用了。
   */
  const keepSelection = (event: React.MouseEvent) => {
    event.preventDefault();
  };

  return (
    <div className="compose-rich">
      <div className="compose-rich-toolbar" role="toolbar" aria-label="富文本工具栏">
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="加粗"
          title="加粗"
          onMouseDown={keepSelection}
          onClick={() => runCommand("bold")}
        >
          <Bold size={15} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="斜体"
          title="斜体"
          onMouseDown={keepSelection}
          onClick={() => runCommand("italic")}
        >
          <Italic size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="下划线"
          title="下划线"
          onMouseDown={keepSelection}
          onClick={() => runCommand("underline")}
        >
          <Underline size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="无序列表"
          title="无序列表"
          onMouseDown={keepSelection}
          onClick={() => runCommand("insertUnorderedList")}
        >
          <List size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="有序列表"
          title="有序列表"
          onMouseDown={keepSelection}
          onClick={() => runCommand("insertOrderedList")}
        >
          <ListOrdered size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="插入链接"
          title="插入链接"
          onMouseDown={keepSelection}
          onClick={() => {
            setLinkOpen((prev) => !prev);
            setLinkError(null);
          }}
        >
          <Link2 size={15} strokeWidth={2} aria-hidden="true" />
        </button>

        <span className="compose-rich-sep" aria-hidden="true" />

        <select
          className="compose-rich-select"
          aria-label="字号"
          title="字号"
          defaultValue="3"
          onChange={(e) => runCommand("fontSize", e.target.value)}
        >
          <option value="2">小号</option>
          <option value="3">标准</option>
          <option value="4">大号</option>
          <option value="5">特大</option>
        </select>

        {(
          [
            ["#0f172a", "默认黑色"],
            ["#2563eb", "蓝色文字"],
            ["#dc2626", "红色文字"],
            ["#16a34a", "绿色文字"],
            ["#d97706", "橙色文字"],
          ] as const
        ).map(([hex, label]) => (
          <button
            key={hex}
            type="button"
            className="compose-rich-color"
            aria-label={label}
            title={label}
            onMouseDown={keepSelection}
            onClick={() => runCommand("foreColor", hex)}
          >
            <span className="compose-rich-color-dot" style={{ background: hex }} aria-hidden="true" />
          </button>
        ))}

        <span className="compose-rich-sep" aria-hidden="true" />

        <button
          type="button"
          className="compose-rich-tool"
          aria-label="左对齐"
          title="左对齐"
          onMouseDown={keepSelection}
          onClick={() => runCommand("justifyLeft")}
        >
          <AlignLeft size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="居中对齐"
          title="居中对齐"
          onMouseDown={keepSelection}
          onClick={() => runCommand("justifyCenter")}
        >
          <AlignCenter size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="右对齐"
          title="右对齐"
          onMouseDown={keepSelection}
          onClick={() => runCommand("justifyRight")}
        >
          <AlignRight size={15} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compose-rich-tool"
          aria-label="清除格式"
          title="清除格式"
          onMouseDown={keepSelection}
          onClick={() => runCommand("removeFormat")}
        >
          <RemoveFormatting size={15} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      {linkOpen && (
        <div className="compose-rich-link">
          <input
            type="text"
            aria-label="链接地址"
            value={linkUrl}
            placeholder="https://example.com"
            onChange={(e) => setLinkUrl(e.target.value)}
          />
          <button type="button" aria-label="应用链接" onClick={applyLink}>
            应用
          </button>
          <button
            type="button"
            aria-label="取消链接"
            onClick={() => {
              setLinkOpen(false);
              setLinkUrl("");
              setLinkError(null);
            }}
          >
            取消
          </button>
          {linkError && (
            <span className="compose-rich-link-error" role="alert">
              {linkError}
            </span>
          )}
        </div>
      )}

      <div
        ref={editorRef}
        className="compose-rich-body"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="正文"
        onInput={emit}
        onPaste={handlePaste}
        onDrop={handleDrop}
      />
    </div>
  );
}
