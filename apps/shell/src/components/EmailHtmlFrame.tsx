import { useEffect, useMemo, useRef } from "react";

export interface FrameContextMenuPayload {
  x: number;
  y: number;
  linkHref: string | null;
  selectedText: string;
  selectAll: () => void;
}

interface EmailHtmlFrameProps {
  /** 后端消毒后的富文本 HTML（可含消毒 `<style>` 与安全布局属性）。 */
  html: string;
  /** 本次渲染是否允许加载远程图片（同时写入 iframe 内部 CSP 做双重锁）。 */
  allowRemoteImages: boolean;
  /** 当前应用是否处于深色主题。 */
  darkMode: boolean;
  /** 拦截正文链接点击，交由系统浏览器打开（失败自动复制兜底）。 */
  onOpenUrl: (url: string) => void;
  /** 拦截正文右键，弹出应用自定义菜单（替代浏览器默认前进/后退菜单）。 */
  onContextMenu?: (payload: FrameContextMenuPayload) => void;
}

/**
 * 判断富文本邮件是否自带设计样式（表格/样式表/显式底色或文字色）。
 * 这类邮件普遍以浅色纸面为假设画布，在深色模式下放进洁白圆角卡片可彻底避免黑字配黑底。
 */
function needsLightPaperCanvas(html: string): boolean {
  return /<table\b|<style\b|bgcolor\s*=|background(?:-color|-image)?\s*:|color\s*:/i.test(html);
}

/**
 * 拼装沙箱 iframe 文档：
 * - `<meta name="referrer" content="no-referrer">` 隐藏来源；
 * - 严格 CSP 封杀全部脚本、表单、插件与未授权远程资源；
 * - 极简无侵入基础样式，不覆写邮件自身的 `box-sizing`/`table`/`td`/`img` 布局规则。
 */
export function buildEmailSrcDoc(
  html: string,
  allowRemoteImages: boolean,
  darkMode: boolean,
): { srcDoc: string; paperCanvas: boolean } {
  const paperCanvas = darkMode && needsLightPaperCanvas(html);
  const useDarkText = !darkMode || paperCanvas;
  const textColor = useDarkText ? "#18181b" : "#e4e4e7";
  const linkColor = useDarkText ? "#2563eb" : "#60a5fa";
  const quoteBorder = useDarkText ? "#d4d4d8" : "#3f3f46";
  const imgSrc = allowRemoteImages ? "data: https: http:" : "data:";
  const csp = [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "style-src 'unsafe-inline'",
    `img-src ${imgSrc}`,
    "font-src data:",
  ].join("; ");

  const srcDoc = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style id="smail-base">
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: ${textColor};
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Roboto, sans-serif;
  font-size: 15px;
  line-height: 1.65;
  -webkit-text-size-adjust: 100%;
  overflow: hidden;
  word-wrap: break-word;
  overflow-wrap: break-word;
}
a { color: ${linkColor}; }
img:not([width]):not([height]) { max-width: 100%; height: auto; }
pre { overflow-x: auto; max-width: 100%; }
blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid ${quoteBorder}; }
#smail-root {
  display: flow-root;
  transform-origin: top left;
  width: 100%;
}
</style>
</head>
<body>
<div id="smail-root">${html}</div>
</body>
</html>`;

  return { srcDoc, paperCanvas };
}

/**
 * 隔离沙箱邮件正文阅读器（`<iframe sandbox="allow-same-origin" srcDoc>`）。
 *
 * - 安全性：不授予 `allow-scripts`，叠加内部 `script-src 'none'` CSP 与后端白名单消毒，三重隔离；
 * - 通用性：邮件自带 `<style>`、`@media`、表格、`float`、`flex`、`position:relative` 由浏览器引擎原生排版，不再与宿主 UI 样式冲突；
 * - 自适应：支持桌面宽屏原样渲染、移动端 `@media` 响应式切换，以及对超宽固定表格自动等比缩放（Auto-Fit）并同步高度，彻底消除双滚动条与右侧裁切。
 */
export function EmailHtmlFrame({
  html,
  allowRemoteImages,
  darkMode,
  onOpenUrl,
  onContextMenu,
}: EmailHtmlFrameProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onOpenUrlRef = useRef(onOpenUrl);
  onOpenUrlRef.current = onOpenUrl;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;

  const { srcDoc, paperCanvas } = useMemo(
    () => buildEmailSrcDoc(html, allowRemoteImages, darkMode),
    [html, allowRemoteImages, darkMode],
  );

  useEffect(() => {
    const iframe = iframeRef.current;
    const wrap = wrapRef.current;
    if (!iframe || !wrap) return;

    let rafId = 0;
    let lastHeight = 0;
    let cleanupDoc: (() => void) | null = null;

    const syncLayout = () => {
      const doc = iframe.contentDocument;
      const root = doc?.getElementById("smail-root");
      if (!doc || !root) return;

      const availableW = Math.floor(wrap.clientWidth);
      if (availableW <= 0) return;

      root.style.transform = "";
      root.style.width = "100%";

      const naturalW = Math.ceil(
        Math.max(root.scrollWidth, doc.body?.scrollWidth ?? 0, availableW),
      );

      let scale = 1;
      if (naturalW > availableW + 2) {
        scale = Math.max(0.45, availableW / naturalW);
        root.style.width = `${naturalW}px`;
        root.style.transform = `scale(${scale})`;
      }

      const rectH = root.getBoundingClientRect().height;
      const naturalH = Math.ceil(
        Math.max(root.scrollHeight, scale > 0 ? rectH / scale : 0, 32),
      );
      const scaledH = Math.max(32, Math.ceil(naturalH * scale) + 4);
      const scaledW = Math.ceil(naturalW * scale);

      if (Math.abs(lastHeight - scaledH) > 1) {
        lastHeight = scaledH;
        iframe.style.height = `${scaledH}px`;
      }
      const nextWidth = scaledW > availableW + 2 ? `${scaledW}px` : "100%";
      if (iframe.style.width !== nextWidth) {
        iframe.style.width = nextWidth;
      }
    };

    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncLayout();
      });
    };

    const bindDocument = () => {
      cleanupDoc?.();
      cleanupDoc = null;

      const doc = iframe.contentDocument;
      if (!doc) return;

      const resolveAnchor = (rawTarget: EventTarget | null): HTMLAnchorElement | null => {
        if (!rawTarget || typeof rawTarget !== "object") return null;
        // 跨 iframe realm 时 `instanceof Element` 会失效，用属性特征安全兼容 Element 与 Text 节点。
        const node = rawTarget as { closest?: (sel: string) => Element | null; parentElement?: Element | null };
        const el = typeof node.closest === "function" ? node : node.parentElement;
        return (el?.closest?.("a") as HTMLAnchorElement | null) ?? null;
      };

      const onDocClick = (event: MouseEvent) => {
        const anchor = resolveAnchor(event.target);
        if (!anchor) return;
        const href = anchor.getAttribute("href");
        if (!href) return;
        const trimmed = href.trim();
        if (trimmed.startsWith("#")) return;
        event.preventDefault();
        if (!/^(https?:|mailto:)/i.test(trimmed)) return;
        onOpenUrlRef.current(trimmed);
      };

      const onDocContextMenu = (event: MouseEvent) => {
        if (!onContextMenuRef.current) return;
        event.preventDefault();
        const rect = iframe.getBoundingClientRect();
        const anchor = resolveAnchor(event.target);
        const rawHref = anchor?.getAttribute("href")?.trim() ?? null;
        const linkHref = rawHref && /^(https?:|mailto:)/i.test(rawHref) ? rawHref : null;
        const selectedText = doc.getSelection()?.toString().trim() ?? "";
        onContextMenuRef.current({
          x: rect.left + event.clientX,
          y: rect.top + event.clientY,
          linkHref,
          selectedText,
          selectAll: () => {
            const rootEl = doc.getElementById("smail-root");
            const sel = doc.getSelection();
            if (!rootEl || !sel) return;
            const range = doc.createRange();
            range.selectNodeContents(rootEl);
            sel.removeAllRanges();
            sel.addRange(range);
          },
        });
      };

      const onDocSubmit = (event: Event) => {
        event.preventDefault();
      };

      doc.addEventListener("click", onDocClick);
      doc.addEventListener("contextmenu", onDocContextMenu);
      doc.addEventListener("submit", onDocSubmit);

      const imgs = Array.from(doc.querySelectorAll("img"));
      for (const img of imgs) {
        img.addEventListener("load", scheduleSync);
        img.addEventListener("error", scheduleSync);
      }

      const root = doc.getElementById("smail-root");
      let innerRo: ResizeObserver | null = null;
      if (root && typeof ResizeObserver !== "undefined") {
        innerRo = new ResizeObserver(scheduleSync);
        innerRo.observe(root);
      }

      cleanupDoc = () => {
        doc.removeEventListener("click", onDocClick);
        doc.removeEventListener("contextmenu", onDocContextMenu);
        doc.removeEventListener("submit", onDocSubmit);
        for (const img of imgs) {
          img.removeEventListener("load", scheduleSync);
          img.removeEventListener("error", scheduleSync);
        }
        innerRo?.disconnect();
      };

      syncLayout();
      scheduleSync();
    };

    iframe.addEventListener("load", bindDocument);

    let outerRo: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      outerRo = new ResizeObserver(scheduleSync);
      outerRo.observe(wrap);
    }

    // 若文档已就绪（如快速重渲染或测试环境），主动绑定一次。
    if (iframe.contentDocument?.getElementById("smail-root")) {
      bindDocument();
    }

    return () => {
      iframe.removeEventListener("load", bindDocument);
      outerRo?.disconnect();
      cleanupDoc?.();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [srcDoc]);

  return (
    <div
      ref={wrapRef}
      className={
        paperCanvas
          ? "message-body message-body-frame-wrap message-body-frame-paper"
          : "message-body message-body-frame-wrap"
      }
      data-testid="message-html-wrap"
    >
      <iframe
        ref={iframeRef}
        title="邮件正文"
        data-testid="message-html-frame"
        className="message-body-frame"
        sandbox="allow-same-origin"
        srcDoc={srcDoc}
        scrolling="no"
      />
    </div>
  );
}

export default EmailHtmlFrame;
