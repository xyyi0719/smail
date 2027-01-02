//! HTML 消毒（白名单式）。
//!
//! ## 目标
//!
//! 把外部来的 HTML（富文本编辑器粘贴、邮件正文、网页片段）变成一段
//! **只含白名单标签与白名单属性**的 HTML，危险内容（脚本、事件处理器、
//! 远程图片、`javascript:` 链接）连同其内容一起消失。
//!
//! ## 为什么要自己写
//!
//! 本 crate **不许加新依赖**，没有现成的消毒库可用（`ammonia` 之类都要
//! 额外引入 crate），所以这里自带一个小的、够用的解析器。
//!
//! ## 实现方式
//!
//! 一个**手写的标签扫描器**，不是完整的 HTML5 解析器：
//!
//! * 按字节扫描，遇到 `<` 才开始尝试解析标签；`<` 后面不是 ASCII 字母
//!   （`< 5`、`a < b`）就当普通文本处理。
//! * 属性按 HTML5 的规则切分：属性名读到空白 / `=` / `>` / `/` 为止；
//!   值分三种——双引号、单引号、无引号（无引号读到空白或 `>` 为止，
//!   和浏览器一致，所以 `href=x/onerror=alert(1)` 里的 `/` 属于**值**的一部分）。
//! * 标签名大小写不敏感（`<ScRiPt>` = `<script>`），属性名同样不敏感。
//! * 用一个**开元素栈**维护嵌套关系：结束标签匹配不到栈顶时，会把中间的
//!   元素隐式闭合后再闭合自己，输出因此总是良构的；栈里没有的结束标签
//!   （stray）直接丢掉。
//! * 实体引用（`&lt;` `&amp;` `&#106;` …）**不当成标签**：只有真正的 `<`
//!   才开始解析标签，因此 `&lt;script&gt;` 只会作为文本原样保留。
//!
//! ## 为什么禁掉 `img`
//!
//! 邮件正文里的远程图片是**跟踪像素**：`<img src="https://evil.example/p.gif">`
//! 会在邮件被打开时把「谁在什么时候读了这封邮件」送出去给发件方。
//! 邮件客户端默认不该加载远程图片，所以本消毒器把 `img` 整个去掉
//! （连 `alt` 文本一起没有）。
//!
//! ## 为什么属性只留这几个
//!
//! 只保留 `a[href]` `a[title]` `td/th[colspan rowspan]` `ol[start]`。
//! 其余一律删除，包括：
//!
//! * `style`：能用 CSS 做定位覆盖、点击劫持、外观欺骗；
//! * `class` / `id`：钓鱼邮件常用它们伪装成真实页面（配合外部 CSS 很容易骗人）；
//! * 所有 `on*` 事件处理器：`onerror` / `onload` / `onclick` 是脚本注入的入口；
//! * 其它一切属性（包括 `target`、`srcset`、`background` 之类）。
//!
//! ## 已知边界（畸形 HTML 可能绕过或被过度处理）
//!
//! * **不是完整的 HTML5 解析器**：不实现 HTML5 的错误恢复算法，
//!   `<table>` 里塞 `<div>`、表格「foster parenting」这类浏览器特有的
//!   修正规则一概不模拟。浏览器对同一段 HTML 的解析结果可能与我们不同。
//! * **输出是重新序列化过的**，标签闭合顺序被规整（隐式闭合），所以输出
//!   和输入的 DOM 结构不一定逐字对应——这是刻意的：输出越接近良构，
//!   浏览器二次解析时越不容易出现 mXSS。
//! * **未知标签连内容一起删**（白名单式的严格含义）：`<font>`、`<center>`、
//!   Word 导出的 `<o:p>` 等标签会让**它们包裹的内容也消失**；
//!   未闭合的未知标签（例如 `<o:p>` 没有对应的 `</o:p>`）会让**它之后的
//!   全部内容被丢弃**。这是刻意的安全取舍：宁可少显示，也不要留下
//!   「解析歧义」给浏览器。
//! * **实体只在属性值里解码**：文本里的实体原样保留（`&lt;` 仍是 `&lt;`），
//!   属性值里的实体先解码再判断协议、输出时重新转义。命名实体只认一小部分
//!   （`amp` `lt` `gt` `quot` `apos` `colon` `tab` `newline` …）和全部数字实体，
//!   不认识的命名实体会被转义成 `&amp;xxx;`（显示成字面量，属于观感差异）。
//! * **不处理 CSS**（`style` 属性本来就删），也不处理 `srcset` 之类的多 URL 属性
//!   （属性本来就删）。

/// 白名单：允许保留的标签。
const ALLOWED_TAGS: &[&str] = &[
    "p",
    "br",
    "b",
    "strong",
    "i",
    "em",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "a",
    "blockquote",
    "code",
    "pre",
    "span",
    "div",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "table",
    "thead",
    "tbody",
    "tr",
    "td",
    "th",
];

/// HTML5 的空元素：没有结束标签、也没有内容。
///
/// 这些标签在消毒时**只删标签本身**（不扫描「对应结束标签」），
/// 否则 `<img>` 之类找不到结束标签会把后面全部内容吞掉。
const VOID_TAGS: &[&str] = &[
    "area", "base", "br", "col", "embed", "frame", "hr", "img", "input", "link", "meta", "param",
    "source", "track", "wbr",
];

/// 必须**连内容一起删掉**的标签（脚本、样式、框架、表单、SVG/MathML…）。
///
/// 这些标签里的内容本身就有副作用或本身就是攻击载荷，
/// 只删标签留内容等于把 `<script>alert(1)</script>` 变成 `alert(1)`。
///
/// 公开出来是为了让调用方能解释「为什么这封邮件里这段内容不见了」。
pub const DROP_WITH_CONTENT: &[&str] = &[
    "script", "style", "iframe", "object", "embed", "form", "input", "button", "textarea",
    "select", "svg", "math", "template", "noscript", "frame", "frameset", "applet", "base", "link",
    "meta", "title", "xml",
];

/// `colspan` / `rowspan` 的取值上限。
///
/// 规范上这两个值没有上限，但 `colspan="2000000000"` 会让排版引擎去做
/// 荒谬的计算，属于资源耗尽的一种。所以这里夹一个上限，超了就丢掉这个属性。
const MAX_SPAN: u32 = 1000;

/// `ol[start]` 的取值范围上限（绝对值）。
const MAX_OL_START: i64 = 100_000;

/// 允许保留的 URL 协议。
const ALLOWED_SCHEMES: &[&str] = &["http", "https", "mailto"];

/// 仅用于展示模式的额外安全语义/排版标签。
const DISPLAY_EXTRA_TAGS: &[&str] = &[
    "center",
    "small",
    "sub",
    "sup",
    "del",
    "ins",
    "mark",
    "abbr",
    "cite",
    "q",
    "dfn",
    "kbd",
    "samp",
    "var",
    "time",
    "caption",
    "tfoot",
    "colgroup",
    "col",
    "dl",
    "dt",
    "dd",
    "font",
    "header",
    "footer",
    "main",
    "section",
    "article",
    "aside",
    "nav",
    "figure",
    "figcaption",
    "details",
    "summary",
    "address",
    "wbr",
    "bdi",
    "bdo",
    "big",
    "strike",
    "tt",
    "picture",
];

/// 富文本邮件展示消毒结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SanitizedDisplayHtml {
    /// 已消毒的 HTML（保留安全内联排版样式与布局属性，默认不含任何远程图片 URL）。
    pub html: String,
    /// 被默认拦截的远程图片数量（已忽略 1×1 追踪像素）。
    pub blocked_remote_images: usize,
}

/// 消毒一段 HTML（严格模式：去样式、去远程图片，适合搜索派生与极简安全上下文）。
///
/// 返回**重新序列化**过的安全 HTML：只含白名单标签与白名单属性，
/// 文本与属性值都做了转义。
///
/// ```
/// use smail_core::html::sanitize_html;
///
/// let clean = sanitize_html(r#"<p onclick="x()">hi <script>alert(1)</script></p>"#);
/// assert!(clean.contains("<p>hi"));
/// assert!(!clean.contains("onclick"));
/// assert!(!clean.contains("alert"));
/// ```
pub fn sanitize_html(input: &str) -> String {
    // 输出通常跟输入同量级（去标签与转义相抵），先按输入大小预分配，
    // 省掉输出缓冲的反复扩容（80KB 的邮件实测省约 5%）。
    let sanitizer = Sanitizer {
        out: String::with_capacity(input.len()),
        ..Sanitizer::default()
    };
    sanitizer.run(input).html
}

/// 消毒一段 HTML 用于沙箱 iframe 邮件阅读区展示。
///
/// 采用「只做安全与隐私消毒，不破坏标准 CSS/HTML 排版」的通用渲染架构：
/// * 彻底移除脚本、事件处理器、嵌入框架、表单、SVG/MathML、`javascript:` 协议与危险 CSS（`@import`/`expression`/`position:fixed` 等）；
/// * 保留消毒后的 `<style>` 样式表（含 `@media` 响应式查询）、安全 `class`/`id`、`<body>` 背景与现代 CSS 布局属性（`float`/`flex`/`grid`/`position:relative`/`object-fit`/渐变等），交由隔离 iframe 内的浏览器引擎原生渲染；
/// * 当 `allow_remote_images == false` 时拦截所有远程 `http(s)` 图片与 CSS `url(http...)` 背景图并统计数量（过滤 1×1 追踪像素），放行后再安全输出带 `referrerpolicy="no-referrer"` 的远程资源。
pub fn sanitize_html_for_display(input: &str, allow_remote_images: bool) -> SanitizedDisplayHtml {
    let sanitizer = Sanitizer {
        out: String::with_capacity(input.len()),
        display_mode: true,
        allow_remote_images,
        ..Sanitizer::default()
    };
    sanitizer.run(input)
}

/// 把 HTML 变成纯文本。
///
/// ## 为什么要它
///
/// 真实邮箱里的邮件**大多是 HTML-only**（实测 163：纯文本部分为**空**，
/// 只有 `text/html`）。如果可搜索的正文只认 `text_plain`，
/// 这些邮件的正文**一个字都搜不到**——搜索等于只搜标题。
///
/// ## 做法
///
/// 先过一遍 [`sanitize_html`]（顺带去掉脚本、样式、远程图片），
/// 再把标签换成「块级换行 / 单元格制表符」，最后解实体、压空白。
///
/// ## 已知取舍
///
/// * `<pre>` 里的缩进会被空白压缩抹平——这是给搜索用的**投影**，
///   不是渲染用的文本。
/// * 表格单元格之间是制表符；行与行之间是换行。
pub fn html_to_text(input: &str) -> String {
    let clean = sanitize_html(input);
    let mut out = String::with_capacity(clean.len() / 2);
    let mut rest = clean.as_str();

    while !rest.is_empty() {
        match rest.find('<') {
            Some(pos) => {
                out.push_str(&rest[..pos]);
                let after = &rest[pos + 1..];
                match after.find('>') {
                    Some(end) => {
                        out.push_str(block_separator(&after[..end]));
                        rest = &after[end + 1..];
                    }
                    None => {
                        // 没有 `>`：这个 `<` 是普通文本（消毒器的输出里不会出现，
                        // 但这里不假设它一定不会出现）。
                        out.push('<');
                        rest = after;
                    }
                }
            }
            None => {
                out.push_str(rest);
                rest = "";
            }
        }
    }

    normalize_text(&decode_entities(&out))
}

/// 标签该换成什么分隔符。
///
/// 传入的是**去掉尖括号**的标签内容（`p` / `/p` / `br /` …）。
///
/// 规则：
///
/// * 块级元素的**结束**标签 → 换行（段落、列表项、表格行各占一行）；
/// * `<br>` → 换行；`<hr>` → 换行；
/// * 单元格**开始**标签 → 制表符（结束标签不加分隔符，否则会出现双制表符）；
/// * 其余一律不加分隔符。
fn block_separator(tag_text: &str) -> &'static str {
    let trimmed = tag_text.trim();
    let is_end = trimmed.starts_with('/');
    let name = trimmed
        .trim_start_matches('/')
        .split(|ch: char| ch.is_whitespace() || ch == '/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    if is_end {
        return match name.as_str() {
            "p" | "div" | "li" | "ul" | "ol" | "tr" | "table" | "tbody" | "thead"
            | "blockquote" | "pre" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => "\n",
            _ => "",
        };
    }

    match name.as_str() {
        "br" | "hr" => "\n",
        "td" | "th" => "\t",
        _ => "",
    }
}

/// 压空白：行尾空格、连续空行、不间断空格。
fn normalize_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // 上一行是空行：这一行前面要**多空一行**（段落分隔）。
    let mut pending_blank = false;

    for line in text.split('\n') {
        // 不间断空格当普通空格。
        let line = line.replace('\u{a0}', " ");
        // 行内连续空白压成一个空格；行尾空格去掉。
        // **制表符保留**：它是单元格之间的分隔符。
        let mut collapsed = String::with_capacity(line.len());
        let mut pending_space = false;
        for ch in line.chars() {
            if ch.is_whitespace() && ch != '\t' {
                pending_space = true;
                continue;
            }
            if pending_space && !collapsed.is_empty() {
                collapsed.push(' ');
            }
            pending_space = false;
            collapsed.push(ch);
        }
        // 行首的制表符（第一列前面那个）去掉。
        let collapsed = collapsed.trim_start_matches('\t');

        if collapsed.is_empty() {
            pending_blank = true;
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
            if pending_blank {
                out.push('\n');
            }
        }
        pending_blank = false;
        out.push_str(collapsed);
    }

    out
}

/// 属性值的类型：决定怎么校验、要不要保留。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AttrKind {
    /// URL：只允许 `http` / `https` / `mailto`。
    Url,
    /// 普通文本：直接保留（转义后输出）。
    Text,
    /// 正整数（`colspan` / `rowspan`），且不超过 [`MAX_SPAN`]。
    PositiveInt,
    /// 整数（`ol[start]`），绝对值不超过 [`MAX_OL_START`]。
    SignedInt,
}

/// 某个标签允许保留哪些属性。
fn allowed_attributes(tag: &str) -> &'static [(&'static str, AttrKind)] {
    match tag {
        "a" => &[("href", AttrKind::Url), ("title", AttrKind::Text)],
        "td" | "th" => &[
            ("colspan", AttrKind::PositiveInt),
            ("rowspan", AttrKind::PositiveInt),
        ],
        "ol" => &[("start", AttrKind::SignedInt)],
        _ => &[],
    }
}

/// 在白名单里找标签名（返回静态字符串，方便放进开元素栈）。
fn allowed_tag(name: &str, display_mode: bool) -> Option<&'static str> {
    ALLOWED_TAGS
        .iter()
        .copied()
        .find(|tag| *tag == name)
        .or_else(|| {
            if display_mode {
                DISPLAY_EXTRA_TAGS.iter().copied().find(|tag| *tag == name)
            } else {
                None
            }
        })
}

/// 消毒器。
#[derive(Debug, Default)]
struct Sanitizer {
    /// 输出缓冲。
    out: String,
    /// 当前打开的（白名单）元素栈，用于处理嵌套闭合。
    stack: Vec<&'static str>,
    /// 是否处于邮件阅读区富展示模式（保留消毒 `<style>` 与安全样式、按需放行远程资源）。
    display_mode: bool,
    /// 展示模式下是否放行 `http(s)` 远程图片与 CSS 背景图。
    allow_remote_images: bool,
    /// 展示模式下拦截的非追踪像素远程资源数。
    blocked_remote_images: usize,
}

impl Sanitizer {
    /// 主循环。
    fn run(mut self, input: &str) -> SanitizedDisplayHtml {
        let bytes = input.as_bytes();
        let mut i = 0usize;

        while i < bytes.len() {
            if bytes[i] == b'<' {
                match self.handle_markup(bytes, i) {
                    Some(next) => i = next,
                    // `<` 后面不是标签开头 → 当普通文本。
                    None => {
                        self.out.push_str("&lt;");
                        i += 1;
                    }
                }
            } else {
                let start = i;
                // 普通文本一整段跳过：用 memchr（SIMD）找下一个 `<`。
                i = match memchr::memchr(b'<', &bytes[i..]) {
                    Some(offset) => i + offset,
                    None => bytes.len(),
                };
                push_escaped_text(&mut self.out, &input[start..i]);
            }
        }

        // 收尾：把还没闭合的元素补上结束标签，保证输出良构。
        while let Some(tag) = self.stack.pop() {
            self.out.push_str("</");
            self.out.push_str(tag);
            self.out.push('>');
        }

        SanitizedDisplayHtml {
            html: self.out,
            blocked_remote_images: self.blocked_remote_images,
        }
    }

    /// 处理 `<` 开头的标记，返回下一个位置；`None` 表示「这不是标签」。
    fn handle_markup(&mut self, bytes: &[u8], pos: usize) -> Option<usize> {
        let rest = &bytes[pos..];
        if rest.len() < 2 {
            return None;
        }

        match rest[1] {
            // 注释 / DOCTYPE / CDATA / 伪注释：全部丢弃。
            b'!' => Some(pos + skip_bang(rest)),
            // `<?php ... ?>` 之类的伪注释：丢弃到 `>`。
            b'?' => Some(pos + skip_to_gt(rest)),
            b'/' => {
                let (name, after) = parse_tag_name(rest, 2)?;
                if self.display_mode && name == "body" {
                    self.close_tag("div");
                } else if allowed_tag(&name, self.display_mode).is_some() {
                    self.close_tag(&name);
                }
                Some(pos + after + skip_to_gt(&rest[after..]))
            }
            c if c.is_ascii_alphabetic() => {
                let (name, attrs, self_closing, after) = parse_start_tag(rest)?;
                let content_start = pos + after;

                // 展示模式：保留消毒后的 `<style>` 样式表，让沙箱 iframe 浏览器原生执行 CSS 级联与 @media。
                if self.display_mode && name == "style" {
                    if self_closing {
                        return Some(content_start);
                    }
                    let after_end = skip_element("style", bytes, content_start);
                    let content_end = find_style_close_start(bytes, content_start, after_end);
                    if let Ok(css) = std::str::from_utf8(&bytes[content_start..content_end]) {
                        let clean_css = sanitize_stylesheet(
                            css,
                            self.allow_remote_images,
                            &mut self.blocked_remote_images,
                        );
                        if !clean_css.is_empty() {
                            self.out.push_str("<style>");
                            self.out.push_str(&clean_css);
                            self.out.push_str("</style>");
                        }
                    }
                    return Some(after_end);
                }

                // 展示模式：保留 `<body>` 的画布背景、方向与样式到包裹 `<div>`，避免深/浅色底色丢失。
                if self.display_mode && name == "body" {
                    self.emit_body_wrapper(&attrs, self_closing);
                    return Some(content_start);
                }

                // 展示模式：特殊处理 `<img>`（默认统计并拦截远程图，放行时安全输出）。
                if self.display_mode && name == "img" {
                    self.handle_display_img(&attrs);
                    return Some(content_start);
                }

                match allowed_tag(&name, self.display_mode) {
                    Some(tag) => {
                        self.emit_start_tag(tag, &attrs, self_closing);
                        Some(content_start)
                    }
                    None => {
                        if DROP_WITH_CONTENT.contains(&name.as_str()) {
                            Some(skip_element(&name, bytes, content_start))
                        } else {
                            Some(content_start)
                        }
                    }
                }
            }
            _ => None,
        }
    }

    /// 展示模式把 `<body>` 映射为保留画布属性的 `<div class="smail-email-body ...">`。
    fn emit_body_wrapper(&mut self, attrs: &[(String, String)], self_closing: bool) {
        let mut wrapper_attrs: Vec<(String, String)> = Vec::with_capacity(attrs.len() + 2);
        let mut class_val = String::from("smail-email-body");
        let mut bg_color: Option<String> = None;
        let mut bg_url: Option<String> = None;
        let mut raw_style: Option<String> = None;

        for (name, val) in attrs {
            match name.as_str() {
                "class" => {
                    if let Some(clean) = sanitize_class_list(&decode_entities(val)) {
                        class_val.push(' ');
                        class_val.push_str(&clean);
                    }
                }
                "bgcolor" => {
                    bg_color = sanitize_color_value(&decode_entities(val));
                }
                "background" => {
                    bg_url = Some(decode_entities(val));
                }
                "style" => {
                    raw_style = Some(decode_entities(val));
                }
                "id" | "dir" | "lang" => {
                    wrapper_attrs.push((name.clone(), val.clone()));
                }
                _ => {}
            }
        }
        wrapper_attrs.push(("class".to_string(), class_val));

        let mut combined_style = String::new();
        if let Some(c) = bg_color {
            combined_style.push_str("background-color:");
            combined_style.push_str(&c);
            combined_style.push(';');
        }
        if let Some(u) = bg_url {
            let trimmed = u.trim();
            if is_safe_inline_data_image_uri(trimmed)
                || (is_http_url(trimmed) && self.allow_remote_images)
            {
                combined_style.push_str("background-image:url(\"");
                combined_style.push_str(trimmed);
                combined_style.push_str("\");");
            } else if is_http_url(trimmed) {
                self.blocked_remote_images += 1;
            }
        }
        if let Some(st) = raw_style {
            combined_style.push_str(&st);
        }
        if !combined_style.is_empty() {
            wrapper_attrs.push(("style".to_string(), combined_style));
        }

        self.emit_start_tag("div", &wrapper_attrs, self_closing);
    }

    /// 展示模式处理 `<img>`：
    /// * 安全位图 `data:image/*;base64,...`（不含 SVG，限制大小）属于内联资源，无远程请求风险，直接安全输出；
    /// * 远程 `http(s)` 图片默认统计并拦截（过滤 1×1 追踪像素），用户显式放行后安全输出。
    fn handle_display_img(&mut self, attrs: &[(String, String)]) {
        let Some((_, raw_src)) = attrs.iter().find(|(n, _)| n == "src") else {
            return;
        };
        let decoded_src = decode_entities(raw_src);
        let cleaned_src = decoded_src.trim();
        let is_inline_data = is_safe_inline_data_image_uri(cleaned_src);
        let is_remote = !is_inline_data && is_http_url(cleaned_src);
        if !is_inline_data && !is_remote {
            return;
        }
        if is_tracking_pixel(attrs) {
            return;
        }
        if is_remote && !self.allow_remote_images {
            self.blocked_remote_images += 1;
            return;
        }

        self.out.push_str("<img src=\"");
        push_escaped_attr_value(&mut self.out, cleaned_src);
        if is_remote {
            self.out
                .push_str("\" referrerpolicy=\"no-referrer\" loading=\"lazy\"");
        } else {
            self.out.push_str("\" loading=\"lazy\"");
        }

        self.emit_common_display_attrs(attrs);

        if let Some((_, raw_alt)) = attrs.iter().find(|(n, _)| n == "alt") {
            let alt = decode_entities(raw_alt);
            self.out.push_str(" alt=\"");
            push_escaped_attr_value(&mut self.out, &alt);
            self.out.push('"');
        }
        if let Some((_, raw_align)) = attrs.iter().find(|(n, _)| n == "align") {
            let v = decode_entities(raw_align).trim().to_ascii_lowercase();
            if matches!(
                v.as_str(),
                "left" | "right" | "top" | "middle" | "bottom" | "absmiddle" | "baseline"
            ) {
                self.out.push_str(" align=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if let Some((_, raw_b)) = attrs.iter().find(|(n, _)| n == "border")
            && let Ok(n) = decode_entities(raw_b).trim().parse::<u32>()
            && n <= 20
        {
            self.out.push_str(" border=\"");
            self.out.push_str(&n.to_string());
            self.out.push('"');
        }
        for dim in ["width", "height"] {
            if let Some((_, raw_v)) = attrs.iter().find(|(n, _)| n == dim)
                && let Some(clean) = sanitize_html_length(&decode_entities(raw_v))
            {
                self.out.push(' ');
                self.out.push_str(dim);
                self.out.push_str("=\"");
                push_escaped_attr_value(&mut self.out, &clean);
                self.out.push('"');
            }
        }
        if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style") {
            let clean_style = sanitize_css_declarations(
                &decode_entities(raw_style),
                self.allow_remote_images,
                &mut self.blocked_remote_images,
            );
            if !clean_style.is_empty() {
                self.out.push_str(" style=\"");
                push_escaped_attr_value(&mut self.out, &clean_style);
                self.out.push('"');
            }
        }
        self.out.push('>');
    }

    /// 输出展示模式下所有元素通用的安全属性（`class` / `id` / `dir` / `lang` / `title` / `role` / `hidden`）。
    fn emit_common_display_attrs(&mut self, attrs: &[(String, String)]) {
        if let Some((_, raw_class)) = attrs.iter().find(|(n, _)| n == "class")
            && let Some(clean) = sanitize_class_list(&decode_entities(raw_class))
        {
            self.out.push_str(" class=\"");
            push_escaped_attr_value(&mut self.out, &clean);
            self.out.push('"');
        }
        if let Some((_, raw_id)) = attrs.iter().find(|(n, _)| n == "id")
            && let Some(clean) = sanitize_html_id(&decode_entities(raw_id))
        {
            self.out.push_str(" id=\"");
            push_escaped_attr_value(&mut self.out, &clean);
            self.out.push('"');
        }
        if let Some((_, raw_dir)) = attrs.iter().find(|(n, _)| n == "dir") {
            let v = decode_entities(raw_dir).trim().to_ascii_lowercase();
            if matches!(v.as_str(), "ltr" | "rtl" | "auto") {
                self.out.push_str(" dir=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if let Some((_, raw_lang)) = attrs.iter().find(|(n, _)| n == "lang") {
            let v = decode_entities(raw_lang);
            let t = v.trim();
            if !t.is_empty()
                && t.len() <= 32
                && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                self.out.push_str(" lang=\"");
                self.out.push_str(t);
                self.out.push('"');
            }
        }
        if let Some((_, raw_role)) = attrs.iter().find(|(n, _)| n == "role") {
            let v = decode_entities(raw_role).trim().to_ascii_lowercase();
            if matches!(
                v.as_str(),
                "presentation"
                    | "none"
                    | "region"
                    | "article"
                    | "banner"
                    | "contentinfo"
                    | "main"
                    | "table"
                    | "row"
                    | "cell"
                    | "img"
                    | "link"
                    | "list"
                    | "listitem"
                    | "button"
            ) {
                self.out.push_str(" role=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if attrs.iter().any(|(n, _)| n == "hidden") {
            self.out.push_str(" hidden");
        }
    }

    /// 输出一个允许保留的开始标签。
    fn emit_start_tag(
        &mut self,
        tag: &'static str,
        attrs: &[(String, String)],
        self_closing: bool,
    ) {
        // 隐式闭合：HTML5 里有些标签的开始标签会自动关掉前一个同类的。
        self.implicit_close(tag);

        self.out.push('<');
        self.out.push_str(tag);
        self.emit_attributes(tag, attrs);
        self.out.push('>');

        if VOID_TAGS.contains(&tag) {
            // 空元素没有结束标签。
        } else if self_closing {
            // `<div/>` → 输出成 `<div></div>`（HTML5 不认自闭合的 div）。
            self.out.push_str("</");
            self.out.push_str(tag);
            self.out.push('>');
        } else {
            self.stack.push(tag);
        }
    }

    /// 输出允许保留的属性。
    fn emit_attributes(&mut self, tag: &str, attrs: &[(String, String)]) {
        for (attr_name, kind) in allowed_attributes(tag) {
            // 同名属性取**第一个**（HTML5 的规则：后来的重复属性被丢弃）。
            let Some((_, raw)) = attrs.iter().find(|(n, _)| n.as_str() == *attr_name) else {
                continue;
            };

            // 属性值里的实体先解码：浏览器解析 URL 时看到的是解码后的值，
            // 所以判断协议也必须在解码之后做（`jav&#x09;ascript:` 是个经典绕过）。
            let decoded = decode_entities(raw);

            let value = match kind {
                AttrKind::Url => {
                    if !is_allowed_url(&decoded) {
                        continue;
                    }
                    decoded.trim().to_string()
                }
                AttrKind::Text => decoded,
                AttrKind::PositiveInt => match decoded.trim().parse::<u32>() {
                    Ok(v) if (1..=MAX_SPAN).contains(&v) => v.to_string(),
                    _ => continue,
                },
                AttrKind::SignedInt => match decoded.trim().parse::<i64>() {
                    Ok(v) if v.abs() <= MAX_OL_START => v.to_string(),
                    _ => continue,
                },
            };

            self.out.push(' ');
            self.out.push_str(attr_name);
            self.out.push_str("=\"");
            push_escaped_attr_value(&mut self.out, &value);
            self.out.push('"');
        }

        if !self.display_mode {
            return;
        }

        self.emit_common_display_attrs(attrs);

        if tag != "a"
            && let Some((_, raw_title)) = attrs.iter().find(|(n, _)| n == "title")
        {
            let title = decode_entities(raw_title);
            self.out.push_str(" title=\"");
            push_escaped_attr_value(&mut self.out, &title);
            self.out.push('"');
        }
        if let Some((_, raw_align)) = attrs.iter().find(|(n, _)| n == "align") {
            let v = decode_entities(raw_align).trim().to_ascii_lowercase();
            if matches!(v.as_str(), "left" | "center" | "right" | "justify") {
                self.out.push_str(" align=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if matches!(
            tag,
            "td" | "th" | "tr" | "tbody" | "thead" | "tfoot" | "col" | "colgroup"
        ) && let Some((_, raw_valign)) = attrs.iter().find(|(n, _)| n == "valign")
        {
            let v = decode_entities(raw_valign).trim().to_ascii_lowercase();
            if matches!(v.as_str(), "top" | "middle" | "bottom" | "baseline") {
                self.out.push_str(" valign=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if matches!(tag, "table" | "tr" | "td" | "th")
            && let Some((_, raw_bg)) = attrs.iter().find(|(n, _)| n == "bgcolor")
            && let Some(clean_bg) = sanitize_color_value(&decode_entities(raw_bg))
        {
            self.out.push_str(" bgcolor=\"");
            push_escaped_attr_value(&mut self.out, &clean_bg);
            self.out.push('"');
        }
        if matches!(tag, "table" | "tr" | "td" | "th")
            && let Some((_, raw_bg_url)) = attrs.iter().find(|(n, _)| n == "background")
        {
            let decoded = decode_entities(raw_bg_url);
            let trimmed = decoded.trim();
            if is_safe_inline_data_image_uri(trimmed)
                || (is_http_url(trimmed) && self.allow_remote_images)
            {
                self.out.push_str(" background=\"");
                push_escaped_attr_value(&mut self.out, trimmed);
                self.out.push('"');
            } else if is_http_url(trimmed) {
                self.blocked_remote_images += 1;
            }
        }
        if matches!(tag, "table" | "td" | "th" | "col" | "colgroup" | "hr") {
            for dim in ["width", "height"] {
                if let Some((_, raw_v)) = attrs.iter().find(|(n, _)| n == dim)
                    && let Some(clean_v) = sanitize_html_length(&decode_entities(raw_v))
                {
                    self.out.push(' ');
                    self.out.push_str(dim);
                    self.out.push_str("=\"");
                    push_escaped_attr_value(&mut self.out, &clean_v);
                    self.out.push('"');
                }
            }
        }
        if matches!(tag, "col" | "colgroup")
            && let Some((_, raw_span)) = attrs.iter().find(|(n, _)| n == "span")
            && let Ok(v) = decode_entities(raw_span).trim().parse::<u32>()
            && (1..=MAX_SPAN).contains(&v)
        {
            self.out.push_str(" span=\"");
            self.out.push_str(&v.to_string());
            self.out.push('"');
        }
        if tag == "table" {
            for attr_name in ["cellpadding", "cellspacing"] {
                if let Some((_, raw_v)) = attrs.iter().find(|(n, _)| n == attr_name)
                    && let Ok(n) = decode_entities(raw_v).trim().parse::<u32>()
                    && n <= 100
                {
                    self.out.push(' ');
                    self.out.push_str(attr_name);
                    self.out.push_str("=\"");
                    self.out.push_str(&n.to_string());
                    self.out.push('"');
                }
            }
            if let Some((_, raw_b)) = attrs.iter().find(|(n, _)| n == "border")
                && let Ok(n) = decode_entities(raw_b).trim().parse::<u32>()
                && n <= 20
            {
                self.out.push_str(" border=\"");
                self.out.push_str(&n.to_string());
                self.out.push('"');
            }
        }
        if tag == "font" {
            if let Some((_, raw_color)) = attrs.iter().find(|(n, _)| n == "color")
                && let Some(clean_color) = sanitize_color_value(&decode_entities(raw_color))
            {
                self.out.push_str(" color=\"");
                push_escaped_attr_value(&mut self.out, &clean_color);
                self.out.push('"');
            }
            if let Some((_, raw_face)) = attrs.iter().find(|(n, _)| n == "face")
                && let Some(clean_face) = sanitize_font_family(&decode_entities(raw_face))
            {
                self.out.push_str(" face=\"");
                push_escaped_attr_value(&mut self.out, &clean_face);
                self.out.push('"');
            }
            if let Some((_, raw_size)) = attrs.iter().find(|(n, _)| n == "size") {
                let s = decode_entities(raw_size);
                let s = s.trim();
                let ok = matches!(
                    s,
                    "1" | "2"
                        | "3"
                        | "4"
                        | "5"
                        | "6"
                        | "7"
                        | "+1"
                        | "+2"
                        | "+3"
                        | "-1"
                        | "-2"
                        | "-3"
                );
                if ok {
                    self.out.push_str(" size=\"");
                    self.out.push_str(s);
                    self.out.push('"');
                }
            }
        }
        if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style") {
            let clean_style = sanitize_css_declarations(
                &decode_entities(raw_style),
                self.allow_remote_images,
                &mut self.blocked_remote_images,
            );
            if !clean_style.is_empty() {
                self.out.push_str(" style=\"");
                push_escaped_attr_value(&mut self.out, &clean_style);
                self.out.push('"');
            }
        }
    }

    /// 结束标签：匹配栈里的元素，必要时先隐式闭合中间的元素。
    fn close_tag(&mut self, name: &str) {
        let Some(index) = self.stack.iter().rposition(|t| *t == name) else {
            // 没有对应的开始标签 → 丢弃（stray end tag）。
            return;
        };

        while self.stack.len() > index + 1 {
            let tag = self.stack.pop().expect("栈非空");
            self.out.push_str("</");
            self.out.push_str(tag);
            self.out.push('>');
        }

        let tag = self.stack.pop().expect("栈非空");
        self.out.push_str("</");
        self.out.push_str(tag);
        self.out.push('>');
    }

    /// 开始标签触发的隐式闭合。
    fn implicit_close(&mut self, tag: &str) {
        loop {
            let Some(&top) = self.stack.last() else {
                return;
            };

            let implied = implied_end_tags(tag).contains(&top);
            // `<p>` 会被任何块级元素的开始标签关掉。
            let closes_p = top == "p" && closes_paragraph(tag);

            if implied || closes_p {
                let tag = self.stack.pop().expect("栈非空");
                self.out.push_str("</");
                self.out.push_str(tag);
                self.out.push('>');
            } else {
                return;
            }
        }
    }
}

/// 某个开始标签会隐式关掉哪些标签（HTML5 的可选结束标签规则）。
fn implied_end_tags(tag: &str) -> &'static [&'static str] {
    match tag {
        "li" => &["li"],
        "p" => &["p"],
        "td" | "th" => &["td", "th"],
        "tr" => &["tr", "td", "th"],
        "thead" | "tbody" | "tfoot" => &["thead", "tbody", "tfoot", "tr", "td", "th"],
        _ => &[],
    }
}

/// 哪些元素的开始标签会关掉一个开着的 `<p>`。
fn closes_paragraph(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "div"
            | "ul"
            | "ol"
            | "li"
            | "table"
            | "thead"
            | "tbody"
            | "tr"
            | "td"
            | "th"
            | "blockquote"
            | "pre"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "hr"
    )
}

/// 解析标签名，返回 `(小写名字, 名字结束后的偏移)`。
fn parse_tag_name(bytes: &[u8], start: usize) -> Option<(String, usize)> {
    if start >= bytes.len() || !bytes[start].is_ascii_alphabetic() {
        return None;
    }
    let mut i = start;
    while i < bytes.len()
        && (bytes[i].is_ascii_alphanumeric()
            || bytes[i] == b'-'
            || bytes[i] == b'_'
            || bytes[i] == b':')
    {
        i += 1;
    }
    let name: Vec<u8> = bytes[start..i]
        .iter()
        .map(|b| b.to_ascii_lowercase())
        .collect();
    Some((String::from_utf8_lossy(&name).into_owned(), i))
}

/// 属性列表：`[(属性名, 原始属性值)]`，属性名已转小写。
type Attributes = Vec<(String, String)>;

/// 开始标签的解析结果：`(名字, 属性列表, 是否自闭合, 标签结束后的偏移)`。
type ParsedStartTag = (String, Attributes, bool, usize);

/// 解析一个开始标签，返回 `(名字, 属性列表, 是否自闭合, 标签结束后的偏移)`。
fn parse_start_tag(bytes: &[u8]) -> Option<ParsedStartTag> {
    let (name, mut i) = parse_tag_name(bytes, 1)?;
    let mut attrs: Vec<(String, String)> = Vec::new();
    let mut self_closing = false;

    loop {
        while i < bytes.len() && is_ws(bytes[i]) {
            i += 1;
        }

        if i >= bytes.len() {
            // 标签没有闭合：整段丢弃（当作不是标签）。
            return None;
        }

        if bytes[i] == b'>' {
            i += 1;
            break;
        }

        if bytes[i] == b'/' {
            // `/>` 是自闭合；孤立的 `/` 直接跳过。
            if i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                self_closing = true;
                i += 2;
                break;
            }
            i += 1;
            continue;
        }

        // 属性名：读到空白 / `=` / `>` / `/` 为止。
        let name_start = i;
        while i < bytes.len()
            && !is_ws(bytes[i])
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if i == name_start {
            // 不可能是真字符，跳过以免死循环。
            i += 1;
            continue;
        }
        let attr_name = bytes[name_start..i]
            .iter()
            .map(|b| b.to_ascii_lowercase())
            .collect::<Vec<u8>>();
        let attr_name = String::from_utf8_lossy(&attr_name).into_owned();

        while i < bytes.len() && is_ws(bytes[i]) {
            i += 1;
        }

        let value = if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && is_ws(bytes[i]) {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let value_start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                let value = bytes[value_start..i].to_vec();
                if i < bytes.len() {
                    i += 1;
                }
                String::from_utf8_lossy(&value).into_owned()
            } else {
                // 无引号的值：读到空白或 `>` 为止（`/` 属于值的一部分，
                // 和浏览器一致，所以 `href=x/onerror=alert(1)` 是一个属性）。
                let value_start = i;
                while i < bytes.len() && !is_ws(bytes[i]) && bytes[i] != b'>' {
                    i += 1;
                }
                String::from_utf8_lossy(&bytes[value_start..i]).into_owned()
            }
        } else {
            String::new()
        };

        // 同名属性只保留第一个。
        if !attrs.iter().any(|(n, _)| n == &attr_name) {
            attrs.push((attr_name, value));
        }
    }

    Some((name, attrs, self_closing, i))
}

/// 跳过 `<!-- ... -->` / `<!DOCTYPE ...>` / `<![CDATA[...]]>` 之类，返回跳过的长度。
fn skip_bang(rest: &[u8]) -> usize {
    if rest.starts_with(b"<!--") {
        // 注释：浏览器在 `-->` 或 `--!>` 处结束，我们只认 `-->`。
        // 少认一种只会多删内容（安全方向），不会少删。
        return match find_bytes(rest, b"-->") {
            Some(index) => index + 3,
            None => rest.len(),
        };
    }
    if rest.starts_with(b"<![CDATA[") {
        return match find_bytes(rest, b"]]>") {
            Some(index) => index + 3,
            None => rest.len(),
        };
    }
    // DOCTYPE / 伪注释：丢弃到 `>`。
    skip_to_gt(rest)
}

/// 丢弃到 `>` 为止，返回跳过的长度（**含** `>`）。
fn skip_to_gt(bytes: &[u8]) -> usize {
    match memchr::memchr(b'>', bytes) {
        Some(index) => index + 1,
        None => bytes.len(),
    }
}

/// 找到字节串 `needle` 第一次出现的位置。
fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    memchr::memmem::find(haystack, needle)
}

/// 跳过整个元素（连内容一起删），返回结束后的偏移。
///
/// * `script` / `style` 是**原始文本**元素：内容里出现 `<` 不算标签，
///   只有 `</script` / `</style` 才结束它们——这正是浏览器的行为。
/// * 其余元素按普通标签计数：同名开始标签会加深一层。
/// * 找不到结束标签时一直删到文档末尾（浏览器的 raw-text 元素也是如此）。
fn skip_element(name: &str, bytes: &[u8], start: usize) -> usize {
    let raw_text = name == "script" || name == "style";
    // **void 元素**（<meta> / <link> / <input> / <base> / <embed> …）没有结束标签。
    // 之前不查这一点：找 `</meta>` 找不到就吞到输入结尾——而真实 HTML 邮件的
    // <head> 开头全是 <meta>，于是 <body> 的全部内容被一起吞掉
    // （真实 HTML 邮件头部常见大量 <meta> 空元素）。
    // void 元素只删标签本身，内容（其实没有）不存在。
    if VOID_TAGS.contains(&name) {
        return start;
    }
    let mut depth = 1usize;
    let mut i = start;

    while i < bytes.len() {
        let Some(offset) = memchr::memchr(b'<', &bytes[i..]) else {
            return bytes.len();
        };
        let lt = i + offset;
        let rest = &bytes[lt..];

        if rest.starts_with(b"<!--") {
            i = lt + skip_bang(rest);
            continue;
        }

        if rest.len() > 1 && rest[1] == b'/' {
            if let Some((tag_name, after)) = parse_tag_name(rest, 2)
                && tag_name == name
            {
                depth -= 1;
                if depth == 0 {
                    return lt + after + skip_to_gt(&rest[after..]);
                }
            }
            i = lt + 1;
            continue;
        }

        if let Some((tag_name, _)) = parse_tag_name(rest, 1)
            && tag_name == name
            && !raw_text
        {
            let self_closing = parse_start_tag(rest)
                .map(|(_, _, closing, _)| closing)
                .unwrap_or(false);
            if !self_closing {
                depth += 1;
            }
        }

        i = lt + 1;
    }

    bytes.len()
}

/// 判断一个 URL 是否用了允许的协议。
///
/// 规则：先去掉所有控制字符（浏览器解析 URL 时会去掉 TAB/LF/CR），
/// 再去掉首尾空白，然后看 `:` 之前的部分是不是 `http` / `https` / `mailto`。
///
/// 没有协议的相对地址也**不允许**：邮件正文里没有「基地址」，
/// 相对链接点了必然是坏的，不如直接去掉。
fn is_allowed_url(value: &str) -> bool {
    let cleaned: String = value.chars().filter(|c| !c.is_control()).collect();
    let cleaned = cleaned.trim();

    let Some(colon) = cleaned.find(':') else {
        return false;
    };
    let scheme = &cleaned[..colon];
    if scheme.is_empty() {
        return false;
    }
    let mut chars = scheme.chars();
    let first = chars.next().expect("非空");
    if !first.is_ascii_alphabetic() {
        return false;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.') {
        return false;
    }

    ALLOWED_SCHEMES.contains(&scheme.to_ascii_lowercase().as_str())
}

/// 判断是否是 HTML 空白字符。
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | b'\x0c')
}

/// 转义文本：`<` `>` 变成实体，`&` 只在**不是**合法实体引用时转义。
///
/// 合法的实体引用原样保留（`&lt;` 仍然是 `&lt;`），
/// 这样 `&lt;script&gt;` 在正文里显示成字面的 `<script>`，而不是被当成标签。
fn push_escaped_text(out: &mut String, text: &str) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    let mut chunk_start = 0usize;

    while i < bytes.len() {
        // 一下跳到下一个需要处理的字符（`<` `>` `&` 三选一）。
        match memchr::memchr3(b'<', b'>', b'&', &bytes[i..]) {
            Some(offset) => i += offset,
            None => break,
        }
        match bytes[i] {
            b'<' => {
                out.push_str(&text[chunk_start..i]);
                out.push_str("&lt;");
                i += 1;
                chunk_start = i;
            }
            b'>' => {
                out.push_str(&text[chunk_start..i]);
                out.push_str("&gt;");
                i += 1;
                chunk_start = i;
            }
            b'&' => match entity_len(&bytes[i..]) {
                // 合法实体：原样保留。
                Some(len) => i += len,
                None => {
                    out.push_str(&text[chunk_start..i]);
                    out.push_str("&amp;");
                    i += 1;
                    chunk_start = i;
                }
            },
            _ => i += 1,
        }
    }

    out.push_str(&text[chunk_start..]);
}

/// 转义属性值：把 `&` `<` `>` `"` 和控制字符处理掉。
///
/// 调用方传入的应当是**已经解码**过的值（见 [`decode_entities`]），
/// 这里重新编码，保证输出里不会出现能逃出引号的内容。
fn push_escaped_attr_value(out: &mut String, value: &str) {
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\u{0}'..='\u{1f}' | '\u{7f}' => {}
            _ => out.push(ch),
        }
    }
}

/// 如果 `bytes` 开头是一个合法的实体引用，返回它的长度。
fn entity_len(bytes: &[u8]) -> Option<usize> {
    if bytes.first() != Some(&b'&') {
        return None;
    }
    let body = &bytes[1..];

    if body.first() == Some(&b'#') {
        let hex = body.len() > 1 && (body[1] == b'x' || body[1] == b'X');
        let digits_start = if hex { 2 } else { 1 };
        let mut i = digits_start;
        while i < body.len() && body[i].is_ascii_digit() {
            i += 1;
        }
        if hex {
            while i < body.len() && body[i].is_ascii_hexdigit() {
                i += 1;
            }
        }
        if i == digits_start || i >= body.len() || body[i] != b';' {
            return None;
        }
        return Some(1 + i + 1);
    }

    let mut i = 0usize;
    while i < body.len() && body[i].is_ascii_alphanumeric() {
        i += 1;
    }
    if i == 0 || i >= body.len() || body[i] != b';' {
        return None;
    }
    // 名字最长 32 个字符（HTML5 的限制）。
    if i > 32 {
        return None;
    }
    Some(1 + i + 1)
}

/// 解码实体引用（数字实体 + 一小部分命名实体）。
///
/// 命名实体只认下面这些——覆盖了所有能用来拼出 `javascript:` 的那几个
/// （`colon` `Tab` `NewLine` …），剩下的不认只是显示成字面量。
fn decode_entities(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;

    while i < bytes.len() {
        // 没有 `&` 的整段直接搬过去：只有 `&` 才可能需要解码。
        let Some(offset) = memchr::memchr(b'&', &bytes[i..]) else {
            out.push_str(&text[i..]);
            break;
        };
        out.push_str(&text[i..i + offset]);
        i += offset;
        if let Some((replacement, len)) = decode_entity(&bytes[i..]) {
            out.push_str(&replacement);
            i += len;
            continue;
        }
        out.push('&');
        i += 1;
    }

    out
}

/// 解码单个实体引用，返回 `(替换文本, 长度)`。
fn decode_entity(bytes: &[u8]) -> Option<(String, usize)> {
    let body = &bytes[1..]; // 去掉 `&`

    if body.first() == Some(&b'#') {
        let hex = body.len() > 1 && (body[1] == b'x' || body[1] == b'X');
        let digits_start = if hex { 2 } else { 1 };
        let mut i = digits_start;
        while i < body.len()
            && (if hex {
                body[i].is_ascii_hexdigit()
            } else {
                body[i].is_ascii_digit()
            })
        {
            i += 1;
        }
        if i == digits_start || i >= body.len() || body[i] != b';' {
            return None;
        }
        let digits = std::str::from_utf8(&body[digits_start..i]).ok()?;
        let code = if hex {
            u32::from_str_radix(digits, 16).ok()?
        } else {
            digits.parse::<u32>().ok()?
        };
        let ch = char::from_u32(code)?;
        return Some((ch.to_string(), 1 + i + 1));
    }

    let mut i = 0usize;
    while i < body.len() && body[i].is_ascii_alphanumeric() {
        i += 1;
    }
    if i == 0 || i >= body.len() || body[i] != b';' {
        return None;
    }
    let name = std::str::from_utf8(&body[..i]).ok()?;
    let replacement = match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => "\u{a0}",
        "colon" => ":",
        "tab" | "Tab" => "\t",
        "newline" | "NewLine" => "\n",
        "sol" => "/",
        "lpar" => "(",
        "rpar" => ")",
        "semi" => ";",
        "num" => "#",
        "excl" => "!",
        "quest" => "?",
        "equals" => "=",
        "plus" => "+",
        "percnt" => "%",
        "commat" => "@",
        "dollar" => "$",
        "midast" => "*",
        "period" => ".",
        "comma" => ",",
        "verbar" => "|",
        "lowbar" => "_",
        _ => return None,
    };
    Some((replacement.to_string(), 1 + i + 1))
}

/// 仅允许 `http://` 或 `https://` URL（用于远程图片判断）。
fn is_http_url(value: &str) -> bool {
    let cleaned: String = value.chars().filter(|c| !c.is_control()).collect();
    let lower = cleaned.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 严格校验安全的内联位图 `data:image/*;base64,...` URI。
///
/// 仅放行常见光栅图片（明确拒绝 SVG 等可执行 XML），校验 base64 载荷并限制长度，
/// 防止借 `data:` 注入脚本或撑爆内存。
fn is_safe_inline_data_image_uri(value: &str) -> bool {
    const MAX_DATA_URI_LEN: usize = 3 * 1024 * 1024;
    if value.len() > MAX_DATA_URI_LEN {
        return false;
    }
    if value.bytes().any(|b| b.is_ascii_control()) {
        return false;
    }
    let Some((header, payload)) = value.split_once(',') else {
        return false;
    };
    let header_lower = header.trim().to_ascii_lowercase();
    let Some(mime_and_enc) = header_lower.strip_prefix("data:") else {
        return false;
    };
    let Some(mime) = mime_and_enc.strip_suffix(";base64") else {
        return false;
    };
    let allowed_mime = matches!(
        mime.trim(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/gif"
            | "image/webp"
            | "image/bmp"
            | "image/avif"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
            | "image/tiff"
    );
    if !allowed_mime {
        return false;
    }
    let mut non_ws = 0usize;
    for b in payload.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if !(b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) {
            return false;
        }
        non_ws += 1;
    }
    non_ws > 0
}

/// 校验安全的 HTML `class` 属性（仅放行标准标识符列表，限制总长度）。
fn sanitize_class_list(raw: &str) -> Option<String> {
    let mut tokens: Vec<&str> = Vec::new();
    let mut total_len = 0usize;
    for token in raw.split_ascii_whitespace() {
        if token.is_empty() || token.len() > 80 {
            continue;
        }
        if !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            continue;
        }
        if total_len + token.len() + 1 > 256 {
            break;
        }
        total_len += token.len() + 1;
        tokens.push(token);
    }
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

/// 校验安全的 HTML `id` 属性（仅放行标准标识符字符）。
fn sanitize_html_id(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 128 {
        return None;
    }
    if s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':' | b'.'))
    {
        Some(s.to_string())
    } else {
        None
    }
}

/// 将控制空白（`\r`/`\n`/`\t`）折叠为单个空格，方便跨行 CSS 声明与字体族统一校验。
fn collapse_ascii_ws(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut pending_space = false;
    for ch in raw.chars() {
        if matches!(ch, ' ' | '\t' | '\n' | '\r' | '\x0c') {
            pending_space = true;
            continue;
        }
        if pending_space && !out.is_empty() {
            out.push(' ');
        }
        pending_space = false;
        out.push(ch);
    }
    out
}

/// 校验安全的字体族名称（兼容中英文字体、跨行与逗号分隔回退，拒绝 CSS 注入）。
fn sanitize_font_family(raw: &str) -> Option<String> {
    let s = collapse_ascii_ws(raw);
    if s.is_empty() || s.len() > 512 {
        return None;
    }
    if has_dangerous_css_token(&s) {
        return None;
    }
    if s.chars()
        .any(|ch| ch.is_control() || matches!(ch, ';' | '{' | '}' | '<' | '>' | '\\' | '(' | ')'))
    {
        return None;
    }
    Some(s)
}

/// 在 `bytes[start..limit]` 中查找对应 `</style` 的起始索引，找不到时返回 `limit`。
fn find_style_close_start(bytes: &[u8], start: usize, limit: usize) -> usize {
    let mut i = start;
    while i < limit {
        let Some(offset) = memchr::memchr(b'<', &bytes[i..limit]) else {
            return limit;
        };
        let lt = i + offset;
        let rest = &bytes[lt..limit];
        if rest.len() > 2
            && rest[1] == b'/'
            && let Some((name, _)) = parse_tag_name(rest, 2)
            && name == "style"
        {
            return lt;
        }
        i = lt + 1;
    }
    limit
}

/// 消毒 `<style>` 样式表文本：
/// * 去除 CSS 注释与危险 `@import` / `@charset` / `@font-face` / `expression()` / `javascript:` / `position:fixed`；
/// * 保留标准规则与 `@media` / `@supports` / `@keyframes` / `@container`；
/// * 远程 `url(http...)` 受 `allow_remote_images` 门控并统计被拦截数量；
/// * 保证输出绝不包含 `<`，从根源杜绝 `</style>` 逃逸与 mXSS。
fn sanitize_stylesheet(
    css: &str,
    allow_remote_images: bool,
    blocked_remote_images: &mut usize,
) -> String {
    let stripped = strip_css_comments(css);
    let mut out = String::with_capacity(stripped.len().min(64 * 1024));
    sanitize_stylesheet_inner(
        &stripped,
        allow_remote_images,
        blocked_remote_images,
        &mut out,
        0,
    );
    // 纵深防线：绝不允许 `<` 出现在 `<style>` 内部。
    if out.contains('<') {
        out.replace('<', "")
    } else {
        out
    }
}

fn sanitize_stylesheet_inner(
    css: &str,
    allow_remote_images: bool,
    blocked_remote_images: &mut usize,
    out: &mut String,
    depth: u8,
) {
    const MAX_CSS_OUTPUT: usize = 256 * 1024;
    if depth > 6 || out.len() >= MAX_CSS_OUTPUT {
        return;
    }
    let bytes = css.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() && out.len() < MAX_CSS_OUTPUT {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b';') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }

        // `@` 规则：只放行安全的条件/动画块（@media / @supports / @container / @keyframes / @layer），
        // 封杀 @import / @charset / @namespace / @font-face / @page 等外部加载或宿主影响指令。
        if bytes[i] == b'@' {
            let prelude_start = i;
            while i < bytes.len() && bytes[i] != b'{' && bytes[i] != b';' {
                if bytes[i] == b'"' || bytes[i] == b'\'' {
                    i = skip_css_quoted(bytes, i);
                } else {
                    i += 1;
                }
            }
            let prelude = collapse_ascii_ws(&css[prelude_start..i]);
            if i >= bytes.len() {
                break;
            }
            if bytes[i] == b';' {
                i += 1;
                continue;
            }
            let body_start = i + 1;
            let block_end = skip_css_block(bytes, i);
            let body_end = block_end.saturating_sub(1).max(body_start);
            i = block_end;

            let lower_prelude = prelude.to_ascii_lowercase();
            let at_name = lower_prelude
                .split(|c: char| c.is_ascii_whitespace() || c == '(')
                .next()
                .unwrap_or("");
            if !is_safe_css_prelude(&prelude) {
                continue;
            }
            if matches!(at_name, "@media" | "@supports" | "@container" | "@layer") {
                let mut inner = String::new();
                sanitize_stylesheet_inner(
                    &css[body_start..body_end],
                    allow_remote_images,
                    blocked_remote_images,
                    &mut inner,
                    depth + 1,
                );
                if !inner.is_empty() {
                    out.push_str(&prelude);
                    out.push('{');
                    out.push_str(&inner);
                    out.push('}');
                }
            } else if matches!(at_name, "@keyframes" | "@-webkit-keyframes") {
                let mut inner = String::new();
                sanitize_keyframes_body(
                    &css[body_start..body_end],
                    allow_remote_images,
                    blocked_remote_images,
                    &mut inner,
                );
                if !inner.is_empty() {
                    out.push_str(&prelude);
                    out.push('{');
                    out.push_str(&inner);
                    out.push('}');
                }
            }
            continue;
        }

        // 普通规则：`selectors { declarations }`
        let sel_start = i;
        while i < bytes.len() && bytes[i] != b'{' && bytes[i] != b'}' {
            if bytes[i] == b'"' || bytes[i] == b'\'' {
                i = skip_css_quoted(bytes, i);
            } else {
                i += 1;
            }
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b'}' {
            i += 1;
            continue;
        }
        let raw_selectors = &css[sel_start..i];
        let decl_start = i + 1;
        let block_end = skip_css_block(bytes, i);
        let decl_end = block_end.saturating_sub(1).max(decl_start);
        let raw_decls = &css[decl_start..decl_end];
        i = block_end;

        let clean_selectors = sanitize_selector_list(raw_selectors);
        if clean_selectors.is_empty() {
            continue;
        }
        let clean_decls =
            sanitize_css_declarations(raw_decls, allow_remote_images, blocked_remote_images);
        if clean_decls.is_empty() {
            continue;
        }
        out.push_str(&clean_selectors);
        out.push('{');
        out.push_str(&clean_decls);
        out.push('}');
    }
}

fn sanitize_keyframes_body(
    body: &str,
    allow_remote_images: bool,
    blocked_remote_images: &mut usize,
    out: &mut String,
) {
    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let sel_start = i;
        while i < bytes.len() && bytes[i] != b'{' {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let stop = collapse_ascii_ws(&body[sel_start..i]);
        let decl_start = i + 1;
        let block_end = skip_css_block(bytes, i);
        let decl_end = block_end.saturating_sub(1).max(decl_start);
        i = block_end;

        if stop.is_empty()
            || stop.len() > 64
            || !stop
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'%' | b',' | b' ' | b'.'))
        {
            continue;
        }
        let clean_decls = sanitize_css_declarations(
            &body[decl_start..decl_end],
            allow_remote_images,
            blocked_remote_images,
        );
        if !clean_decls.is_empty() {
            out.push_str(&stop);
            out.push('{');
            out.push_str(&clean_decls);
            out.push('}');
        }
    }
}

fn is_safe_css_prelude(prelude: &str) -> bool {
    if prelude.is_empty() || prelude.len() > 512 {
        return false;
    }
    if prelude
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | '{' | '}' | ';'))
    {
        return false;
    }
    let lower = prelude.to_ascii_lowercase();
    !lower.contains("url(") && !has_dangerous_css_token(&lower)
}

fn sanitize_selector_list(raw: &str) -> String {
    let mut kept: Vec<String> = Vec::new();
    for sel in split_css_outside_quotes(raw, b',') {
        let cleaned = collapse_ascii_ws(sel);
        if is_safe_css_selector(&cleaned) {
            kept.push(cleaned);
        }
    }
    kept.join(",")
}

fn is_safe_css_selector(sel: &str) -> bool {
    if sel.is_empty() || sel.len() > 512 {
        return false;
    }
    if sel
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '{' | '}' | ';'))
    {
        return false;
    }
    let lower = sel.to_ascii_lowercase();
    if lower.contains("url(") || has_dangerous_css_token(&lower) {
        return false;
    }
    true
}

/// 按分隔符切分 CSS 片段（忽略引号与括号内部，防止 `url("data:image/png;base64,...")` 被 `;` 截断）。
fn split_css_outside_quotes(input: &str, sep: u8) -> Vec<&str> {
    let bytes = input.as_bytes();
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut paren_depth = 0usize;
    let mut bracket_depth = 0usize;

    while i < bytes.len() {
        match bytes[i] {
            b'"' | b'\'' => i = skip_css_quoted(bytes, i),
            b'(' => {
                paren_depth += 1;
                i += 1;
            }
            b')' => {
                paren_depth = paren_depth.saturating_sub(1);
                i += 1;
            }
            b'[' => {
                bracket_depth += 1;
                i += 1;
            }
            b']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                i += 1;
            }
            b if b == sep && paren_depth == 0 && bracket_depth == 0 => {
                out.push(&input[start..i]);
                i += 1;
                start = i;
            }
            _ => i += 1,
        }
    }
    if start <= input.len() {
        out.push(&input[start..]);
    }
    out
}

fn strip_css_comments(css: &str) -> String {
    let bytes = css.as_bytes();
    let mut out = String::with_capacity(css.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            out.push(' ');
        } else {
            let ch = css[i..].chars().next().expect("valid utf-8");
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn skip_css_quoted(bytes: &[u8], start: usize) -> usize {
    let quote = bytes[start];
    let mut i = start + 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i = (i + 2).min(bytes.len());
            continue;
        }
        if bytes[i] == quote {
            return i + 1;
        }
        i += 1;
    }
    bytes.len()
}

/// 从 `{` 位置开始，跳过整个配对的 `{ ... }` 块并返回结束 `}` 之后的索引。
fn skip_css_block(bytes: &[u8], open_brace: usize) -> usize {
    let mut depth = 0usize;
    let mut i = open_brace;
    while i < bytes.len() {
        match bytes[i] {
            b'"' | b'\'' => i = skip_css_quoted(bytes, i),
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                i += 1;
                if depth == 0 {
                    return i;
                }
            }
            _ => i += 1,
        }
    }
    bytes.len()
}

/// 检测危险 CSS 载荷（归一化移除反斜杠与空白，防止 `exp\ression(` / `java\script:` 等混淆绕过）。
fn has_dangerous_css_token(val: &str) -> bool {
    let normalized: String = val
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '\\' && !c.is_control())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    normalized.contains("expression(")
        || normalized.contains("javascript:")
        || normalized.contains("vbscript:")
        || normalized.contains("@import")
        || normalized.contains("behavior:")
        || normalized.contains("-moz-binding")
        || normalized.contains("-webkit-binding")
        || normalized.contains("</style")
}

/// 识别典型的 1×1 追踪像素（同时检查 HTML `width`/`height` 属性与内联 `style` 尺寸）。
fn is_tracking_pixel(attrs: &[(String, String)]) -> bool {
    let parse_attr_px = |name: &str| -> Option<f32> {
        let (_, raw) = attrs.iter().find(|(n, _)| n == name)?;
        let v = decode_entities(raw);
        let s = v
            .trim()
            .trim_end_matches("px")
            .trim_end_matches("PX")
            .trim();
        s.parse::<f32>().ok().filter(|n| n.is_finite() && *n >= 0.0)
    };
    if matches!((parse_attr_px("width"), parse_attr_px("height")), (Some(w), Some(h)) if w <= 1.0 && h <= 1.0)
    {
        return true;
    }

    if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style") {
        let decoded = decode_entities(raw_style);
        let mut sw: Option<f32> = None;
        let mut sh: Option<f32> = None;
        for decl in decoded.split(';') {
            let Some((p, v)) = decl.split_once(':') else {
                continue;
            };
            let prop = p.trim().to_ascii_lowercase();
            let clean = v
                .trim()
                .trim_end_matches("!important")
                .trim_end_matches("!IMPORTANT")
                .trim()
                .to_ascii_lowercase();
            let num = clean
                .strip_suffix("px")
                .unwrap_or(&clean)
                .trim()
                .parse::<f32>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 0.0);
            if prop == "width" {
                sw = num;
            } else if prop == "height" {
                sh = num;
            }
        }
        if matches!((sw, sh), (Some(w), Some(h)) if w <= 1.0 && h <= 1.0) {
            return true;
        }
    }

    false
}

/// 校验安全的 HTML 长度属性（`100`、`600px` → `600`、`100%`）。
fn sanitize_html_length(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 16 {
        return None;
    }
    if let Some(pct) = s.strip_suffix('%') {
        if !pct.is_empty() && pct.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return Some(s.to_string());
        }
        return None;
    }
    let digits = s
        .strip_suffix("px")
        .or_else(|| s.strip_suffix("PX"))
        .unwrap_or(s);
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        Some(digits.to_string())
    } else {
        None
    }
}

/// 校验安全的颜色值（`#fff`、`#1a2b3c`、`rgb(...)` 或纯英文颜色名）。
fn sanitize_color_value(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 48 {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.contains("url(") || has_dangerous_css_token(&lower) {
        return None;
    }
    if s.starts_with('#')
        && matches!(s.len(), 4 | 5 | 7 | 9)
        && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Some(s.to_string());
    }
    if s.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'(' | b')' | b',' | b'.' | b'%' | b' ' | b'/')
    }) {
        return Some(s.to_string());
    }
    None
}

/// 通用安全 CSS 属性白名单（覆盖全部现代邮件布局、排版、Flex/Grid、浮动、相对/绝对定位、背景与视觉属性）。
const SAFE_CSS_PROPS: &[&str] = &[
    // 盒模型与布局
    "display",
    "position",
    "top",
    "right",
    "bottom",
    "left",
    "inset",
    "z-index",
    "float",
    "clear",
    "visibility",
    "box-sizing",
    "overflow",
    "overflow-x",
    "overflow-y",
    "clip",
    "object-fit",
    "object-position",
    "aspect-ratio",
    "isolation",
    // 尺寸与间距
    "width",
    "min-width",
    "max-width",
    "height",
    "min-height",
    "max-height",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "margin-inline",
    "margin-inline-start",
    "margin-inline-end",
    "margin-block",
    "margin-block-start",
    "margin-block-end",
    "padding",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "padding-inline",
    "padding-inline-start",
    "padding-inline-end",
    "padding-block",
    "padding-block-start",
    "padding-block-end",
    // Flex 与 Grid
    "flex",
    "flex-basis",
    "flex-direction",
    "flex-flow",
    "flex-grow",
    "flex-shrink",
    "flex-wrap",
    "order",
    "justify-content",
    "justify-items",
    "justify-self",
    "align-content",
    "align-items",
    "align-self",
    "place-content",
    "place-items",
    "place-self",
    "gap",
    "row-gap",
    "column-gap",
    "grid",
    "grid-area",
    "grid-auto-columns",
    "grid-auto-flow",
    "grid-auto-rows",
    "grid-column",
    "grid-column-end",
    "grid-column-start",
    "grid-row",
    "grid-row-end",
    "grid-row-start",
    "grid-template",
    "grid-template-areas",
    "grid-template-columns",
    "grid-template-rows",
    // 文字与排版
    "color",
    "font",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "font-stretch",
    "font-feature-settings",
    "font-optical-sizing",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "text-align",
    "text-align-last",
    "text-decoration",
    "text-decoration-color",
    "text-decoration-line",
    "text-decoration-style",
    "text-decoration-thickness",
    "text-underline-offset",
    "text-indent",
    "text-transform",
    "text-overflow",
    "text-shadow",
    "text-wrap",
    "white-space",
    "word-break",
    "word-wrap",
    "overflow-wrap",
    "hyphens",
    "direction",
    "unicode-bidi",
    "writing-mode",
    "vertical-align",
    "tab-size",
    "quotes",
    // 表格与列表
    "table-layout",
    "border-collapse",
    "border-spacing",
    "caption-side",
    "empty-cells",
    "list-style",
    "list-style-type",
    "list-style-position",
    "list-style-image",
    // 背景与边框
    "background",
    "background-color",
    "background-image",
    "background-position",
    "background-position-x",
    "background-position-y",
    "background-size",
    "background-repeat",
    "background-origin",
    "background-clip",
    "background-attachment",
    "border",
    "border-top",
    "border-right",
    "border-bottom",
    "border-left",
    "border-color",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
    "border-width",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-style",
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
    "border-radius",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-left-radius",
    "border-bottom-right-radius",
    "border-image",
    "border-image-source",
    "outline",
    "outline-color",
    "outline-offset",
    "outline-style",
    "outline-width",
    // 视觉与多列
    "opacity",
    "box-shadow",
    "transform",
    "transform-origin",
    "mix-blend-mode",
    "filter",
    "columns",
    "column-count",
    "column-width",
    "column-gap",
    "column-rule",
    "column-rule-color",
    "column-rule-style",
    "column-rule-width",
    "color-scheme",
    "accent-color",
    "cursor",
    "-webkit-text-size-adjust",
    "-ms-text-size-adjust",
    "-webkit-font-smoothing",
    "-moz-osx-font-smoothing",
    "-webkit-border-radius",
    "-moz-border-radius",
    "-webkit-box-sizing",
    "-moz-box-sizing",
    "mso-table-lspace",
    "mso-table-rspace",
];

/// 按原始声明顺序安全过滤 CSS 声明块（同时用于行内 `style` 与 `<style>` 规则块）。
fn sanitize_css_declarations(
    raw: &str,
    allow_remote_images: bool,
    blocked_remote_images: &mut usize,
) -> String {
    let mut kept: Vec<String> = Vec::new();

    for decl in split_css_outside_quotes(raw, b';') {
        let Some((raw_prop, raw_val)) = decl.split_once(':') else {
            continue;
        };
        let prop = raw_prop.trim().to_ascii_lowercase();
        if prop.is_empty() || prop.contains('\\') || !SAFE_CSS_PROPS.contains(&prop.as_str()) {
            continue;
        }
        let val = collapse_ascii_ws(raw_val);
        if val.is_empty() || val.len() > 4096 {
            continue;
        }
        if val.contains('<') || val.chars().any(|c| c.is_control()) {
            continue;
        }
        if has_dangerous_css_token(&val) {
            continue;
        }

        // `position`：允许在沙箱 iframe 内使用 static/relative/absolute/sticky，封杀 `fixed` 覆盖。
        if prop == "position" {
            let clean_pos = val
                .to_ascii_lowercase()
                .trim_end_matches("!important")
                .trim()
                .to_string();
            if !matches!(
                clean_pos.as_str(),
                "static" | "relative" | "absolute" | "sticky" | "inherit" | "initial" | "unset"
            ) {
                continue;
            }
            kept.push(format!("{prop}:{val}"));
            continue;
        }

        if prop == "font-family" {
            let (base, important) = strip_important(&val);
            if let Some(safe) = sanitize_font_family(base) {
                if important {
                    kept.push(format!("{prop}:{safe} !important"));
                } else {
                    kept.push(format!("{prop}:{safe}"));
                }
            }
            continue;
        }

        // 支持带图片 URL 的背景/列表/边框属性：按 `allow_remote_images` 门控并保留纯色兜底。
        if matches!(
            prop.as_str(),
            "background"
                | "background-image"
                | "list-style"
                | "list-style-image"
                | "border-image"
                | "border-image-source"
        ) {
            if let Some((out_prop, out_val)) = sanitize_url_bearing_css_prop(
                &prop,
                &val,
                allow_remote_images,
                blocked_remote_images,
            ) {
                kept.push(format!("{out_prop}:{out_val}"));
            }
            continue;
        }

        // 其余属性一律不允许夹带 `url(...)` 或 `data:`。
        let lower_compact: String = val
            .chars()
            .filter(|c| !c.is_ascii_whitespace() && *c != '\\')
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if lower_compact.contains("url(") || lower_compact.contains("data:") {
            continue;
        }

        kept.push(format!("{prop}:{val}"));
    }

    kept.join(";")
}

fn strip_important(val: &str) -> (&str, bool) {
    let trimmed = val.trim();
    if trimmed.len() >= 10 && trimmed[trimmed.len() - 10..].eq_ignore_ascii_case("!important") {
        (trimmed[..trimmed.len() - 10].trim_end(), true)
    } else {
        (trimmed, false)
    }
}

/// 消毒允许包含 `url(...)` 的 CSS 属性（`background`、`background-image` 等）。
///
/// * 安全位图 `data:image/*;base64,...` 始终放行；
/// * 远程 `http(s)` 图片仅在 `allow_remote_images == true` 时放行，否则拦截并计数，同时保留 `background` 中的兜底纯色。
fn sanitize_url_bearing_css_prop(
    prop: &str,
    val: &str,
    allow_remote_images: bool,
    blocked_remote_images: &mut usize,
) -> Option<(String, String)> {
    let lower_compact: String = val
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '\\')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if !lower_compact.contains("url(") {
        if lower_compact.contains("data:") {
            return None;
        }
        return Some((prop.to_string(), val.to_string()));
    }

    // 扫描并逐个校验 `url(...)` 片段。
    let (base, important) = strip_important(val);
    let mut rebuilt = String::with_capacity(base.len());
    let mut rest = base;
    let mut stripped_any_url = false;

    while let Some(url_pos) = find_css_url_start(rest) {
        rebuilt.push_str(&rest[..url_pos]);
        let after_fn = &rest[url_pos + 4..];
        let (inner, consumed) = parse_css_url_arg(after_fn)?;
        rest = &after_fn[consumed..];

        let candidate = inner.trim();
        if is_safe_inline_data_image_uri(candidate)
            || (is_http_url(candidate) && allow_remote_images)
        {
            rebuilt.push_str("url(\"");
            for ch in candidate.chars() {
                if !matches!(ch, '"' | '\'' | '\\' | '<' | '>') && !ch.is_control() {
                    rebuilt.push(ch);
                }
            }
            rebuilt.push_str("\")");
        } else {
            if is_http_url(candidate) {
                *blocked_remote_images += 1;
            }
            stripped_any_url = true;
        }
    }
    rebuilt.push_str(rest);

    if stripped_any_url {
        if prop == "background" {
            let fallback = extract_safe_background_color(base)?;
            let out_val = if important {
                format!("{fallback} !important")
            } else {
                fallback
            };
            return Some(("background-color".to_string(), out_val));
        }
        return None;
    }

    let cleaned = rebuilt.trim();
    if cleaned.is_empty() {
        None
    } else if important {
        Some((prop.to_string(), format!("{cleaned} !important")))
    } else {
        Some((prop.to_string(), cleaned.to_string()))
    }
}

fn find_css_url_start(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    (0..=bytes.len() - 4).find(|&i| {
        bytes[i].eq_ignore_ascii_case(&b'u')
            && bytes[i + 1].eq_ignore_ascii_case(&b'r')
            && bytes[i + 2].eq_ignore_ascii_case(&b'l')
            && bytes[i + 3] == b'('
    })
}

fn parse_css_url_arg(after_open_paren: &str) -> Option<(String, usize)> {
    let bytes = after_open_paren.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b'"' || bytes[i] == b'\'' {
        let quote = bytes[i];
        i += 1;
        let start = i;
        while i < bytes.len() && bytes[i] != quote {
            if bytes[i] == b'\\' {
                return None;
            }
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let inner = after_open_paren[start..i].to_string();
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b')' {
            return None;
        }
        Some((inner, i + 1))
    } else {
        let start = i;
        while i < bytes.len() && bytes[i] != b')' {
            if matches!(bytes[i], b'"' | b'\'' | b'\\' | b'(') {
                return None;
            }
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let inner = after_open_paren[start..i].trim().to_string();
        Some((inner, i + 1))
    }
}

/// 从 `background` 简写中安全提取纯色值（支持 `#hex`、`rgb(...)`、`rgba(...)` 与常见颜色关键字），
/// 供远程图片被拦截时做纯色兜底。
fn extract_safe_background_color(raw: &str) -> Option<String> {
    let (clean, _) = strip_important(raw);
    if clean.is_empty() {
        return None;
    }
    for token in clean.split_ascii_whitespace() {
        let t_low = token.to_ascii_lowercase();
        if t_low.starts_with('#') && sanitize_color_value(token).is_some() {
            return Some(token.to_string());
        }
        if (t_low.starts_with("rgb(") || t_low.starts_with("rgba("))
            && token.ends_with(')')
            && let Some(c) = sanitize_color_value(token)
        {
            return Some(c);
        }
        if matches!(
            t_low.as_str(),
            "white" | "black" | "transparent" | "red" | "blue" | "green" | "gray" | "grey"
        ) {
            return Some(t_low);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── 攻击样本 ────────────────────────────────────────────────────────

    #[test]
    fn removes_script_element_with_its_content() {
        let out = sanitize_html("<p>ok</p><script>alert(1)</script>");
        assert!(!out.contains("script"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert_eq!(out, "<p>ok</p>");
    }

    #[test]
    fn removes_script_regardless_of_case() {
        let out = sanitize_html("<ScRiPt>alert(1)</ScRiPt><p>ok</p>");
        assert!(!out.to_lowercase().contains("script"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert!(out.contains("<p>ok</p>"), "{out}");
    }

    #[test]
    fn removes_img_with_tracking_pixel_and_event_handler() {
        let out = sanitize_html(r#"<img src=x onerror=alert(1)>"#);
        assert!(!out.contains("img"), "{out}");
        assert!(!out.contains("onerror"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert_eq!(out, "");
    }

    #[test]
    fn removes_iframe_with_content() {
        let out = sanitize_html(r#"<iframe src="https://evil.example/"></iframe>"#);
        assert!(!out.contains("iframe"), "{out}");
        assert!(!out.contains("evil.example"), "{out}");
    }

    #[test]
    fn removes_svg_with_content() {
        let out = sanitize_html(r#"<svg onload=alert(1)><circle/></svg><p>ok</p>"#);
        assert!(!out.contains("svg"), "{out}");
        assert!(!out.contains("onload"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert!(out.contains("<p>ok</p>"), "{out}");
    }

    #[test]
    fn removes_math_mglyph_style_bypass_payload() {
        // 经典 mXSS 载荷：<math><mtext><table><mglyph><style><!--</style>
        //              <img title="--><img src=1 onerror=alert(1)>">
        let payload = r#"<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">"#;
        let out = sanitize_html(payload);
        assert!(!out.contains("onerror"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert!(!out.contains("<math"), "{out}");
        assert!(!out.contains("<style"), "{out}");
    }

    #[test]
    fn strips_javascript_url_but_keeps_link_text() {
        let out = sanitize_html(r#"<a href="javascript:alert(1)">click</a>"#);
        assert!(!out.contains("javascript"), "{out}");
        // 链接文字与链接本身保留（只是去掉了危险的 href）。
        assert!(out.contains("click"), "{out}");
        assert!(out.contains("<a>"), "{out}");
    }

    #[test]
    fn strips_vbscript_and_data_urls() {
        for payload in [
            r#"<a href="vbscript:msgbox(1)">x</a>"#,
            r#"<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>"#,
            r#"<a href="data:text/html,<script>alert(1)</script>">x</a>"#,
        ] {
            let out = sanitize_html(payload);
            assert!(!out.contains("vbscript"), "{out}");
            assert!(!out.contains("data:"), "{out}");
            assert!(!out.contains("script"), "{out}");
            assert!(out.contains("x"), "{out}");
        }
    }

    #[test]
    fn strips_javascript_url_with_whitespace_and_entities() {
        // 大小写混写 + 前导空白 + 实体编码的 TAB。
        for payload in [
            r#"<a href="  JAVASCRIPT:alert(1)">x</a>"#,
            r#"<a href="jav&#x09;ascript:alert(1)">x</a>"#,
            r#"<a href="java&Tab;script:alert(1)">x</a>"#,
            r#"<a href="jav&NewLine;ascript:alert(1)">x</a>"#,
            r#"<a href="&#106;avascript:alert(1)">x</a>"#,
        ] {
            let out = sanitize_html(payload);
            assert!(!out.to_lowercase().contains("javascript:"), "{out}");
            assert!(!out.contains("alert"), "{out}");
        }
    }

    #[test]
    fn strips_event_handler_attributes() {
        let out = sanitize_html(
            r#"<div onclick="alert(1)" onmouseover=alert(2) class="x" id="y">t</div>"#,
        );
        assert!(!out.contains("onclick"), "{out}");
        assert!(!out.contains("onmouseover"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert!(!out.contains("class"), "{out}");
        assert!(!out.contains("id="), "{out}");
        // 标签和文字保留。
        assert!(out.contains("<div>t</div>"), "{out}");
    }

    #[test]
    fn strips_style_attribute_but_keeps_element() {
        let out = sanitize_html(
            r#"<div style="position:fixed;top:0;left:0;width:100%;height:100%">x</div>"#,
        );
        assert!(!out.contains("style"), "{out}");
        assert!(!out.contains("position"), "{out}");
        assert_eq!(out, "<div>x</div>");
    }

    #[test]
    fn handles_unquoted_attributes() {
        let out = sanitize_html("<a href=javascript:alert(1) onclick=alert(2)>x</a>");
        assert!(!out.contains("javascript"), "{out}");
        assert!(!out.contains("onclick"), "{out}");
        assert!(out.contains("x"), "{out}");
    }

    #[test]
    fn removes_style_element_and_form_controls() {
        let out = sanitize_html(
            r#"<style>body{background:url(javascript:alert(1))}</style><form action="/x"><input name="a"><button>go</button></form><p>ok</p>"#,
        );
        assert!(!out.contains("style"), "{out}");
        assert!(!out.contains("javascript"), "{out}");
        assert!(!out.contains("<form"), "{out}");
        assert!(!out.contains("<input"), "{out}");
        assert!(!out.contains("<button"), "{out}");
        assert!(out.contains("<p>ok</p>"), "{out}");
    }

    #[test]
    fn removes_html_comments() {
        let out = sanitize_html("<!-- <script>alert(1)</script> --><p>ok</p>");
        assert!(!out.contains("alert"), "{out}");
        assert!(!out.contains("script"), "{out}");
        assert_eq!(out, "<p>ok</p>");
    }

    #[test]
    fn treats_entities_as_text_not_tags() {
        // `&lt;script&gt;` 只是文本，不能被当成标签执行。
        let out = sanitize_html("&lt;script&gt;alert(1)&lt;/script&gt;");
        assert!(!out.contains("<script"), "{out}");
        assert!(out.contains("&lt;script&gt;"), "{out}");
    }

    #[test]
    fn removes_template_and_noscript_content() {
        let out = sanitize_html(
            "<template><img src=x onerror=alert(1)></template><noscript><p>x</p></noscript>",
        );
        assert!(!out.contains("onerror"), "{out}");
        assert!(!out.contains("template"), "{out}");
        assert!(!out.contains("noscript"), "{out}");
    }

    /// **回归**（2026-12-08）：void 元素（meta/link/input/base）出现在输入
    /// **开头**时，`skip_element` 找不到结束标签就把后面全部吞掉——
    /// 真实邮件的 <head> 全是 <meta>，整封邮件被吞成空白。
    #[test]
    fn void_elements_at_start_must_not_swallow_following_content() {
        let input = r#"<html><head><meta content="address=no" name="format-detection">
<meta http-equiv="content-type"></head><body><div><p>正文第一段</p><p>正文第二段</p></div></body></html>"#;
        let out = sanitize_html(input);
        assert!(out.contains("正文第一段"), "正文被吞掉了: {out:?}");
        assert!(out.contains("正文第二段"));
        assert!(!out.contains("meta"), "meta 标签本身不该出现");
        assert!(!out.contains("format-detection"));
    }

    #[test]
    fn removes_object_embed_applet_and_base_link_meta() {
        let out = sanitize_html(
            r#"<object data="x.swf"></object><embed src="x"><applet code="x"></applet><base href="http://evil.example/"><link rel="stylesheet" href="http://evil.example/x.css"><meta http-equiv="refresh" content="0;url=http://evil.example/">"#,
        );
        for tag in ["object", "embed", "applet", "base", "link", "meta"] {
            assert!(!out.contains(&format!("<{tag}")), "{out}");
        }
        assert!(!out.contains("evil.example"), "{out}");
    }

    #[test]
    fn drops_every_tag_from_the_drop_list() {
        // DROP_WITH_CONTENT 里的标签必须一个都不剩（连内容一起删）。
        for tag in DROP_WITH_CONTENT {
            let payload = format!("<{tag}>PAYLOAD</{tag}>");
            let out = sanitize_html(&payload);
            assert!(!out.to_lowercase().contains(&tag.to_lowercase()), "{out}");
            // 空元素（`embed` / `input` / `meta` …）本来就没有内容，
            // 只需要标签消失；其它标签必须连内容一起删。
            if !VOID_TAGS.contains(tag) {
                assert!(!out.contains("PAYLOAD"), "{tag} 的内容没有被删掉：{out}");
            }
        }
    }

    #[test]
    fn fixes_mismatched_tags() {
        let out = sanitize_html("<b><i>x</b></i>");
        // 输出必须良构：两个标签都闭合，且顺序正确。
        assert_eq!(out, "<b><i>x</i></b>");
    }

    #[test]
    fn drops_stray_end_tags() {
        let out = sanitize_html("</div></p>text");
        assert_eq!(out, "text");
    }

    #[test]
    fn closes_unclosed_elements_at_the_end() {
        let out = sanitize_html("<div><p>x");
        assert_eq!(out, "<div><p>x</p></div>");
    }

    // ── 良性样本 ────────────────────────────────────────────────────────

    #[test]
    fn keeps_paragraph_and_inline_formatting() {
        let out = sanitize_html("<p>Hello <b>world</b> and <i>others</i></p>");
        assert_eq!(out, "<p>Hello <b>world</b> and <i>others</i></p>");
    }

    #[test]
    fn keeps_lists() {
        let out = sanitize_html("<ul><li>a</li><li>b</li></ul><ol start=\"3\"><li>c</li></ol>");
        assert!(out.contains("<ul>"), "{out}");
        assert!(out.contains("<li>a</li>"), "{out}");
        assert!(out.contains("<ol start=\"3\">"), "{out}");
    }

    #[test]
    fn keeps_tables_with_spans() {
        let out = sanitize_html(
            r#"<table><thead><tr><th colspan="2">h</th></tr></thead><tbody><tr><td rowspan="2">1</td><td>2</td></tr></tbody></table>"#,
        );
        assert!(out.contains("<table>"), "{out}");
        assert!(out.contains("<thead>"), "{out}");
        assert!(out.contains(r#"<th colspan="2">h</th>"#), "{out}");
        assert!(out.contains(r#"<td rowspan="2">1</td>"#), "{out}");
        assert!(out.contains("<td>2</td>"), "{out}");
    }

    #[test]
    fn keeps_safe_links_with_title() {
        let out =
            sanitize_html(r#"<a href="https://example.com/x?a=1&amp;b=2" title="t">link</a>"#);
        assert!(
            out.contains(r#"href="https://example.com/x?a=1&amp;b=2""#),
            "{out}"
        );
        assert!(out.contains(r#"title="t""#), "{out}");
        assert!(out.contains(">link</a>"), "{out}");
    }

    #[test]
    fn keeps_mailto_links() {
        let out = sanitize_html(r#"<a href="mailto:a@b.com">mail</a>"#);
        assert!(out.contains(r#"href="mailto:a@b.com""#), "{out}");
    }

    #[test]
    fn keeps_blockquote_pre_code_and_headings() {
        let out = sanitize_html("<h1>T</h1><blockquote><pre><code>x=1</code></pre></blockquote>");
        assert!(out.contains("<h1>T</h1>"), "{out}");
        assert!(out.contains("<blockquote>"), "{out}");
        assert!(out.contains("<pre><code>x=1</code></pre>"), "{out}");
    }

    #[test]
    fn drops_xml_and_title_content() {
        let input = "<html><head><title>Hidden Title</title><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></head><body><p>正文</p></body></html>";
        let out = sanitize_html(input);
        assert!(!out.contains("Hidden Title"), "{out}");
        assert!(!out.contains("96"), "{out}");
        assert!(out.contains("<p>正文</p>"), "{out}");
    }

    #[test]
    fn display_mode_keeps_safe_styles_and_gates_remote_images_and_css_urls() {
        let input = concat!(
            r##"<div style="display:none;max-height:0;overflow:hidden">重复预读摘要</div>"##,
            r##"<table width="600" align="center" bgcolor="#f8fafc"><tr>"##,
            r##"<td style="padding:16px;color:#1f2937;position:fixed;background-image:url(https://evil.example/bg.png)">"##,
            r##"<img src="https://cdn.example/logo.png" alt="Logo" width="120">"##,
            r##"<img src="https://tracker.example/p.gif" width="1" height="1">"##,
            r##"<img src="https://tracker.example/s.gif" style="border:0;width:1px;height:1px;">"##,
            r##"<p>你好世界</p></td></tr></table>"##
        );

        // 默认关闭远程图片：拦截 <img> 与 CSS background-image 共 2 处远程资源（忽略 1×1 追踪像素），绝不泄露远程 URL
        let blocked = sanitize_html_for_display(input, false);
        assert_eq!(blocked.blocked_remote_images, 2);
        assert!(
            blocked.html.contains("display:none"),
            "内联隐藏样式交由浏览器 CSS 引擎原生隐藏: {}",
            blocked.html
        );
        assert!(!blocked.html.contains("position:fixed"), "{}", blocked.html);
        assert!(!blocked.html.contains("evil.example"), "{}", blocked.html);
        assert!(!blocked.html.contains("cdn.example"), "{}", blocked.html);
        assert!(
            !blocked.html.contains("tracker.example"),
            "{}",
            blocked.html
        );
        assert!(blocked.html.contains("padding:16px"), "{}", blocked.html);
        assert!(blocked.html.contains("color:#1f2937"), "{}", blocked.html);
        assert!(blocked.html.contains("你好世界"), "{}", blocked.html);

        // 显式放行远程图片：安全输出正常图片与远程背景图，依然丢弃 1×1 追踪像素（含 style 像素）与 position:fixed
        let allowed = sanitize_html_for_display(input, true);
        assert_eq!(allowed.blocked_remote_images, 0);
        assert!(
            allowed
                .html
                .contains(r#"<img src="https://cdn.example/logo.png" referrerpolicy="no-referrer" loading="lazy" alt="Logo" width="120">"#),
            "{}",
            allowed.html
        );
        assert!(
            allowed
                .html
                .contains(r#"background-image:url(&quot;https://evil.example/bg.png&quot;)"#),
            "{}",
            allowed.html
        );
        assert!(
            !allowed.html.contains("tracker.example"),
            "{}",
            allowed.html
        );
        assert!(!allowed.html.contains("position:fixed"), "{}", allowed.html);
    }

    #[test]
    fn display_mode_preserves_original_table_geometry_for_iframe_autofit() {
        // 新通用引擎不再在消毒层篡改固定表格宽度，而是原样保留，交由沙箱 iframe 的响应式与等比缩放处理。
        let input = concat!(
            r#"<table width="100%"><tr><td>"#,
            r#"<table width="780"><tr><td style="width:780px;min-width:780px">"#,
            r#"<h2>活动通知</h2>"#,
            r#"<p>正文内容</p>"#,
            r#"<p style="text-align:right"><a href="https://example.com">查看活动</a></p>"#,
            r#"</td></tr></table>"#,
            r#"</td></tr></table>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(res.html.contains(r#"width="780""#), "{}", res.html);
        assert!(res.html.contains("min-width:780px"), "{}", res.html);
        assert!(res.html.contains("查看活动"), "{}", res.html);
    }

    #[test]
    fn display_mode_preserves_sanitized_style_blocks_media_queries_and_classes() {
        // 响应式邮件的多段 <style>、@media 与 class/id 完整消毒保留，交由 iframe 浏览器按实际视口宽渲染。
        let input = concat!(
            r#"<html><head>"#,
            r#"<style>@import url(https://evil.example/x.css); @media screen and (max-width: 600px) { .desktop-row { display: none !important; } }</style>"#,
            r#"<style>.ntes-edm-desktop { display: none; } div.ntes-edm-desktop { display: block !important; } div.ntes-edm-mobile { display: none !important; }</style>"#,
            r#"<style>.edm-btn-webmail { display: block !important; } .edm-btn-desktop { display: none !important; }</style>"#,
            r##"</head><body bgcolor="#ffffff">"##,
            r#"<!--[if mso | IE]><style>.mso-only{color:red}</style><![endif]-->"#,
            r#"<div class="ntes-edm-desktop desktop-row">"#,
            r#"  <p>您的账号刚刚登录</p>"#,
            r#"  <a class="edm-btn-webmail" href="https://reg.163.com/sec">查看安全活动</a>"#,
            r#"</div>"#,
            r#"<div class="ntes-edm-mobile" style="display:none"><p>移动端副本</p></div>"#,
            r#"</body></html>"#,
        );

        let res = sanitize_html_for_display(input, false);
        assert!(!res.html.contains("@import"), "{}", res.html);
        assert!(!res.html.contains("evil.example"), "{}", res.html);
        assert!(
            !res.html.contains("mso-only"),
            "MSO 条件注释应跳过: {}",
            res.html
        );
        assert!(
            res.html.contains("@media screen and (max-width: 600px)"),
            "应保留 @media 响应式查询: {}",
            res.html
        );
        assert!(
            res.html.contains(r#"class="ntes-edm-desktop desktop-row""#),
            "应保留安全 class 供 <style> 命中: {}",
            res.html
        );
        assert!(
            res.html.contains(r#"class="smail-email-body""#)
                && res.html.contains("background-color:#ffffff"),
            "应保留 body 画布底色: {}",
            res.html
        );
    }

    #[test]
    fn display_mode_sanitizes_style_block_rules_and_strips_dangerous_css() {
        let input = concat!(
            r##"<style>"##,
            r##"  p { margin: 0 0 8px; color: #334155; }"##,
            r##"  .card { background: #f6f8f9; border-radius: 8px; padding: 16px; display: flex; justify-content: center; position: fixed; }"##,
            r##"  a.cta { background: #2563eb; color: #ffffff; height: 40px; background-image: url(https://evil.example/bg.png); }"##,
            r##"  .xss { width: expression(alert(1)); background: url(javascript:alert(1)); }"##,
            r##"  /* </style><script>alert(1)</script> */"##,
            r##"</style>"##,
            r##"<div class="card"><p style="color:#0f172a">正文</p><a class="cta" href="https://example.com">立即查看</a></div>"##,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(res.html.contains("<style>"), "{}", res.html);
        assert!(res.html.contains("background:#f6f8f9"), "{}", res.html);
        assert!(res.html.contains("border-radius:8px"), "{}", res.html);
        assert!(res.html.contains("display:flex"), "{}", res.html);
        assert!(res.html.contains("justify-content:center"), "{}", res.html);
        assert!(res.html.contains("background:#2563eb"), "{}", res.html);
        assert!(res.html.contains("height:40px"), "{}", res.html);
        assert!(res.html.contains("color:#0f172a"), "{}", res.html);
        assert!(!res.html.contains("position:fixed"), "{}", res.html);
        assert!(!res.html.contains("expression"), "{}", res.html);
        assert!(!res.html.contains("javascript"), "{}", res.html);
        assert!(!res.html.contains("<script"), "{}", res.html);
        assert!(!res.html.contains("evil.example"), "{}", res.html);
        assert_eq!(res.blocked_remote_images, 1);
    }

    #[test]
    fn display_mode_preserves_safe_inline_data_images_and_blocks_svg_or_html() {
        let input = concat!(
            r#"<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="品牌Logo" width="180" height="40"></p>"#,
            r#"<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg">"#,
            r#"<img src="data:text/html;base64,PHNjcmlwdD4=" alt="html">"#,
            r#"<img src="https://remote.example/banner.png" alt="remote">"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(
            res.html
                .contains(r#"src="data:image/png;base64,iVBORw0KGgo=""#),
            "{}",
            res.html
        );
        assert!(res.html.contains(r#"alt="品牌Logo""#), "{}", res.html);
        assert!(res.html.contains(r#"width="180""#), "{}", res.html);
        assert!(!res.html.contains("svg+xml"), "{}", res.html);
        assert!(!res.html.contains("text/html"), "{}", res.html);
        assert!(!res.html.contains("remote.example"), "{}", res.html);
        assert_eq!(res.blocked_remote_images, 1, "只应统计远程图片");
    }

    #[test]
    fn display_mode_preserves_safe_font_tag_and_font_family() {
        let input = concat!(
            r#"<p style="font-family:'KaiTi', serif; font-size:18px">祝工作顺利</p>"#,
            r##"<font color="#666666" face="Microsoft YaHei" size="2">项目管理部</font>"##,
            r#"<p style="font-family:url(https://evil.example/f.woff)">危险字体</p>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(
            res.html.contains("font-family:'KaiTi', serif"),
            "{}",
            res.html
        );
        assert!(
            res.html.contains(
                r##"<font color="#666666" face="Microsoft YaHei" size="2">项目管理部</font>"##
            ),
            "{}",
            res.html
        );
        assert!(!res.html.contains("evil.example"), "{}", res.html);
    }

    #[test]
    fn display_mode_preserves_table_border_and_shorthand_background_fallback_color() {
        let input = r##"<table border="1" cellpadding="8" style="background: #f8fafc url(https://evil.example/bg.png) no-repeat center"><tr><td>数据</td></tr></table>"##;
        let res = sanitize_html_for_display(input, false);
        assert!(res.html.contains(r#"border="1""#), "{}", res.html);
        assert!(res.html.contains(r#"cellpadding="8""#), "{}", res.html);
        assert!(
            res.html.contains("background-color:#f8fafc"),
            "{}",
            res.html
        );
        assert!(!res.html.contains("evil.example"), "{}", res.html);
    }

    #[test]
    fn display_mode_preserves_modern_css_layout_and_blocks_style_tracker() {
        // 覆盖现代通知类富文本邮件的通用 CSS 特性：
        // - 跨行 font-family、float:right、position:relative、top、z-index、object-fit:cover；
        // - background:url(...) no-repeat center / cover 头像；
        // - font-size:14px !important 后跟 font-size:12px 保持声明顺序；
        // - style="border:0;width:1px;height:1px;" 追踪像素被彻底剔除；
        // - HTML width="44px" 归一化为标准 width="44"。
        let input = concat!(
            r#"<style>@media all and (max-width: 480px){*[class].ib_t{min-width:100%!important}}.d_mb_show{display:none}</style>"#,
            r##"<body dir="ltr" bgcolor="#ffffff">"##,
            r#"<table align="center" width="394px"><tr>"#,
            "<td style=\"font-family:Brand Sans, Helvetica,\n    Arial, sans-serif;font-size:38px;\">最新动态通知</td>",
            r#"<td valign="top" style="float:right;"><div style="height:44px;width:44px;border-radius:50%;background:url(https://cdn.example/avatar.jpg) no-repeat center / cover;"></div></td>"#,
            r#"</tr></table>"#,
            r#"<div style="position:relative;height:44px;text-align:center"><img width="44px" height="44px" src="https://cdn.example/avatar.jpg" style="border:0;border-radius:50%;object-fit:cover;top:0;z-index:1;"></div>"#,
            r#"<span style="font-size:14px !important;font-size:12px;">查看详情</span>"#,
            r#"<img src="https://tracker.example/open_log.gif?mid=1" style="border:0;width:1px;height:1px;" />"#,
            r#"</body>"#,
        );
        let allowed = sanitize_html_for_display(input, true);
        assert_eq!(allowed.blocked_remote_images, 0);
        assert!(allowed.html.contains("float:right"), "{}", allowed.html);
        assert!(
            allowed.html.contains("position:relative"),
            "{}",
            allowed.html
        );
        assert!(
            allowed.html.contains("object-fit:cover"),
            "{}",
            allowed.html
        );
        assert!(allowed.html.contains("z-index:1"), "{}", allowed.html);
        assert!(
            allowed
                .html
                .contains("font-family:Brand Sans, Helvetica, Arial, sans-serif"),
            "{}",
            allowed.html
        );
        assert!(
            allowed
                .html
                .contains(r#"background:url(&quot;https://cdn.example/avatar.jpg&quot;) no-repeat center / cover"#),
            "{}",
            allowed.html
        );
        assert!(
            allowed.html.contains(r#"width="44" height="44""#),
            "{}",
            allowed.html
        );
        assert!(
            allowed
                .html
                .contains("font-size:14px !important;font-size:12px"),
            "{}",
            allowed.html
        );
        assert!(
            !allowed.html.contains("open_log"),
            "1×1 追踪像素绝不可保留: {}",
            allowed.html
        );

        let blocked = sanitize_html_for_display(input, false);
        assert_eq!(blocked.blocked_remote_images, 2);
        assert!(!blocked.html.contains("cdn.example"), "{}", blocked.html);
    }

    #[test]
    fn keeps_plain_text_and_escapes_specials() {
        let out = sanitize_html("a < b & c > d");
        assert_eq!(out, "a &lt; b &amp; c &gt; d");
    }

    #[test]
    fn strips_extra_link_attributes_but_keeps_the_link() {
        // 结构性断言：只留下 href，链接本身与文字都还在。
        let out = sanitize_html(
            r#"<a href="https://x.example/" target="_blank" rel="noopener" style="color:red" onclick="e()">t</a>"#,
        );
        assert_eq!(out, r#"<a href="https://x.example/">t</a>"#);
    }

    #[test]
    fn drops_out_of_range_span_attributes() {
        // 超大的 colspan 会被丢掉（避免排版引擎做无意义的计算）。
        let out = sanitize_html(r#"<table><tr><td colspan="2000000000">x</td></tr></table>"#);
        assert_eq!(out, "<table><tr><td>x</td></tr></table>");
        // 正常范围的要保留。
        let ok = sanitize_html(r#"<table><tr><td colspan="2">x</td></tr></table>"#);
        assert!(ok.contains(r#"colspan="2""#), "{ok}");
    }

    #[test]
    fn removes_img_but_keeps_surrounding_text() {
        let out = sanitize_html("<p>a<img src=\"https://track.example/p.gif\">b</p>");
        assert_eq!(out, "<p>ab</p>");
    }

    #[test]
    fn unwraps_unknown_tags_but_keeps_their_content() {
        // 未知标签**只删标签**，内容留着。
        //
        // 真实邮件的正文全都被 `html` / `body` 包着，
        // 连内容一起删的话整封邮件就没了。
        assert_eq!(sanitize_html("<font>x</font>"), "x");
        assert_eq!(sanitize_html("<center>x</center>"), "x");
        // 没闭合的未知标签也只影响标签本身。
        assert_eq!(sanitize_html("<o:p>x"), "x");
        // 整篇文档的壳子被剥掉，正文留下。
        assert_eq!(
            sanitize_html("<html><body><p>ok</p></body></html>"),
            "<p>ok</p>"
        );
    }

    #[test]
    fn keeps_content_of_a_dangerous_tag_out() {
        // 危险标签的**内容**必须一起删——它本身就是载荷。
        assert_eq!(sanitize_html("<script>alert(1)</script>"), "");
        assert_eq!(sanitize_html("<style>p{}</style>"), "");
        assert_eq!(sanitize_html("<iframe src=x>inner</iframe>"), "");
        // 外面的内容不受影响。
        assert_eq!(
            sanitize_html("<p>前</p><script>alert(1)</script><p>后</p>"),
            "<p>前</p><p>后</p>"
        );
    }

    #[test]
    fn drops_relative_and_protocol_relative_urls() {
        // 邮件正文里没有基地址，相对链接点了必然是坏的。
        for payload in [
            r#"<a href="/path">x</a>"#,
            r#"<a href="//example.com/x">x</a>"#,
            r#"<a href="page.html">x</a>"#,
        ] {
            let out = sanitize_html(payload);
            assert_eq!(out, "<a>x</a>", "{out}");
        }
    }

    #[test]
    fn attribute_value_cannot_break_out_of_the_quotes() {
        let out = sanitize_html(r#"<a href="x&quot; onclick=&quot;alert(1)">t</a>"#);
        assert!(!out.contains("onclick"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        assert_eq!(out, "<a>t</a>");
    }

    #[test]
    fn handles_single_quoted_attributes_and_odd_spacing() {
        assert_eq!(
            sanitize_html("<a href='https://x.example/'>t</a>"),
            r#"<a href="https://x.example/">t</a>"#
        );
        // 结束尖括号前的空格。
        assert_eq!(sanitize_html("<p >x</p >"), "<p>x</p>");
    }

    #[test]
    fn keeps_text_around_removed_script() {
        let out = sanitize_html("before<script>bad()</script>after");
        assert_eq!(out, "beforeafter");
    }

    #[test]
    fn empty_input_gives_empty_output() {
        assert_eq!(sanitize_html(""), "");
    }

    #[test]
    fn allows_only_whitelisted_tags() {
        // 每个白名单标签都应该原样保留。
        for tag in [
            "p",
            "b",
            "strong",
            "i",
            "em",
            "u",
            "s",
            "ul",
            "ol",
            "li",
            "a",
            "blockquote",
            "code",
            "pre",
            "span",
            "div",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "table",
            "thead",
            "tbody",
            "tr",
            "td",
            "th",
        ] {
            let out = sanitize_html(&format!("<{tag}>x</{tag}>"));
            assert_eq!(out, format!("<{tag}>x</{tag}>"), "标签 {tag} 应当保留");
        }
        for tag in ["br", "hr"] {
            let out = sanitize_html(&format!("<{tag}>"));
            assert_eq!(out, format!("<{tag}>"), "标签 {tag} 应当保留");
        }
    }

    #[test]
    fn never_emits_a_raw_lt_from_text() {
        // 输出里除标签本身以外不允许出现裸 `<`。
        let out = sanitize_html("<p>a < b</p><script>x</script>");
        let mut depth = 0i32;
        for ch in out.chars() {
            match ch {
                '<' => depth += 1,
                '>' => depth -= 1,
                _ => {}
            }
        }
        assert_eq!(depth, 0, "标签应当闭合：{out}");
    }

    // ── HTML → 纯文本 ────────────────────────────────────────────────────

    #[test]
    fn text_keeps_the_words_and_drops_the_tags() {
        let out = html_to_text("<p>今天开会</p><p>讨论进度</p>");
        assert_eq!(out, "今天开会\n讨论进度");
    }

    #[test]
    fn text_drops_script_and_style_content() {
        let out = html_to_text("<p>正文</p><script>alert(1)</script><style>p{color:red}</style>");
        assert_eq!(out, "正文");
    }

    #[test]
    fn text_decodes_entities() {
        let out = html_to_text("<p>&lt;标签&gt; &amp; 实体</p>");
        assert_eq!(out, "<标签> & 实体");
    }

    #[test]
    fn text_separates_table_cells_with_tabs() {
        let out =
            html_to_text("<table><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>");
        assert_eq!(out, "甲\t乙\n丙");
    }

    #[test]
    fn text_collapses_whitespace() {
        let out = html_to_text("<p>  很多   空格  </p><p></p><p><br>换行</p>");
        assert_eq!(out, "很多 空格\n\n换行");
    }

    #[test]
    fn text_turns_nbsp_into_a_plain_space() {
        let out = html_to_text("<p>不\u{a0}断\u{a0}行</p>");
        assert_eq!(out, "不 断 行");
    }

    #[test]
    fn text_of_empty_input_is_empty() {
        assert_eq!(html_to_text(""), "");
    }

    #[test]
    fn text_of_a_plain_sentence_is_the_sentence() {
        assert_eq!(html_to_text("就一句话"), "就一句话");
    }

    #[test]
    fn display_mode_preserves_descendant_selectors_and_fixed_table_layout_for_iframe() {
        let input = r##"<html><head><style>
a { color:#000001; text-decoration:none }
.l-white a { color:#d8f2ff; }
.btn-18 a { display:block; padding:13px 10px; }
</style></head><body>
<table width="780" bgcolor="#7290c1">
  <tr><td style="font-size:0pt;line-height:0pt;color:transparent;">隐藏预读摘要</td></tr>
  <tr><td style="padding-left:85px;padding-right:85px;" bgcolor="#212429">
    <table style="table-layout:fixed;">
      <tr><th width="300"></th><td width="300" style="overflow:hidden;white-space:nowrap;">示例卡片标题</td></tr>
    </table>
    <div class="btn-18 l-white"><a href="https://example.com/promo">查看活动详情</a></div>
  </td></tr>
</table></body></html>"##;
        let out = sanitize_html_for_display(input, false);
        assert!(
            out.html.contains(".l-white a{color:#d8f2ff}"),
            "后代选择器应原样保留在 <style> 中交由浏览器原生级联: {}",
            out.html
        );
        assert!(
            out.html
                .contains(".btn-18 a{display:block;padding:13px 10px}"),
            "{}",
            out.html
        );
        assert!(
            out.html.contains(r#"class="btn-18 l-white""#),
            "{}",
            out.html
        );
        assert!(out.html.contains(r##"bgcolor="#212429""##), "{}", out.html);
        assert!(
            out.html.contains(r#"width="780""#) && out.html.contains("table-layout:fixed"),
            "原始表格几何保持无损，由 iframe 等比自适应呈现: {}",
            out.html
        );
    }
}
