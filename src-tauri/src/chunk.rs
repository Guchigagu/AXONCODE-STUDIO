use crate::db::{module_key, module_label, module_zh};
use crate::models::{FactField, FileEntry, PseudoNode, ReadingStep};
use crate::parser::{static_block_title, FileParse, ParsedSymbol, RawBlock};
use std::collections::HashSet;

pub fn node_id(file_id: &str, qualname: &str, kind: &str, start: usize, end: usize) -> String {
    let raw = format!("{}|{}|{}|{}-{}", file_id, qualname, kind, start, end);
    let h = crate::config::sha256_hex(raw.as_bytes());
    format!("n{}", &h[..16])
}

pub fn kind_zh(kind: &str) -> &'static str {
    match kind {
        "function" => "函数",
        "class" => "类",
        "method" => "方法",
        "interface" => "接口",
        "type" => "类型",
        "enum" => "枚举",
        "constant" => "常量",
        "variable" => "变量",
        "init" => "模块级初始化",
        "section" => "章节",
        "md_section" => "章节",
        "css_rule" => "样式规则",
        "css_vars" => "样式变量",
        "css_keyframes" => "关键帧动画",
        "css_font" => "字体声明",
        "css_media" => "媒体查询",
        "css_import" => "引入样式",
        "css_at" => "样式指令",
        "css_part" => "规则分段",
        "html_head" => "文档头部",
        "html_body" => "页面主体",
        "html_section" => "页面区块",
        "json_key" => "配置项",
        "json_array_part" => "数组分段",
        "json_struct" => "结构块",
        "shell_fn" => "脚本函数",
        "shell_block" => "命令段",
        "file" => "文件",
        _ => "符号",
    }
}

fn human_token_zh(tok: &str) -> Option<&'static str> {
    let t = tok.to_lowercase();
    Some(match t.as_str() {
        "app" => "应用",
        "shell" => "外壳",
        "html" => "页面",
        "body" => "主体",
        "map" => "图谱",
        "lead" => "说明",
        "glow" => "光晕",
        "mask" | "overlay" => "遮罩",
        "modal" => "弹窗",
        "popover" => "气泡",
        "wrapper" => "容器",
        "inner" => "内部",
        "content" => "内容",
        "media" => "媒体",
        "image" | "img" => "图片",
        "nav" => "导航",
        "logo" => "标志",
        "hint" => "提示",
        "error" => "错误",
        "warn" | "warning" => "警告",
        "arrow" => "箭头",
        "label" => "标签",
        "input" => "输入框",
        "field" => "领域",
        "radio" => "单选项",
        "check" => "勾选",
        "checkbox" => "勾选框",
        "toggle" => "开关",
        "detail" => "详情",
        "summary" => "摘要",
        "empty" => "空状态",
        "error" => "错误提示",
        "tooltip" => "提示气泡",
        "legend" => "图例",
        "course" => "课程",
        "node" => "节点",
        "link" => "连线",
        "edge" => "连线",
        "letter" => "字母",
        "index" => "索引",
        "number" => "编号",
        "divider" => "分隔",
        "separator" => "分隔",
        "footer" => "底部栏",
        "header" => "顶部栏",
        "titlebar" => "标题栏",
        "window" => "窗口",
        "control" => "控件",
        "zoom" => "缩放",
        "search" => "搜索框",
        "btn" | "button" => "按钮",
        "chip" => "标签",
        "pill" => "胶囊",
        "dot" => "圆点",
        "wave" => "波纹",
        "ring" => "圆环",
        "bar" => "条形",
        "track" => "轨道",
        "progress" => "进度",
        "avatar" => "头像",
        "badge" => "徽标",
        "tab" => "标签页",
        "tabs" => "标签栏",
        "panel" => "面板",
        "card" => "卡片",
        "list" => "列表",
        "tree" => "树",
        "table" => "表格",
        "calendar" | "cal" => "日历",
        "day" => "日期",
        "week" => "周视图",
        "month" => "月份",
        "year" => "年份",
        "dept" | "department" => "部门",
        "status" => "状态",
        "meta" => "元信息",
        "count" => "数量",
        "total" => "总量",
        "form" => "表单",
        "group" => "分组",
        "section" => "区块",
        "row" => "行",
        "col" | "column" => "列",
        "cell" => "单元格",
        "scroll" => "滚动条",
        "code" => "代码",
        "editor" => "编辑器",
        "file" => "文件",
        "menu" => "菜单",
        "dropdown" => "下拉",
        "sub" => "副标题",
        "text" => "文本",
        "title" => "标题",
        "icon" => "图标",
        "tag" => "标签",
        "settings" => "运行参数",
        "setting" => "设置",
        "guide" => "导览",
        "wizard" => "向导",
        "toast" => "轻提示",
        "dialog" => "对话框",
        "timeline" => "时间线",
        "graph" => "图谱",
        "svg" => "图形",
        "canvas" => "画布",
        "placeholder" => "占位",
        "loading" => "加载状态",
        "spinner" => "加载动画",
        "pulse" => "脉冲",
        "flash" => "闪烁",
        "fade" => "淡入淡出",
        "slide" => "滑动",
        "active" => "激活",
        "current" => "当前",
        "today" => "今日",
        "selected" => "选中",
        "focused" => "聚焦",
        "disabled" => "禁用",
        "hover" => "悬停",
        "open" => "展开",
        "closed" => "收起",
        "hidden" => "隐藏",
        "visible" => "可见",
        "sidebar" | "rail" => "侧栏",
        "nav" | "navigation" => "导航",
        "header" | "topbar" => "顶部栏",
        "footer" => "底部栏",
        "titlebar" => "标题栏",
        "toolbar" => "工具条",
        "button" | "btn" => "按钮",
        "input" => "输入框",
        "select" => "选择器",
        "toggle" | "switch" => "开关",
        "panel" => "面板",
        "card" => "卡片",
        "modal" => "弹窗",
        "dialog" => "对话框",
        "toast" => "轻提示",
        "tooltip" => "提示气泡",
        "tree" => "树",
        "list" => "列表",
        "item" => "条目",
        "row" => "行",
        "node" => "节点",
        "edge" => "连线",
        "graph" => "图谱",
        "svg" => "图形",
        "canvas" => "画布",
        "timeline" => "时间线",
        "legend" => "图例",
        "badge" => "徽标",
        "tab" => "标签页",
        "tabs" => "标签栏",
        "form" => "表单",
        "search" => "搜索框",
        "zoom" => "缩放控件",
        "empty" => "空状态",
        "scroll" => "滚动条",
        "code" => "代码",
        "editor" => "编辑器",
        "file" => "文件",
        "dir" => "目录",
        "settings" => "运行参数",
        "setting" => "设置",
        "detail" => "详情",
        "guide" => "导览",
        "wizard" => "向导",
        "hint" => "提示",
        "dept" => "部门",
        "department" => "部门",
        "chart" => "图表",
        "charts" => "图表",
        "progress" => "进度",
        "status" => "状态",
        "avatar" => "头像",
        "menu" => "菜单",
        "dropdown" => "下拉",
        "chip" => "标签",
        "tag" => "标签",
        "link" => "链接",
        "icon" => "图标",
        "title" => "标题",
        "text" => "文本",
        "note" => "备注",
        "notes" => "备注",
        "name" => "名称",
        "version" => "版本号",
        "enabled" => "启用开关",
        "rules" => "规则清单",
        "config" => "配置参数",
        "data" => "数据",
        "error" => "错误提示",
        "warning" => "警告提示",
        "loading" => "加载状态",
        "spinner" => "加载动画",
        "flash" => "闪烁",
        "pulse" => "脉冲",
        "fade" => "淡入淡出",
        "slide" => "滑动",
        "readme" => "说明文档",
        "day" | "days" => "日期",
        "week" | "weeks" => "周视图",
        "month" | "months" => "月份",
        "cal" | "calendar" => "日历",
        "course" | "courses" => "课程",
        "field" | "fields" => "领域",
        "report" | "reports" => "报告",
        "control" | "controls" => "控件",
        "subtitle" | "sub" => "副标题",
        "meta" => "元信息",
        "marker" => "标记",
        "track" => "轨道",
        "ring" => "圆环",
        "grid" => "网格",
        "box" => "盒子",
        "wrap" => "容器",
        "dot" | "dots" => "圆点",
        "line" | "lines" => "线条",
        "bar" | "bars" => "条",
        "active" => "激活",
        "current" => "当前",
        "focused" => "聚焦",
        "selected" => "选中",
        "disabled" => "禁用",
        "hidden" => "隐藏",
        "visible" => "可见",
        _ => return None,
    })
}

fn humanize_ident(name: &str) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            if ch.is_uppercase() && !cur.is_empty() {
                if let Some(z) = human_token_zh(&cur) {
                    parts.push(z.to_string());
                }
                cur.clear();
            }
            cur.push(ch.to_ascii_lowercase());
        } else {
            if !cur.is_empty() {
                if let Some(z) = human_token_zh(&cur) {
                    parts.push(z.to_string());
                }
                cur.clear();
            }
        }
    }
    if !cur.is_empty() {
        if let Some(z) = human_token_zh(&cur) {
            parts.push(z.to_string());
        }
    }
    parts.dedup();
    if parts.is_empty() {
        None
    } else {
        let mut s = parts.join("");
        if s.chars().count() < 4 {
            s.push_str("选项");
        }
        Some(s)
    }
}

pub fn css_selector_qualifier(name: &str) -> Option<String> {
    let first = name.split(',').next().unwrap_or(name).trim();
    if first.is_empty() || first == "*" {
        return None;
    }
    // 取首个简单选择器片段（类/ID/标签），去掉伪类与组合符，仅保留简洁标识
    let mut out = String::new();
    let mut started = false;
    for ch in first.chars() {
        if ch == '.' || ch == '#' {
            if started && !out.is_empty() {
                break;
            }
            started = true;
            out.push(ch);
        } else if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            if started || ch.is_ascii_alphabetic() {
                started = true;
                out.push(ch);
            }
        } else if ch == ' ' || ch == '>' || ch == '+' || ch == '~' || ch == ':' || ch == '[' {
            if out.chars().any(|c| c != '.' && c != '#') {
                break;
            }
            if ch == ':' || ch == '[' {
                break;
            }
        }
    }
    let out = out.trim().to_string();
    if out.chars().count() >= 2 {
        Some(out)
    } else {
        None
    }
}

fn css_state_suffix(name: &str) -> &'static str {
    let l = name.to_lowercase();
    if l.contains(":hover") || l.contains(".hover") {
        "悬停态"
    } else if l.contains(":focus") || l.contains(".focus") {
        "聚焦态"
    } else if l.contains(":active") || l.contains(".active") {
        "激活态"
    } else if l.contains(":disabled") || l.contains(".disabled") {
        "禁用态"
    } else if l.contains(":checked") || l.contains(".checked") || l.contains(".today") || l.contains(".current") {
        "选中态"
    } else if l.contains("::before") || l.contains("::after") {
        "装饰"
    } else {
        ""
    }
}

fn is_cjk_char(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// 相邻重复片段合并（仅限中文片段，如「激活激活态」→「激活态」「部门部门」→「部门」）。
pub fn collapse_adjacent_repeats(s: &str) -> String {
    let mut chars: Vec<char> = s.chars().collect();
    let mut changed = true;
    while changed {
        changed = false;
        let n = chars.len();
        'outer: for p in 1..=8usize {
            if n < 2 * p {
                continue;
            }
            for i in 0..=(n - 2 * p) {
                let mut same = true;
                let mut cjk = false;
                for k in 0..p {
                    if chars[i + k] != chars[i + p + k] {
                        same = false;
                        break;
                    }
                    if is_cjk_char(chars[i + k]) {
                        cjk = true;
                    }
                }
                if same && cjk {
                    chars.drain(i..i + p);
                    changed = true;
                    break 'outer;
                }
            }
        }
    }
    chars.into_iter().collect()
}

/// 去掉含行号范围的括注（如「（.dept-tab · L1079–1080）」「（L12–30）」），范围只出现在右侧元信息。
fn strip_range_parens(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '（' || c == '(' {
            let close = if c == '（' { '）' } else { ')' };
            if let Some(rel) = chars[i + 1..].iter().position(|&x| x == close) {
                let inner: String = chars[i + 1..i + 1 + rel].iter().collect();
                let has_l_range = inner
                    .chars()
                    .zip(inner.chars().skip(1))
                    .any(|(a, b)| a == 'L' && b.is_ascii_digit());
                if has_l_range {
                    i = i + 1 + rel + 1;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

pub fn strip_selector_parens(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '（' || c == '(' {
            let close = if c == '（' { '）' } else { ')' };
            if let Some(rel) = chars[i + 1..].iter().position(|&x| x == close) {
                let inner: String = chars[i + 1..i + 1 + rel].iter().collect();
                let it = inner.trim();
                if it.starts_with('.') || it.starts_with('#') {
                    i = i + 1 + rel + 1;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    out.trim().to_string()
}

/// 展示/入库前的标题清洗：去除重复范围、合并相邻重复片段、归并连续空白。
pub fn tidy_title(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return String::new();
    }
    let s = strip_range_parens(t);
    let s = collapse_adjacent_repeats(&s);
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 完整首选择器片段（含状态类，如 `.dept-tab.active`），用于区分同族规则块
pub fn css_full_qualifier(name: &str) -> Option<String> {
    let first = name.split(',').next().unwrap_or(name).trim();
    if first.is_empty() || first == "*" {
        return None;
    }
    let mut out = String::new();
    for ch in first.chars() {
        if ch.is_whitespace() || matches!(ch, '>' | '+' | '~' | '[') {
            break;
        }
        out.push(ch);
        if out.chars().count() >= 28 {
            break;
        }
    }
    let out = out.trim().trim_end_matches(':').to_string();
    if out.chars().count() >= 2 {
        Some(out)
    } else {
        None
    }
}

fn humanize_css_title(kind: &str, name: &str) -> String {
    let n = name.trim();
    let qual = css_selector_qualifier(n);
    let qual_txt = qual.as_ref().map(|q| format!("（{}）", q)).unwrap_or_default();
    let base = match kind {
        "css_vars" => return "全局配色与间距变量".to_string(),
        "css_font" => return "自定义字体声明".to_string(),
        "css_import" => return "引入外部样式资源".to_string(),
        "css_keyframes" => {
            let h = humanize_ident(n).unwrap_or_else(|| "界面元素".into());
            return tidy_title(&format!("{}关键帧动画{}", h, qual_txt));
        }
        "css_media" => {
            let cond = media_condition_summary(n);
            let h = humanize_ident(n).unwrap_or_else(|| "多尺寸".into());
            return match cond {
                Some(c) => format!("{}响应式适配（{}）", h, c),
                None => format!("{}响应式适配规则", h),
            };
        }
        "css_part" => {
            if name.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
                return tidy_title(name);
            }
            return tidy_title(&format!("长规则样式声明{}", qual_txt));
        }
        "css_at" => return tidy_title(&format!("特殊样式指令声明{}", qual_txt)),
        _ => n,
    };
    if base == "*" {
        return "全局盒模型重置".to_string();
    }
    let state = css_state_suffix(base);
    let h = humanize_ident(base);
    let title = match h {
        Some(mut s) => {
            // 选择器已隐含状态词时去掉重复部分，避免「激活激活态」
            if !state.is_empty() {
                let kw = if state == "装饰" { "装饰" } else { state.trim_end_matches('态') };
                if !kw.is_empty() {
                    if let Some(pre) = s.strip_suffix(kw) {
                        if !pre.is_empty() {
                            s = pre.to_string();
                        }
                    }
                }
            }
            format!("{}{}样式{}", s, state, qual_txt)
        }
        None => {
            // 选择器无法翻译时不再把选择器文本同时当作主语与括注
            format!("界面元素{}样式与布局{}", state, qual_txt)
        }
    };
    tidy_title(&title)
}

/// 提取 @media 条件里的断点/条件描述，用于区分不同响应式分组
fn media_condition_summary(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let idx = lower.find("@media")?;
    let rest = &text[idx + 6..];
    let cond = rest.split('{').next().unwrap_or("").trim();
    if cond.is_empty() {
        return None;
    }
    let cl = cond.to_lowercase();
    let mut parts: Vec<String> = Vec::new();
    for seg in cl.split("and").flat_map(|s| s.split(',')).map(|s| s.trim()) {
        if let Some(v) = seg.strip_prefix("(max-width:") {
            let v = v.trim_end_matches(')').trim();
            if !v.is_empty() {
                parts.push(format!("宽度不超过 {}", v));
            }
        } else if let Some(v) = seg.strip_prefix("(min-width:") {
            let v = v.trim_end_matches(')').trim();
            if !v.is_empty() {
                parts.push(format!("宽度不小于 {}", v));
            }
        } else if seg.contains("prefers-color-scheme:dark") || seg.contains("prefers-color-scheme: dark") {
            parts.push("深色主题".into());
        } else if seg.contains("prefers-reduced-motion") {
            parts.push("减弱动效".into());
        } else if seg.contains("hover: hover") {
            parts.push("支持悬停设备".into());
        } else if seg.contains("orientation: portrait") {
            parts.push("竖屏".into());
        } else if seg.contains("orientation: landscape") {
            parts.push("横屏".into());
        } else if seg.starts_with('(') && seg.ends_with(')') && seg.len() <= 40 {
            parts.push(seg.trim_matches(|c| c == '(' || c == ')').to_string());
        }
    }
    parts.dedup();
    if parts.is_empty() {
        None
    } else {
        Some(parts.into_iter().take(2).collect::<Vec<_>>().join(" 且 "))
    }
}

pub fn static_symbol_title(kind: &str, name: &str) -> String {
    let short: String = trunc_chars(name, 14);
    match kind {
        "css_rule" | "css_vars" | "css_keyframes" | "css_font" | "css_media" | "css_import" | "css_at" | "css_part" => {
            return humanize_css_title(kind, name);
        }
        "html_head" => {
            return if name == "head" || name.trim().is_empty() {
                "文档头部".to_string()
            } else {
                "页面头部与元信息".to_string()
            };
        }
        "html_body" => return "页面主体结构".to_string(),
        "html_section" => {
            let h = humanize_ident(name).unwrap_or_else(|| "页面区块".into());
            return format!("页面{}区块", h);
        }
        "json_struct" => return name.to_string(),
        "json_key" => {
            let h = humanize_ident(&short).unwrap_or_else(|| "配置参数".into());
            if h == "配置参数" {
                return "配置文件参数项".to_string();
            }
            return format!("{}说明", h);
        }
        "json_array_part" => return "配置数组清单分段".to_string(),
        "md_section" => {
            let h = humanize_ident(&short).unwrap_or_else(|| "文档内容".into());
            return format!("{}章节说明", h);
        }
        "shell_fn" => {
            let h = humanize_ident(&short).unwrap_or_else(|| "脚本入口".into());
            return format!("{}任务入口", h);
        }
        "shell_block" => {
            let cleaned = clean_label_text(&short);
            let cleaned = strip_kind_prefix(&cleaned);
            if cleaned.is_empty() {
                return "脚本命令步骤".to_string();
            } else if cleaned.contains(' ') || cleaned.chars().any(|c| c.is_ascii_alphanumeric()) {
                return "脚本命令步骤".to_string();
            } else {
                return format!("{}脚本步骤", cleaned);
            }
        }
        _ => {}
    }
    let short10: String = trunc_chars(name, 10);
    let verb = match kind {
        "function" => "定义函数",
        "class" => "定义类",
        "method" => "定义方法",
        "interface" => "定义接口",
        "type" => "定义类型",
        "enum" => "定义枚举",
        "constant" => "定义常量",
        "variable" => "定义变量",
        "init" => "模块级初始化",
        "section" => return name.to_string(),
        _ => "定义符号",
    };
    if short10.is_empty() {
        verb.to_string()
    } else {
        format!("{} {}", verb, short10)
    }
}

fn fact(field: &str, label: &str, value: &str, source: &str, confidence: &str) -> FactField {
    FactField {
        field: field.into(),
        label: label.into(),
        value: if value.trim().is_empty() { "无".into() } else { value.to_string() },
        source: source.into(),
        confidence: confidence.into(),
    }
}

fn writes_side_effect(calls: &[String]) -> Vec<String> {
    let keys = [
        "insert", "update", "delete", "write", "save", "lock", "log", "console", "print",
        "fetch", "post", "request", "send", "notify", "emit", "remove", "create", "set", "put",
        "commit", "execute", "push", "append",
    ];
    let mut out = Vec::new();
    for c in calls {
        let lower = c.to_lowercase();
        if keys.iter().any(|k| lower.contains(k)) {
            out.push(c.clone());
        }
    }
    out
}

fn symbol_facts(sym: &crate::models::SymbolInfo, file: &FileEntry) -> Vec<FactField> {
    let role = match sym.kind.as_str() {
        "function" | "method" => format!("实现 {} 的完整逻辑", sym.name),
        "class" => format!("定义 {} 数据结构与行为", sym.name),
        "interface" => format!("约定 {} 的数据契约", sym.name),
        "type" => format!("定义 {} 类型", sym.name),
        "enum" => format!("定义 {} 枚举", sym.name),
        "constant" => format!("保存 {} 常量", sym.name),
        "variable" => format!("保存 {} 变量", sym.name),
        "init" => "执行模块级初始化".into(),
        "section" => format!("文档章节：{}", sym.name),
        "md_section" => format!("文档章节：{}", sym.name),
        "css_rule" => format!("定义样式规则 {}", sym.name),
        "css_vars" => "定义全局 CSS 变量".into(),
        "css_keyframes" => format!("定义关键帧动画 {}", sym.name),
        "css_font" => "声明字体资源".into(),
        "css_media" => format!("定义媒体/条件规则 {}", sym.name),
        "css_import" => "引入外部样式资源".into(),
        "css_at" => format!("声明样式指令 {}", sym.name),
        "css_part" => format!("样式规则内部分段 {}", sym.name),
        "html_head" => "定义文档头部元信息".into(),
        "html_body" => "定义页面主体结构".into(),
        "html_section" => format!("定义页面区块 {}", sym.name),
        "json_key" => format!("定义顶层配置项 {}", sym.name),
        "json_array_part" => format!("大数组分段 {}", sym.name),
        "shell_fn" => format!("实现脚本函数 {}", sym.name),
        "shell_block" => format!("执行脚本命令序列 {}", sym.name),
        _ => format!("定义 {}", sym.name),
    };
    let details = if sym.doc.trim().is_empty() {
        "无".to_string()
    } else {
        sym.doc.clone()
    };
    let mut io = String::new();
    if !sym.signature.trim().is_empty() {
        io.push_str("签名：");
        io.push_str(&sym.signature);
    }
    if !sym.members.is_empty() {
        if !io.is_empty() {
            io.push('\n');
        }
        io.push_str("成员：");
        io.push_str(&sym.members.iter().take(8).cloned().collect::<Vec<_>>().join("、"));
    }
    let side_calls = writes_side_effect(&sym.calls);
    let side = if side_calls.is_empty() {
        "无".to_string()
    } else {
        format!("调用 {}", side_calls.join("、"))
    };
    let downstream = if sym.calls.is_empty() {
        "无".to_string()
    } else {
        sym.calls.iter().take(8).cloned().collect::<Vec<_>>().join("、")
    };
    let upstream = format!("上游：无\n下游：{}", downstream);
    let mut fields = vec![
        fact("role", "作用", &role, "static", "medium"),
        fact("details", "功能细节", &details, "static", if details == "无" { "low" } else { "medium" }),
        fact("io", "输入输出", &io, "static", if io.is_empty() { "low" } else { "medium" }),
        fact("side_effects", "副作用", &side, "static", "medium"),
        fact("upstream", "上下游", &upstream, "static", "medium"),
        fact("failure_modes", "失败模式", "无", "static", "low"),
    ];
    if matches!(sym.kind.as_str(), "class" | "interface" | "type" | "enum") {
        let key_fields = if sym.members.is_empty() {
            "无".to_string()
        } else {
            sym.members.join("、")
        };
        let heritage = if sym.heritage.trim().is_empty() { "无".to_string() } else { sym.heritage.clone() };
        let layer = format!("模块：{}", module_zh(&module_key(&file.rel_path)));
        fields.push(fact("class_role", "职责边界", "无", "static", "low"));
        fields.push(fact("class_fields", "关键字段", &key_fields, "static", "medium"));
        fields.push(fact("class_inheritance", "继承关系", &heritage, "static", "medium"));
        fields.push(fact("class_layer", "架构位置", &layer, "static", "medium"));
    }
    fields
}

fn block_facts(raw: &RawBlock, parent_name: &str, syl: &str) -> Vec<FactField> {
    let title = static_block_title(&raw.node_kind);
    let mut calls = raw.calls.clone();
    calls.dedup();
    let calls_text = if calls.is_empty() {
        String::new()
    } else {
        calls.iter().take(4).cloned().collect::<Vec<_>>().join("、")
    };
    let role = if calls_text.is_empty() {
        format!("{}（L{}–{}）", title, raw.start_line, raw.end_line)
    } else {
        format!("{}，调用 {}", title, calls_text)
    };
    let side_calls = writes_side_effect(&calls);
    let side = if side_calls.is_empty() {
        "无".to_string()
    } else {
        format!("调用 {}", side_calls.join("、"))
    };
    let upstream = format!("上游：所属符号 {}\n下游：{}", parent_name, if calls_text.is_empty() { "无".into() } else { calls_text.clone() });
    let _ = syl;
    vec![
        fact("role", "作用", &role, "static", "medium"),
        fact("details", "功能细节", if calls_text.is_empty() { "无" } else { &calls_text }, "static", if calls_text.is_empty() { "low" } else { "medium" }),
        fact("io", "输入输出", "无", "static", "low"),
        fact("side_effects", "副作用", &side, "static", "medium"),
        fact("upstream", "上下游", &upstream, "static", "medium"),
        fact("failure_modes", "失败模式", "无", "static", "low"),
    ]
}

#[derive(Clone)]
struct StmtAct {
    kind: &'static str,
    target: String,
    detail: String,
    text: String,
    compact: String,
}

fn strip_stmt_end(s: &str) -> String {
    let mut t = s.trim();
    loop {
        let before = t;
        t = t.trim_end();
        if let Some(x) = t.strip_suffix(';') {
            t = x;
        }
        if let Some(x) = t.strip_suffix('{') {
            t = x;
        }
        if t == before {
            break;
        }
    }
    t.trim().to_string()
}

fn split_paren_at(s: &str, open: usize) -> Option<(String, String)> {
    let bytes = s.as_bytes();
    if open >= bytes.len() || bytes[open] != b'(' {
        return None;
    }
    let mut depth = 0i32;
    for (i, ch) in s[open..].char_indices() {
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
            if depth == 0 {
                let inner = s[open + 1..open + i].trim().to_string();
                let rest = s[open + i + 1..].trim().to_string();
                return Some((inner, rest));
            }
        }
    }
    None
}

fn strip_kw<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    if s == kw {
        return Some("");
    }
    if let Some(r) = s.strip_prefix(kw) {
        let first = r.chars().next();
        if first.map(|c| !c.is_ascii_alphanumeric() && c != '_').unwrap_or(true) {
            return Some(r.trim());
        }
    }
    None
}

fn strip_decl_prefix(mut t: &str) -> &str {
    loop {
        let before = t;
        for p in ["export ", "default ", "pub ", "async ", "declare "] {
            if let Some(r) = t.strip_prefix(p) {
                t = r.trim_start();
            }
        }
        if t == before {
            break;
        }
    }
    t
}

fn parse_if_head(line: &str) -> Option<(String, String)> {
    let t = line.trim();
    let rest = if let Some(r) = t.strip_prefix("} else if") {
        r.trim()
    } else if let Some(r) = t.strip_prefix("else if") {
        r.trim()
    } else if t.starts_with("if ") || t.starts_with("if(") {
        t[2..].trim()
    } else {
        return None;
    };
    if !rest.starts_with('(') {
        return None;
    }
    split_paren_at(rest, 0).map(|(cond, after)| (cond, after))
}

fn audit_simple_lvalue(lhs: &str) -> bool {
    let l = lhs.trim();
    !l.is_empty()
        && l.len() <= 60
        && l.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '[' | ']' | '$' | '\''))
}

fn split_top_commas(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth = 0i32;
    for ch in s.chars() {
        match ch {
            '(' | '[' | '{' => {
                depth += 1;
                cur.push(ch);
            }
            ')' | ']' | '}' => {
                depth -= 1;
                cur.push(ch);
            }
            ',' if depth <= 0 => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn find_aug_op(t: &str) -> Option<(&'static str, usize)> {
    let ops = ["&&=", "||=", "??=", "+=", "-=", "*=", "/=", "%="];
    let mut best: Option<(&'static str, usize)> = None;
    for op in ops {
        let mut from = 0usize;
        while let Some(rel) = t[from..].find(op) {
            let idx = from + rel;
            let prev = if idx > 0 { t.as_bytes()[idx - 1] } else { 0 };
            let after = t.as_bytes().get(idx + op.len()).copied().unwrap_or(0);
            let prev_ok = !matches!(prev, b'=' | b'!' | b'<' | b'>' | b'&' | b'|' | b'^' | b':');
            let after_ok = after != b'=' && after != b'>';
            if prev_ok && after_ok && audit_simple_lvalue(t[..idx].trim()) {
                match best {
                    Some((_, b)) if b <= idx => {}
                    _ => best = Some((op, idx)),
                }
                break;
            }
            from = idx + 1;
        }
    }
    best
}

fn find_plain_assign(t: &str) -> Option<usize> {
    let b = t.as_bytes();
    let mut depth = 0i32;
    for i in 0..b.len() {
        match b[i] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
        if b[i] == b'=' && depth <= 0 {
            let prev = if i > 0 { b[i - 1] } else { 0 };
            let next = if i + 1 < b.len() { b[i + 1] } else { 0 };
            if matches!(
                prev,
                b'=' | b'!' | b'<' | b'>' | b'+' | b'-' | b'*' | b'/' | b'%' | b'&' | b'|' | b'^' | b'?' | b':'
            ) {
                continue;
            }
            if next == b'=' || next == b'>' {
                continue;
            }
            return Some(i);
        }
    }
    None
}

/// 从单行源码提炼「谁被改成什么 / 返回什么 / 调用什么」的具体动作短语。
fn describe_stmt(raw: &str) -> Option<StmtAct> {
    let line = raw.trim();
    if line.is_empty()
        || line.starts_with("//")
        || line.starts_with('#')
        || line.starts_with("/*")
        || line.starts_with('*')
        || line.starts_with("<!--")
    {
        return None;
    }
    if matches!(line, "{" | "}" | "};" | "});" | ")" | ");" | "]" | "]:" | "else {" | "} else {" | "else")
    {
        return None;
    }
    let t = strip_stmt_end(line);
    if t.is_empty() {
        return None;
    }
    let head = strip_decl_prefix(&t);

    // 定义函数 / 类
    for kw in ["function ", "def ", "fn ", "func "] {
        if let Some(pos) = head.find(kw) {
            let before = head[..pos].trim();
            if before.is_empty() || before.chars().all(|c| c.is_ascii_alphabetic() || c.is_whitespace()) {
                let rest = head[pos + kw.len()..].trim_start().trim_start_matches('*').trim_start();
                let name_part = if let Some(op) = rest.find('(') {
                    let mut depth = 0i32;
                    let mut end = rest.len();
                    for (i, ch) in rest[op..].char_indices() {
                        if ch == '(' {
                            depth += 1;
                        } else if ch == ')' {
                            depth -= 1;
                            if depth == 0 {
                                end = op + i + 1;
                                break;
                            }
                        }
                    }
                    rest[..end].trim().to_string()
                } else {
                    rest.split_whitespace().next().unwrap_or("").trim_end_matches(':').to_string()
                };
                if !name_part.is_empty() {
                    let target = name_part.split('(').next().unwrap_or("").to_string();
                    let text = format!("定义 {}", name_part);
                    return Some(StmtAct { kind: "def", target, detail: String::new(), compact: text.clone(), text });
                }
            }
        }
    }
    if let Some(pos) = head.find("class ") {
        let before = head[..pos].trim();
        if before.is_empty() || before.chars().all(|c| c.is_ascii_alphabetic() || c.is_whitespace()) {
            let name = head[pos + 6..]
                .split(|c: char| c.is_whitespace() || c == '{' || c == '(' || c == ':')
                .next()
                .unwrap_or("")
                .trim();
            if !name.is_empty() {
                let text = format!("定义类 {}", name);
                return Some(StmtAct {
                    kind: "def",
                    target: name.to_string(),
                    detail: String::new(),
                    compact: text.clone(),
                    text,
                });
            }
        }
    }

    // return / throw / break / continue
    if let Some(expr) = strip_kw(head, "return") {
        let e = expr.trim().trim_end_matches(';').trim().to_string();
        let text = if e.is_empty() { "提前返回".to_string() } else { format!("返回 {}", e) };
        return Some(StmtAct { kind: "return", target: String::new(), detail: e, compact: text.clone(), text });
    }
    for kw in ["throw", "raise"] {
        if let Some(expr) = strip_kw(head, kw) {
            let e = expr.trim().trim_end_matches(';').trim().to_string();
            let text = if e.is_empty() { "抛出错误".to_string() } else { format!("抛出 {}", e) };
            return Some(StmtAct { kind: "throw", target: String::new(), detail: e, compact: text.clone(), text });
        }
    }
    if head == "break" || head == "continue" {
        let text = if head == "break" { "跳出循环" } else { "继续下一轮循环" };
        return Some(StmtAct {
            kind: "jump",
            target: String::new(),
            detail: String::new(),
            compact: text.to_string(),
            text: text.to_string(),
        });
    }

    // 变量声明
    for kw in ["const ", "let ", "var ", "final ", "static ", "readonly "] {
        if let Some(rest) = head.strip_prefix(kw) {
            let rest = rest.trim();
            if rest.is_empty() {
                break;
            }
            let parts = split_top_commas(rest);
            let mut names: Vec<String> = Vec::new();
            let mut fulls: Vec<String> = Vec::new();
            let mut first_detail = String::new();
            for part in &parts {
                if let Some(eq) = find_plain_assign(part) {
                    let raw_name = part[..eq].trim();
                    let name = raw_name.split(':').next().unwrap_or(raw_name).trim().to_string();
                    let rhs = part[eq + 1..].trim().trim_end_matches(';').trim().to_string();
                    if !name.is_empty() && audit_simple_lvalue(&name) {
                        if first_detail.is_empty() && !rhs.is_empty() {
                            first_detail = rhs.clone();
                        }
                        names.push(name.clone());
                        fulls.push(format!("{} = {}", name, rhs));
                    }
                } else {
                    let name = part
                        .trim()
                        .split(':')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !name.is_empty() && audit_simple_lvalue(&name) {
                        names.push(name.clone());
                        fulls.push(name);
                    }
                }
            }
            if !names.is_empty() {
                let full = format!("初始化 {}", fulls.join("、"));
                let compact = format!("初始化 {}", names.join("、"));
                return Some(StmtAct {
                    kind: "decl",
                    target: names.join("、"),
                    detail: first_detail,
                    compact,
                    text: full,
                });
            }
        }
    }

    // 自增 / 自减
    if let Some(stem) = head.strip_suffix("++") {
        if audit_simple_lvalue(stem) {
            let text = format!("把 {} 加 1", stem.trim());
            return Some(StmtAct { kind: "assign", target: stem.trim().to_string(), detail: "1".into(), compact: text.clone(), text });
        }
    }
    if let Some(stem) = head.strip_suffix("--") {
        if audit_simple_lvalue(stem) {
            let text = format!("把 {} 减 1", stem.trim());
            return Some(StmtAct { kind: "assign", target: stem.trim().to_string(), detail: "1".into(), compact: text.clone(), text });
        }
    }

    // 复合赋值
    if let Some((op, idx)) = find_aug_op(&t) {
        let lhs = t[..idx].trim().to_string();
        let rhs = t[idx + op.len()..].trim().trim_end_matches(';').trim().to_string();
        if audit_simple_lvalue(&lhs) && !rhs.is_empty() {
            let (kind, text) = match op {
                "+=" => ("accum", format!("把 {} 累加到 {}", rhs, lhs)),
                "-=" => ("assign", format!("从 {} 减去 {}", lhs, rhs)),
                "*=" => ("assign", format!("把 {} 乘以 {}", lhs, rhs)),
                "/=" => ("assign", format!("把 {} 除以 {}", lhs, rhs)),
                "%=" => ("assign", format!("把 {} 对 {} 取余", lhs, rhs)),
                "&&=" => ("assign", format!("{} 为真时设为 {}", lhs, rhs)),
                "||=" => ("assign", format!("{} 为空时设为 {}", lhs, rhs)),
                "??=" => ("assign", format!("{} 为空时设为 {}", lhs, rhs)),
                _ => ("assign", format!("更新 {} 为 {}", lhs, rhs)),
            };
            return Some(StmtAct { kind, target: lhs, detail: rhs, compact: text.clone(), text });
        }
    }

    // 普通赋值
    if let Some(eq) = find_plain_assign(&t) {
        let lhs = t[..eq].trim().to_string();
        let rhs = t[eq + 1..].trim().trim_end_matches(';').trim().to_string();
        if audit_simple_lvalue(&lhs) && !rhs.is_empty() {
            let text = if let Some(rest) = rhs.strip_prefix(lhs.as_str()) {
                let rest = rest.trim_start();
                let simple_bin = |op: char| -> Option<String> { rest.strip_prefix(op).map(|r| r.trim().to_string()) };
                let mut out: Option<String> = None;
                if let Some(r) = simple_bin('%') {
                    if !r.starts_with('=') {
                        out = Some(format!("对 {} 取余 {}", lhs, r));
                    }
                } else if let Some(r) = simple_bin('+') {
                    if !r.starts_with('+') && !r.starts_with('=') {
                        out = Some(format!("把 {} 加到 {}", r, lhs));
                    }
                } else if let Some(r) = simple_bin('-') {
                    if !r.starts_with('-') && !r.starts_with('=') {
                        out = Some(format!("从 {} 减去 {}", lhs, r));
                    }
                } else if let Some(r) = simple_bin('*') {
                    if !r.starts_with('*') && !r.starts_with('=') {
                        out = Some(format!("把 {} 乘以 {}", lhs, r));
                    }
                } else if let Some(r) = simple_bin('/') {
                    if !r.starts_with('/') && !r.starts_with('=') {
                        out = Some(format!("把 {} 除以 {}", lhs, r));
                    }
                }
                out.unwrap_or_else(|| format!("把 {} 设为 {}", lhs, rhs))
            } else {
                format!("把 {} 设为 {}", lhs, rhs)
            };
            return Some(StmtAct { kind: "assign", target: lhs, detail: rhs, compact: text.clone(), text });
        }
    }

    // 循环 / 分支
    if let Some(rest) = strip_kw(head, "for") {
        let rest = rest.trim_start_matches("await").trim();
        let inner = if rest.starts_with('(') {
            split_paren_at(rest, 0).map(|(i, _)| i).unwrap_or_else(|| rest.to_string())
        } else {
            rest.to_string()
        };
        let text = if let Some(pos) = inner.find(" of ") {
            format!("遍历 {}", inner[pos + 4..].trim())
        } else if let Some(pos) = inner.find(" in ") {
            format!("遍历 {}", inner[pos + 4..].trim())
        } else if let Some(pos) = inner.find(" as ") {
            format!("遍历 {}", inner[..pos].trim())
        } else {
            format!("按 ({}) 循环", inner)
        };
        return Some(StmtAct { kind: "loop", target: String::new(), detail: inner, compact: text.clone(), text });
    }
    if let Some(rest) = strip_kw(head, "while") {
        let cond = if rest.starts_with('(') {
            split_paren_at(rest, 0).map(|(c, _)| c).unwrap_or_else(|| rest.to_string())
        } else {
            rest.trim_end_matches(':').to_string()
        };
        let text = format!("当 {} 时重复", cond);
        return Some(StmtAct { kind: "loop", target: String::new(), detail: cond, compact: text.clone(), text });
    }
    if let Some(rest) = strip_kw(head, "switch") {
        let cond = if rest.starts_with('(') {
            split_paren_at(rest, 0).map(|(c, _)| c).unwrap_or_else(|| rest.to_string())
        } else {
            rest.trim_end_matches(':').to_string()
        };
        let text = format!("按 {} 的取值分支", cond);
        return Some(StmtAct { kind: "switch", target: String::new(), detail: cond, compact: text.clone(), text });
    }
    if let Some(rest) = strip_kw(head, "case") {
        let v = rest.trim_end_matches(':').trim().to_string();
        let text = format!("当取值为 {} 时", v);
        return Some(StmtAct { kind: "case", target: String::new(), detail: v, compact: text.clone(), text });
    }

    // 裸函数调用
    if let Some(p) = head.find('(') {
        let callee = head[..p].trim();
        if !callee.is_empty()
            && audit_simple_lvalue(callee)
            && !callee.chars().any(|c| c.is_whitespace())
            && !callee.contains('=')
        {
            if let Some((args, _)) = split_paren_at(head, p) {
                let text = format!("调用 {}({})", callee, args);
                return Some(StmtAct {
                    kind: "call",
                    target: callee.to_string(),
                    detail: args,
                    compact: text.clone(),
                    text,
                });
            }
        }
    }
    None
}

struct Builder<'a> {
    file: &'a FileEntry,
    nodes: Vec<PseudoNode>,
    order: i64,
    used_ids: HashSet<String>,
    lines_total: usize,
    lines: Vec<String>,
}

impl<'a> Builder<'a> {
    fn push_node(&mut self, mut node: PseudoNode) -> String {
        let mut id = node.id.clone();
        let mut suffix = 1;
        while !self.used_ids.insert(id.clone()) {
            suffix += 1;
            id = format!("{}-{}", node.id, suffix);
        }
        node.id = id.clone();
        node.order_index = self.order;
        self.order += 1;
        self.nodes.push(node);
        id
    }

    fn build_symbol(&mut self, sym: &ParsedSymbol, parent_id: Option<&str>, level: usize, parent_range: (usize, usize)) -> String {
        let start = sym.info.start_line.max(1).min(self.lines_total.max(1));
        let end = sym.info.end_line.max(start).min(self.lines_total.max(1));
        let id = node_id(&self.file.id, &sym.info.qualname, "symbol", start, end);
        let fields = symbol_facts(&sym.info, self.file);
        let is_json_struct = sym.info.kind == "json_struct";
        let node = PseudoNode {
            id: id.clone(),
            file_id: self.file.id.clone(),
            parent_id: parent_id.map(|s| s.to_string()),
            kind: if is_json_struct { "block".into() } else { "symbol".into() },
            level,
            square: if is_json_struct { 6 } else { 8 },
            title: static_symbol_title(&sym.info.kind, &sym.info.name),
            symbol: Some(if is_json_struct {
                sym.info.signature.clone()
            } else {
                sym.info.name.clone()
            }),
            symbol_kind: Some(sym.info.kind.clone()),
            start_line: start,
            end_line: end,
            summary: if sym.info.doc.trim().is_empty() {
                // 方框内禁止出现代码片段/签名预览；没有文档摘要时留空，方框只显示标题行
                String::new()
            } else {
                sym.info.doc.clone()
            },
            source: "static".into(),
            confidence: "medium".into(),
            stale: false,
            order_index: 0,
            annotated: true,
            fields,
            char_start: sym.char_range.map(|r| r.0),
            char_end: sym.char_range.map(|r| r.1),
        };
        let _ = parent_range;
        let id = self.push_node(node);
        for child in &sym.children {
            self.build_symbol(child, Some(&id), level + 1, (start, end));
        }
        let groups = group_blocks(&sym.blocks);
        for group in groups {
            if group.len() == 1 {
                let raw = group[0];
                let annotate = !raw.children.is_empty() || is_control_like(&raw.node_kind);
                self.build_raw_block(raw, &id, level + 1, &sym.info.name, annotate);
            } else {
                let gstart = group.first().unwrap().start_line.max(start).min(end);
                let gend = group.last().unwrap().end_line.max(gstart).min(end);
                let parent_block_id = node_id(&self.file.id, &format!("{}::block", sym.info.qualname), "block", gstart, gend);
                let calls = collect_group_calls(&group);
                let (title, summary) = self.static_annotation(gstart, gend, "block", &calls);
                let mut fields = block_facts(group[0], &sym.info.name, &sym.info.name);
                // fields reflect whole group calls
                if let Some(f) = fields.iter_mut().find(|f| f.field == "role") {
                    f.value = if calls.is_empty() { title.clone() } else { format!("{}，调用 {}", title, calls.join("、")) };
                }
                let node = PseudoNode {
                    id: parent_block_id.clone(),
                    file_id: self.file.id.clone(),
                    parent_id: Some(id.clone()),
                    kind: "block".into(),
                    level: level + 1,
                    square: if level + 1 <= 2 { 6 } else { 4 },
                    title: title.clone(),
                    symbol: if calls.is_empty() { None } else { Some(calls.join(" / ")) },
                    symbol_kind: None,
                    start_line: gstart,
                    end_line: gend,
                    summary,
                    source: "static".into(),
                    confidence: "medium".into(),
                    stale: false,
                    order_index: 0,
                    annotated: true,
                    fields,
                    char_start: None,
                    char_end: None,
                };
                let pid = self.push_node(node);
                for raw in &group {
                    self.build_raw_block(raw, &pid, level + 2, &sym.info.name, false);
                }
            }
        }
        id
    }

    /// 静态切块的兜底注解：读取块内真实源码，写清改动了哪个变量/条件/返回值；说不清时不产出空转句。
    fn static_annotation(
        &self,
        start: usize,
        end: usize,
        node_kind: &str,
        calls: &[String],
    ) -> (String, String) {
        let _ = node_kind;
        let s = start.max(1).min(self.lines_total.max(1));
        let e = end.max(s).min(self.lines_total.max(1));
        let mut acts: Vec<StmtAct> = Vec::new();
        let mut i = s;
        while i <= e {
            let line = self.lines.get(i - 1).map(|x| x.as_str()).unwrap_or("").trim();
            if let Some((cond, rest)) = parse_if_head(line) {
                // 把「条件」与紧随其后的第一条语句动作合并，避免「按条件返回对应结果」这类空话
                let mut body: Option<StmtAct> = None;
                let mut consumed = i;
                let inline = strip_stmt_end(&rest);
                if !inline.is_empty() && inline != "{" && inline != "}" {
                    body = describe_stmt(&inline);
                }
                if body.is_none() {
                    let mut j = i + 1;
                    while j <= e {
                        let l2 = self.lines.get(j - 1).map(|x| x.as_str()).unwrap_or("").trim();
                        if l2.is_empty()
                            || l2 == "{"
                            || l2.starts_with("//")
                            || l2.starts_with("/*")
                            || l2.starts_with('*')
                        {
                            j += 1;
                            continue;
                        }
                        if l2.starts_with('}') || l2.starts_with("else") || parse_if_head(l2).is_some() {
                            break;
                        }
                        if let Some(b) = describe_stmt(l2) {
                            body = Some(b);
                            consumed = j;
                        }
                        break;
                    }
                }
                let text = match &body {
                    Some(b) => format!("当 {} 时{}", cond, b.text),
                    None => format!("检查条件 {}", cond),
                };
                acts.push(StmtAct {
                    kind: "cond",
                    target: String::new(),
                    detail: cond,
                    compact: text.clone(),
                    text,
                });
                i = consumed + 1;
                continue;
            }
            if let Some(a) = describe_stmt(line) {
                acts.push(a);
            }
            i += 1;
        }
        if acts.is_empty() {
            if let Some(first) = calls.first() {
                let callee = first.split(['.', ':']).last().unwrap_or(first).trim();
                let title = format!("调用 {}", callee);
                return (title, String::new());
            }
            return (format!("第 {}–{} 行无执行语句", s, e), String::new());
        }
        // 聚合同类动作（连续初始化、同一变量连续累加），生成具体到变量与表达式的标题
        let mut clauses: Vec<(String, String)> = Vec::new();
        let mut idx = 0usize;
        while idx < acts.len() {
            let a = &acts[idx];
            if a.kind == "decl" {
                let mut j = idx;
                let mut full_parts: Vec<String> = Vec::new();
                let mut compact_parts: Vec<String> = Vec::new();
                while j < acts.len() && acts[j].kind == "decl" {
                    let f = acts[j].text.strip_prefix("初始化 ").unwrap_or(&acts[j].text);
                    if !f.is_empty() {
                        full_parts.push(f.to_string());
                    }
                    if !acts[j].target.is_empty() {
                        compact_parts.push(acts[j].target.clone());
                    }
                    j += 1;
                }
                clauses.push((
                    format!("初始化 {}", full_parts.join("、")),
                    format!("初始化 {}", compact_parts.join("、")),
                ));
                idx = j;
            } else if a.kind == "accum" {
                let mut j = idx + 1;
                while j < acts.len() && acts[j].kind == "accum" && acts[j].target == a.target {
                    j += 1;
                }
                let n = j - idx;
                if n == 1 {
                    clauses.push((a.text.clone(), a.compact.clone()));
                } else {
                    clauses.push((
                        format!("累加 {} {} 次（{} 至 {}）", a.target, n, a.detail, acts[j - 1].detail),
                        format!("累加 {} {} 次", a.target, n),
                    ));
                }
                idx = j;
            } else {
                clauses.push((a.text.clone(), a.compact.clone()));
                idx += 1;
            }
        }
        const BUDGET: usize = 64;
        let mut title = String::new();
        for (full, compact) in clauses {
            let sep = if title.is_empty() { "" } else { "；" };
            let cand_full = format!("{}{}{}", title, sep, full);
            if cand_full.chars().count() <= BUDGET {
                title = cand_full;
                continue;
            }
            let cand_compact = format!("{}{}{}", title, sep, compact);
            if cand_compact.chars().count() <= BUDGET {
                title = cand_compact;
                continue;
            }
            if title.is_empty() {
                title = full;
            }
            break;
        }
        if title.trim().is_empty() {
            title = acts.first().map(|a| a.text.clone()).unwrap_or_default();
        }
        (title, String::new())
    }

    fn build_raw_block(
        &mut self,
        raw: &RawBlock,
        parent_id: &str,
        level: usize,
        parent_name: &str,
        annotated: bool,
    ) -> String {
        let start = raw.start_line.max(1).min(self.lines_total.max(1));
        let end = raw.end_line.max(start).min(self.lines_total.max(1));
        let id = node_id(&self.file.id, &format!("{}::block::{}", parent_name, raw.node_kind), "block", start, end);
        let mut calls = raw.calls.clone();
        calls.dedup();
        let calls_short: Vec<String> = calls.iter().take(2).cloned().collect();
        let (title, summary) = self.static_annotation(start, end, &raw.node_kind, &calls);
        let node = PseudoNode {
            id: id.clone(),
            file_id: self.file.id.clone(),
            parent_id: Some(parent_id.to_string()),
            kind: "block".into(),
            level,
            square: if level <= 2 { 6 } else { 4 },
            title: title.clone(),
            symbol: if calls_short.is_empty() { None } else { Some(calls_short.join(" / ")) },
            symbol_kind: None,
            start_line: start,
            end_line: end,
            summary,
            source: "static".into(),
            confidence: "medium".into(),
            stale: false,
            order_index: 0,
            annotated,
            fields: block_facts(raw, parent_name, parent_name),
            char_start: None,
            char_end: None,
        };
        let id = self.push_node(node);
        for child in &raw.children {
            let cstart = child.start_line.max(start).min(end);
            let cend = child.end_line.max(cstart).min(end);
            let mut adjusted = child.clone();
            adjusted.start_line = cstart;
            adjusted.end_line = cend;
            let child_level = level + 1;
            let child_ann = child_level <= 3
                && (!child.children.is_empty() || is_control_like(&child.node_kind));
            self.build_raw_block(&adjusted, &id, child_level, parent_name, child_ann);
        }
        id
    }
}

fn is_terminal_stmt(k: &str) -> bool {
    matches!(
        k,
        "return_statement"
            | "return_expression"
            | "throw_statement"
            | "raise_statement"
            | "throw_expression"
            | "break_statement"
            | "continue_statement"
            | "yield_expression"
    )
}

fn group_blocks(raw: &[RawBlock]) -> Vec<Vec<&RawBlock>> {
    let mut groups: Vec<Vec<&RawBlock>> = Vec::new();
    let mut current: Vec<&RawBlock> = Vec::new();
    for b in raw {
        let control = b.children.len() > 0 || is_control_like(&b.node_kind);
        if control || is_terminal_stmt(&b.node_kind) {
            if !current.is_empty() {
                groups.push(std::mem::take(&mut current));
            }
            groups.push(vec![b]);
            continue;
        }
        if !current.is_empty() {
            let start = current[0].start_line;
            // 连续语句属于同一块就合并：最多 4 条且总跨度不超过 8 行
            let multi_ok = current.len() < 4 && b.end_line.saturating_sub(start) <= 8;
            if !multi_ok {
                groups.push(std::mem::take(&mut current));
            }
        }
        current.push(b);
    }
    if !current.is_empty() {
        groups.push(current);
    }
    groups
}

fn is_control_like(k: &str) -> bool {
    matches!(
        k,
        "if_statement"
            | "if_expression"
            | "for_statement"
            | "for_in_statement"
            | "for_expression"
            | "enhanced_for_statement"
            | "while_statement"
            | "while_expression"
            | "do_statement"
            | "switch_statement"
            | "switch_expression"
            | "match_expression"
            | "match_statement"
            | "try_statement"
            | "try_with_resources_statement"
            | "with_statement"
            | "synchronized_statement"
            | "expression_switch_statement"
            | "type_switch_statement"
            | "select_statement"
    )
}

fn collect_group_calls(group: &[&RawBlock]) -> Vec<String> {
    let mut out = Vec::new();
    for b in group {
        for c in &b.calls {
            if !out.contains(c) {
                out.push(c.clone());
            }
        }
    }
    out.truncate(2);
    out
}

pub struct ChunkOutput {
    pub nodes: Vec<PseudoNode>,
    pub reading_order: Vec<ReadingStep>,
    pub complex_lines: Vec<(usize, i32, String)>,
    pub segmented_degraded: bool,
}

fn family_zh(kind: Option<&str>) -> &'static str {
    match kind {
        Some("css_rule") | Some("css_vars") | Some("css_media") | Some("css_keyframes")
        | Some("css_font") | Some("css_part") | Some("css_import") | Some("css_at") => "样式",
        Some("html_head") | Some("html_body") | Some("html_section") => "页面",
        Some("json_key") | Some("json_array_part") | Some("json_struct") => "配置",
        Some("md_section") => "章节",
        Some("shell_fn") | Some("shell_block") => "脚本",
        Some("function") | Some("method") => "函数",
        Some("class") | Some("interface") | Some("type") | Some("enum") => "类型",
        _ => "内容",
    }
}

fn push_fallback_segment(out: &mut Vec<(usize, usize, String)>, lines: &[String], s: usize, e: usize) {
    if s > e || s >= lines.len() {
        return;
    }
    let mut a = s;
    let mut b = e.min(lines.len().saturating_sub(1));
    while a <= b && lines[a].trim().is_empty() {
        a += 1;
    }
    while b > a && lines[b].trim().is_empty() {
        b -= 1;
    }
    if a > b {
        return;
    }
    let mut label = String::new();
    for ln in a..=b {
        let t = lines[ln].trim();
        if t.is_empty() {
            continue;
        }
        let l = t
            .trim_start_matches("//")
            .trim_start_matches('#')
            .trim_start_matches("/*")
            .trim_start_matches('*')
            .trim_start_matches("<!--")
            .trim();
        if !l.is_empty() && l.chars().any(|c| c.is_alphabetic()) {
            label = l.chars().take(18).collect();
            break;
        }
    }
    out.push((a + 1, b + 1, label));
}

/// 切块失败兜底：按「空行 + 注释 + 缩进层级」分段，每段 30–45 行（尾段可略短）。
fn fallback_segments(lines: &[String]) -> Vec<(usize, usize, String)> {
    let total = lines.len();
    let mut out = Vec::new();
    if total == 0 {
        return out;
    }
    let mut start = 0usize;
    let mut i = 0usize;
    while i < total {
        let len = i - start + 1;
        let cur = lines[i].trim();
        let is_comment = cur.starts_with("//")
            || cur.starts_with("/*")
            || cur.starts_with('*')
            || cur.starts_with('#')
            || cur.starts_with("<!--");
        let prev_blank = i > start && lines[i - 1].trim().is_empty();
        let cur_blank = cur.is_empty();
        let prev_indent = if i > start {
            lines[i - 1].chars().take_while(|c| *c == ' ' || *c == '\t').count()
        } else {
            0
        };
        let cur_indent = lines[i].chars().take_while(|c| *c == ' ' || *c == '\t').count();
        let indent_drop = !cur_blank && !is_comment && cur_indent + 2 <= prev_indent;
        let should_break = (len >= 30 && (prev_blank || is_comment || indent_drop))
            || (len >= 45 && (prev_blank || is_comment || cur_blank || indent_drop))
            || len >= 52;
        if should_break && i > start {
            push_fallback_segment(&mut out, lines, start, i - 1);
            start = i;
        }
        i += 1;
    }
    if start < total {
        push_fallback_segment(&mut out, lines, start, total - 1);
    }
    out
}

fn clean_label_text(s: &str) -> String {
    let t = s.trim();
    let t = t
        .trim_start_matches("//")
        .trim_start_matches("/*")
        .trim_start_matches('*')
        .trim_start_matches("<!--")
        .trim_end_matches("*/")
        .trim_end_matches("-->")
        .trim()
        .trim_start_matches('-')
        .trim();
    t.to_string()
}

fn strip_kind_prefix(t: &str) -> String {
    let prefixes = [
        "样式规则", "全局样式变量", "关键帧动画", "字体声明", "媒体查询", "引入外部样式",
        "样式指令", "规则分段", "文档头部", "页面主体", "页面区块", "配置项", "数组分段",
        "章节", "脚本函数", "命令序列", "定义函数", "定义类", "定义方法", "定义接口",
        "定义类型", "定义枚举", "定义常量", "定义变量", "模块级初始化", "内容分段",
    ];
    for p in prefixes {
        if let Some(rest) = t.strip_prefix(p) {
            let rest = rest
                .trim()
                .trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ' || c == '（')
                .trim();
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    t.to_string()
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

/// 标题必须是人话：不含 CSS/JS 选择器原文、花括号、冒号、省略号等代码符号
fn clean_human_topic(s: &str) -> Option<String> {
    let t = clean_label_text(s);
    if t.is_empty() || t == "无" || !has_cjk(&t) {
        return None;
    }
    if t.contains('{') || t.contains('}') || t.contains(':') || t.contains(';') || t.contains('\u{2026}') || t.contains("...") || t.contains('/') || t.contains('\\') {
        return None;
    }
    if t.chars().all(|c| !c.is_alphabetic()) {
        return None;
    }
    let first = t.lines().next().unwrap_or("").trim();
    if first.is_empty() {
        return None;
    }
    Some(trunc_chars(first, 14))
}

fn css_group_topic(text: &str, has_root: bool) -> Option<&'static str> {
    let lower = text.to_lowercase();
    if has_root || lower.contains(":root") || lower.contains("box-sizing") && lower.contains("--") {
        return Some("基础重置与排版变量");
    }
    if lower.contains("@media") || lower.contains("@container") || lower.contains("@supports") || lower.contains("responsive") || lower.contains("@viewport") {
        return Some("响应式适配");
    }
    if lower.contains("tooltip") || lower.contains("popover") {
        return Some("浮层提示与气泡");
    }
    if lower.contains("toast") || lower.contains("snackbar") {
        return Some("轻提示与反馈样式");
    }
    if lower.contains("legend") {
        return Some("图例与标识样式");
    }
    if lower.contains("hud") || lower.contains("statusbar") || lower.contains("status-bar") || lower.contains("badge") {
        return Some("状态栏与信息面板");
    }
    if lower.contains("dept") || lower.contains("tab") {
        return Some("标签栏与切换样式");
    }
    if lower.contains("calendar") || lower.contains("cal-") {
        return Some("日历面板与日期格");
    }
    if lower.contains("graph") || lower.contains("canvas") || lower.contains("svg") || lower.contains("timeline") || lower.contains(" edge") || lower.contains("edges") {
        return Some("图谱与时间线");
    }
    if lower.contains("@keyframes") || lower.contains("animation") || lower.contains("pulse") || lower.contains("flash") || lower.contains("3d") {
        return Some("动画与过渡效果");
    }
    if lower.contains("sidebar") || lower.contains("rail") || lower.contains("nav") || lower.contains("header") || lower.contains("titlebar") || lower.contains("toolbar") {
        return Some("导航与顶部栏布局");
    }
    if lower.contains("modal") || lower.contains("dialog") || lower.contains("panel") || lower.contains("card") {
        return Some("面板与卡片布局");
    }
    if lower.contains("btn") || lower.contains("button") || lower.contains("input") || lower.contains("select") || lower.contains("toggle") || lower.contains("switch") {
        return Some("按钮与表单控件");
    }
    if lower.contains("list") || lower.contains("tree") || lower.contains("table") || lower.contains("row") || lower.contains("item") {
        return Some("列表与树形结构");
    }
    if lower.contains("font-") || lower.contains("line-height") || lower.contains("letter-spacing") || lower.contains("r-lead") || lower.contains("prose") {
        return Some("文字与内容排版");
    }
    if lower.contains("box-sizing") || lower.contains("body") || lower.contains("html") {
        return Some("基础重置与排版变量");
    }
    None
}

/// 分组可读名：自然语言主题词（禁止选择器片段、花括号、冒号、省略号与纯序号名）
fn readable_group_base(
    nodes: &[PseudoNode],
    slice: &[usize],
    lines: &[String],
    fam: &str,
    gi: usize,
) -> String {
    let start = slice.iter().map(|&i| nodes[i].start_line).min().unwrap_or(1);
    let end = slice.iter().map(|&i| nodes[i].end_line).max().unwrap_or(start);
    let mut text = String::new();
    let lo = start.max(1);
    let hi = end.min(lines.len());
    if lo <= hi {
        for ln in lo..=hi {
            if let Some(l) = lines.get(ln - 1) {
                text.push_str(l);
                text.push('\n');
            }
        }
    }
    let has_root = slice
        .iter()
        .any(|&i| nodes[i].symbol_kind.as_deref() == Some("css_vars") || nodes[i].title.contains("样式变量") || nodes[i].symbol.as_deref() == Some(":root"));
    if fam == "样式" {
        if let Some(topic) = css_group_topic(&text, has_root) {
            if topic == "响应式适配" {
                if let Some(cond) = media_condition_summary(&text) {
                    return format!("响应式适配（{}）", cond);
                }
            }
            return topic.to_string();
        }
    }
    for &i in slice {
        if let Some(t) = clean_human_topic(&nodes[i].summary) {
            return t;
        }
    }
    // 用该段首尾节点的真实符号/键名/选择器命名，保证标题可预判内容且天然互不相同（禁用序号式命名）
    let mut reps: Vec<String> = Vec::new();
    for &i in slice {
        let cand = nodes[i].symbol.clone().unwrap_or_default();
        let c = cand.trim();
        if !c.is_empty() && c.chars().count() <= 24 && !reps.iter().any(|x| x == c) {
            reps.push(c.to_string());
        }
        if reps.len() >= 2 {
            break;
        }
    }
    if !reps.is_empty() {
        let unit = match fam {
            "样式" => "条样式",
            "页面" => "个页面区块",
            "配置" => "项配置",
            "章节" => "个章节",
            "脚本" => "条脚本命令",
            "函数" => "个函数",
            _ => "个内容块",
        };
        return format!("{} 等 {} {}", reps.join("、"), slice.len(), unit);
    }
    let _ = gi;
    let fallback = match fam {
        "样式" => "界面布局与视觉样式",
        "页面" => "页面结构与内容区块",
        "配置" => "配置项与运行参数",
        "章节" => "文档章节与说明",
        "脚本" => "脚本流程与工具命令",
        "函数" => "函数定义与实现",
        _ => "核心功能与流程",
    };
    fallback.to_string()
}

fn title_norm(s: &str) -> Vec<char> {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

fn title_lev(a: &[char], b: &[char]) -> usize {
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for i in 1..=a.len() {
        cur[0] = i;
        for j in 1..=b.len() {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

pub fn title_similarity_zh(a: &str, b: &str) -> f64 {
    let na = title_norm(a);
    let nb = title_norm(b);
    let max_len = na.len().max(nb.len());
    if max_len == 0 {
        return 1.0;
    }
    let dist = title_lev(&na, &nb);
    1.0 - (dist as f64 / max_len as f64)
}

fn strip_variant_suffix(s: &str) -> String {
    let mut out = s.trim().to_string();
    loop {
        if let Some(idx) = out.rfind('（') {
            let tail = &out[idx..];
            if tail.ends_with('）') && tail.contains('第') && tail.contains('段') {
                out.truncate(idx);
                out = out.trim().to_string();
                continue;
            }
        }
        break;
    }
    out
}

fn is_ordinal_num_char(c: char) -> bool {
    c.is_ascii_digit()
        || matches!(
            c,
            '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十' | '百' | '零' | '〇' | '两'
        )
}

/// 括号内是否为序号（第X段/第X部分/（上）/（下）/纯数字序号）
fn ordinal_inner(inner: &str) -> bool {
    let t = inner.trim();
    if t.is_empty() {
        return false;
    }
    if matches!(t, "上" | "下" | "中" | "续" | "上篇" | "下篇" | "上集" | "下集" | "前篇" | "后篇" | "一" | "二" | "三" | "四" | "五" | "六" | "七" | "八" | "九" | "十") {
        return true;
    }
    if let Some(rest) = t.strip_prefix('第') {
        let r = rest.trim_start();
        let num_len: usize = r.chars().take_while(|c| is_ordinal_num_char(*c) || c.is_whitespace()).map(|c| c.len_utf8()).sum();
        if num_len > 0 {
            let tail = r[num_len..].trim_start();
            if tail.starts_with('段')
                || tail.starts_with("部分")
                || tail.starts_with('节')
                || tail.starts_with('章')
                || tail.starts_with('篇')
                || tail.starts_with('辑')
                || tail.starts_with('集')
                || tail.starts_with('项')
                || tail.starts_with('组')
                || tail.starts_with('课')
            {
                return true;
            }
        }
    }
    false
}

/// 去掉标题里的序号式命名（第X段 / 第X部分 /（上）（下）/ 一、二、 等），保留实际内容。
pub fn strip_ordinal_naming(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '（' || c == '(' {
            let close = if c == '（' { '）' } else { ')' };
            if let Some(rel) = chars[i + 1..].iter().position(|&x| x == close) {
                let inner: String = chars[i + 1..i + 1 + rel].iter().collect();
                if ordinal_inner(&inner) {
                    i = i + 1 + rel + 1;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    let mut t = out.trim().to_string();
    loop {
        let before = t.clone();
        let tc: Vec<char> = t.chars().collect();
        if tc.len() >= 2 && is_ordinal_num_char(tc[0]) && matches!(tc[1], '、' | '．' | ')' | '）') {
            t = tc[2..].iter().collect::<String>().trim().to_string();
        } else if tc.len() >= 3 && tc[0].is_ascii_digit() && (tc[1] == '.' || tc[1] == '、') {
            t = tc[2..].iter().collect::<String>().trim().to_string();
        } else if t.starts_with('第') {
            let rest = t.trim_start_matches('第').trim_start();
            let num_len: usize = rest
                .chars()
                .take_while(|c| is_ordinal_num_char(*c) || c.is_whitespace())
                .map(|c| c.len_utf8())
                .sum();
            if num_len > 0 {
                let tail = &rest[num_len..];
                let tail_t = tail.trim_start();
                if tail_t.starts_with('段')
                    || tail_t.starts_with("部分")
                    || tail_t.starts_with('节')
                    || tail_t.starts_with('章')
                    || tail_t.starts_with('篇')
                {
                    let after = tail_t.trim_start_matches(|c: char| {
                        matches!(c, '段' | '部' | '分' | '节' | '章' | '篇' | ' ' | '：' | ':' | '、' | '-' | '–')
                    });
                    t = after.trim().to_string();
                } else {
                    break;
                }
            } else {
                break;
            }
        } else {
            break;
        }
        if t == before {
            break;
        }
    }
    t.trim().to_string()
}

/// 标题是否含序号式命名（供 AI 校验与清洗阶段拦截）
pub fn contains_ordinal_naming(s: &str) -> bool {
    strip_ordinal_naming(s) != s.trim()
}

fn dedupe_node_titles(nodes: &mut [PseudoNode]) {
    let mut seen: Vec<String> = Vec::new();
    let exact = |c: &str, seen: &[String]| seen.iter().any(|t| t == c);
    let sim_collide = |c: &str, seen: &[String]| -> bool {
        seen.iter().any(|t| t == c || title_similarity_zh(t, c) >= 0.6)
    };
    for n in nodes.iter_mut() {
        if n.kind == "file" || !n.annotated || n.title.trim().is_empty() {
            continue;
        }
        // 标题清洗阶段拦截序号式命名（第X段/第X部分/（上）（下）/一、二、）
        let cleaned = strip_ordinal_naming(&strip_variant_suffix(&tidy_title(&n.title)));
        // 静态切块的具体动作标题（含真实标识符/表达式）保留原文，不再因相似度追加序号
        if n.kind == "block" && n.source == "static" && n.title.chars().any(|c| c.is_ascii_alphanumeric()) {
            if !cleaned.is_empty() {
                n.title = cleaned;
            }
            continue;
        }
        let base = if cleaned.is_empty() {
            let raw = strip_ordinal_naming(&tidy_title(&n.title));
            if raw.is_empty() { "内容块".to_string() } else { raw }
        } else {
            cleaned
        };
        if !sim_collide(&base, &seen) {
            n.title = base.clone();
            seen.push(base);
            continue;
        }
        // 去重只允许用真实选择器区分；不再追加「（第N段）」序号，无法区分时保留内容标题
        let stem = strip_ordinal_naming(&strip_variant_suffix(&strip_selector_parens(&base)));
        let stem = if stem.is_empty() { base.clone() } else { stem };
        let sym = n.symbol.as_deref().unwrap_or("");
        let is_at = sym.trim_start().starts_with('@');
        let short = if is_at { None } else { css_selector_qualifier(sym) };
        let full = if is_at { None } else { css_full_qualifier(sym) };
        let mut cand: Option<String> = None;
        if let Some(f) = &full {
            if short.as_deref() != Some(f.as_str()) {
                let c = format!("{}（{}）", stem, f);
                if !exact(&c, &seen) {
                    cand = Some(c);
                }
            }
        }
        if cand.is_none() {
            if let Some(q) = &short {
                let c = format!("{}（{}）", stem, q);
                if !exact(&c, &seen) {
                    cand = Some(c);
                }
            }
        }
        let final_title = cand.unwrap_or(base);
        n.title = final_title.clone();
        if !exact(&final_title, &seen) {
            seen.push(final_title);
        }
    }
}

/// 切块范围首尾相接：同一父块下相邻子块 prev.end + 1 == next.start，
/// 首块覆盖父块开头、末块覆盖父块结尾；块间空行/注释归给前一个块。
fn normalize_ranges(nodes: &mut Vec<PseudoNode>, root_id: &str, lines_total: usize) {
    use std::collections::HashMap;
    let end = lines_total.max(1);
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        if n.kind == "file" {
            continue;
        }
        if let Some(p) = n.parent_id.clone() {
            children.entry(p).or_default().push(i);
        }
    }
    if let Some(root_idx) = nodes.iter().position(|n| n.id == root_id) {
        normalize_children(nodes, &children, root_idx, 1, end);
    }
}

fn normalize_children(
    nodes: &mut Vec<PseudoNode>,
    children: &std::collections::HashMap<String, Vec<usize>>,
    parent_idx: usize,
    range_start: usize,
    range_end: usize,
) {
    let pid = nodes[parent_idx].id.clone();
    let Some(kids) = children.get(&pid) else {
        return;
    };
    if kids.is_empty() {
        return;
    }
    let mut ks = kids.clone();
    ks.sort_by_key(|&i| (nodes[i].start_line, nodes[i].order_index, i));
    for &i in &ks {
        let s = nodes[i].start_line.clamp(range_start, range_end);
        let e = nodes[i].end_line.clamp(s, range_end);
        nodes[i].start_line = s;
        nodes[i].end_line = e;
    }
    let n = ks.len();
    for pos in 1..n {
        let prev = ks[pos - 1];
        let cur = ks[pos];
        let prev_start = nodes[prev].start_line;
        if nodes[cur].start_line <= prev_start {
            nodes[cur].start_line = prev_start.saturating_add(1).min(range_end);
        }
        let cur_start = nodes[cur].start_line;
        let prev_end = cur_start.saturating_sub(1).max(prev_start);
        if nodes[prev].end_line < prev_end {
            nodes[prev].end_line = prev_end;
        }
        if nodes[cur].end_line < cur_start {
            nodes[cur].end_line = cur_start;
        }
    }
    let first = ks[0];
    nodes[first].start_line = range_start;
    let last = ks[n - 1];
    nodes[last].end_line = range_end;
    let ranges: Vec<(usize, usize, usize)> = ks
        .iter()
        .map(|&i| (i, nodes[i].start_line, nodes[i].end_line))
        .collect();
    for (i, s, e) in ranges {
        normalize_children(nodes, children, i, s, e);
    }
}

/// 未注解叶子块不单独渲染为方框；把它们的行区间并入相邻的可见兄弟块，
/// 保证父区间内可见方框连续覆盖、无缺口，避免块尾行回退到上层方框导致行号缩进跳位。
fn absorb_unannotated_ranges(nodes: &mut [PseudoNode]) {
    use std::collections::HashMap;
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        if let Some(p) = n.parent_id.clone() {
            children.entry(p).or_default().push(i);
        }
    }
    let visible = |nodes: &[PseudoNode], idx: usize| nodes[idx].annotated || nodes[idx].kind == "file";
    let mut updates: Vec<(usize, usize, bool)> = Vec::new();
    for kids in children.values() {
        let mut ks = kids.clone();
        ks.sort_by_key(|&i| (nodes[i].start_line, nodes[i].order_index, i));
        for (pos, &i) in ks.iter().enumerate() {
            if visible(nodes, i) {
                continue;
            }
            let s = nodes[i].start_line;
            let e = nodes[i].end_line;
            if let Some(&prev) = ks[..pos].iter().rev().find(|&&k| visible(nodes, k)) {
                updates.push((prev, e, false));
            } else if let Some(&next) = ks[pos + 1..].iter().find(|&&k| visible(nodes, k)) {
                updates.push((next, s, true));
            }
        }
    }
    for (idx, line, is_start) in updates {
        if is_start {
            if line < nodes[idx].start_line {
                nodes[idx].start_line = line;
            }
        } else if line > nodes[idx].end_line {
            nodes[idx].end_line = line;
        }
    }
}

/// 空行归属：块与块之间的连续空行并入上方最近可见块（至少并入一行，连续多行全部归入，
/// 视觉上仍是普通空行不额外撑高）；文件开头空行归第一个块，文件末尾空行归最后一个块。
/// 这样可见块的行范围连续覆盖全文件，不出现不属于任何块的孤儿空行。
fn assign_blank_lines_to_prev_nodes(nodes: &mut [PseudoNode], lines: &[String]) {
    let total = lines.len();
    if total == 0 {
        return;
    }
    let vis: Vec<usize> = nodes
        .iter()
        .enumerate()
        .filter(|(_, n)| n.annotated || n.kind == "file")
        .map(|(i, _)| i)
        .collect();
    if vis.is_empty() {
        return;
    }
    let mut covered = vec![false; total + 1];
    for &i in &vis {
        let s = nodes[i].start_line.max(1);
        let e = nodes[i].end_line.min(total);
        for line in s..=e {
            covered[line] = true;
        }
    }
    for line in 1..=total {
        if !lines[line - 1].trim().is_empty() || covered[line] {
            continue;
        }
        // 上方最近可见块：起始行最大者；起始行相同取范围更小（更深层）的块
        let mut best: Option<usize> = None;
        for &i in &vis {
            if nodes[i].start_line > line {
                continue;
            }
            let better = match best {
                None => true,
                Some(b) => {
                    nodes[i].start_line > nodes[b].start_line
                        || (nodes[i].start_line == nodes[b].start_line
                            && (nodes[i].end_line - nodes[i].start_line)
                                < (nodes[b].end_line - nodes[b].start_line))
                }
            };
            if better {
                best = Some(i);
            }
        }
        if let Some(i) = best {
            if line > nodes[i].end_line {
                nodes[i].end_line = line;
            }
        } else if let Some(&first) = vis
            .iter()
            .min_by_key(|&&i| (nodes[i].start_line, nodes[i].order_index))
        {
            // 文件开头空行：归第一个块
            if line < nodes[first].start_line {
                nodes[first].start_line = line;
            }
        }
        for &i in &vis {
            if nodes[i].start_line <= line && line <= nodes[i].end_line {
                covered[line] = true;
                break;
            }
        }
    }
}

pub fn build_chunks(file: &FileEntry, parsed: &FileParse, content: &str, line_note_limit: u32) -> ChunkOutput {
    let mut line_strings: Vec<String> = content.split('\n').map(|s| s.to_string()).collect();
    // 与 std::str::lines() / 文件行数口径保持一致：末尾换行不额外算一行
    if content.ends_with('\n') {
        line_strings.pop();
    }
    if line_strings.is_empty() {
        line_strings.push(String::new());
    }
    let lines_total = line_strings.len().max(1);
    let root_id = node_id(&file.id, "<file>", "file", 1, lines_total);
    let stem = if file.ext.is_empty() {
        file.name.clone()
    } else {
        file.name
            .strip_suffix(&format!(".{}", file.ext))
            .unwrap_or(&file.name)
            .to_string()
    };
    let mut builder = Builder {
        file,
        nodes: Vec::new(),
        order: 0,
        used_ids: HashSet::new(),
        lines_total,
        lines: line_strings.clone(),
    };
    let root_summary = if parsed.degraded {
        "解析降级 · 按整文件展示".to_string()
    } else {
        String::new()
    };
    let root_title = stem.clone();
    builder.push_node(PseudoNode {
        id: root_id.clone(),
        file_id: file.id.clone(),
        parent_id: None,
        kind: "file".into(),
        level: 0,
        square: 0,
        title: root_title,
        symbol: None,
        symbol_kind: None,
        start_line: 1,
        end_line: lines_total,
        summary: root_summary,
        source: "static".into(),
        confidence: "high".into(),
        stale: false,
        order_index: 0,
        annotated: false,
        fields: Vec::new(),
        char_start: None,
        char_end: None,
    });

    for sym in &parsed.symbols {
        builder.build_symbol(sym, Some(&root_id), 1, (1, lines_total));
    }

    // 硬性守卫：任何文件若有效块数 <= 1 且行数 > 60，视为切块失败 → 兜底分段并标记分段降级
    let mut segmented_degraded = false;
    let mut content_count = builder.nodes.iter().filter(|n| n.kind != "file").count();
    if lines_total > 60 && content_count <= 1 {
        let segs = fallback_segments(&line_strings);
        builder.nodes.retain(|n| n.kind == "file");
        builder.used_ids.clear();
        for n in builder.nodes.iter() {
            builder.used_ids.insert(n.id.clone());
        }
        builder.order = 1;
        for (i, (s, e, label)) in segs.iter().enumerate() {
            // 兜底分段标题由段内真实代码行为或注释决定，不造「内容分段 N」序号名
            let title = if label.is_empty() {
                let (auto, _) = builder.static_annotation(*s, *e, "block", &[]);
                if auto.trim().is_empty() || auto.starts_with("第 ") {
                    format!("文件内容 L{}–{}", s, e)
                } else {
                    auto
                }
            } else {
                strip_ordinal_naming(&trunc_chars(label, 12))
            };
            let title = if title.trim().is_empty() {
                format!("文件内容 L{}–{}", s, e)
            } else {
                title
            };
            let id = node_id(&file.id, &format!("<fallback>::{}", i + 1), "block", *s, *e);
            let role = format!("覆盖第 {}–{} 行的内容段落", s, e);
            let fields = vec![
                fact("role", "作用", &role, "static", "low"),
                fact("details", "功能细节", if label.is_empty() { "无" } else { label }, "static", "low"),
                fact("io", "输入输出", "无", "static", "low"),
                fact("side_effects", "副作用", "无", "static", "low"),
                fact("upstream", "上下游", "上游：所属文件\n下游：无", "static", "low"),
                fact("failure_modes", "失败模式", "无", "static", "low"),
            ];
            let node = PseudoNode {
                id,
                file_id: file.id.clone(),
                parent_id: Some(root_id.clone()),
                kind: "block".into(),
                level: 1,
                square: 6,
                title,
                symbol: None,
                symbol_kind: None,
                start_line: *s,
                end_line: *e,
                summary: if label.is_empty() { String::new() } else { label.clone() },
                source: "static".into(),
                confidence: "low".into(),
                stale: false,
                order_index: 0,
                annotated: true,
                fields,
                char_start: None,
                char_end: None,
            };
            builder.push_node(node);
        }
        if let Some(root) = builder.nodes.iter_mut().find(|n| n.kind == "file") {
            root.summary = "分段降级 · 按空行/注释/缩进分段".to_string();
        }
        segmented_degraded = true;
        content_count = builder.nodes.iter().filter(|n| n.kind != "file").count();
    }

    // 无信息标题重写：不得等于文件名去后缀 / 扩展名 / 语言名
    let forbidden: HashSet<String> = [
        stem.trim().to_lowercase(),
        file.name.trim().to_lowercase(),
        file.ext.trim().to_lowercase(),
        file.language.trim().to_lowercase(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let mut seq = 0usize;
    for node in builder.nodes.iter_mut() {
        if node.kind == "file" {
            continue;
        }
        let t = node.title.trim().to_lowercase();
        if t.is_empty() || forbidden.contains(&t) {
            seq += 1;
            let prefix = match node.symbol_kind.as_deref() {
                Some("css_rule") => "样式规则",
                Some("md_section") => "章节",
                Some("json_key") => "配置项",
                Some("html_section") => "页面区块",
                Some("shell_block") => "命令序列",
                Some("shell_fn") => "脚本函数",
                _ => "内容分段",
            };
            node.title = format!("{} {}（L{}–{}）", prefix, seq, node.start_line, node.end_line);
        }
    }

    // 大文件上限：内容块超过 200 时按功能分组（每组 20–40 块），首屏保留一级结构
    let total_content = builder.nodes.iter().filter(|n| n.kind != "file").count();
    if total_content > 200 {
        let mut top_indices: Vec<usize> = builder
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| n.kind != "file" && n.parent_id.as_deref() == Some(root_id.as_str()))
            .map(|(i, _)| i)
            .collect();
        top_indices.sort_by_key(|&i| (builder.nodes[i].start_line, builder.nodes[i].order_index));
        if top_indices.len() > 1 {
            let count = top_indices.len();
            let chunk = (((count as f64) / 24.0).ceil() as usize).clamp(20, 40);
            let mut specs: Vec<(String, usize, usize, String, Vec<usize>)> = Vec::new();
            let mut pos = 0usize;
            let mut gi = 0usize;
            while pos < count {
                let end_pos = (pos + chunk).min(count);
                gi += 1;
                let slice = &top_indices[pos..end_pos];
                let start_line = slice.iter().map(|&i| builder.nodes[i].start_line).min().unwrap_or(1);
                let end_line = slice.iter().map(|&i| builder.nodes[i].end_line).max().unwrap_or(start_line);
                let fam = family_zh(builder.nodes[slice[0]].symbol_kind.as_deref());
                // 分组标题只写自然语言主题词，范围/数量仅右侧展示
                let base = readable_group_base(&builder.nodes, slice, &builder.lines, fam, gi);
                let title = base;
                specs.push((title, start_line, end_line, fam.to_string(), slice.to_vec()));
                pos = end_pos;
            }
            for (title, start_line, end_line, fam, children) in specs {
                let id = node_id(&file.id, &format!("<group>::{}::{}", fam, start_line), "group", start_line, end_line);
                let role = format!("{}主题分组：包含 {} 个内容块", fam, children.len());
                let fields = vec![
                    fact("role", "作用", &role, "static", "medium"),
                    fact("details", "功能细节", "大文件二级折叠：默认折叠分组内细节，点击标题展开查看。", "static", "medium"),
                    fact("io", "输入输出", "无", "static", "low"),
                    fact("side_effects", "副作用", "无", "static", "low"),
                    fact("upstream", "上下游", "上游：所属文件\n下游：组内内容块", "static", "medium"),
                    fact("failure_modes", "失败模式", "无", "static", "low"),
                ];
                let node = PseudoNode {
                    id,
                    file_id: file.id.clone(),
                    parent_id: Some(root_id.clone()),
                    kind: "group".into(),
                    level: 1,
                    square: 8,
                    title,
                    symbol: None,
                    symbol_kind: None,
                    start_line,
                    end_line,
                    summary: String::new(),
                    source: "static".into(),
                    confidence: "medium".into(),
                    stale: false,
                    order_index: 0,
                    annotated: true,
                    fields,
                    char_start: None,
                    char_end: None,
                };
                let gid = builder.push_node(node);
                for idx in children {
                    if idx < builder.nodes.len() {
                        builder.nodes[idx].parent_id = Some(gid.clone());
                        builder.nodes[idx].level += 1;
                    }
                }
            }
        }
    }

    // 文件根节点使用有意义标题，顶层分组都在根块范围内
    let final_content = builder.nodes.iter().filter(|n| n.kind != "file").count();
    let is_structural = builder.nodes.iter().any(|n| n.char_start.is_some());
    if let Some(root) = builder.nodes.iter_mut().find(|n| n.kind == "file") {
        root.title = if final_content == 0 {
            "文件整体".to_string()
        } else {
            "文件整体结构".to_string()
        };
        if is_structural {
            let utf16_len: usize = content.chars().map(|c| c.len_utf16()).sum();
            root.summary = format!(
                "单行文件（已按结构切块）· 字符 0–{} · {} 个结构块",
                utf16_len, final_content
            );
        } else if root.summary.trim().is_empty() {
            root.summary = format!("共 {} 行 · {} 个内容块", lines_total, final_content);
        }
    }

    // 切块范围归一化：所有父子块区间首尾相接，文件 1..lines_total 无遗漏
    normalize_ranges(&mut builder.nodes, &root_id, lines_total);
    // 未注解块的行区间并入相邻可见块，确保可见方框连续覆盖无缺口
    absorb_unannotated_ranges(&mut builder.nodes);
    // 块间/文件首尾空行归入上方块（开头归首块），全文件无孤儿空行
    assign_blank_lines_to_prev_nodes(&mut builder.nodes, &line_strings);

    // 安全检查：任何节点范围都不得超出文件真实行数；越界时 clamp 并在文件摘要里记录原因
    let real_total = content.lines().count().max(1);
    let mut clamped = 0usize;
    for n in &mut builder.nodes {
        let s = n.start_line.clamp(1, real_total);
        let e = n.end_line.clamp(s, real_total);
        if s != n.start_line || e != n.end_line {
            clamped += 1;
            n.start_line = s;
            n.end_line = e;
        }
    }
    if clamped > 0 {
        if let Some(root) = builder.nodes.iter_mut().find(|n| n.id == root_id) {
            let base = root.summary.trim().to_string();
            root.summary = if base.contains("裁剪") {
                base
            } else {
                format!("{}（已按真实行数裁剪 {} 个越界分块）", base, clamped)
            };
        }
    }

    // 标题去重：同一文件内任意两个块标题不得相同或相似度 ≥ 0.6，用具体选择器或行范围区分
    dedupe_node_titles(&mut builder.nodes);

    // static reading order: top-level symbols in source order, skip init
    let mut reading_order = Vec::new();
    let mut position = 0usize;
    let mut roots: Vec<&PseudoNode> = builder
        .nodes
        .iter()
        .filter(|n| {
            (n.kind == "symbol" || n.kind == "group")
                && n.level == 1
                && n.parent_id.as_deref() == Some(root_id.as_str())
        })
        .collect();
    roots.sort_by_key(|n| (n.start_line, n.order_index));
    for n in roots {
        if n.symbol_kind.as_deref() == Some("init") {
            continue;
        }
        position += 1;
        reading_order.push(ReadingStep {
            position,
            node_id: n.id.clone(),
            label: n.title.clone(),
            start_line: n.start_line,
            end_line: n.end_line,
        });
        if position >= 8 {
            break;
        }
    }

    let complex_lines = detect_complex_lines(content, line_note_limit);

    ChunkOutput {
        nodes: builder.nodes,
        reading_order,
        complex_lines,
        segmented_degraded,
    }
}

pub fn detect_complex_lines(content: &str, line_note_limit: u32) -> Vec<(usize, i32, String)> {
    let lines: Vec<&str> = content.lines().collect();
    let total = lines.len();
    if total == 0 {
        return Vec::new();
    }
    let limit = std::cmp::min(line_note_limit as usize, std::cmp::max(1, ((total as f64) * 0.10).ceil() as usize));
    let mut candidates: Vec<(usize, i32, String)> = Vec::new();
    let mut in_block_comment = false;
    for (idx, raw_line) in lines.iter().enumerate() {
        let line_no = idx + 1;
        let trimmed = raw_line.trim();
        if in_block_comment {
            if trimmed.contains("*/") {
                in_block_comment = false;
            }
            continue;
        }
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with('#')
            || trimmed.starts_with("/*")
            || trimmed == "{"
            || trimmed == "}"
            || trimmed == ");"
        {
            if trimmed.starts_with("/*") && !trimmed.contains("*/") {
                in_block_comment = true;
            }
            continue;
        }
        let lower = trimmed.to_lowercase();
        let mut score = 0;
        let mut reasons: Vec<&str> = Vec::new();
        let logic_count = lower.matches("&&").count() + lower.matches("||").count() + lower.matches("??").count();
        if logic_count >= 2 {
            score += 3;
            reasons.push("长逻辑链");
        }
        let q_count = trimmed.matches('?').count();
        if q_count >= 2 || (q_count == 1 && trimmed.contains('?') && trimmed.contains(':') && trimmed.contains('=') && !trimmed.starts_with("const ")) {
            score += 2;
            reasons.push("三元表达式");
        }
        if (lower.contains("if ") || lower.contains("if(") || lower.contains("while"))
            && (lower.contains("await ") || lower.contains("compare") || trimmed.matches('(').count() >= 2)
        {
            score += 2;
            reasons.push("条件内调用");
        }
        if lower.contains("bcrypt")
            || lower.contains("crypto")
            || lower.contains("hash")
            || lower.contains("token")
            || lower.contains("sha256")
            || lower.contains("hmac")
            || lower.contains("jwt")
            || lower.contains("<<")
            || lower.contains(">>")
            || lower.contains(" & ")
            || lower.contains(" | ")
            || lower.contains(" ^ ")
        {
            score += 3;
            reasons.push("加密或位运算");
        }
        if trimmed.matches('.').count() >= 4 {
            score += 2;
            reasons.push("深调用链");
        }
        if trimmed.contains("/^") || trimmed.contains("/.*/") || trimmed.contains("/\\") {
            score += 2;
            reasons.push("复杂正则");
        }
        if lower.contains("transaction")
            || lower.contains("for update")
            || lower.contains("lock_until")
            || lower.contains("lockuntil")
            || lower.contains("update ")
            || lower.contains("delete ")
            || lower.contains("insert ")
        {
            score += 1;
            reasons.push("数据写入");
        }
        if score >= 2 {
            candidates.push((line_no, score, reasons.join(" · ")));
        }
    }
    candidates.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    candidates.truncate(limit);
    candidates.sort_by_key(|c| c.0);
    candidates
}

/// 全局禁止省略号截断：名称类文本完整保留，长度由布局换行/面板滚动承担。
fn trunc_chars(s: &str, _max: usize) -> String {
    s.trim().to_string()
}

/// 文档类文件的确定性作用映射：不交给模型自由发挥，避免 README 被写成「Demo」。
pub fn doc_stem_role(name: &str) -> String {
    let lower = name.to_lowercase();
    let stem = lower.rsplit_once('.').map(|(s, _)| s).unwrap_or(&lower);
    let fixed = match stem {
        "readme" => Some("项目说明与使用方式"),
        "changelog" | "changes" | "history" => Some("版本变更记录"),
        "contributing" => Some("贡献指南"),
        "security" => Some("安全策略说明"),
        "license" | "licence" | "copying" => Some("开源许可证"),
        "roadmap" => Some("后续开发规划"),
        "code_of_conduct" | "code-of-conduct" => Some("社区行为准则"),
        "authors" | "contributors" => Some("作者与贡献者名单"),
        _ => None,
    };
    if let Some(s) = fixed {
        return s.to_string();
    }
    let zh = match stem {
        "guide" | "usage" | "manual" => "使用指南",
        "api" | "reference" => "接口说明",
        "design" | "architecture" => "设计说明",
        "faq" => "常见问题",
        "tutorial" => "教程",
        "notes" | "note" => "笔记",
        "todo" | "todos" => "待办事项",
        "install" | "installation" => "安装说明",
        "deploy" | "deployment" => "部署说明",
        "testing" | "test" => "测试说明",
        "docs" | "documentation" => "项目文档",
        _ => "",
    };
    if zh.is_empty() {
        format!("文档：{}", stem)
    } else {
        format!("文档：{}", zh)
    }
}

/// 是否为文档 / 清单 / 忽略规则类文件（其作用按确定性映射，不允许 AI 改写）。
pub fn is_doc_or_manifest(name: &str) -> bool {
    let lower = name.to_lowercase();
    matches!(
        lower.as_str(),
        ".gitignore"
            | ".gitattributes"
            | ".editorconfig"
            | ".dockerignore"
            | "dockerfile"
            | "makefile"
            | "license"
            | "licence"
            | "copying"
    ) || lower.starts_with("readme")
        || lower.starts_with("changelog")
        || lower.starts_with("contributing")
        || lower.starts_with("security")
        || lower.starts_with("code_of_conduct")
        || lower.starts_with("roadmap")
        || lower.ends_with(".md")
        || lower.ends_with(".markdown")
        || lower.ends_with(".rst")
        || lower.ends_with(".txt")
        || lower == "package.json"
        || lower == "cargo.toml"
        || lower == "pyproject.toml"
        || lower == "requirements.txt"
        || lower == "go.mod"
        || lower == "composer.json"
}

fn count_manifest_deps(lower: &str, content: &str) -> usize {
    match lower {
        "package.json" => serde_json::from_str::<serde_json::Value>(content)
            .ok()
            .map(|v| {
                let deps = v.get("dependencies").and_then(|d| d.as_object()).map(|o| o.len()).unwrap_or(0);
                let dev = v.get("devDependencies").and_then(|d| d.as_object()).map(|o| o.len()).unwrap_or(0);
                let peer = v.get("peerDependencies").and_then(|d| d.as_object()).map(|o| o.len()).unwrap_or(0);
                deps + dev + peer
            })
            .unwrap_or(0),
        "cargo.toml" | "pyproject.toml" => {
            let mut in_deps = false;
            let mut count = 0usize;
            for line in content.lines() {
                let t = line.trim();
                if t.starts_with('[') {
                    let l = t.to_lowercase();
                    in_deps = l.contains("dependencies") || l.contains("project.optional-dependencies");
                } else if in_deps && !t.is_empty() && !t.starts_with('#') && t.contains('=') {
                    count += 1;
                } else if lower == "pyproject.toml" && !in_deps {
                    // [project] dependencies = ["a", "b"] 形式
                    if let Some(rest) = t.strip_prefix("dependencies") {
                        if let Some(start) = rest.find('[') {
                            let body = &rest[start + 1..];
                            count += body.matches('"').count() / 2 + body.matches('\'').count() / 2;
                        }
                    }
                }
            }
            count
        }
        "requirements.txt" => content
            .lines()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('-'))
            .count(),
        "go.mod" => content
            .lines()
            .map(|l| l.trim())
            .filter(|l| l.contains(' ') && (l.contains('/') || l.contains('.')))
            .filter(|l| !l.starts_with("module ") && !l.starts_with("go ") && !l.starts_with("require (") && *l != ")")
            .count(),
        _ => {
            let mut in_deps = false;
            let mut count = 0usize;
            for line in content.lines() {
                let t = line.trim();
                if t.starts_with('[') {
                    in_deps = t.to_lowercase().contains("dependencies]");
                } else if in_deps && !t.is_empty() && !t.starts_with('#') && t.contains('=') {
                    count += 1;
                }
            }
            count
        }
    }
}

/// 文件作用（图谱节点 / 模块归纳用）：
/// 文档、清单与忽略规则走确定性映射；其余交给 AI 或静态兜底。
pub fn static_role_for(file: &FileEntry, content: &str) -> String {
    let lower = file.name.to_lowercase();
    let role = match lower.as_str() {
        "cargo.toml" | "package.json" | "pyproject.toml" | "requirements.txt" | "go.mod" | "composer.json" => {
            let n = count_manifest_deps(&lower, content);
            format!("依赖与脚本清单（{} 项依赖）", n)
        }
        "cargo.lock" => "锁定 Rust 依赖精确版本".to_string(),
        "package-lock.json" => "锁定前端依赖精确版本".to_string(),
        "tauri.conf.json" => "Tauri 窗口与打包配置".to_string(),
        ".gitignore" | ".dockerignore" => "Git 忽略规则，指定不入库的文件".to_string(),
        ".gitattributes" => "Git 属性与换行规则".to_string(),
        ".editorconfig" => "编辑器编码与缩进约定".to_string(),
        "dockerfile" => "容器镜像构建步骤".to_string(),
        "makefile" => "常用构建与维护命令清单".to_string(),
        _ if lower.starts_with("tsconfig") && lower.ends_with(".json") => "TypeScript 编译与路径配置".to_string(),
        _ if lower.starts_with("vite.config.") => "Vite 构建与开发服务配置".to_string(),
        _ if lower.starts_with("tauri.") && lower.ends_with(".json") => "Tauri 窗口与打包配置".to_string(),
        _ if lower.ends_with(".md")
            || lower.ends_with(".markdown")
            || lower.ends_with(".rst")
            || lower.ends_with(".txt")
            || lower.starts_with("readme")
            || lower.starts_with("changelog")
            || lower.starts_with("contributing")
            || lower.starts_with("security")
            || lower.starts_with("roadmap")
            || lower.starts_with("code_of_conduct")
            || lower == "license"
            || lower == "licence" =>
        {
            doc_stem_role(&file.name)
        }
        _ => String::new(),
    };
    let role = if role.trim().is_empty() {
        let l = file.name.to_lowercase();
        if l.ends_with(".css") || l.ends_with(".scss") || l.ends_with(".less") {
            "全局样式与主题变量".to_string()
        } else if l.ends_with(".js") || l.ends_with(".ts") || l.ends_with(".tsx") || l.ends_with(".jsx") {
            "交互逻辑与状态入口".to_string()
        } else if l.ends_with(".html") || l.ends_with(".htm") {
            "页面骨架与挂载点".to_string()
        } else if l.ends_with(".json") {
            "参数配置与默认值".to_string()
        } else if l.ends_with(".md") || l.ends_with(".markdown") {
            doc_stem_role(&file.name)
        } else if l.ends_with(".sh") || l.ends_with(".ps1") || l.ends_with(".bat") {
            "构建与维护流程".to_string()
        } else {
            role
        }
    } else {
        role
    };
    trunc_chars(&role, 24)
}

pub fn static_file_summary(file: &FileEntry, parsed: &FileParse, content: &str) -> (String, String, String) {
    let lower_name = file.name.to_lowercase();
    let is_css = matches!(file.language.to_lowercase().as_str(), "css" | "scss" | "less")
        || lower_name.ends_with(".css")
        || lower_name.ends_with(".scss")
        || lower_name.ends_with(".less");
    let is_html = matches!(file.language.to_lowercase().as_str(), "html" | "vue" | "svelte")
        || lower_name.ends_with(".html")
        || lower_name.ends_with(".htm")
        || lower_name.ends_with(".vue");
    let is_json = file.language.eq_ignore_ascii_case("json") || lower_name.ends_with(".json");
    let is_md = matches!(file.language.to_lowercase().as_str(), "markdown" | "md")
        || lower_name.ends_with(".md")
        || lower_name.ends_with(".markdown");
    let is_shell = matches!(file.language.to_lowercase().as_str(), "shell" | "bash" | "powershell" | "sh" | "ps1")
        || lower_name.ends_with(".sh")
        || lower_name.ends_with(".ps1")
        || lower_name.ends_with(".bat")
        || lower_name.ends_with(".cmd");
    let is_script = is_css == false
        && is_html == false
        && is_json == false
        && is_md == false
        && is_shell == false;

    if is_css {
        let mut sentences: Vec<String> = Vec::new();
        sentences.push("这是一个样式文件，用来定义界面的整体视觉外观。".to_string());
        let has_vars = content.contains("--");
        let has_theme = content.contains(":root") || content.contains("data-theme");
        let has_reset = content.contains("box-sizing") || content.contains("* {") || content.contains("*{");
        let has_media = content.contains("@media");
        let has_keyframes = content.contains("@keyframes");
        let has_font = content.contains("@font-face");
        let has_import = content.contains("@import");
        let block_count = parsed.symbols.len();
        if has_vars && has_theme {
            sentences.push("文件开头通过 :root 集中声明配色、字号与间距变量，全站颜色和节奏都从这里取值。".to_string());
        } else if has_vars {
            sentences.push("文件中集中声明了配色与间距变量，供其它规则统一引用。".to_string());
        }
        if has_reset {
            sentences.push("除了变量之外还包含盒模型与基础元素的重置规则，用来抹平浏览器默认样式差异。".to_string());
        }
        if has_font {
            sentences.push("@font-face 声明了自定义字体资源，页面文字依赖这些字体渲染。".to_string());
        }
        if has_import {
            sentences.push("@import 引入了外部样式资源，需要与主样式一起加载。".to_string());
        }
        if block_count > 8 {
            sentences.push("主体按组件与布局划分成多组规则，覆盖页面骨架、列表、弹层与标签栏等界面元素的外观。".to_string());
        } else if block_count > 0 {
            sentences.push("其余规则按界面元素分组，控制元素的颜色、间距与布局表现。".to_string());
        }
        if has_media {
            sentences.push("@media 分支针对不同窗口宽度调整布局与隐藏策略。".to_string());
        }
        if has_keyframes {
            sentences.push("文件还定义了若干关键帧动画，用于面板展开、遮罩淡入等过渡效果。".to_string());
        }
        sentences.push("页面渲染依赖本文件，修改其中的变量或删除规则会直接改变界面外观与布局，甚至影响其他样式规则的生效。".to_string());
        let one = sentences.concat();
        return (one, String::new(), "全局样式与主题变量".to_string());
    }
    if is_html {
        let one = "这是一个 HTML 页面文件，用来搭建界面的基础结构。head 中声明标题、样式与脚本引用，body 中放置应用容器和静态内容骨架，脚本加载后会向容器内填充动态内容。页面布局与脚本挂载点都依赖这里的结构，改动容器标识或删除节点会让脚本找不到目标并导致界面空白。".to_string();
        return (one, String::new(), "页面骨架与挂载点".to_string());
    }
    if is_json {
        let keys: Vec<String> = serde_json::from_str::<serde_json::Value>(content)
            .ok()
            .and_then(|v| v.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>()))
            .unwrap_or_default();
        let examples: Vec<String> = keys
            .iter()
            .filter(|k| !k.is_empty())
            .take(2)
            .map(|k| format!("「{}」", k))
            .collect();
        let one = if examples.is_empty() {
            "这是一个 JSON 配置文件，用来保存项目运行所需的参数。读取方会在启动或渲染时按字段取值，并据此决定功能开关与默认行为。改动字段名或删除条目会让读取方拿到默认值或直接失效，修改前需要同步检查使用这些配置的代码。".to_string()
        } else {
            format!(
                "这是一个 JSON 配置文件，用来保存项目运行所需的参数。内容以 {} 等顶层字段组织，读取方会在启动或渲染时按字段取值，并据此决定功能开关与默认行为。改动字段名或删除条目会让读取方拿到空值或直接失效，修改前需要同步检查使用这些配置的代码。",
                examples.join("、")
            )
        };
        return (one, String::new(), "参数配置与默认值".to_string());
    }
    if is_md {
        let role = doc_stem_role(&file.name);
        let one = format!(
            "这是一份文档文件，作用为「{}」。正文按章节组织，依次说明相关约定、步骤与注意事项。读者主要把它当作参考资料查阅，删除或改写章节会影响文档的完整性。",
            role
        );
        return (one, String::new(), role);
    }
    if is_shell {
        let one = "这是一个命令行脚本，用来把项目的构建或维护流程串成可重复执行的步骤。脚本按顺序检查环境、执行核心命令并清理临时文件，任何一步失败都会中断后续流程。运行或维护自动化流程时会用到它，改动命令顺序或参数可能让发布与清理步骤失效。".to_string();
        return (one, String::new(), "构建与维护流程".to_string());
    }
    if is_script {
        let mut sentences: Vec<String> = Vec::new();
        sentences.push(format!("这是一个{}脚本文件，负责页面或模块中的一段运行逻辑。", file.language));
        let has_listener = content.contains("addEventListener") || content.contains("onclick") || content.contains("onClick");
        let has_dom = content.contains("querySelector") || content.contains("getElementById") || content.contains("document.");
        let has_state = content.contains("window.") || content.contains("localStorage") || content.contains("fetch(") || content.contains("invoke(");
        if has_dom {
            sentences.push("代码会查询页面元素，并在数据变化时更新这些节点的内容与状态。".to_string());
        }
        if has_listener {
            sentences.push("它为用户操作绑定事件回调，点击或输入发生后会触发相应的处理流程。".to_string());
        }
        if has_state {
            sentences.push("运行过程中会读写全局数据或向后端请求数据，其他模块依赖它更新后的结果。".to_string());
        }
        if sentences.len() == 1 {
            sentences.push("代码对外提供函数或类作为入口，被其他文件引入后参与整体流程。".to_string());
        }
        sentences.push("改动这里的行为会沿着调用链影响依赖它的功能；删除入口定义会导致引用方找不到目标。".to_string());
        let one = sentences.concat();
        return (one, String::new(), "交互逻辑与状态入口".to_string());
    }
    let one = format!(
        "这是一个 {} 文件，承载项目中的一部分结构与数据。文件内容会被相关工具或读者读取，并参与整体流程。修改其中的定义会影响依赖它的环节。",
        file.language
    );
    let _ = parsed;
    (one, String::new(), static_role_for(file, content))
}

pub fn label_for_kind(kind: &str) -> &'static str {
    kind_zh(kind)
}

pub fn _unused(_: &PseudoNode) {
    let _ = module_label("root", None);
}
