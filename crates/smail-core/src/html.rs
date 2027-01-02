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

use std::collections::HashMap;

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
    "center", "small", "sub", "sup", "del", "caption", "tfoot", "dl", "dt", "dd", "font",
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

/// 消毒一段 HTML 用于邮件阅读区展示。
///
/// 在保持同等安全边界（零脚本、零事件处理器、零定位覆盖、零 `url(...)` CSS 追踪）的前提下：
/// * 自动跳过 `display: none` / `mso-hide: all` / `hidden` 等隐藏块（避免预读摘要与双端重复内容漏到正文）；
/// * 保留白名单内的安全内联样式（颜色、字号、对齐、内外边距、边框、圆角等）与表格布局属性；
/// * 当 `allow_remote_images == false` 时拦截所有远程 `http(s)` 图片并统计数量（过滤 1×1 追踪像素），
///   当用户主动点击「显示远程图片」后传入 `true` 再安全输出带 `referrerpolicy="no-referrer"` 的 `<img>`。
pub fn sanitize_html_for_display(input: &str, allow_remote_images: bool) -> SanitizedDisplayHtml {
    let sanitizer = Sanitizer {
        out: String::with_capacity(input.len()),
        display_mode: true,
        allow_remote_images,
        style_rules: extract_style_rules(input),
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
    /// 当前打开的（白名单）元素栈（含各自 `class` 列表），用于处理嵌套闭合与后代选择器内联。
    stack: Vec<(&'static str, Vec<String>)>,
    /// 是否处于邮件阅读区富展示模式（保留安全样式、跳过隐藏块、统计/按需放行远程图片）。
    display_mode: bool,
    /// 展示模式下是否放行 `http(s)` 远程图片。
    allow_remote_images: bool,
    /// 展示模式下拦截的非追踪像素远程图片数。
    blocked_remote_images: usize,
    /// 展示模式下从 `<style>` 提取的隐藏类与安全内联样式规则。
    style_rules: ExtractedStyleRules,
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
                // 逐字节 while 在 70KB 的 HTML 上要跑十万次——这是 Winc 的
                // winc-search 同款做法（字节扫描一律走 memchr，并给它单独调优化级别）。
                i = match memchr::memchr(b'<', &bytes[i..]) {
                    Some(offset) => i + offset,
                    None => bytes.len(),
                };
                push_escaped_text(&mut self.out, &input[start..i]);
            }
        }

        // 收尾：把还没闭合的元素补上结束标签，保证输出良构。
        while let Some((tag, _)) = self.stack.pop() {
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
                if allowed_tag(&name, self.display_mode).is_some() {
                    self.close_tag(&name);
                }
                Some(pos + after + skip_to_gt(&rest[after..]))
            }
            c if c.is_ascii_alphabetic() => {
                let (name, attrs, self_closing, after) = parse_start_tag(rest)?;
                let content_start = pos + after;

                // 展示模式：跳过 `display:none` / `mso-hide:all` / `hidden` 以及 `<style>` 隐藏的冗余块。
                if self.display_mode
                    && (is_hidden_element(&attrs)
                        || is_hidden_by_class(&attrs, &self.style_rules.hidden_classes))
                {
                    if self_closing || VOID_TAGS.contains(&name.as_str()) {
                        return Some(content_start);
                    }
                    return Some(skip_element(&name, bytes, content_start));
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

        if let Some((_, raw_alt)) = attrs.iter().find(|(n, _)| n == "alt") {
            let alt = decode_entities(raw_alt);
            self.out.push_str(" alt=\"");
            push_escaped_attr_value(&mut self.out, &alt);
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
        if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style")
            && let Some(clean_style) = sanitize_inline_style(&decode_entities(raw_style))
        {
            self.out.push_str(" style=\"");
            push_escaped_attr_value(&mut self.out, &clean_style);
            self.out.push('"');
        }
        self.out.push('>');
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
            let classes = if self.display_mode {
                attrs
                    .iter()
                    .find(|(n, _)| n == "class")
                    .map(|(_, raw)| {
                        decode_entities(raw)
                            .split_ascii_whitespace()
                            .map(|s| s.to_string())
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            self.stack.push((tag, classes));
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

        // 展示模式补充安全布局与内联样式属性（严格白名单校验，禁止定位覆盖与 url() 追踪）。
        if let Some((_, raw_align)) = attrs.iter().find(|(n, _)| n == "align") {
            let v = decode_entities(raw_align).trim().to_ascii_lowercase();
            if matches!(v.as_str(), "left" | "center" | "right" | "justify") {
                self.out.push_str(" align=\"");
                self.out.push_str(&v);
                self.out.push('"');
            }
        }
        if matches!(tag, "td" | "th" | "tr" | "tbody" | "thead" | "tfoot")
            && let Some((_, raw_valign)) = attrs.iter().find(|(n, _)| n == "valign")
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
        if matches!(tag, "table" | "td" | "th") {
            for dim in ["width", "height"] {
                if let Some((_, raw_v)) = attrs.iter().find(|(n, _)| n == dim)
                    && let Some(clean_v) = sanitize_html_length(&decode_entities(raw_v))
                {
                    // #40：宽像素 `width` 属性（表格 >320px、单元格 >180px）不直接输出到 HTML 属性上，
                    // 改为在合并内联样式中柔和降级为 `max-width`，防止多栏促销卡片撑破窄阅读区。
                    let width_limit = if tag == "table" { 320.0 } else { 180.0 };
                    if dim == "width"
                        && parse_fixed_px_value(&clean_v).is_some_and(|px| px > width_limit)
                    {
                        continue;
                    }
                    self.out.push(' ');
                    self.out.push_str(dim);
                    self.out.push_str("=\"");
                    push_escaped_attr_value(&mut self.out, &clean_v);
                    self.out.push('"');
                }
            }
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
                && n <= 10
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
        if let Some(clean_style) =
            build_merged_display_style(tag, attrs, &self.style_rules, &self.stack)
        {
            self.out.push_str(" style=\"");
            push_escaped_attr_value(&mut self.out, &clean_style);
            self.out.push('"');
        }
    }

    /// 结束标签：匹配栈里的元素，必要时先隐式闭合中间的元素。
    fn close_tag(&mut self, name: &str) {
        let Some(index) = self.stack.iter().rposition(|(t, _)| *t == name) else {
            // 没有对应的开始标签 → 丢弃（stray end tag）。
            return;
        };

        while self.stack.len() > index + 1 {
            let (tag, _) = self.stack.pop().expect("栈非空");
            self.out.push_str("</");
            self.out.push_str(tag);
            self.out.push('>');
        }

        let (tag, _) = self.stack.pop().expect("栈非空");
        self.out.push_str("</");
        self.out.push_str(tag);
        self.out.push('>');
    }

    /// 开始标签触发的隐式闭合。
    fn implicit_close(&mut self, tag: &str) {
        loop {
            let Some(&(top, _)) = self.stack.last() else {
                return;
            };

            let implied = implied_end_tags(tag).contains(&top);
            // `<p>` 会被任何块级元素的开始标签关掉。
            let closes_p = top == "p" && closes_paragraph(tag);

            if implied || closes_p {
                let (tag, _) = self.stack.pop().expect("栈非空");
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
    // （网易邮件 73KB → 9 字符，2026-12-08 安卓真机实测抓到）。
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
        "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp" | "image/bmp"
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

/// 校验安全的字体族名称（兼容中英文字体与逗号分隔回退，拒绝 CSS 注入）。
fn sanitize_font_family(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 120 {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.contains("url(")
        || lower.contains("expression(")
        || lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("data:")
        || lower.contains("/*")
        || lower.contains("*/")
        || lower.contains("@import")
    {
        return None;
    }
    if s.chars()
        .any(|ch| ch.is_control() || matches!(ch, ';' | '{' | '}' | '<' | '>' | '\\' | '(' | ')'))
    {
        return None;
    }
    Some(s.to_string())
}

/// 判断元素是否是隐藏块（`hidden`、`display: none`、`mso-hide: all`、`visibility: hidden`
/// 或零高裁切/全透明预读摘要）。
///
/// 注意：外层排版容器（如 Steam 等响应式邮件的 `<td style="font-size:0;line-height:0">`）
/// 常把外层字号与行高归零以消除行内间隙，再在内层 `<p>` 重新设置可见字号，
/// 因此仅 `font-size:0; line-height:0` 本身不得视为隐藏块跳过整棵子树。
fn is_hidden_element(attrs: &[(String, String)]) -> bool {
    if attrs.iter().any(|(n, _)| n == "hidden") {
        return true;
    }
    let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style") else {
        return false;
    };
    let decoded = decode_entities(raw_style);
    let mut max_height_zero = false;
    let mut height_zero = false;
    let mut overflow_hidden = false;
    let mut font_size_zero = false;
    let mut line_height_zero = false;
    let mut opacity_zero = false;
    let mut color_transparent = false;

    for decl in decoded.split(';') {
        let Some((prop, val)) = decl.split_once(':') else {
            continue;
        };
        let prop = prop.trim().to_ascii_lowercase();
        let val = val
            .trim()
            .trim_end_matches("!important")
            .trim()
            .to_ascii_lowercase();
        match prop.as_str() {
            "display" if val == "none" => return true,
            "mso-hide" if val == "all" => return true,
            "visibility" if val == "hidden" => return true,
            "max-height" if is_zero_css_length(&val) => max_height_zero = true,
            "height" if is_zero_css_length(&val) => height_zero = true,
            "overflow" if val == "hidden" => overflow_hidden = true,
            "font-size" if is_zero_css_length(&val) => font_size_zero = true,
            "line-height" if is_zero_css_length(&val) => line_height_zero = true,
            "opacity" if val == "0" || val == "0.0" => opacity_zero = true,
            "color"
                if val == "transparent"
                    || (val.starts_with("rgba(")
                        && val
                            .trim_end_matches(')')
                            .rsplit(',')
                            .next()
                            .is_some_and(|a| matches!(a.trim(), "0" | "0.0"))) =>
            {
                color_transparent = true;
            }
            _ => {}
        }
    }

    ((max_height_zero || height_zero) && overflow_hidden)
        || (opacity_zero && (max_height_zero || height_zero || overflow_hidden || font_size_zero))
        || (color_transparent && (font_size_zero || line_height_zero))
}

fn is_zero_css_length(val: &str) -> bool {
    matches!(val, "0" | "0px" | "0em" | "0rem" | "0pt" | "0%")
}

/// 从邮件 `<style>` 块中提取的桌面端隐藏类与安全可内联样式表。
#[derive(Debug, Default)]
struct ExtractedStyleRules {
    /// 隐藏类：`class -> is_important`。
    hidden_classes: HashMap<String, bool>,
    /// 简单类样式：`.foo` → 安全声明列表。
    class_styles: HashMap<String, Vec<(String, String)>>,
    /// 带标签类样式：`td.foo` → 安全声明列表。
    tag_class_styles: HashMap<(String, String), Vec<(String, String)>>,
    /// 安全正文标签样式：`p` / `a` / `td` … → 安全声明列表。
    tag_styles: HashMap<String, Vec<(String, String)>>,
    /// 单层后代类+标签样式（如 `.l-white a`、`.btn-18 a`）→ 安全声明列表。
    descendant_class_tag_styles: HashMap<(String, String), Vec<(String, String)>>,
}

/// 允许从 `<style>` 自动内联到元素的安全正文标签（排除 `body`/`html`/`*` 避免无关扩散）。
const INLINABLE_STYLE_TAGS: &[&str] = &[
    "p",
    "a",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "td",
    "th",
    "table",
    "ul",
    "ol",
    "li",
    "blockquote",
    "hr",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClassDisplay {
    Hidden { important: bool, has_tag: bool },
    Visible { important: bool, has_tag: bool },
}

impl ClassDisplay {
    fn from_decl(hidden: bool, important: bool, has_tag: bool) -> Self {
        if hidden {
            Self::Hidden { important, has_tag }
        } else {
            Self::Visible { important, has_tag }
        }
    }

    fn precedence(self) -> (bool, bool) {
        match self {
            Self::Hidden { important, has_tag } | Self::Visible { important, has_tag } => {
                (important, has_tag)
            }
        }
    }
}

/// 从邮件的 `<style>` 块中提取桌面端生效的隐藏类规则及安全样式规则（用于内联回对应元素）。
///
/// 这样既不会把 `<style>` 泄露到宿主页面污染全局样式，又能还原绝大多数现代 HTML 邮件
/// 写在 `<style>` 里的颜色、边距、居中、按钮背景、圆角与 flex 排版。
fn extract_style_rules(input: &str) -> ExtractedStyleRules {
    let bytes = input.as_bytes();
    let mut states: HashMap<String, ClassDisplay> = HashMap::new();
    let mut rules = ExtractedStyleRules::default();
    let mut i = 0usize;

    while i < bytes.len() {
        let Some(offset) = memchr::memchr(b'<', &bytes[i..]) else {
            break;
        };
        let pos = i + offset;
        let rest = &bytes[pos..];
        if rest.len() < 2 {
            break;
        }
        match rest[1] {
            b'!' => {
                i = pos + skip_bang(rest);
            }
            b'?' => {
                i = pos + skip_to_gt(rest);
            }
            c if c.is_ascii_alphabetic() => {
                let Some((name, _attrs, self_closing, after)) = parse_start_tag(rest) else {
                    i = pos + 1;
                    continue;
                };
                let content_start = pos + after;
                if name == "script" && !self_closing {
                    i = skip_element("script", bytes, content_start);
                } else if name == "style" && !self_closing {
                    let after_end = skip_element("style", bytes, content_start);
                    // 找到 `</style` 的起始偏移，只把样式内容喂给解析器。
                    let content_end = find_style_close_start(bytes, content_start, after_end);
                    if let Ok(css) = std::str::from_utf8(&bytes[content_start..content_end]) {
                        parse_style_block(css, &mut states, &mut rules, 0);
                    }
                    i = after_end;
                } else {
                    i = content_start;
                }
            }
            _ => {
                i = pos + 1;
            }
        }
    }

    rules.hidden_classes = states
        .into_iter()
        .filter_map(|(cls, state)| match state {
            ClassDisplay::Hidden { important, .. } => Some((cls, important)),
            ClassDisplay::Visible { .. } => None,
        })
        .collect();
    rules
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

fn parse_style_block(
    css: &str,
    states: &mut HashMap<String, ClassDisplay>,
    rules: &mut ExtractedStyleRules,
    depth: u8,
) {
    if depth > 4 {
        return;
    }
    let stripped = strip_css_comments(css);
    let bytes = stripped.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b';') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }

        // 处理 `@` 规则：仅进入桌面宽屏 `@media (min-width: 480px..=1200px)`，其余一律跳过。
        if bytes[i] == b'@' {
            let prelude_start = i;
            while i < bytes.len() && bytes[i] != b'{' && bytes[i] != b';' {
                if bytes[i] == b'"' || bytes[i] == b'\'' {
                    i = skip_css_quoted(bytes, i);
                } else {
                    i += 1;
                }
            }
            let prelude = &stripped[prelude_start..i];
            if i < bytes.len() {
                if bytes[i] == b'{' {
                    let body_start = i + 1;
                    let block_end = skip_css_block(bytes, i);
                    let body_end = block_end.saturating_sub(1).max(body_start);
                    if is_desktop_media_query(prelude) {
                        parse_style_block(
                            &stripped[body_start..body_end],
                            states,
                            rules,
                            depth + 1,
                        );
                    }
                    i = block_end;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // 读取规则的选择器部分直到 `{`。
        let sel_start = i;
        while i < bytes.len() && bytes[i] != b'{' {
            if bytes[i] == b'"' || bytes[i] == b'\'' {
                i = skip_css_quoted(bytes, i);
            } else {
                i += 1;
            }
        }
        if i >= bytes.len() {
            break;
        }
        let selectors = &stripped[sel_start..i];
        let decl_start = i + 1;
        let block_end = skip_css_block(bytes, i);
        let decl_end = block_end.saturating_sub(1).max(decl_start);
        let decls = &stripped[decl_start..decl_end];
        i = block_end;

        let display_decl = parse_css_display_declaration(decls);
        let safe_decls = parse_safe_style_declarations(decls);

        for raw_sel in selectors.split(',') {
            if let Some((tag_prefix, class_name)) = extract_simple_class_selector(raw_sel) {
                if let Some((hidden, important)) = display_decl {
                    apply_class_display_cascade(
                        states,
                        class_name.clone(),
                        ClassDisplay::from_decl(hidden, important, tag_prefix.is_some()),
                    );
                }
                if !safe_decls.is_empty() {
                    if let Some(tag) = tag_prefix {
                        merge_style_decls(
                            rules.tag_class_styles.entry((tag, class_name)).or_default(),
                            &safe_decls,
                        );
                    } else {
                        merge_style_decls(
                            rules.class_styles.entry(class_name).or_default(),
                            &safe_decls,
                        );
                    }
                }
            } else if !safe_decls.is_empty()
                && let Some((cls, tag)) = extract_descendant_class_tag_selector(raw_sel)
            {
                merge_style_decls(
                    rules
                        .descendant_class_tag_styles
                        .entry((cls, tag))
                        .or_default(),
                    &safe_decls,
                );
            } else if !safe_decls.is_empty()
                && let Some(tag) = extract_simple_tag_selector(raw_sel)
            {
                merge_style_decls(rules.tag_styles.entry(tag).or_default(), &safe_decls);
            }
        }
    }
}

/// 合并 CSS 声明列表，同名属性后者覆盖前者。
fn merge_style_decls(target: &mut Vec<(String, String)>, incoming: &[(String, String)]) {
    for (prop, val) in incoming {
        if let Some(existing) = target.iter_mut().find(|(p, _)| p == prop) {
            existing.1.clone_from(val);
        } else {
            target.push((prop.clone(), val.clone()));
        }
    }
}

/// 按 CSS 级联顺序合并标签样式、类样式与元素自身内联样式。
/// 解析固定像素或无单位数值宽度（忽略百分比、`auto` 等弹性值）。
fn parse_fixed_px_value(raw: &str) -> Option<f32> {
    let cleaned = raw
        .trim()
        .trim_end_matches("!important")
        .trim_end_matches("!IMPORTANT")
        .trim()
        .to_ascii_lowercase();
    if cleaned.is_empty() || cleaned.ends_with('%') {
        return None;
    }
    let num = cleaned.strip_suffix("px").unwrap_or(&cleaned).trim();
    if num.is_empty() {
        return None;
    }
    num.parse::<f32>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
}

fn build_merged_display_style(
    tag: &str,
    attrs: &[(String, String)],
    rules: &ExtractedStyleRules,
    ancestor_stack: &[(&'static str, Vec<String>)],
) -> Option<String> {
    let mut merged: Vec<(String, String)> = Vec::new();

    // 镜像传统 HTML `bgcolor` 属性到 `background-color`（最低优先级，确保深色卡片底色不被宿主样式覆盖）。
    if matches!(tag, "table" | "tr" | "td" | "th")
        && let Some((_, raw_bg)) = attrs.iter().find(|(n, _)| n == "bgcolor")
        && let Some(clean_bg) = sanitize_color_value(&decode_entities(raw_bg))
    {
        merged.push(("background-color".to_string(), clean_bg));
    }

    // 镜像传统 HTML `align` 属性到表格居中/右对齐外边距，防止 `<table align="center">` 在流式宽度下顶到最左侧。
    if tag == "table"
        && let Some((_, raw_align)) = attrs.iter().find(|(n, _)| n == "align")
    {
        match decode_entities(raw_align)
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "center" => {
                merged.push(("margin-left".to_string(), "auto".to_string()));
                merged.push(("margin-right".to_string(), "auto".to_string()));
            }
            "right" => {
                merged.push(("margin-left".to_string(), "auto".to_string()));
                merged.push(("margin-right".to_string(), "0".to_string()));
            }
            _ => {}
        }
    }

    // 表格/单元格的宽固定像素 `width` 属性转化为流式上限，兼顾宽屏居中与窄屏不溢出（#40）；
    // 同时保留小宽度间隔列（如 `<th width="10">`、`<td width="24">`）的最小列宽，避免左右间距被压成 0。
    let attr_width_limit = if tag == "table" { 320.0 } else { 180.0 };
    if matches!(tag, "table" | "td" | "th")
        && let Some((_, raw_w)) = attrs.iter().find(|(n, _)| n == "width")
        && let Some(clean_w) = sanitize_html_length(&decode_entities(raw_w))
        && let Some(px) = parse_fixed_px_value(&clean_w)
    {
        let px_css = if clean_w.to_ascii_lowercase().ends_with("px") {
            clean_w
        } else {
            format!("{clean_w}px")
        };
        if px > attr_width_limit {
            merged.push(("max-width".to_string(), px_css));
            if tag == "table" {
                merged.push(("width".to_string(), "100%".to_string()));
            }
        } else if matches!(tag, "td" | "th") && (4.0..=48.0).contains(&px) {
            merged.push(("width".to_string(), px_css.clone()));
            merged.push(("min-width".to_string(), px_css));
        }
    }

    if let Some(tag_decls) = rules.tag_styles.get(tag) {
        merge_style_decls(&mut merged, tag_decls);
    }

    // 应用祖先元素命中的 `.class tag` 后代规则（如 `.l-white a`、`.btn-18 a`），避免全局 `a { color:#000001 }` 破坏深色按钮文字。
    if !rules.descendant_class_tag_styles.is_empty() {
        for (_, ancestor_classes) in ancestor_stack {
            for cls in ancestor_classes {
                if let Some(desc_decls) = rules
                    .descendant_class_tag_styles
                    .get(&(cls.clone(), tag.to_string()))
                {
                    merge_style_decls(&mut merged, desc_decls);
                }
            }
        }
    }

    if let Some((_, raw_class)) = attrs.iter().find(|(n, _)| n == "class") {
        let decoded = decode_entities(raw_class);
        for token in decoded.split_ascii_whitespace() {
            if let Some(cls_decls) = rules.class_styles.get(token) {
                merge_style_decls(&mut merged, cls_decls);
            }
            if let Some(tag_cls_decls) = rules
                .tag_class_styles
                .get(&(tag.to_string(), token.to_string()))
            {
                merge_style_decls(&mut merged, tag_cls_decls);
            }
        }
    }

    if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style") {
        let inline_decls = parse_safe_style_declarations(&decode_entities(raw_style));
        merge_style_decls(&mut merged, &inline_decls);
    }

    // #40：防止邮件内联/样式表里的宽固定像素 `width` / `min-width`、超大水平留白与 `table-layout:fixed` 把窄阅读区撑出右边界。
    if matches!(
        tag,
        "table" | "tbody" | "thead" | "tfoot" | "tr" | "td" | "th" | "div" | "center"
    ) {
        let style_width_limit = if matches!(tag, "td" | "th") {
            180.0
        } else {
            320.0
        };
        let has_overflow_hidden = merged
            .iter()
            .any(|(p, v)| p == "overflow" && v.trim().eq_ignore_ascii_case("hidden"));
        let mut softened: Vec<(String, String)> = Vec::with_capacity(merged.len() + 2);
        let mut stripped_nowrap = false;
        for (prop, val) in merged {
            if prop == "min-width" && parse_fixed_px_value(&val).is_some_and(|px| px > 240.0) {
                continue;
            }
            if prop == "table-layout" && val.trim().eq_ignore_ascii_case("fixed") {
                continue;
            }
            if prop == "white-space"
                && matches!(tag, "td" | "th")
                && has_overflow_hidden
                && val.trim().eq_ignore_ascii_case("nowrap")
            {
                stripped_nowrap = true;
                continue;
            }
            if matches!(prop.as_str(), "padding-left" | "padding-right")
                && parse_fixed_px_value(&val).is_some_and(|px| px > 40.0)
            {
                merge_style_decls(&mut softened, &[(prop, "28px".to_string())]);
                continue;
            }
            if prop == "padding"
                && let Some(clamped) = clamp_excessive_shorthand_padding(&val)
            {
                merge_style_decls(&mut softened, &[(prop, clamped)]);
                continue;
            }
            if prop == "width"
                && parse_fixed_px_value(&val).is_some_and(|px| px > style_width_limit)
            {
                let clean_val = val
                    .trim()
                    .trim_end_matches("!important")
                    .trim_end_matches("!IMPORTANT")
                    .trim()
                    .to_string();
                merge_style_decls(&mut softened, &[("max-width".to_string(), clean_val)]);
                if matches!(tag, "table" | "div" | "center") {
                    merge_style_decls(&mut softened, &[("width".to_string(), "100%".to_string())]);
                }
                continue;
            }
            merge_style_decls(&mut softened, &[(prop, val)]);
        }

        // 防文字上下叠印：邮件排版常在祖先 `<th>`/`<td>` 上写 `font-size:0pt; line-height:0pt` 消除图片缝隙，
        // 当内部文本元素重新声明了可见字号（>0）或取消了 `white-space:nowrap` 允许换行但未声明非零 `line-height` 时，
        // 必须显式补回正常行高（1.4），否则折行后的第二行会在 `line-height:0` 下直接叠在第一行上。
        let has_positive_font_size = softened
            .iter()
            .any(|(p, v)| p == "font-size" && is_positive_css_size(v));
        let line_height_val = softened
            .iter()
            .find(|(p, _)| p == "line-height")
            .map(|(_, v)| v.clone());
        let line_height_missing_or_zero = match line_height_val.as_deref() {
            None => true,
            Some(v) => is_zero_css_size(v),
        };
        if (has_positive_font_size || stripped_nowrap) && line_height_missing_or_zero {
            merge_style_decls(
                &mut softened,
                &[("line-height".to_string(), "1.4".to_string())],
            );
        }

        merged = softened;
    }

    if merged.is_empty() {
        None
    } else {
        Some(
            merged
                .into_iter()
                .map(|(p, v)| format!("{p}:{v}"))
                .collect::<Vec<_>>()
                .join(";"),
        )
    }
}

/// 判断 CSS 尺寸声明是否为正数（如 `14pt`、`16px`、`1.2rem`）。
fn is_positive_css_size(raw: &str) -> bool {
    let cleaned = raw
        .trim()
        .trim_end_matches("!important")
        .trim_end_matches("!IMPORTANT")
        .trim()
        .to_ascii_lowercase();
    let num_str = cleaned
        .trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%')
        .trim();
    num_str
        .parse::<f32>()
        .is_ok_and(|v| v.is_finite() && v > 0.0)
}

/// 判断 CSS 尺寸声明是否为零（如 `0`、`0pt`、`0px`）。
fn is_zero_css_size(raw: &str) -> bool {
    let cleaned = raw
        .trim()
        .trim_end_matches("!important")
        .trim_end_matches("!IMPORTANT")
        .trim()
        .to_ascii_lowercase();
    let num_str = cleaned
        .trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%')
        .trim();
    num_str
        .parse::<f32>()
        .is_ok_and(|v| v.is_finite() && v == 0.0)
}

/// 将过大的桌面端固定 `padding` 简写（如 Steam 的 `padding: 80px`）收敛为适配三栏阅读区的舒适留白。
fn clamp_excessive_shorthand_padding(raw: &str) -> Option<String> {
    let clean = raw
        .trim()
        .trim_end_matches("!important")
        .trim_end_matches("!IMPORTANT")
        .trim();
    let parts: Vec<&str> = clean.split_ascii_whitespace().collect();
    match parts.as_slice() {
        [all] => {
            let px = parse_fixed_px_value(all)?;
            if px > 48.0 {
                Some(format!("{}px 28px", (px.min(40.0)) as u32))
            } else {
                None
            }
        }
        [vert, horiz] => {
            let h_px = parse_fixed_px_value(horiz)?;
            if h_px > 40.0 {
                Some(format!("{vert} 28px"))
            } else {
                None
            }
        }
        [top, right, bottom, left] => {
            let r_over = parse_fixed_px_value(right).is_some_and(|p| p > 40.0);
            let l_over = parse_fixed_px_value(left).is_some_and(|p| p > 40.0);
            if r_over || l_over {
                let r = if r_over { "28px" } else { *right };
                let l = if l_over { "28px" } else { *left };
                Some(format!("{top} {r} {bottom} {l}"))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// 匹配简单的单层后代选择器（如 `.l-white a`、`.btn-18 a`），返回 `(祖先类名, 后代小写标签名)`。
fn extract_descendant_class_tag_selector(raw_sel: &str) -> Option<(String, String)> {
    let parts: Vec<&str> = raw_sel.split_ascii_whitespace().collect();
    if parts.len() != 2 {
        return None;
    }
    let (_, class_name) = extract_simple_class_selector(parts[0])?;
    let tag = extract_simple_tag_selector(parts[1])?;
    Some((class_name, tag))
}

/// 仅接受安全正文标签名选择器（如 `p`、`a`、`td`）。
fn extract_simple_tag_selector(raw_sel: &str) -> Option<String> {
    let sel = raw_sel.trim().to_ascii_lowercase();
    if INLINABLE_STYLE_TAGS.contains(&sel.as_str()) {
        Some(sel)
    } else {
        None
    }
}

/// 判断 `@` 规则前导是否为桌面宽屏媒体查询（如 `@media screen and (min-width: 750px)`）。
fn is_desktop_media_query(prelude: &str) -> bool {
    let lower = prelude.trim().to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("@media") else {
        return false;
    };
    if !rest.starts_with(|c: char| c.is_ascii_whitespace() || c == '(') {
        return false;
    }
    if rest.contains("print")
        || rest.contains("max-width")
        || rest.contains("max-device-width")
        || rest.contains("not ")
        || rest.contains("orientation: portrait")
        || rest.contains("orientation:portrait")
    {
        return false;
    }
    // 要求显式声明桌面断点 `min-width: <480..=1200>px`，避免误命中超宽或移动端查询。
    let mut search = rest;
    while let Some(pos) = search.find("min-width") {
        search = &search[pos + "min-width".len()..];
        let after_colon = match search.trim_start().strip_prefix(':') {
            Some(s) => s.trim_start(),
            None => continue,
        };
        let digits: String = after_colon
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        let unit_rest = &after_colon[digits.len()..];
        if !unit_rest
            .trim_start()
            .to_ascii_lowercase()
            .starts_with("px")
        {
            continue;
        }
        if let Ok(px) = digits.parse::<f32>()
            && (480.0..=1200.0).contains(&px)
        {
            return true;
        }
    }
    false
}

fn apply_class_display_cascade(
    states: &mut HashMap<String, ClassDisplay>,
    class_name: String,
    incoming: ClassDisplay,
) {
    if let Some(existing) = states.get(&class_name)
        && existing.precedence() > incoming.precedence()
    {
        return;
    }
    states.insert(class_name, incoming);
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

/// 从声明块中解析最终生效的 `display` 属性，返回 `(is_hidden, is_important)`。
fn parse_css_display_declaration(decls: &str) -> Option<(bool, bool)> {
    let mut result: Option<(bool, bool)> = None;
    for decl in decls.split(';') {
        let Some((raw_prop, raw_val)) = decl.split_once(':') else {
            continue;
        };
        if !raw_prop.trim().eq_ignore_ascii_case("display") {
            continue;
        }
        let val_lower = raw_val.trim().to_ascii_lowercase();
        let (clean_val, important) = match val_lower.strip_suffix("!important") {
            Some(v) => (v.trim(), true),
            None => (val_lower.as_str(), false),
        };
        let next = if clean_val == "none" {
            (true, important)
        } else if matches!(
            clean_val,
            "block"
                | "inline"
                | "inline-block"
                | "table"
                | "table-cell"
                | "table-row"
                | "table-row-group"
                | "table-header-group"
                | "table-footer-group"
                | "table-caption"
                | "flex"
                | "inline-flex"
                | "grid"
                | "inline-grid"
                | "list-item"
                | "contents"
                | "flow-root"
                | "initial"
                | "unset"
                | "revert"
        ) {
            (false, important)
        } else {
            continue;
        };

        if let Some((_, existing_important)) = result
            && existing_important
            && !important
        {
            continue;
        }
        result = Some(next);
    }
    result
}

/// 仅接受简单单类选择器（`.foo` 或 `div.foo`），返回 `(可选小写标签名, 类名)`。
fn extract_simple_class_selector(raw_sel: &str) -> Option<(Option<String>, String)> {
    let sel = raw_sel.trim();
    if sel.is_empty() {
        return None;
    }
    let (prefix, class_name) = sel.split_once('.')?;
    // 拒绝多个类（`.a.b`）、后代/子代/伪类/属性选择器（含空白、`>`、`[`、`:`、`#` 等）。
    if class_name.is_empty() || class_name.contains('.') {
        return None;
    }
    if !prefix.is_empty()
        && !prefix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return None;
    }
    if !class_name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    let tag = if prefix.is_empty() {
        None
    } else {
        Some(prefix.to_ascii_lowercase())
    };
    Some((tag, class_name.to_string()))
}

/// 判断元素是否命中了 `<style>` 提取出的隐藏类。
fn is_hidden_by_class(attrs: &[(String, String)], hidden_classes: &HashMap<String, bool>) -> bool {
    if hidden_classes.is_empty() {
        return false;
    }
    let Some((_, raw_class)) = attrs.iter().find(|(n, _)| n == "class") else {
        return false;
    };
    let decoded_class = decode_entities(raw_class);
    let mut matched_any = false;
    let mut matched_important = false;
    for token in decoded_class.split_ascii_whitespace() {
        if let Some(&important) = hidden_classes.get(token) {
            matched_any = true;
            if important {
                matched_important = true;
                break;
            }
        }
    }
    if !matched_any {
        return false;
    }

    // 检查内联 `style` 是否显式覆盖了 `display`（如普通类被 `style="display:block"` 覆盖）。
    if let Some((_, raw_style)) = attrs.iter().find(|(n, _)| n == "style")
        && let Some((false, important)) = parse_css_display_declaration(&decode_entities(raw_style))
        && (important || !matched_important)
    {
        return false;
    }
    true
}

/// 识别典型的 1×1 追踪像素（避免把隐形统计像素计入「被拦截的远程图片」）。
fn is_tracking_pixel(attrs: &[(String, String)]) -> bool {
    let parse_px = |name: &str| -> Option<u32> {
        let (_, raw) = attrs.iter().find(|(n, _)| n == name)?;
        let v = decode_entities(raw);
        let s = v.trim().trim_end_matches("px").trim();
        s.parse::<u32>().ok()
    };
    matches!((parse_px("width"), parse_px("height")), (Some(w), Some(h)) if w <= 1 && h <= 1)
}

/// 校验安全的 HTML 长度属性（`100`、`600px`、`100%`）。
fn sanitize_html_length(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 16 {
        return None;
    }
    let digits = s
        .strip_suffix('%')
        .or_else(|| s.strip_suffix("px"))
        .unwrap_or(s);
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        Some(s.to_string())
    } else {
        None
    }
}

/// 校验安全的颜色值（`#fff`、`#1a2b3c`、`rgb(...)` 或纯英文颜色名）。
fn sanitize_color_value(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 40 {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.contains("url(") || lower.contains("expression") || lower.contains("javascript") {
        return None;
    }
    if s.starts_with('#')
        && matches!(s.len(), 4 | 7 | 9)
        && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Some(s.to_string());
    }
    if s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'(' | b')' | b',' | b'.' | b'%' | b' '))
    {
        return Some(s.to_string());
    }
    None
}

/// 白名单过滤内联或 `<style>` 声明列表：仅放行安全排版与视觉样式，彻底封杀定位覆盖、`url()` 与脚本注入。
fn parse_safe_style_declarations(raw: &str) -> Vec<(String, String)> {
    const SAFE_PROPS: &[&str] = &[
        "color",
        "background-color",
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "text-align",
        "text-decoration",
        "text-indent",
        "text-transform",
        "line-height",
        "letter-spacing",
        "white-space",
        "word-break",
        "word-wrap",
        "overflow-wrap",
        "direction",
        "box-sizing",
        "padding",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "margin",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "width",
        "max-width",
        "min-width",
        "height",
        "max-height",
        "min-height",
        "vertical-align",
        "table-layout",
        "overflow",
        "overflow-x",
        "overflow-y",
        "opacity",
        "list-style",
        "list-style-type",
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
        "border-collapse",
        "border-spacing",
        "display",
        "flex",
        "flex-direction",
        "flex-wrap",
        "flex-shrink",
        "flex-grow",
        "justify-content",
        "align-items",
        "gap",
    ];

    let mut kept: Vec<(String, String)> = Vec::new();
    for decl in raw.split(';') {
        let Some((raw_prop, raw_val)) = decl.split_once(':') else {
            continue;
        };
        let prop = raw_prop.trim().to_ascii_lowercase();
        let val = raw_val.trim();
        if val.is_empty() || val.len() > 160 {
            continue;
        }
        // 兼容 `background` 简写（含 `background: #fff`、`background: #f5f5f5 no-repeat`、
        // 以及带远端图兜底色 `background: #fff url(...) no-repeat`）：只安全提取颜色转为 `background-color`，
        // 绝不保留任何 `url(...)`。
        if prop == "background" {
            if let Some(color) = extract_safe_background_color(val) {
                merge_style_decls(&mut kept, &[("background-color".to_string(), color)]);
            }
            continue;
        }
        let lower = val.to_ascii_lowercase();
        if lower.contains("url(")
            || lower.contains("expression(")
            || lower.contains("javascript:")
            || lower.contains("vbscript:")
            || lower.contains("data:")
            || lower.contains("/*")
            || lower.contains("*/")
            || lower.contains("@import")
            || lower.contains("behavior")
            || lower.contains("-moz-binding")
            || lower.contains('\\')
        {
            continue;
        }
        if !SAFE_PROPS.contains(&prop.as_str()) {
            continue;
        }
        if prop == "font-family" {
            let clean_val = val
                .trim_end_matches("!important")
                .trim_end_matches("!IMPORTANT")
                .trim();
            if let Some(safe) = sanitize_font_family(clean_val) {
                merge_style_decls(&mut kept, &[(prop, safe)]);
            }
            continue;
        }
        if prop == "display" {
            let clean_display = lower.trim_end_matches("!important").trim();
            if !matches!(
                clean_display,
                "block"
                    | "inline"
                    | "inline-block"
                    | "table"
                    | "table-cell"
                    | "table-row"
                    | "flex"
                    | "inline-flex"
            ) {
                continue;
            }
        }
        merge_style_decls(&mut kept, &[(prop, val.to_string())]);
    }

    kept
}

/// 从 `background` 简写中安全提取纯色值（支持 `#hex`、`rgb(...)`、`rgba(...)` 与常见颜色关键字），
/// 丢弃 `url(...)`、定位与平铺参数。
fn extract_safe_background_color(raw: &str) -> Option<String> {
    let clean = raw
        .trim()
        .trim_end_matches("!important")
        .trim_end_matches("!IMPORTANT")
        .trim();
    if clean.is_empty() {
        return None;
    }
    let lower_full = clean.to_ascii_lowercase();
    if lower_full.contains("expression(")
        || lower_full.contains("javascript:")
        || lower_full.contains("vbscript:")
    {
        return None;
    }
    // 整串就是合法颜色（如 `#fff`、`rgb(255, 255, 255)`）
    if !lower_full.contains("url(")
        && !lower_full.contains("repeat")
        && !lower_full.contains("scroll")
        && !lower_full.contains("fixed")
        && !lower_full.contains("center")
        && !lower_full.contains("top")
        && !lower_full.contains("bottom")
        && !lower_full.contains("left")
        && !lower_full.contains("right")
        && !lower_full.contains("none")
        && let Some(c) = sanitize_color_value(clean)
    {
        return Some(c);
    }
    // 复合简写（如 `#f5f5f5 no-repeat center` 或 `#fff url(https://...) no-repeat`）：提取首个安全色值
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

/// 白名单过滤内联 `style` 属性并序列化为 CSS 文本。
fn sanitize_inline_style(raw: &str) -> Option<String> {
    let kept = parse_safe_style_declarations(raw);
    if kept.is_empty() {
        None
    } else {
        Some(
            kept.into_iter()
                .map(|(p, v)| format!("{p}:{v}"))
                .collect::<Vec<_>>()
                .join(";"),
        )
    }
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
    fn display_mode_skips_hidden_blocks_and_keeps_safe_styles() {
        let input = concat!(
            r##"<div style="display:none;max-height:0;overflow:hidden">重复预读摘要</div>"##,
            r##"<table width="600" align="center" bgcolor="#f8fafc"><tr>"##,
            r##"<td style="padding:16px;color:#1f2937;position:fixed;background-image:url(https://evil.example/bg.png)">"##,
            r##"<img src="https://cdn.example/logo.png" alt="Logo" width="120">"##,
            r##"<img src="https://tracker.example/p.gif" width="1" height="1">"##,
            r##"<p>你好世界</p></td></tr></table>"##
        );

        // 默认关闭远程图片：拦截 1 张正常图（忽略 1×1 像素），不泄露远程 URL
        let blocked = sanitize_html_for_display(input, false);
        assert_eq!(blocked.blocked_remote_images, 1);
        assert!(!blocked.html.contains("重复预读摘要"), "{}", blocked.html);
        assert!(!blocked.html.contains("position"), "{}", blocked.html);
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

        // 显式放行远程图片：安全输出正常图片，依然丢弃 1×1 追踪像素与危险 CSS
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
            !allowed.html.contains("tracker.example"),
            "{}",
            allowed.html
        );
    }

    #[test]
    fn display_mode_softens_wide_fixed_table_widths_for_narrow_readers() {
        // Issue #40：固定宽度 780px 嵌套表格在窄阅读区下不得保留刚性 width/min-width 撑破布局。
        let input = concat!(
            r#"<table width="100%"><tr><td>"#,
            r#"<table width="780"><tr><td style="width:780px;min-width:780px">"#,
            r#"<h2>活动通知</h2>"#,
            r#"<p>这段文字应该随阅读区宽度自动换行，不能超出右侧边界。</p>"#,
            r#"<p style="text-align:right"><a href="https://example.com">查看活动</a></p>"#,
            r#"</td></tr></table>"#,
            r#"</td></tr></table>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(!res.html.contains(r#"width="780""#), "{}", res.html);
        assert!(!res.html.contains("min-width:780px"), "{}", res.html);
        assert!(!res.html.contains("\"width:780px"), "{}", res.html);
        assert!(!res.html.contains(";width:780px"), "{}", res.html);
        assert!(res.html.contains("max-width:780px"), "{}", res.html);
        assert!(res.html.contains("查看活动"), "{}", res.html);
    }

    #[test]
    fn display_mode_applies_top_level_style_hidden_classes_and_ignores_media_queries() {
        // 复现网易登录提醒与常见响应式邮件的 <style> 级联结构：
        // 1. `@media (max-width: 600px)` 里的 `.desktop-row { display: none !important }` 不能隐藏桌面内容；
        // 2. `.ntes-edm-desktop` 先隐藏后被后续顶层规则 `div.ntes-edm-desktop { display: block !important }` 恢复显示；
        // 3. `div.ntes-edm-mobile`、`.edm-btn-desktop`、`.mobile-btn-mm` 被顶层规则隐藏；
        // 4. 带属性条件的 `body[data-nds-mobile="false"] .edm-btn-webmail` 被忽略，保留唯一主按钮。
        let input = concat!(
            r#"<html><head>"#,
            r#"<style>@media screen and (max-width: 600px) { .desktop-row { display: none !important; } }</style>"#,
            r#"<style>.ntes-edm-desktop { display: none; }</style>"#,
            r#"<style>"#,
            r#"  .edm-btn-webmail { display: block !important; }"#,
            r#"  .edm-btn-desktop { display: none !important; }"#,
            r#"  .mobile-btn-mm { display: none !important; }"#,
            r#"  body[data-nds-mobile="false"] .edm-btn-webmail { display: none !important; }"#,
            r#"</style>"#,
            r#"<style>"#,
            r#"  div.ntes-edm-desktop { display: block !important; }"#,
            r#"  div.ntes-edm-mobile { display: none !important; }"#,
            r#"</style>"#,
            r#"</head><body>"#,
            r#"<div class="ntes-edm-desktop desktop-row">"#,
            r#"  <p>您的账号刚刚登录</p>"#,
            r#"  <a class="edm-btn-webmail" href="https://reg.163.com/sec">查看安全活动</a>"#,
            r#"  <a class="edm-btn-desktop" href="https://mail.163.com/app">查看安全活动</a>"#,
            r#"</div>"#,
            r#"<div class="ntes-edm-mobile">"#,
            r#"  <p>您的账号刚刚登录</p>"#,
            r#"  <a class="mobile-btn-out" href="https://reg.163.com/sec">查看安全活动</a>"#,
            r#"  <a class="mobile-btn-mm" href="https://mail.163.com/app">查看安全活动</a>"#,
            r#"</div>"#,
            r#"</body></html>"#,
        );

        let res = sanitize_html_for_display(input, false);
        assert_eq!(
            res.html.matches("查看安全活动").count(),
            1,
            "重复的按钮/移动端副本未被去重: {}",
            res.html
        );
        assert_eq!(
            res.html.matches("您的账号刚刚登录").count(),
            1,
            "重复的正文未被去重: {}",
            res.html
        );
        assert!(res.html.contains("https://reg.163.com/sec"), "{}", res.html);
        assert!(
            !res.html.contains("https://mail.163.com/app"),
            "{}",
            res.html
        );
    }

    #[test]
    fn display_mode_handles_mobile_first_netease_alert_with_mso_comment() {
        // 复现真实网易「新设备登录提醒」（fe52c8e8）结构：
        // - style[0] 的 `@media (min-width: 750px)` 出现在 style[1] 之前，且带标签选择器 `div.ntes-edm-desktop`；
        // - style[1] 的顶层 `.ntes-edm-desktop { display: none !important }` 不得覆盖更高特异性的桌面规则；
        // - style[3] 被包在 `<!--[if mso | IE]> ... <![endif]-->` 注释内（会被忽略）；
        // - 最终必须保留桌面正文与唯一按钮 `edm-btn-webmail`，隐藏移动端与 `edm-btn-desktop`。
        let input = concat!(
            r#"<html><head>"#,
            r#"<style>@media screen and (min-width:750px) and (-webkit-min-device-pixel-ratio:1) { div.ntes-edm-desktop { display: block !important } div.ntes-edm-mobile { display: none !important } }</style>"#,
            r#"<style>.ntes-edm-desktop { display: none !important } .ntes-edm-mobile { display: block !important }</style>"#,
            r#"<style>.edm-btn-webmail { display: block !important } .edm-btn-desktop { display: none !important } body[data-nds-mobile="false"] .edm-btn-webmail { display: none !important }</style>"#,
            r#"</head><body>"#,
            r#"<!--[if mso | IE]><style>div.ntes-edm-desktop{display:block!important}div.ntes-edm-mobile{display:none!important}</style><![endif]-->"#,
            r#"<div class="ntes-edm-mobile" style="display:none"><p>新设备登录提醒</p><a href="https://m.example">查看安全活动</a></div>"#,
            r#"<div class="ntes-edm-desktop"><p>新设备登录提醒</p>"#,
            r#"<a class="edm-btn-webmail" href="https://reg.163.com/sec" style="display:block">查看安全活动</a>"#,
            r#"<a class="edm-btn-desktop" href="https://mail.163.com/app" style="display:block">查看安全活动</a>"#,
            r#"</div></body></html>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert_eq!(
            res.html.matches("新设备登录提醒").count(),
            1,
            "{}",
            res.html
        );
        assert_eq!(res.html.matches("查看安全活动").count(), 1, "{}", res.html);
        assert!(res.html.contains("https://reg.163.com/sec"), "{}", res.html);
        assert!(
            !res.html.contains("https://mail.163.com/app"),
            "{}",
            res.html
        );
    }

    #[test]
    fn display_mode_inlines_safe_style_block_rules_and_background_shorthand() {
        let input = concat!(
            r##"<style>"##,
            r##"  p { margin: 0 0 8px; color: #334155; }"##,
            r##"  .card { background: #f6f8f9; border-radius: 8px; padding: 16px; display: flex; justify-content: center; position: fixed; }"##,
            r##"  a.cta { background: #2563eb; color: #ffffff; height: 40px; background-image: url(https://evil.example/bg.png); }"##,
            r##"</style>"##,
            r##"<div class="card"><p style="color:#0f172a">正文</p><a class="cta" href="https://example.com">立即查看</a></div>"##,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(
            res.html.contains("background-color:#f6f8f9"),
            "{}",
            res.html
        );
        assert!(res.html.contains("border-radius:8px"), "{}", res.html);
        assert!(res.html.contains("display:flex"), "{}", res.html);
        assert!(res.html.contains("justify-content:center"), "{}", res.html);
        assert!(
            res.html.contains("background-color:#2563eb"),
            "{}",
            res.html
        );
        assert!(res.html.contains("height:40px"), "{}", res.html);
        // 内联样式覆盖标签样式，且危险属性被拦截
        assert!(res.html.contains("color:#0f172a"), "{}", res.html);
        assert!(!res.html.contains("position"), "{}", res.html);
        assert!(!res.html.contains("evil.example"), "{}", res.html);
    }

    #[test]
    fn display_mode_preserves_safe_inline_data_images_and_blocks_svg_or_html() {
        let input = concat!(
            r#"<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="联通Logo" width="180" height="40"></p>"#,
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
        assert!(res.html.contains(r#"alt="联通Logo""#), "{}", res.html);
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
    fn display_mode_keeps_zero_font_size_layout_wrapper_but_hides_real_preheaders() {
        // 复现 Issue #1：外层排版单元格使用 font-size:0;line-height:0 消除行内空隙，
        // 内层段落重新指定可见字号与行高，必须完整保留正文；真正隐藏的预读摘要仍须过滤。
        let input = concat!(
            r#"<div style="display:none;max-height:0;overflow:hidden">隐藏摘要A</div>"#,
            r#"<div style="max-height:0px;overflow:hidden;font-size:1px">隐藏摘要B</div>"#,
            r#"<div style="font-size:0;line-height:0;opacity:0;overflow:hidden">隐藏摘要C</div>"#,
            r#"<table><tr><td style="font-size:0;line-height:0">"#,
            r#"<p style="font-size:16px;line-height:24px">正文内容</p>"#,
            r#"</td></tr></table>"#,
            r#"<p>页脚</p>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(res.html.contains("正文内容"), "{}", res.html);
        assert!(res.html.contains("页脚"), "{}", res.html);
        assert!(!res.html.contains("隐藏摘要A"), "{}", res.html);
        assert!(!res.html.contains("隐藏摘要B"), "{}", res.html);
        assert!(!res.html.contains("隐藏摘要C"), "{}", res.html);
    }

    #[test]
    fn display_mode_respects_inline_override_vs_important_hidden_class() {
        let input = concat!(
            r#"<style>.soft-hide { display: none; } .hard-hide { display: none !important; }</style>"#,
            r#"<div class="soft-hide" style="display:block">内联覆盖可见</div>"#,
            r#"<div class="soft-hide">普通隐藏</div>"#,
            r#"<div class="hard-hide" style="display:block">强制隐藏</div>"#,
        );
        let res = sanitize_html_for_display(input, false);
        assert!(res.html.contains("内联覆盖可见"), "{}", res.html);
        assert!(!res.html.contains("普通隐藏"), "{}", res.html);
        assert!(!res.html.contains("强制隐藏"), "{}", res.html);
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
    fn display_steam_style_descendant_rules_preheader_bgcolor_and_soft_layout() {
        let input = r##"<html><head><style>
a { color:#000001; text-decoration:none }
.l-white a { color:#d8f2ff; }
.btn-18 a { display:block; padding:13px 10px; }
</style></head><body>
<table width="780" bgcolor="#7290c1">
  <tr><td style="font-size:0pt;line-height:0pt;color:transparent;">隐藏预读摘要</td></tr>
  <tr><td style="padding-left:85px;padding-right:85px;" bgcolor="#212429">
    <table style="table-layout:fixed;">
      <tr><th width="300"><td width="300" style="overflow:hidden;white-space:nowrap;">Euro Truck Simulator 2</td></th></tr>
    </table>
    <div class="btn-18 l-white"><a href="https://store.steampowered.com/">查看冬季特卖</a></div>
  </td></tr>
</table></body></html>"##;
        let out = sanitize_html_for_display(input, false);
        assert!(
            !out.html.contains("隐藏预读摘要"),
            "transparent+0pt 预读摘要应隐藏: {}",
            out.html
        );
        assert!(
            out.html.contains("color:#d8f2ff"),
            "后代选择器 .l-white a 应覆盖全局黑色链接: {}",
            out.html
        );
        assert!(
            out.html.contains("padding:13px 10px"),
            "后代选择器 .btn-18 a 的按钮内边距应保留: {}",
            out.html
        );
        assert!(
            out.html.contains("background-color:#212429"),
            "bgcolor 应同步镜像为 background-color: {}",
            out.html
        );
        assert!(
            !out.html.contains("padding-left:85px") && out.html.contains("padding-left:28px"),
            "过宽水平 padding 应收敛以免挤坏多栏卡片: {}",
            out.html
        );
        assert!(
            !out.html.contains("table-layout:fixed") && !out.html.contains("white-space:nowrap"),
            "table-layout:fixed 与裁切 nowrap 应柔化: {}",
            out.html
        );
        assert!(
            !out.html.contains("width=\"300\""),
            "300px 单元格硬宽属性应转为 max-width: {}",
            out.html
        );
    }

    #[test]
    fn display_mode_prevents_zero_line_height_overlap_and_preserves_spacers_and_center() {
        let input = r##"<table align="center" width="600">
          <tr>
            <th width="300" style="font-size:0pt;line-height:0pt;">
              <table width="100%" style="table-layout:fixed;">
                <tr>
                  <td width="300" style="font-size:14pt;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    Euro Truck Simulator 2 - Wheel Tuning Pack
                  </td>
                </tr>
              </table>
            </th>
            <th width="10" style="font-size:0pt;line-height:0pt;"></th>
            <th width="300" style="font-size:0pt;line-height:0pt;">
              <td width="300" style="font-size:14pt;">Road to the Black Sea</td>
            </th>
          </tr>
        </table>"##;
        let out = sanitize_html_for_display(input, false);
        assert!(
            out.html.contains("line-height:1.4"),
            "有可见字号或取消 nowrap 后应自动补全行高防止折行重叠: {}",
            out.html
        );
        assert!(
            out.html.contains("margin-left:auto;margin-right:auto"),
            "align=center 的表格应保留居中外边距避免顶到最左: {}",
            out.html
        );
        assert!(
            out.html.contains("width:10px;min-width:10px"),
            "小宽度间隔列应保留列宽避免两栏贴死: {}",
            out.html
        );
    }
}
