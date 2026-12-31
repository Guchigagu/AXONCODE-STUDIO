use crate::models::{ExportInfo, FileEntry, ImportInfo, SymbolInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tree_sitter::{Language, Node, Parser};

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct RawBlock {
    pub node_kind: String,
    pub start_line: usize,
    pub end_line: usize,
    pub calls: Vec<String>,
    pub children: Vec<RawBlock>,
}

#[derive(Clone, Debug, Default)]
pub struct ParsedSymbol {
    pub info: SymbolInfo,
    pub blocks: Vec<RawBlock>,
    pub children: Vec<ParsedSymbol>,
    /// 单行 JSON 等结构化切块：UTF-16 字符区间 [start, end)
    pub char_range: Option<(usize, usize)>,
}

#[derive(Clone, Debug, Default)]
pub struct FileParse {
    pub symbols: Vec<ParsedSymbol>,
    pub imports: Vec<ImportInfo>,
    pub exports: Vec<ExportInfo>,
    pub degraded: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Family {
    Ts,
    Py,
    Rs,
    Go,
    Java,
}

fn children_of<'a>(node: Node<'a>) -> Vec<Node<'a>> {
    let mut cursor = node.walk();
    node.named_children(&mut cursor).collect()
}

fn text<'a>(src: &'a str, node: Node) -> &'a str {
    &src[node.byte_range()]
}

fn sline(node: Node) -> usize {
    node.start_position().row + 1
}

fn eline(node: Node) -> usize {
    node.end_position().row + 1
}

fn collapse(s: &str) -> String {
    let joined = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() > 240 {
        let mut out: String = joined.chars().take(237).collect();
        out.push_str("...");
        out
    } else {
        joined
    }
}

fn strip_quotes(s: &str) -> String {
    let t = s.trim();
    let t = t.trim_matches('"').trim_matches('\'').trim_matches('`');
    t.to_string()
}

fn expand_doc_start(lines: &[&str], start_line: usize) -> usize {
    let mut start = start_line.max(1);
    let mut i = start;
    while i > 1 {
        let prev_idx = i - 2;
        if prev_idx >= lines.len() {
            break;
        }
        let t = lines[prev_idx].trim();
        if t.is_empty() {
            break;
        }
        let is_comment = t.starts_with("//")
            || t.starts_with("/*")
            || t.starts_with('*')
            || t.starts_with("*/")
            || t.starts_with('#')
            || t.starts_with('@');
        if !is_comment {
            break;
        }
        if t.starts_with("#!") || t.starts_with("#[") && !t.starts_with("#[") {
            break;
        }
        start = i - 1;
        i -= 1;
    }
    start
}

fn comment_excerpt(lines: &[&str], start: usize, end: usize) -> String {
    if start >= end || start == 0 {
        return String::new();
    }
    let mut out = String::new();
    for i in start..=end.min(lines.len()) {
        if i == 0 || i > lines.len() {
            continue;
        }
        let t = lines[i - 1].trim();
        let t = t
            .trim_start_matches('/')
            .trim_start_matches('*')
            .trim_start_matches('#')
            .trim_start_matches('/')
            .trim();
        if !t.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(t);
        }
        if out.chars().count() > 160 {
            break;
        }
    }
    out
}

fn signature_before_body(src: &str, node: Node) -> String {
    if let Some(body) = node.child_by_field_name("body") {
        if body.start_byte() > node.start_byte() {
            let s = &src[node.start_byte()..body.start_byte()];
            let c = collapse(s);
            return c.trim_end().trim_end_matches(':').trim_end().to_string();
        }
    }
    let s = text(src, node);
    let first = s.lines().next().unwrap_or(s);
    collapse(first)
}

fn collect_calls_inner(src: &str, node: Node, out: &mut Vec<String>, depth: usize) {
    if depth > 64 || out.len() > 80 {
        return;
    }
    let k = node.kind();
    let is_call = match k {
        "call_expression" | "call" | "method_invocation" | "object_creation_expression" => true,
        _ => false,
    };
    if is_call {
        let target = if k == "method_invocation" {
            node.child_by_field_name("name")
                .or_else(|| node.child_by_field_name("function"))
        } else {
            node.child_by_field_name("function")
        };
        if let Some(t) = target {
            let mut s = collapse(text(src, t));
            if s.chars().count() > 90 {
                s = s.chars().take(90).collect();
            }
            if !s.is_empty() && !out.contains(&s) {
                out.push(s);
            }
        }
        if k == "method_invocation" {
            if let Some(obj) = node.child_by_field_name("object") {
                if let Some(name) = node.child_by_field_name("name") {
                    let full = collapse(&format!("{}.{}", text(src, obj), text(src, name)));
                    if full.len() <= 90 && !out.contains(&full) {
                        out.insert(0, full);
                    }
                }
            }
        }
    }
    for child in children_of(node) {
        collect_calls_inner(src, child, out, depth + 1);
    }
}

fn collect_calls(src: &str, node: Node) -> Vec<String> {
    let mut out = Vec::new();
    collect_calls_inner(src, node, &mut out, 0);
    out
}

fn block_kinds(family: Family) -> &'static [&'static str] {
    match family {
        Family::Ts => &["statement_block", "switch_body"],
        Family::Py => &["block"],
        Family::Rs => &["block", "match_block"],
        Family::Go => &["block", "expression_case", "default_case", "type_case", "communication_case"],
        Family::Java => &["block", "switch_block_statement_group", "switch_rule"],
    }
}

fn is_control(k: &str, family: Family) -> bool {
    match family {
        Family::Ts => matches!(
            k,
            "if_statement"
                | "for_statement"
                | "for_in_statement"
                | "while_statement"
                | "do_statement"
                | "switch_statement"
                | "try_statement"
                | "with_statement"
        ),
        Family::Py => matches!(
            k,
            "if_statement" | "for_statement" | "while_statement" | "try_statement" | "with_statement" | "match_statement"
        ),
        Family::Rs => matches!(
            k,
            "if_expression" | "while_expression" | "for_expression" | "loop_expression" | "match_expression"
        ),
        Family::Go => matches!(
            k,
            "if_statement"
                | "for_statement"
                | "expression_switch_statement"
                | "type_switch_statement"
                | "select_statement"
        ),
        Family::Java => matches!(
            k,
            "if_statement"
                | "for_statement"
                | "enhanced_for_statement"
                | "while_statement"
                | "do_statement"
                | "switch_expression"
                | "switch_statement"
                | "try_statement"
                | "try_with_resources_statement"
                | "synchronized_statement"
        ),
    }
}

fn is_comment_kind(k: &str) -> bool {
    matches!(k, "comment" | "line_comment" | "block_comment" | "documentation_comment" | "hash_bang_line")
}

fn is_clause_like(k: &str) -> bool {
    k.ends_with("_clause")
        || k.ends_with("_case")
        || k == "handler"
        || k == "switch_block_statement_group"
        || k == "switch_rule"
        || k == "else_clause"
        || k == "catch_clause"
        || k == "finally_clause"
        || k == "elif_clause"
        || k == "except_clause"
        || k == "match_block"
        || k == "switch_body"
        || k == "switch_block"
}

fn find_blocks<'a>(node: Node<'a>, family: Family, out: &mut Vec<Node<'a>>, depth: usize) {
    if depth > 6 {
        return;
    }
    let bk = block_kinds(family);
    for child in children_of(node) {
        let k = child.kind();
        if bk.contains(&k) {
            out.push(child);
        } else if is_clause_like(k) {
            find_blocks(child, family, out, depth + 1);
        }
    }
}

fn statements_from_container<'a>(container: Node<'a>, src: &'a str, family: Family) -> Vec<RawBlock> {
    let mut out = Vec::new();
    for child in children_of(container) {
        let k = child.kind();
        if is_comment_kind(k) {
            continue;
        }
        out.push(build_raw_block(child, src, family));
    }
    out
}

fn build_raw_block(node: Node, src: &str, family: Family) -> RawBlock {
    let k = node.kind().to_string();
    let mut children = Vec::new();
    if is_control(node.kind(), family) {
        let mut blocks = Vec::new();
        find_blocks(node, family, &mut blocks, 0);
        for b in blocks {
            children.extend(statements_from_container(b, src, family));
        }
    }
    RawBlock {
        node_kind: k,
        start_line: sline(node),
        end_line: eline(node),
        calls: collect_calls(src, node),
        children,
    }
}

pub fn static_block_title(node_kind: &str) -> &'static str {
    match node_kind {
        "if_statement" | "if_expression" => "条件判断",
        "for_statement" | "for_in_statement" | "for_expression" | "enhanced_for_statement" => "循环处理",
        "while_statement" | "while_expression" | "do_statement" => "循环处理",
        "switch_statement" | "switch_expression" | "match_expression" | "match_statement"
        | "expression_switch_statement" | "type_switch_statement" => "分支选择",
        "try_statement" | "try_with_resources_statement" | "try_expression" => "异常处理",
        "with_statement" | "synchronized_statement" => "上下文处理",
        "return_statement" | "return_expression" => "返回结果",
        "throw_statement" | "raise_statement" | "throw_expression" => "抛出错误",
        "break_statement" | "continue_statement" => "跳出循环",
        "lexical_declaration" | "variable_declaration" | "let_declaration" | "local_variable_declaration"
        | "short_var_declaration" | "assignment" | "assignment_statement" | "augmented_assignment"
        | "const_item" | "static_item" | "field_declaration" => "准备变量",
        "expression_statement" | "expression_list" => "执行操作",
        "import_statement" | "use_declaration" | "import_declaration" => "引入依赖",
        "block" | "statement_block" | "declaration_list" => "代码块",
        _ => "执行步骤",
    }
}

fn make_symbol(
    name: &str,
    qualname: &str,
    kind: &str,
    start_line: usize,
    end_line: usize,
    signature: String,
    exported: bool,
    parent: Option<String>,
    calls: Vec<String>,
    doc: String,
    heritage: String,
    members: Vec<String>,
) -> ParsedSymbol {
    ParsedSymbol {
        info: SymbolInfo {
            id: String::new(),
            file_id: String::new(),
            name: name.to_string(),
            qualname: qualname.to_string(),
            kind: kind.to_string(),
            start_line,
            end_line,
            signature,
            exported,
            parent,
            calls,
            doc,
            heritage,
            members,
        },
        blocks: Vec::new(),
        children: Vec::new(),
        char_range: None,
    }
}

fn fallback(file: &FileEntry, degraded: bool) -> FileParse {
    let _ = file;
    FileParse {
        degraded,
        ..Default::default()
    }
}

fn parse_ts_like(src: &str, ext: &str, file: &FileEntry) -> FileParse {
    let language = if ext == "tsx" {
        Language::new(tree_sitter_typescript::LANGUAGE_TSX)
    } else if ext == "ts" || ext == "mts" || ext == "cts" {
        Language::new(tree_sitter_typescript::LANGUAGE_TYPESCRIPT)
    } else {
        Language::new(tree_sitter_javascript::LANGUAGE)
    };
    let mut parser = Parser::new();
    if parser.set_language(&language).is_err() {
        return fallback(file, true);
    }
    let tree = match parser.parse(src, None) {
        Some(t) => t,
        None => return fallback(file, true),
    };
    let root = tree.root_node();
    if root.has_error() {
        return fallback(file, true);
    }
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileParse::default();
    let mut init_nodes: Vec<Node> = Vec::new();

    fn ts_exports_from_symbol(sym: &ParsedSymbol, exports: &mut Vec<ExportInfo>) {
        if sym.info.exported {
            exports.push(ExportInfo {
                name: sym.info.name.clone(),
                kind: sym.info.kind.clone(),
                signature: sym.info.signature.clone(),
                line: sym.info.start_line,
            });
        }
    }

    fn handle_ts_decl(
        node: Node,
        src: &str,
        lines: &[&str],
        exported: bool,
        out: &mut FileParse,
    ) {
        let k = node.kind();
        match k {
            "function_declaration" | "generator_function_declaration" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_else(|| "default".into());
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let signature = signature_before_body(src, node);
                let calls = collect_calls(src, node);
                let mut sym = make_symbol(
                    &name,
                    &name,
                    "function",
                    start,
                    end,
                    signature,
                    exported,
                    None,
                    calls,
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                if let Some(body) = node.child_by_field_name("body") {
                    if body.kind() == "statement_block" {
                        sym.blocks = statements_from_container(body, src, Family::Ts);
                    }
                }
                ts_exports_from_symbol(&sym, &mut out.exports);
                out.symbols.push(sym);
            }
            "class_declaration" | "abstract_class_declaration" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_else(|| "default".into());
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let heritage = children_of(node)
                    .into_iter()
                    .find(|c| c.kind() == "class_heritage")
                    .map(|c| collapse(text(src, c)))
                    .unwrap_or_default();
                let mut members = Vec::new();
                let mut children_syms: Vec<ParsedSymbol> = Vec::new();
                if let Some(body) = node.child_by_field_name("body") {
                    for member in children_of(body) {
                        match member.kind() {
                            "public_field_definition" | "field_definition" | "property_signature" => {
                                let mname = member
                                    .child_by_field_name("name")
                                    .or_else(|| member.child_by_field_name("property"))
                                    .map(|n| collapse(text(src, n)))
                                    .unwrap_or_default();
                                if !mname.is_empty() {
                                    members.push(mname);
                                }
                            }
                            "method_definition" => {
                                let mname = member
                                    .child_by_field_name("name")
                                    .map(|n| text(src, n).to_string())
                                    .unwrap_or_else(|| "anonymous".into());
                                let mstart_decl = sline(member);
                                let mstart = expand_doc_start(lines, mstart_decl);
                                let mend = eline(member);
                                let msig = signature_before_body(src, member);
                                let mcalls = collect_calls(src, member);
                                let mut msym = make_symbol(
                                    &mname,
                                    &format!("{}.{}", name, mname),
                                    "method",
                                    mstart,
                                    mend,
                                    msig,
                                    false,
                                    Some(name.clone()),
                                    mcalls,
                                    comment_excerpt(lines, mstart, mstart_decl.saturating_sub(1)),
                                    String::new(),
                                    Vec::new(),
                                );
                                if let Some(mbody) = member.child_by_field_name("body") {
                                    if mbody.kind() == "statement_block" {
                                        msym.blocks = statements_from_container(mbody, src, Family::Ts);
                                    }
                                }
                                members.push(mname);
                                children_syms.push(msym);
                            }
                            _ => {}
                        }
                    }
                }
                let calls = collect_calls(src, node);
                let mut sym = make_symbol(
                    &name,
                    &name,
                    "class",
                    start,
                    end,
                    signature_before_body(src, node),
                    exported,
                    None,
                    calls,
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    heritage,
                    members,
                );
                sym.children = children_syms;
                ts_exports_from_symbol(&sym, &mut out.exports);
                out.symbols.push(sym);
            }
            "interface_declaration" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let mut members = Vec::new();
                if let Some(body) = node.child_by_field_name("body") {
                    for m in children_of(body) {
                        if matches!(m.kind(), "property_signature" | "method_signature") {
                            let mname = m
                                .child_by_field_name("name")
                                .map(|n| collapse(text(src, n)))
                                .unwrap_or_default();
                            if !mname.is_empty() {
                                members.push(mname);
                            }
                        }
                    }
                }
                let sym = make_symbol(
                    &name,
                    &name,
                    "interface",
                    start,
                    end,
                    signature_before_body(src, node),
                    exported,
                    None,
                    collect_calls(src, node),
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                ts_exports_from_symbol(&sym, &mut out.exports);
                out.symbols.push(sym);
            }
            "type_alias_declaration" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let sym = make_symbol(
                    &name,
                    &name,
                    "type",
                    start,
                    end,
                    signature_before_body(src, node),
                    exported,
                    None,
                    collect_calls(src, node),
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                ts_exports_from_symbol(&sym, &mut out.exports);
                out.symbols.push(sym);
            }
            "enum_declaration" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let mut members = Vec::new();
                if let Some(body) = node.child_by_field_name("body") {
                    for m in children_of(body) {
                        if matches!(m.kind(), "enum_assignment" | "property_identifier") {
                            let mname = m
                                .child_by_field_name("name")
                                .map(|n| text(src, n).to_string())
                                .unwrap_or_else(|| text(src, m).to_string());
                            members.push(mname);
                        }
                    }
                }
                let sym = make_symbol(
                    &name,
                    &name,
                    "enum",
                    start,
                    end,
                    signature_before_body(src, node),
                    exported,
                    None,
                    collect_calls(src, node),
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                ts_exports_from_symbol(&sym, &mut out.exports);
                out.symbols.push(sym);
            }
            "lexical_declaration" | "variable_declaration" => {
                let is_const = text(src, node).trim_start().starts_with("const ");
                let decl_start = sline(node);
                let start = expand_doc_start(lines, decl_start);
                let end = eline(node);
                let sig = collapse(text(src, node));
                for child in children_of(node) {
                    if child.kind() == "variable_declarator" {
                        let name = child
                            .child_by_field_name("name")
                            .map(|n| collapse(text(src, n)))
                            .unwrap_or_default();
                        if name.is_empty() {
                            continue;
                        }
                        let value = child.child_by_field_name("value");
                        let is_fn = value
                            .map(|v| {
                                matches!(
                                    v.kind(),
                                    "arrow_function" | "function_expression" | "function" | "generator_function"
                                )
                            })
                            .unwrap_or(false);
                        if is_fn {
                            let v = value.unwrap();
                            let mut sym = make_symbol(
                                &name,
                                &name,
                                "function",
                                start,
                                end,
                                collapse(&format!("const {} = {}", name, first_sig(src, v))),
                                exported,
                                None,
                                collect_calls(src, node),
                                comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                                String::new(),
                                Vec::new(),
                            );
                            if let Some(body) = v.child_by_field_name("body") {
                                if body.kind() == "statement_block" {
                                    sym.blocks = statements_from_container(body, src, Family::Ts);
                                }
                            }
                            ts_exports_from_symbol(&sym, &mut out.exports);
                            out.symbols.push(sym);
                        } else {
                            let kind = if is_const { "constant" } else { "variable" };
                            let sig_one = collapse(&format!("{} = {}", name, if sig.len() > 160 { &sig[..160] } else { &sig }));
                            let sym = make_symbol(
                                &name,
                                &name,
                                kind,
                                start,
                                end,
                                sig_one,
                                exported,
                                None,
                                collect_calls(src, node),
                                comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                                String::new(),
                                Vec::new(),
                            );
                            ts_exports_from_symbol(&sym, &mut out.exports);
                            out.symbols.push(sym);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    fn first_sig(src: &str, node: Node) -> String {
        let t = text(src, node);
        let first = t.lines().next().unwrap_or(t);
        let f = collapse(first);
        if f.chars().count() > 120 {
            f.chars().take(120).collect()
        } else {
            f
        }
    }

    fn handle_ts_import(node: Node, src: &str, out: &mut FileParse) {
        let raw = text(src, node);
        let kind = if raw.trim_start().starts_with("import type") { "type" } else { "runtime" };
        let spec = node
            .child_by_field_name("source")
            .map(|n| strip_quotes(text(src, n)))
            .unwrap_or_default();
        if spec.is_empty() {
            return;
        }
        let mut names: Vec<String> = Vec::new();
        fn walk_names(node: Node, src: &str, names: &mut Vec<String>) {
            for c in children_of(node) {
                match c.kind() {
                    "import_specifier" => {
                        if let Some(n) = c.child_by_field_name("name") {
                            names.push(text(src, n).to_string());
                        }
                    }
                    "namespace_import" => {
                        let t = collapse(text(src, c));
                        if let Some(rest) = t.strip_prefix("* as ") {
                            names.push(rest.trim().to_string());
                        } else {
                            names.push(t);
                        }
                    }
                    "identifier" => names.push(text(src, c).to_string()),
                    _ => {}
                }
            }
        }
        walk_names(node, src, &mut names);
        out.imports.push(ImportInfo {
            specifier: spec,
            resolved: None,
            kind: kind.to_string(),
            names,
            line: sline(node),
        });
    }

    let root_children = children_of(root);
    for child in root_children {
        match child.kind() {
            "import_statement" => handle_ts_import(child, src, &mut out),
            "export_statement" => {
                let exported_decl = child.child_by_field_name("declaration");
                if let Some(d) = exported_decl {
                    handle_ts_decl(d, src, &lines, true, &mut out);
                } else {
                    let raw = text(src, child);
                    let source_spec = child
                        .child_by_field_name("source")
                        .map(|n| strip_quotes(text(src, n)));
                    let is_type = raw.trim_start().starts_with("export type");
                    let mut names: Vec<String> = Vec::new();
                    fn collect_export_names(node: Node, src: &str, names: &mut Vec<String>) {
                        for c in children_of(node) {
                            if c.kind() == "export_specifier" {
                                if let Some(n) = c.child_by_field_name("name") {
                                    names.push(text(src, n).to_string());
                                }
                            } else if c.kind() == "export_clause" {
                                collect_export_names(c, src, names);
                            }
                        }
                    }
                    collect_export_names(child, src, &mut names);
                    if raw.trim_start().starts_with("export *") {
                        names.push("*".into());
                    }
                    if raw.trim_start().starts_with("export default") && names.is_empty() {
                        names.push("default".into());
                    }
                    if let Some(spec) = source_spec {
                        out.imports.push(ImportInfo {
                            specifier: spec.clone(),
                            resolved: None,
                            kind: if is_type { "type".into() } else { "runtime".into() },
                            names: names.clone(),
                            line: sline(child),
                        });
                    }
                    for n in names {
                        out.exports.push(ExportInfo {
                            name: n,
                            kind: "symbol".into(),
                            signature: collapse(raw.lines().next().unwrap_or(&raw)),
                            line: sline(child),
                        });
                    }
                    if raw.trim_start().starts_with("export default") {
                        // `export default foo` where foo is an identifier: no declaration node
                        if let Some(d) = child.child_by_field_name("value") {
                            let _ = d;
                        }
                    }
                }
            }
            "function_declaration" | "generator_function_declaration" | "class_declaration"
            | "abstract_class_declaration" | "interface_declaration" | "type_alias_declaration"
            | "enum_declaration" | "lexical_declaration" | "variable_declaration" => {
                handle_ts_decl(child, src, &lines, false, &mut out);
            }
            "comment" => {}
            _ => {
                if !is_comment_kind(child.kind()) {
                    init_nodes.push(child);
                }
            }
        }
    }

    if !init_nodes.is_empty() {
        let start_node = init_nodes[0];
        let end_node = *init_nodes.last().unwrap();
        let start = expand_doc_start(&lines, sline(start_node));
        let end = eline(end_node);
        let mut blocks: Vec<RawBlock> = Vec::new();
        for n in &init_nodes {
            blocks.push(build_raw_block(*n, src, Family::Ts));
        }
        let calls = collect_calls(src, start_node);
        let sym = make_symbol(
            "模块初始化",
            "<module>",
            "init",
            start,
            end,
            "模块级初始化".into(),
            false,
            None,
            calls,
            String::new(),
            String::new(),
            Vec::new(),
        );
        let mut sym = sym;
        sym.blocks = blocks;
        out.symbols.push(sym);
    }

    // module.exports / exports.foo
    for child in children_of(root) {
        if child.kind() == "expression_statement" {
            let t = text(src, child).trim_start();
            if t.starts_with("module.exports") || t.starts_with("exports.") {
                let sig = collapse(t.lines().next().unwrap_or(t));
                out.exports.push(ExportInfo {
                    name: if t.starts_with("module.exports") {
                        "default".into()
                    } else {
                        t.trim_start_matches("exports.")
                            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
                            .next()
                            .unwrap_or("default")
                            .to_string()
                    },
                    kind: "value".into(),
                    signature: sig,
                    line: sline(child),
                });
            }
        }
    }

    out
}

fn parse_python(src: &str, file: &FileEntry) -> FileParse {
    let language = Language::new(tree_sitter_python::LANGUAGE);
    let mut parser = Parser::new();
    if parser.set_language(&language).is_err() {
        return fallback(file, true);
    }
    let tree = match parser.parse(src, None) {
        Some(t) => t,
        None => return fallback(file, true),
    };
    let root = tree.root_node();
    if root.has_error() {
        return fallback(file, true);
    }
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileParse::default();
    let mut init_nodes: Vec<Node> = Vec::new();

    fn unwrap_decorated<'a>(node: Node<'a>) -> (Node<'a>, bool) {
        if node.kind() == "decorated_definition" {
            for c in children_of(node) {
                if matches!(c.kind(), "function_definition" | "class_definition") {
                    return (c, true);
                }
            }
        }
        (node, false)
    }

    fn handle_py_def(node: Node, src: &str, lines: &[&str], outer_start: Option<usize>, exported: bool, out: &mut FileParse) {
        let k = node.kind();
        match k {
            "function_definition" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_else(|| "anonymous".into());
                let decl_start = sline(node);
                let start = outer_start.unwrap_or(decl_start).min(decl_start);
                let start = expand_doc_start(lines, start);
                let end = eline(node);
                let sig = signature_before_body(src, node);
                let mut sym = make_symbol(
                    &name,
                    &name,
                    "function",
                    start,
                    end,
                    sig,
                    exported,
                    None,
                    collect_calls(src, node),
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                if let Some(body) = node.child_by_field_name("body") {
                    sym.blocks = statements_from_container(body, src, Family::Py);
                }
                if exported {
                    out.exports.push(ExportInfo {
                        name: name.clone(),
                        kind: "function".into(),
                        signature: sym.info.signature.clone(),
                        line: start,
                    });
                }
                out.symbols.push(sym);
            }
            "class_definition" => {
                let name = node
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(node);
                let start = outer_start.unwrap_or(decl_start).min(decl_start);
                let start = expand_doc_start(lines, start);
                let end = eline(node);
                let mut children_syms = Vec::new();
                let mut members = Vec::new();
                if let Some(body) = node.child_by_field_name("body") {
                    for m in children_of(body) {
                        let (inner, _) = unwrap_decorated(m);
                        if inner.kind() == "function_definition" {
                            let mname = inner
                                .child_by_field_name("name")
                                .map(|n| text(src, n).to_string())
                                .unwrap_or_else(|| "anonymous".into());
                            let mstart_decl = sline(inner);
                            let mstart = expand_doc_start(lines, sline(m).min(mstart_decl));
                            let mend = eline(m);
                            let mut msym = make_symbol(
                                &mname,
                                &format!("{}.{}", name, mname),
                                "method",
                                mstart,
                                mend,
                                signature_before_body(src, inner),
                                false,
                                Some(name.clone()),
                                collect_calls(src, inner),
                                comment_excerpt(lines, mstart, mstart_decl.saturating_sub(1)),
                                String::new(),
                                Vec::new(),
                            );
                            if let Some(mb) = inner.child_by_field_name("body") {
                                msym.blocks = statements_from_container(mb, src, Family::Py);
                            }
                            members.push(mname);
                            children_syms.push(msym);
                        } else if m.kind() == "expression_statement" {
                            for c in children_of(m) {
                                if c.kind() == "assignment" {
                                    if let Some(left) = c.child_by_field_name("left") {
                                        members.push(collapse(text(src, left)));
                                    }
                                }
                            }
                        }
                    }
                }
                let mut sym = make_symbol(
                    &name,
                    &name,
                    "class",
                    start,
                    end,
                    signature_before_body(src, node),
                    exported,
                    None,
                    collect_calls(src, node),
                    comment_excerpt(lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                sym.children = children_syms;
                if exported {
                    out.exports.push(ExportInfo {
                        name: name.clone(),
                        kind: "class".into(),
                        signature: sym.info.signature.clone(),
                        line: start,
                    });
                }
                out.symbols.push(sym);
            }
            _ => {}
        }
    }

    for child in children_of(root) {
        let k = child.kind();
        match k {
            "function_definition" | "class_definition" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let exported = !name.starts_with('_');
                handle_py_def(child, src, &lines, None, exported, &mut out);
            }
            "decorated_definition" => {
                let (inner, _) = unwrap_decorated(child);
                let name = inner
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let exported = !name.starts_with('_');
                handle_py_def(inner, src, &lines, Some(sline(child)), exported, &mut out);
            }
            "import_statement" => {
                let raw = text(src, child).trim();
                let body = raw.trim_start_matches("import ").trim().trim_matches(|c| c == '(' || c == ')');
                for part in body.split(',') {
                    let p = part.trim();
                    if p.is_empty() {
                        continue;
                    }
                    let mut it = p.split_whitespace();
                    let module = it.next().unwrap_or("").to_string();
                    let alias = if it.next() == Some("as") {
                        it.next().map(|s| s.to_string())
                    } else {
                        None
                    };
                    out.imports.push(ImportInfo {
                        specifier: module.clone(),
                        resolved: None,
                        kind: "runtime".into(),
                        names: vec![alias.unwrap_or_else(|| module.rsplit('.').next().unwrap_or(&module).to_string())],
                        line: sline(child),
                    });
                }
            }
            "import_from_statement" => {
                let raw = text(src, child);
                let mut specifier = String::new();
                if let Some(m) = child.child_by_field_name("module_name") {
                    specifier = text(src, m).to_string();
                } else {
                    let t = raw.trim_start();
                    if let Some(rest) = t.strip_prefix("from ") {
                        if let Some(idx) = rest.find(" import") {
                            specifier = rest[..idx].trim().to_string();
                        }
                    }
                }
                let mut names = Vec::new();
                let after = raw.split(" import").nth(1).unwrap_or("");
                for part in after.split(',') {
                    let p = part.trim().trim_matches(|c| c == '(' || c == ')' || c == '\\');
                    if p.is_empty() {
                        continue;
                    }
                    let name = p.split_whitespace().next().unwrap_or("").to_string();
                    if !name.is_empty() {
                        names.push(name);
                    }
                }
                out.imports.push(ImportInfo {
                    specifier,
                    resolved: None,
                    kind: "runtime".into(),
                    names,
                    line: sline(child),
                });
            }
            "expression_statement" => {
                let kids = children_of(child);
                let mut handled = false;
                for c in kids {
                    if c.kind() == "assignment" {
                        if let Some(left) = c.child_by_field_name("left") {
                            let ltxt = text(src, left).trim();
                            if left.kind() == "identifier" || ltxt.chars().all(|ch| ch.is_alphanumeric() || ch == '_') {
                                let name = ltxt.to_string();
                                let decl_start = sline(child);
                                let start = expand_doc_start(&lines, decl_start);
                                let end = eline(child);
                                let is_const = name.chars().all(|ch| ch.is_uppercase() || ch == '_' || ch.is_ascii_digit());
                                let exported = !name.starts_with('_');
                                let sym = make_symbol(
                                    &name,
                                    &name,
                                    if is_const { "constant" } else { "variable" },
                                    start,
                                    end,
                                    collapse(text(src, child).lines().next().unwrap_or("")),
                                    exported,
                                    None,
                                    collect_calls(src, child),
                                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                                    String::new(),
                                    Vec::new(),
                                );
                                if exported {
                                    out.exports.push(ExportInfo {
                                        name: name.clone(),
                                        kind: sym.info.kind.clone(),
                                        signature: sym.info.signature.clone(),
                                        line: start,
                                    });
                                }
                                out.symbols.push(sym);
                                handled = true;
                                break;
                            }
                        }
                    }
                }
                if !handled {
                    let raw = text(src, child).trim();
                    if !raw.is_empty() && !(raw.starts_with('"') || raw.starts_with('\'') || raw.starts_with("r\"")) {
                        init_nodes.push(child);
                    }
                }
            }
            "comment" => {}
            _ => {
                if !is_comment_kind(k) {
                    init_nodes.push(child);
                }
            }
        }
    }

    if !init_nodes.is_empty() {
        let start_node = init_nodes[0];
        let end_node = *init_nodes.last().unwrap();
        let start = expand_doc_start(&lines, sline(start_node));
        let end = eline(end_node);
        let mut blocks = Vec::new();
        for n in &init_nodes {
            blocks.push(build_raw_block(*n, src, Family::Py));
        }
        let mut sym = make_symbol(
            "模块初始化",
            "<module>",
            "init",
            start,
            end,
            "模块级初始化".into(),
            false,
            None,
            collect_calls(src, start_node),
            String::new(),
            String::new(),
            Vec::new(),
        );
        sym.blocks = blocks;
        out.symbols.push(sym);
    }
    out
}

fn parse_rust(src: &str, file: &FileEntry) -> FileParse {
    let language = Language::new(tree_sitter_rust::LANGUAGE);
    let mut parser = Parser::new();
    if parser.set_language(&language).is_err() {
        return fallback(file, true);
    }
    let tree = match parser.parse(src, None) {
        Some(t) => t,
        None => return fallback(file, true),
    };
    let root = tree.root_node();
    if root.has_error() {
        return fallback(file, true);
    }
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileParse::default();
    let mut init_nodes: Vec<Node> = Vec::new();
    let mut impls: Vec<(String, String, usize, usize, std::vec::Vec<ParsedSymbol>)> = Vec::new();

    fn is_pub(src: &str, node: Node) -> bool {
        text(src, node).trim_start().starts_with("pub ")
            || text(src, node).trim_start().starts_with("pub(")
    }

    fn handle_rs_fn(node: Node, src: &str, lines: &[&str], parent: Option<String>, prefix: &str) -> ParsedSymbol {
        let name = node
            .child_by_field_name("name")
            .map(|n| text(src, n).to_string())
            .unwrap_or_else(|| "anonymous".into());
        let decl_start = sline(node);
        let start = expand_doc_start(lines, decl_start);
        let end = eline(node);
        let qual = if prefix.is_empty() { name.clone() } else { format!("{}::{}", prefix, name) };
        let kind = if parent.is_some() { "method" } else { "function" };
        let mut sym = make_symbol(
            &name,
            &qual,
            kind,
            start,
            end,
            signature_before_body(src, node),
            is_pub(src, node),
            parent,
            collect_calls(src, node),
            comment_excerpt(lines, start, decl_start.saturating_sub(1)),
            String::new(),
            Vec::new(),
        );
        if let Some(body) = node.child_by_field_name("body") {
            sym.blocks = statements_from_container(body, src, Family::Rs);
        }
        sym
    }

    for child in children_of(root) {
        let k = child.kind();
        match k {
            "function_item" => {
                let sym = handle_rs_fn(child, src, &lines, None, "");
                if sym.info.exported {
                    out.exports.push(ExportInfo {
                        name: sym.info.name.clone(),
                        kind: "function".into(),
                        signature: sym.info.signature.clone(),
                        line: sym.info.start_line,
                    });
                }
                out.symbols.push(sym);
            }
            "struct_item" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let mut members = Vec::new();
                if let Some(body) = child.child_by_field_name("body") {
                    for f in children_of(body) {
                        if f.kind() == "field_declaration" {
                            if let Some(n) = f.child_by_field_name("name") {
                                members.push(text(src, n).to_string());
                            }
                        }
                    }
                }
                let sym = make_symbol(
                    &name,
                    &name,
                    "class",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    is_pub(src, child),
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                if sym.info.exported {
                    out.exports.push(ExportInfo {
                        name: name.clone(),
                        kind: "class".into(),
                        signature: sym.info.signature.clone(),
                        line: start,
                    });
                }
                out.symbols.push(sym);
            }
            "enum_item" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let mut members = Vec::new();
                if let Some(body) = child.child_by_field_name("body") {
                    for v in children_of(body) {
                        if v.kind() == "enum_variant" {
                            if let Some(n) = v.child_by_field_name("name") {
                                members.push(text(src, n).to_string());
                            }
                        }
                    }
                }
                let sym = make_symbol(
                    &name,
                    &name,
                    "enum",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    is_pub(src, child),
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                out.symbols.push(sym);
            }
            "trait_item" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let mut members = Vec::new();
                if let Some(body) = child.child_by_field_name("body") {
                    for m in children_of(body) {
                        if matches!(m.kind(), "function_item" | "function_signature_item") {
                            if let Some(n) = m.child_by_field_name("name") {
                                members.push(text(src, n).to_string());
                            }
                        }
                    }
                }
                let sym = make_symbol(
                    &name,
                    &name,
                    "interface",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    is_pub(src, child),
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    members,
                );
                out.symbols.push(sym);
            }
            "impl_item" => {
                let type_name = child
                    .child_by_field_name("type")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_else(|| "impl".into());
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let mut methods = Vec::new();
                if let Some(body) = child.child_by_field_name("body") {
                    for m in children_of(body) {
                        if m.kind() == "function_item" {
                            let qual_prefix = format!("{}@{}", type_name, start);
                            let msym = handle_rs_fn(m, src, &lines, Some(qual_prefix.clone()), &qual_prefix);
                            methods.push(msym);
                        }
                    }
                }
                impls.push((type_name, collapse(text(src, child).lines().next().unwrap_or("")), start, eline(child), methods));
            }
            "type_item" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let sym = make_symbol(
                    &name,
                    &name,
                    "type",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    is_pub(src, child),
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                out.symbols.push(sym);
            }
            "const_item" | "static_item" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let sym = make_symbol(
                    &name,
                    &name,
                    "constant",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    is_pub(src, child),
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                out.symbols.push(sym);
            }
            "use_declaration" => {
                let raw = text(src, child).trim();
                let body = raw
                    .trim_start_matches("pub ")
                    .trim_start_matches("use ")
                    .trim_end_matches(';')
                    .trim();
                let (spec, names) = if let Some(idx) = body.find('{') {
                    let prefix = body[..idx].trim();
                    let inner = body[idx + 1..].trim_end_matches('}');
                    let names: Vec<String> = inner
                        .split(',')
                        .map(|s| s.trim().split_whitespace().last().unwrap_or("").to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                    (prefix.trim_end_matches("::").to_string(), names)
                } else {
                    (body.to_string(), Vec::new())
                };
                out.imports.push(ImportInfo {
                    specifier: spec,
                    resolved: None,
                    kind: "runtime".into(),
                    names,
                    line: sline(child),
                });
            }
            "mod_item" => {
                // inline module: flatten functions/methods into file symbols
                if let Some(body) = child.child_by_field_name("body") {
                    let modname = child
                        .child_by_field_name("name")
                        .map(|n| text(src, n).to_string())
                        .unwrap_or_else(|| "mod".into());
                    for m in children_of(body) {
                        if m.kind() == "function_item" {
                            let mut sym = handle_rs_fn(m, src, &lines, None, &modname);
                            sym.info.qualname = format!("{}::{}", modname, sym.info.name);
                            out.symbols.push(sym);
                        }
                    }
                }
            }
            "macro_definition" => {}
            "attribute_item" | "inner_attribute_item" | "line_comment" | "block_comment" => {}
            _ => init_nodes.push(child),
        }
    }

    for (type_name, sig, start, end, methods) in impls {
        let mut sym = make_symbol(
            &format!("impl {}", type_name),
            &format!("impl {}@{}", type_name, start),
            "class",
            start,
            end,
            sig,
            false,
            None,
            Vec::new(),
            String::new(),
            format!("impl {}", type_name),
            Vec::new(),
        );
        sym.children = methods;
        out.symbols.push(sym);
    }

    if !init_nodes.is_empty() {
        let start_node = init_nodes[0];
        let end_node = *init_nodes.last().unwrap();
        let start = expand_doc_start(&lines, sline(start_node));
        let mut blocks = Vec::new();
        for n in &init_nodes {
            blocks.push(build_raw_block(*n, src, Family::Rs));
        }
        let mut sym = make_symbol(
            "模块初始化",
            "<module>",
            "init",
            start,
            eline(end_node),
            "模块级初始化".into(),
            false,
            None,
            collect_calls(src, start_node),
            String::new(),
            String::new(),
            Vec::new(),
        );
        sym.blocks = blocks;
        out.symbols.push(sym);
    }
    out
}

fn parse_go(src: &str, file: &FileEntry) -> FileParse {
    let language = Language::new(tree_sitter_go::LANGUAGE);
    let mut parser = Parser::new();
    if parser.set_language(&language).is_err() {
        return fallback(file, true);
    }
    let tree = match parser.parse(src, None) {
        Some(t) => t,
        None => return fallback(file, true),
    };
    let root = tree.root_node();
    if root.has_error() {
        return fallback(file, true);
    }
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileParse::default();
    let mut init_nodes: Vec<Node> = Vec::new();

    for child in children_of(root) {
        match child.kind() {
            "package_clause" => {}
            "function_declaration" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let exported = name.chars().next().map(|c| c.is_uppercase()).unwrap_or(false);
                let mut sym = make_symbol(
                    &name,
                    &name,
                    "function",
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    exported,
                    None,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                if let Some(body) = child.child_by_field_name("body") {
                    sym.blocks = statements_from_container(body, src, Family::Go);
                }
                if exported {
                    out.exports.push(ExportInfo {
                        name: name.clone(),
                        kind: "function".into(),
                        signature: sym.info.signature.clone(),
                        line: start,
                    });
                }
                out.symbols.push(sym);
            }
            "method_declaration" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(src, n).to_string())
                    .unwrap_or_default();
                let recv = child
                    .child_by_field_name("receiver")
                    .map(|n| collapse(text(src, n)))
                    .unwrap_or_default();
                let recv_type = recv
                    .trim_matches(|c| c == '(' || c == ')')
                    .split_whitespace()
                    .last()
                    .unwrap_or("")
                    .trim_start_matches('*')
                    .to_string();
                let decl_start = sline(child);
                let start = expand_doc_start(&lines, decl_start);
                let exported = name.chars().next().map(|c| c.is_uppercase()).unwrap_or(false);
                let parent = if recv_type.is_empty() { None } else { Some(recv_type.clone()) };
                let qual = if recv_type.is_empty() {
                    name.clone()
                } else {
                    format!("{}.{}", recv_type, name)
                };
                let mut sym = make_symbol(
                    &name,
                    &qual,
                    if parent.is_some() { "method" } else { "function" },
                    start,
                    eline(child),
                    signature_before_body(src, child),
                    exported,
                    parent,
                    collect_calls(src, child),
                    comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                    String::new(),
                    Vec::new(),
                );
                if let Some(body) = child.child_by_field_name("body") {
                    sym.blocks = statements_from_container(body, src, Family::Go);
                }
                out.symbols.push(sym);
            }
            "type_declaration" => {
                for spec in children_of(child) {
                    if spec.kind() != "type_spec" {
                        continue;
                    }
                    let name = spec
                        .child_by_field_name("name")
                        .map(|n| text(src, n).to_string())
                        .unwrap_or_default();
                    let typ = spec.child_by_field_name("type");
                    let tk = typ.map(|t| t.kind()).unwrap_or("");
                    let kind = match tk {
                        "struct_type" => "class",
                        "interface_type" => "interface",
                        _ => "type",
                    };
                    let mut members = Vec::new();
                    if let Some(t) = typ {
                        for f in children_of(t) {
                            if f.kind() == "field_declaration_list" {
                                for fd in children_of(f) {
                                    if fd.kind() == "field_declaration" {
                                        if let Some(n) = fd.child_by_field_name("name") {
                                            members.push(text(src, n).to_string());
                                        }
                                    }
                                }
                            } else if matches!(f.kind(), "method_elem" | "method_spec" | "type_elem") {
                                if let Some(n) = f.child_by_field_name("name") {
                                    members.push(text(src, n).to_string());
                                }
                            }
                        }
                    }
                    let decl_start = sline(child);
                    let start = expand_doc_start(&lines, decl_start);
                    let exported = name.chars().next().map(|c| c.is_uppercase()).unwrap_or(false);
                    let sig = collapse(text(src, spec).lines().next().unwrap_or(""));
                    let sym = make_symbol(
                        &name,
                        &name,
                        kind,
                        start,
                        eline(child),
                        sig,
                        exported,
                        None,
                        Vec::new(),
                        comment_excerpt(&lines, start, decl_start.saturating_sub(1)),
                        String::new(),
                        members,
                    );
                    if exported {
                        out.exports.push(ExportInfo {
                            name: name.clone(),
                            kind: kind.into(),
                            signature: sym.info.signature.clone(),
                            line: start,
                        });
                    }
                    out.symbols.push(sym);
                }
            }
            "const_declaration" | "var_declaration" => {
                for spec in children_of(child) {
                    if !matches!(spec.kind(), "const_spec" | "var_spec") {
                        continue;
                    }
                    let names: Vec<String> = children_of(spec)
                        .into_iter()
                        .filter(|c| c.kind() == "identifier")
                        .map(|c| text(src, c).to_string())
                        .collect();
                    let decl_start = sline(child);
                    let start = expand_doc_start(&lines, decl_start);
                    for name in names {
                        let exported = name.chars().next().map(|c| c.is_uppercase()).unwrap_or(false);
                        let sym = make_symbol(
                            &name,
                            &name,
                            "constant",
                            start,
                            eline(child),
                            collapse(text(src, spec).lines().next().unwrap_or("")),
                            exported,
                            None,
                            Vec::new(),
                            String::new(),
                            String::new(),
                            Vec::new(),
                        );
                        out.symbols.push(sym);
                    }
                }
            }
            "import_declaration" => {
                fn collect_go_specs(node: Node, src: &str, out: &mut Vec<ImportInfo>) {
                    for c in children_of(node) {
                        if c.kind() == "import_spec" {
                            let spec = c
                                .child_by_field_name("path")
                                .map(|n| strip_quotes(text(src, n)))
                                .unwrap_or_default();
                            let alias = c.child_by_field_name("name").map(|n| text(src, n).to_string());
                            let names = vec![alias.unwrap_or_else(|| {
                                spec.rsplit('/').next().unwrap_or(&spec).to_string()
                            })];
                            out.push(ImportInfo {
                                specifier: spec,
                                resolved: None,
                                kind: "runtime".into(),
                                names,
                                line: sline(c),
                            });
                        } else if c.kind() == "import_spec_list" {
                            collect_go_specs(c, src, out);
                        }
                    }
                }
                collect_go_specs(child, src, &mut out.imports);
            }
            "comment" => {}
            _ => {
                if !is_comment_kind(child.kind()) {
                    init_nodes.push(child);
                }
            }
        }
    }

    if !init_nodes.is_empty() {
        let start_node = init_nodes[0];
        let end_node = *init_nodes.last().unwrap();
        let start = expand_doc_start(&lines, sline(start_node));
        let mut blocks = Vec::new();
        for n in &init_nodes {
            blocks.push(build_raw_block(*n, src, Family::Go));
        }
        let mut sym = make_symbol(
            "模块初始化",
            "<module>",
            "init",
            start,
            eline(end_node),
            "模块级初始化".into(),
            false,
            None,
            collect_calls(src, start_node),
            String::new(),
            String::new(),
            Vec::new(),
        );
        sym.blocks = blocks;
        out.symbols.push(sym);
    }
    out
}

fn parse_java(src: &str, file: &FileEntry) -> FileParse {
    let language = Language::new(tree_sitter_java::LANGUAGE);
    let mut parser = Parser::new();
    if parser.set_language(&language).is_err() {
        return fallback(file, true);
    }
    let tree = match parser.parse(src, None) {
        Some(t) => t,
        None => return fallback(file, true),
    };
    let root = tree.root_node();
    if root.has_error() {
        return fallback(file, true);
    }
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileParse::default();
    let mut init_nodes: Vec<Node> = Vec::new();

    fn handle_java_type(node: Node, src: &str, lines: &[&str], out: &mut FileParse) {
        let k = node.kind();
        let kind = match k {
            "interface_declaration" | "annotation_type_declaration" => "interface",
            "enum_declaration" => "enum",
            _ => "class",
        };
        let name = node
            .child_by_field_name("name")
            .map(|n| text(src, n).to_string())
            .unwrap_or_default();
        let decl_start = sline(node);
        let start = expand_doc_start(lines, decl_start);
        let raw = text(src, node);
        let exported = raw.contains("public ");
        let mut heritage_parts = Vec::new();
        for field in ["superclass", "interfaces"] {
            if let Some(h) = node.child_by_field_name(field) {
                heritage_parts.push(collapse(text(src, h)));
            }
        }
        let heritage = heritage_parts.join(" · ");
        let mut members = Vec::new();
        let mut children_syms = Vec::new();
        if let Some(body) = node.child_by_field_name("body") {
            for m in children_of(body) {
                match m.kind() {
                    "method_declaration" | "constructor_declaration" => {
                        let mname = m
                            .child_by_field_name("name")
                            .map(|n| text(src, n).to_string())
                            .unwrap_or_else(|| "anonymous".into());
                        let mstart_decl = sline(m);
                        let mstart = expand_doc_start(lines, mstart_decl);
                        let mend = eline(m);
                        let mut msym = make_symbol(
                            &mname,
                            &format!("{}.{}", name, mname),
                            "method",
                            mstart,
                            mend,
                            signature_before_body(src, m),
                            false,
                            Some(name.clone()),
                            collect_calls(src, m),
                            comment_excerpt(lines, mstart, mstart_decl.saturating_sub(1)),
                            String::new(),
                            Vec::new(),
                        );
                        if let Some(mb) = m.child_by_field_name("body") {
                            msym.blocks = statements_from_container(mb, src, Family::Java);
                        }
                        members.push(mname);
                        children_syms.push(msym);
                    }
                    "field_declaration" => {
                        for c in children_of(m) {
                            if c.kind() == "variable_declarator" {
                                if let Some(n) = c.child_by_field_name("name") {
                                    members.push(text(src, n).to_string());
                                }
                            }
                        }
                    }
                    "enum_constant" => {
                        if let Some(n) = m.child_by_field_name("name") {
                            members.push(text(src, n).to_string());
                        }
                    }
                    "enum_body_declarations" => {
                        for mm in children_of(m) {
                            if mm.kind() == "method_declaration" {
                                if let Some(n) = mm.child_by_field_name("name") {
                                    members.push(text(src, n).to_string());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut sym = make_symbol(
            &name,
            &name,
            kind,
            start,
            eline(node),
            signature_before_body(src, node),
            exported,
            None,
            collect_calls(src, node),
            comment_excerpt(lines, start, decl_start.saturating_sub(1)),
            heritage,
            members,
        );
        sym.children = children_syms;
        if exported {
            out.exports.push(ExportInfo {
                name: name.clone(),
                kind: kind.into(),
                signature: sym.info.signature.clone(),
                line: start,
            });
        }
        out.symbols.push(sym);
    }

    for child in children_of(root) {
        match child.kind() {
            "class_declaration" | "record_declaration" | "interface_declaration"
            | "enum_declaration" | "annotation_type_declaration" => {
                handle_java_type(child, src, &lines, &mut out);
            }
            "import_declaration" => {
                let raw = text(src, child).trim();
                let body = raw
                    .trim_start_matches("import ")
                    .trim_start_matches("static ")
                    .trim_end_matches(';')
                    .trim()
                    .to_string();
                let is_static = raw.contains("import static");
                out.imports.push(ImportInfo {
                    specifier: body,
                    resolved: None,
                    kind: if is_static { "type".into() } else { "runtime".into() },
                    names: Vec::new(),
                    line: sline(child),
                });
            }
            "package_declaration" | "comment" => {}
            _ => {
                if !is_comment_kind(child.kind()) {
                    init_nodes.push(child);
                }
            }
        }
    }
    let _ = init_nodes;
    out
}

fn section_sym(
    name: &str,
    kind: &str,
    start: usize,
    end: usize,
    signature: String,
    doc: String,
) -> ParsedSymbol {
    make_symbol(
        name,
        &format!("{}:{}:{}", kind, start, name),
        kind,
        start.max(1),
        end.max(start),
        signature,
        false,
        None,
        Vec::new(),
        doc,
        String::new(),
        Vec::new(),
    )
}

fn parse_markdown(src: &str, lines: &[&str]) -> FileParse {
    let mut out = FileParse::default();
    let mut heads: Vec<(usize, u8, String)> = Vec::new();
    let mut in_fence = false;
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim_start();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if t.starts_with('#') {
            let level = t.chars().take_while(|c| *c == '#').count();
            if level <= 6 && (t.len() > level && (t.as_bytes()[level] == b' ' || t.as_bytes()[level] == b'\t')) {
                let title = t[level..].trim().trim_end_matches('#').trim().to_string();
                if !title.is_empty() {
                    heads.push((i + 1, level as u8, title));
                }
            }
        }
    }
    let _ = src;
    if heads.is_empty() {
        return out;
    }
    // 优先按二级 / 三级标题切分；若文档没有二三级标题，再退回一级标题
    let mut sections: Vec<(usize, String)> = heads
        .iter()
        .filter(|(_, lvl, _)| *lvl == 2 || *lvl == 3)
        .map(|(ln, _, title)| (*ln, title.clone()))
        .collect();
    if sections.is_empty() {
        sections = heads.iter().map(|(ln, _, title)| (*ln, title.clone())).collect();
    }
    for (idx, (line, title)) in sections.iter().enumerate() {
        let end = if idx + 1 < sections.len() {
            sections[idx + 1].0.saturating_sub(1).max(*line)
        } else {
            lines.len().max(*line)
        };
        let name = title.clone();
        let sig = format!("## {}", title);
        out.symbols.push(section_sym(
            &name,
            "md_section",
            *line,
            end,
            sig,
            String::new(),
        ));
    }
    out
}

// ---------------- CSS / SCSS ----------------

fn strip_css_comments(lines: &[&str]) -> Vec<String> {
    let mut clean = Vec::with_capacity(lines.len());
    let mut in_block = false;
    for line in lines {
        let chars: Vec<char> = line.chars().collect();
        let mut out = String::new();
        let mut i = 0usize;
        while i < chars.len() {
            if in_block {
                if chars[i] == '*' && i + 1 < chars.len() && chars[i + 1] == '/' {
                    in_block = false;
                    i += 2;
                } else {
                    i += 1;
                }
            } else if chars[i] == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
                in_block = true;
                i += 2;
            } else if chars[i] == '"' || chars[i] == '\'' {
                let q = chars[i];
                out.push(q);
                i += 1;
                while i < chars.len() {
                    let c = chars[i];
                    out.push(c);
                    i += 1;
                    if c == '\\' && i < chars.len() {
                        out.push(chars[i]);
                        i += 1;
                    } else if c == q {
                        break;
                    }
                }
            } else {
                out.push(chars[i]);
                i += 1;
            }
        }
        clean.push(out);
    }
    clean
}

fn css_base_selector(sel: &str) -> String {
    let first = sel.split(',').next().unwrap_or(sel).trim();
    let base = first
        .split(|c: char| c == ':' || c == '[' || c == ' ' || c == '>' || c == '+' || c == '~')
        .next()
        .unwrap_or(first)
        .trim();
    base.to_lowercase()
}

fn css_comment_doc(lines: &[&str], start_line: usize, end_line: usize) -> String {
    let mut out = String::new();
    let lo_line = start_line.saturating_sub(3).max(1);
    let hi_line = end_line.min(lines.len());
    for ln in lo_line..=hi_line {
        let t = lines[ln - 1].trim();
        let is_comment = t.starts_with("/*")
            || t.starts_with("//")
            || t.starts_with("*/")
            || (t.starts_with('*') && !t.contains('{') && !t.contains('}'));
        if !is_comment {
            continue;
        }
        let cleaned = t
            .trim_start_matches("/*")
            .trim_start_matches('*')
            .trim_end_matches("*/")
            .trim();
        if cleaned.is_empty() || cleaned.chars().all(|c| !c.is_alphanumeric() && !c.is_alphabetic()) {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(cleaned);
        if out.chars().count() > 120 {
            break;
        }
    }
    out
}

struct CssEntry {
    start: usize,
    end: usize,
    prelude: String,
    kind: String,
    name: String,
}

fn css_split_rule_parts(lines: &[&str], start: usize, end: usize) -> Vec<(usize, usize)> {
    if end.saturating_sub(start) + 1 <= 40 {
        return vec![(start, end)];
    }
    let mut cuts: Vec<usize> = Vec::new();
    // 优先按规则内部的注释行分段
    for ln in (start + 1)..=end {
        let t = lines[ln - 1].trim_start();
        if t.starts_with("/*") || t.starts_with("//") {
            if let Some(prev) = cuts.last() {
                if ln.saturating_sub(*prev) >= 4 {
                    cuts.push(ln);
                }
            } else if ln.saturating_sub(start) >= 4 {
                cuts.push(ln);
            }
        }
    }
    if cuts.is_empty() {
        // 没有注释时按空行分段，每段尽量 30–40 行
        let mut cur = start;
        let mut ln = start + 1;
        while ln <= end {
            let len = ln - cur;
            if len >= 28 && lines[ln - 1].trim().is_empty() {
                cuts.push(ln);
                cur = ln + 1;
                ln = cur;
                continue;
            }
            if len >= 45 {
                cuts.push(ln);
                cur = ln;
            }
            ln += 1;
        }
    }
    let mut bounds: Vec<(usize, usize)> = Vec::new();
    let mut s = start;
    for c in cuts {
        if c > s && c <= end {
            bounds.push((s, c - 1));
            s = c;
        }
    }
    bounds.push((s, end));
    if bounds.len() <= 1 {
        // 强制至少两段
        let mid = (start + end) / 2;
        return vec![(start, mid.max(start)), ((mid + 1).min(end), end)];
    }
    bounds
}

/// 收集一段 CSS 规则里声明的属性名，用于生成有实际内容的段标题
fn css_part_props(lines: &[&str], start: usize, end: usize) -> Vec<String> {
    let mut props: Vec<String> = Vec::new();
    let lo = start.max(1);
    let hi = end.min(lines.len());
    for ln in lo..=hi {
        let t = lines[ln - 1].trim();
        if t.is_empty()
            || t.starts_with("/*")
            || t.starts_with("//")
            || t.starts_with('*')
            || t.starts_with('@')
        {
            continue;
        }
        if let Some(pos) = t.find(':') {
            let name = t[..pos].trim();
            let val = t[pos + 1..].trim();
            if !name.is_empty()
                && !val.is_empty()
                && name.len() <= 32
                && name
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
            {
                let n = name.to_string();
                if !props.contains(&n) {
                    props.push(n);
                }
            }
        }
    }
    props
}

/// CSS 长规则拆分段的标题：选择器 + 该段实际声明的属性名
fn css_part_topic(lines: &[&str], selector: &str, start: usize, end: usize) -> String {
    let props = css_part_props(lines, start, end);
    let sel = selector.trim();
    let short_sel: String = if sel.chars().count() > 28 {
        sel.chars().take(28).collect()
    } else {
        sel.to_string()
    };
    if !props.is_empty() {
        let shown = props.iter().take(3).cloned().collect::<Vec<_>>().join("、");
        if props.len() > 3 {
            format!("{} 的 {} 等 {} 项样式声明", short_sel, shown, props.len())
        } else {
            format!("{} 的 {} 样式声明", short_sel, shown)
        }
    } else {
        format!("{} 的样式声明", short_sel)
    }
}

fn parse_css(src: &str, lines: &[&str]) -> FileParse {
    let mut out = FileParse::default();
    let _ = src;
    let clean = strip_css_comments(lines);
    let mut entries: Vec<CssEntry> = Vec::new();
    let mut depth = 0i32;
    let mut prelude = String::new();
    let mut stmt_start: Option<usize> = None;
    let mut open: Option<(usize, String)> = None;
    for (idx, line) in clean.iter().enumerate() {
        let ln = idx + 1;
        for ch in line.chars() {
            if depth == 0 {
                if ch == '{' {
                    let start = stmt_start.unwrap_or(ln);
                    let pre = prelude.trim().to_string();
                    open = Some((start, pre));
                    prelude.clear();
                    stmt_start = None;
                    depth = 1;
                } else if ch == ';' {
                    if let Some(s) = stmt_start {
                        let pre = prelude.trim().to_string();
                        if !pre.is_empty() {
                            entries.push(classify_css_prelude(s, ln, pre));
                        }
                    }
                    prelude.clear();
                    stmt_start = None;
                } else if ch == '}' {
                    prelude.clear();
                    stmt_start = None;
                } else {
                    if !ch.is_whitespace() && stmt_start.is_none() {
                        stmt_start = Some(ln);
                    }
                    prelude.push(ch);
                }
            } else if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth -= 1;
                if depth == 0 {
                    if let Some((start, pre)) = open.take() {
                        let e = classify_css_prelude(start, ln, pre);
                        entries.push(e);
                    }
                    stmt_start = None;
                }
            }
        }
        if depth == 0 && open.is_none() && stmt_start.is_some() {
            prelude.push(' ');
        }
    }
    if let Some((start, pre)) = open.take() {
        entries.push(classify_css_prelude(start, lines.len().max(1), pre));
    }

    // 合并相邻同族选择器规则
    let mut merged: Vec<CssEntry> = Vec::new();
    for e in entries {
        if let Some(last) = merged.last_mut() {
            if last.kind == "css_rule"
                && e.kind == "css_rule"
                && e.start <= last.end + 2
                && css_base_selector(&last.name) == css_base_selector(&e.name)
                && e.end.saturating_sub(last.start) <= 120
            {
                last.end = last.end.max(e.end);
                continue;
            }
        }
        merged.push(e);
    }

    for e in merged {
        if e.start == 0 || e.end < e.start || e.start > lines.len() {
            continue;
        }
        let end = e.end.min(lines.len());
        let doc = css_comment_doc(lines, e.start, end);
        let signature = if e.kind == "css_rule" {
            e.name.clone()
        } else {
            e.prelude.clone()
        };
        let mut sym = section_sym(&e.name, &e.kind, e.start, end, signature, doc);
        if e.kind == "css_rule" && end.saturating_sub(e.start) + 1 > 40 {
            let parts = css_split_rule_parts(lines, e.start, end);
            if parts.len() > 1 {
                for (ps, pe) in parts.iter() {
                    let pdoc = css_comment_doc(lines, *ps, *pe);
                    // 段标题由该段真实的选择器与属性声明决定，不使用「第 N 段」这类序号命名
                    let part_name = css_part_topic(lines, &e.name, *ps, *pe);
                    let mut child = section_sym(
                        &part_name,
                        "css_part",
                        *ps,
                        *pe,
                        format!("{} L{}–{}", e.name, ps, pe),
                        pdoc,
                    );
                    child.info.parent = Some(format!("{}:{}:{}", e.kind, e.start, e.name));
                    sym.children.push(child);
                }
            }
        }
        out.symbols.push(sym);
    }
    out
}

fn classify_css_prelude(start: usize, end: usize, prelude: String) -> CssEntry {
    let pre = prelude.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = pre.to_lowercase();
    let (kind, name) = if lower.starts_with("@media") || lower.starts_with("@supports") || lower.starts_with("@container") || lower.starts_with("@layer") {
        let rest = pre.split_whitespace().skip(1).collect::<Vec<_>>().join(" ");
        ("css_media".to_string(), rest)
    } else if lower.starts_with("@keyframes") || lower.starts_with("@-webkit-keyframes") {
        ("css_keyframes".to_string(), pre.split_whitespace().last().unwrap_or("").to_string())
    } else if lower.starts_with("@font-face") {
        ("css_font".to_string(), "font-face".to_string())
    } else if lower.starts_with("@import") || lower.starts_with("@charset") || lower.starts_with("@use") || lower.starts_with("@forward") || lower.starts_with("@namespace") {
        ("css_import".to_string(), pre.clone())
    } else if lower.starts_with('@') {
        let rest = pre.split_whitespace().skip(1).collect::<Vec<_>>().join(" ");
        ("css_at".to_string(), rest)
    } else if pre.eq_ignore_ascii_case(":root") || pre.to_lowercase().split(',').any(|s| s.trim() == ":root") {
        ("css_vars".to_string(), ":root".to_string())
    } else {
        let first = pre.split(',').next().unwrap_or(&pre).trim().to_string();
        let count = pre.split(',').count();
        let name = if count > 1 {
            format!("{} 等 {} 项", first, count)
        } else {
            first
        };
        ("css_rule".to_string(), name)
    };
    CssEntry { start, end, prelude: pre, kind, name }
}

// ---------------- HTML ----------------

struct HtmlEl {
    tag: String,
    id: String,
    class: String,
    start: usize,
    end: usize,
    parent: Option<usize>,
    depth: usize,
    text: String,
}

fn html_parse_elements(src: &str) -> Vec<HtmlEl> {
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut stack: Vec<usize> = Vec::new();
    let mut els: Vec<HtmlEl> = Vec::new();
    let void_tags = [
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr", "!doctype",
    ];
    while i < n {
        let c = chars[i];
        if c == '\n' {
            line += 1;
            i += 1;
            continue;
        }
        if c == '<' {
            // comment
            if i + 3 < n && chars[i + 1] == '!' && chars[i + 2] == '-' && chars[i + 3] == '-' {
                i += 4;
                while i + 2 < n && !(chars[i] == '-' && chars[i + 1] == '-' && chars[i + 2] == '>') {
                    if chars[i] == '\n' {
                        line += 1;
                    }
                    i += 1;
                }
                i = (i + 3).min(n);
                continue;
            }
            let mut j = i + 1;
            let closing = j < n && chars[j] == '/';
            if closing {
                j += 1;
            }
            while j < n && chars[j].is_whitespace() && chars[j] != '\n' {
                j += 1;
            }
            let name_start = j;
            while j < n && (chars[j].is_alphanumeric() || chars[j] == '-' || chars[j] == '_' || chars[j] == ':' || chars[j] == '!') {
                j += 1;
            }
            if j == name_start {
                i += 1;
                continue;
            }
            let raw_name: String = chars[name_start..j].iter().collect::<String>().to_lowercase();
            // scan attributes until '>'
            let mut attr_text = String::new();
            let mut in_q: Option<char> = None;
            let mut end_gt = j;
            let mut self_close = false;
            while end_gt < n {
                let ch = chars[end_gt];
                if ch == '\n' {
                    line += 1;
                }
                if let Some(q) = in_q {
                    if ch == q {
                        in_q = None;
                    }
                    attr_text.push(ch);
                    end_gt += 1;
                    continue;
                }
                if ch == '"' || ch == '\'' {
                    in_q = Some(ch);
                    attr_text.push(ch);
                    end_gt += 1;
                    continue;
                }
                if ch == '>' {
                    if attr_text.trim_end().ends_with('/') {
                        self_close = true;
                    }
                    break;
                }
                attr_text.push(ch);
                end_gt += 1;
            }
            let tag_line = line;
            i = if end_gt < n { end_gt + 1 } else { n };
            if closing {
                // pop until matching
                if let Some(pos) = stack.iter().rposition(|idx| els[*idx].tag == raw_name) {
                    while stack.len() > pos {
                        let idx = stack.pop().unwrap();
                        els[idx].end = line.max(els[idx].start);
                    }
                }
                continue;
            }
            let tag = raw_name.clone();
            // extract id/class
            let mut id = String::new();
            let mut class = String::new();
            let mut k = 0usize;
            let ac: Vec<char> = attr_text.chars().collect();
            while k < ac.len() {
                while k < ac.len() && (ac[k].is_whitespace() || ac[k] == '/') {
                    k += 1;
                }
                let ks = k;
                while k < ac.len() && (ac[k].is_alphanumeric() || ac[k] == '-' || ac[k] == '_' || ac[k] == ':') {
                    k += 1;
                }
                if k == ks {
                    k += 1;
                    continue;
                }
                let aname: String = ac[ks..k].iter().collect::<String>().to_lowercase();
                while k < ac.len() && ac[k].is_whitespace() {
                    k += 1;
                }
                if k < ac.len() && ac[k] == '=' {
                    k += 1;
                    while k < ac.len() && ac[k].is_whitespace() {
                        k += 1;
                    }
                    let quote = if k < ac.len() && (ac[k] == '"' || ac[k] == '\'') {
                        let q = ac[k];
                        k += 1;
                        Some(q)
                    } else {
                        None
                    };
                    let vs = k;
                    if let Some(q) = quote {
                        while k < ac.len() && ac[k] != q {
                            k += 1;
                        }
                        let val: String = ac[vs..k].iter().collect();
                        if k < ac.len() {
                            k += 1;
                        }
                        if aname == "id" {
                            id = val;
                        } else if aname == "class" {
                            class = val;
                        }
                    } else {
                        while k < ac.len() && !ac[k].is_whitespace() && ac[k] != '/' && ac[k] != '>' {
                            k += 1;
                        }
                        let val: String = ac[vs..k].iter().collect();
                        if aname == "id" {
                            id = val;
                        } else if aname == "class" {
                            class = val;
                        }
                    }
                }
            }
            let is_void = self_close || void_tags.contains(&raw_name.as_str());
            let parent = stack.last().copied();
            let depth = stack.len();
            let idx = els.len();
            els.push(HtmlEl {
                tag: tag.clone(),
                id,
                class,
                start: tag_line,
                end: tag_line,
                parent,
                depth,
                text: String::new(),
            });
            if !is_void {
                stack.push(idx);
            }
            // raw text elements: skip to closing tag
            if matches!(raw_name.as_str(), "script" | "style") && !is_void {
                let mut buf = String::new();
                while i < n {
                    if chars[i] == '\n' {
                        line += 1;
                    }
                    if chars[i] == '<' && i + 1 < n && chars[i + 1] == '/' {
                        let mut q = i + 2;
                        let ns = q;
                        while q < n && chars[q].is_alphabetic() {
                            q += 1;
                        }
                        let cname: String = chars[ns..q].iter().collect::<String>().to_lowercase();
                        if cname == raw_name {
                            els[idx].end = line.max(tag_line);
                            if !stack.is_empty() && stack[stack.len() - 1] == idx {
                                stack.pop();
                            }
                            // skip closing tag
                            while q < n && chars[q] != '>' {
                                q += 1;
                            }
                            i = (q + 1).min(n);
                            break;
                        }
                    }
                    if raw_name == "title" {
                        buf.push(chars[i]);
                    }
                    i += 1;
                }
                els[idx].end = els[idx].end.max(line);
                if raw_name == "title" {
                    els[idx].text = buf.trim().to_string();
                }
            }
            continue;
        }
        i += 1;
    }
    let last_line = src.lines().count().max(line);
    while let Some(idx) = stack.pop() {
        els[idx].end = last_line.max(els[idx].start);
    }
    for el in els.iter_mut() {
        if el.end < el.start {
            el.end = el.start;
        }
    }
    els
}

fn html_label(el: &HtmlEl) -> String {
    if !el.id.is_empty() {
        format!("{}#{}", el.tag, el.id)
    } else if !el.class.is_empty() {
        let first = el.class.split_whitespace().next().unwrap_or("");
        if first.is_empty() {
            el.tag.clone()
        } else {
            format!("{}.{}", el.tag, first)
        }
    } else {
        el.tag.clone()
    }
}

fn parse_html(src: &str, lines: &[&str]) -> FileParse {
    let mut out = FileParse::default();
    let els = html_parse_elements(src);
    let total = lines.len().max(1);
    let head_idx = els.iter().position(|e| e.tag == "head");
    let body_idx = els.iter().position(|e| e.tag == "body");
    let title_text = els
        .iter()
        .find(|e| e.tag == "title")
        .map(|e| e.text.clone())
        .unwrap_or_default();
    if let Some(hi) = head_idx {
        let h = &els[hi];
        let name = if title_text.is_empty() { "head".to_string() } else { title_text.clone() };
        out.symbols.push(section_sym(
            &name,
            "html_head",
            h.start,
            h.end.max(h.start),
            "<head>".to_string(),
            title_text.clone(),
        ));
    }
    let container_tags = [
        "header", "nav", "main", "section", "article", "aside", "footer", "div", "form", "table",
        "ul", "ol", "dialog", "figure", "template",
    ];
    let mut sections: Vec<&HtmlEl> = Vec::new();
    if let Some(bi) = body_idx {
        let b = &els[bi];
        let head_like = ["script", "style", "noscript", "link", "meta"];
        sections = els
            .iter()
            .filter(|e| e.parent == Some(bi) && !head_like.contains(&e.tag.as_str()))
            .filter(|e| container_tags.contains(&e.tag.as_str()) || e.tag.contains('-') || !e.id.is_empty() || !e.class.is_empty())
            .collect();
        sections.sort_by_key(|e| e.start);
        let mut bsym = section_sym("body", "html_body", b.start, b.end.max(b.start), "<body>".to_string(), String::new());
        let bqual = format!("html_body:{}:body", b.start);
        for sec in &sections {
            let label = html_label(sec);
            let mut cs = section_sym(
                &label,
                "html_section",
                sec.start,
                sec.end.max(sec.start),
                label.clone(),
                String::new(),
            );
            cs.info.parent = Some(bqual.clone());
            bsym.children.push(cs);
        }
        out.symbols.push(bsym);
    } else {
        // 无 body 的片段：取顶层容器元素
        sections = els
            .iter()
            .filter(|e| e.parent.is_none() && e.tag != "html" && e.tag != "head")
            .filter(|e| container_tags.contains(&e.tag.as_str()) || e.tag.contains('-'))
            .collect();
        sections.sort_by_key(|e| e.start);
        for sec in &sections {
            let label = html_label(sec);
            out.symbols.push(section_sym(
                &label,
                "html_section",
                sec.start,
                sec.end.max(sec.start),
                label.clone(),
                String::new(),
            ));
        }
    }
    // 只有 head+body 两个大块时，继续从 head 内取无可取；若整体仍过少交给切块兜底守卫
    let _ = total;
    out
}

// ---------------- JSON ----------------

#[derive(Clone)]
struct JTok {
    kind: char, // '{','}','[',']',':',',','s','v'
    text: String,
    line: usize,
    /// UTF-16 字符区间 [off, end_off)，用于单行 JSON 结构切块与前端 slice 对齐
    off: usize,
    end_off: usize,
}

fn json_tokens(src: &str) -> Vec<JTok> {
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut u16off = vec![0usize; n + 1];
    for k in 0..n {
        u16off[k + 1] = u16off[k] + chars[k].len_utf16();
    }
    let mut toks = Vec::new();
    let mut i = 0usize;
    let mut line = 1usize;
    while i < n {
        let c = chars[i];
        if c == '\n' {
            line += 1;
            i += 1;
            continue;
        }
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < n && chars[i + 1] == '/' {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < n && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < n && !(chars[i] == '*' && chars[i + 1] == '/') {
                if chars[i] == '\n' {
                    line += 1;
                }
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if matches!(c, '{' | '}' | '[' | ']' | ':' | ',') {
            toks.push(JTok { kind: c, text: c.to_string(), line, off: u16off[i], end_off: u16off[i + 1] });
            i += 1;
            continue;
        }
        if c == '"' {
            let start = i;
            let mut s = String::new();
            i += 1;
            while i < n {
                let ch = chars[i];
                if ch == '\\' && i + 1 < n {
                    s.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if ch == '"' {
                    i += 1;
                    break;
                }
                if ch == '\n' {
                    line += 1;
                }
                s.push(ch);
                i += 1;
            }
            toks.push(JTok { kind: 's', text: s, line, off: u16off[start], end_off: u16off[i] });
            continue;
        }
        let start = i;
        while i < n && !chars[i].is_whitespace() && !matches!(chars[i], '{' | '}' | '[' | ']' | ':' | ',' | '"') {
            i += 1;
        }
        let s: String = chars[start..i].iter().collect();
        toks.push(JTok { kind: 'v', text: s, line, off: u16off[start], end_off: u16off[i] });
    }
    toks
}

fn json_value_end(toks: &[JTok], start: usize) -> usize {
    if start >= toks.len() {
        return start;
    }
    let k = toks[start].kind;
    if k == '{' || k == '[' {
        let mut depth = 0i32;
        let mut i = start;
        while i < toks.len() {
            match toks[i].kind {
                '{' | '[' => depth += 1,
                '}' | ']' => {
                    depth -= 1;
                    if depth == 0 {
                        return i;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        toks.len().saturating_sub(1)
    } else {
        start
    }
}

fn json_array_items(toks: &[JTok], open: usize, close: usize) -> Vec<(usize, usize, usize, usize)> {
    // 返回 (start_tok, end_tok, start_line, end_line)
    let mut out = Vec::new();
    let mut i = open + 1;
    while i < close {
        if toks[i].kind == ',' {
            i += 1;
            continue;
        }
        let start_tok = i;
        let end_tok = json_value_end(toks, i).min(close.saturating_sub(1));
        out.push((start_tok, end_tok, toks[start_tok].line, toks[end_tok].line));
        i = end_tok + 1;
    }
    out
}

fn json_array_part_symbols(
    items: &[(usize, usize, usize, usize)],
    parent_qual: &str,
    chunk: usize,
) -> Vec<ParsedSymbol> {
    let mut out = Vec::new();
    if items.is_empty() {
        return out;
    }
    let mut i = 0usize;
    let mut gi = 0usize;
    while i < items.len() {
        let end = (i + chunk).min(items.len());
        gi += 1;
        let s = items[i].2;
        let e = items[end - 1].3.max(s);
        let name = format!("第 {}-{} 项", i + 1, end);
        let mut sym = section_sym(&name, "json_array_part", s, e, format!("[{}..{}]", i + 1, end), String::new());
        sym.info.parent = Some(parent_qual.to_string());
        out.push(sym);
        i = end;
    }
    out
}

fn json_key_semantic(key: &str) -> Option<&'static str> {
    let k = key.to_lowercase();
    Some(match k.as_str() {
        "nodes" => "节点",
        "edges" | "links" => "连接",
        "groups" => "分组",
        "steps" => "步骤",
        "selected_paths" => "选中路径",
        "sources" => "来源",
        "datasets" | "dataset" => "数据集",
        "items" => "条目",
        "records" => "记录",
        "files" => "文件",
        "symbols" => "符号",
        "dependencies" => "依赖",
        "rules" => "规则",
        "counts" => "计数",
        "meta" | "metadata" => "元数据",
        "hashes" => "哈希",
        "rights" => "权限",
        "input_receipt" | "extraction_receipt" => "回执",
        "circuit_resolution" => "电路分辨率",
        "dataset_id" => "数据集标识",
        "fixture_id" => "夹具标识",
        "primary_fixture" => "主夹具",
        "schema_version" => "模式版本",
        "selection_policy" => "筛选策略",
        "sibling_fixture_boundary" => "同级夹具边界",
        "transmitter_sign_boundary" => "递质符号边界",
        "license" => "许可证",
        "notes" => "备注",
        "score" => "得分",
        "length" => "长度",
        "seed" => "随机种子",
        "activity" => "活动",
        "frames" => "帧",
        "signals" => "信号",
        "synapses" => "突触",
        "neurons" => "神经元",
        "samples" => "样本",
        "tags" => "标签",
        "options" => "选项",
        "config" => "配置",
        "version" => "版本",
        "description" => "说明",
        "name" => "名称",
        "id" => "标识",
        "type" => "类型",
        "data" => "数据",
        "results" | "result" => "结果",
        "summary" => "摘要",
        "metrics" | "stats" => "统计",
        "events" => "事件",
        "timeline" => "时间线",
        "index" => "索引",
        "annotations" => "标注",
        "glossary" => "术语表",
        _ => return None,
    })
}

fn json_struct_sym(title: String, path: String, char_start: usize, char_end: usize) -> ParsedSymbol {
    let mut sym = section_sym(&title, "json_struct", 1, 1, path, String::new());
    sym.char_range = Some((char_start, char_end));
    sym
}

/// 从数组片段的首个元素提炼可读内容样本（字段=值 / 字段名 / 首项文本），
/// 用于给拆分后的数组片段起能预判内容的标题，不使用「第 N 段」序号命名。
fn json_item_summary(toks: &[JTok], item: (usize, usize, usize, usize)) -> Option<String> {
    let (s, e, _, _) = item;
    let first = toks.get(s)?;
    if first.kind == '{' {
        let mut pairs: Vec<String> = Vec::new();
        let mut i = s + 1;
        while i < e && pairs.len() < 2 {
            if toks[i].kind == 's' && i + 2 <= e && toks[i + 1].kind == ':' {
                let key = toks[i].text.clone();
                let v = &toks[i + 2];
                if v.kind == 's' || v.kind == 'v' {
                    let val: String = v.text.chars().take(14).collect();
                    pairs.push(format!("{}={}", key, val));
                    i += 3;
                    continue;
                }
            }
            i += 1;
        }
        if !pairs.is_empty() {
            return Some(pairs.join("、"));
        }
        let mut keys: Vec<String> = Vec::new();
        let mut i = s + 1;
        while i < e && keys.len() < 3 {
            if toks[i].kind == 's' && i + 1 < e && toks[i + 1].kind == ':' {
                let k = toks[i].text.clone();
                if !keys.contains(&k) {
                    keys.push(k);
                }
            }
            i += 1;
        }
        if !keys.is_empty() {
            return Some(format!("字段 {}", keys.join("、")));
        }
        None
    } else if first.kind == '[' {
        let v = toks.get(s + 1)?;
        Some(v.text.chars().take(14).collect())
    } else {
        Some(first.text.chars().take(16).collect())
    }
}

fn json_split_array_segments(item_count: usize, total_chars: usize) -> usize {
    if item_count <= 1 {
        return 1;
    }
    let by_chars = ((total_chars + 44_999) / 45_000).max(1);
    by_chars.clamp(1, 8).min(item_count)
}

/// 单行 / 超长平均行的 JSON：按 key 路径与字符区间做结构切块，不按行号。
fn json_structural_symbols(toks: &[JTok], src_utf16_len: usize) -> Vec<ParsedSymbol> {
    let mut out = Vec::new();
    if toks.is_empty() {
        return vec![json_struct_sym(
            format!("JSON 内容（字符 0–{}）", src_utf16_len),
            "$".to_string(),
            0,
            src_utf16_len,
        )];
    }
    if toks[0].kind == '{' {
        let close = json_value_end(toks, 0);
        let mut i = 1usize;
        while i < close {
            if toks[i].kind != 's' {
                i += 1;
                continue;
            }
            let key = toks[i].text.clone();
            let key_off = toks[i].off;
            if i + 1 >= close || toks[i + 1].kind != ':' {
                i += 1;
                continue;
            }
            let vstart = i + 2;
            if vstart > close {
                break;
            }
            let vend = json_value_end(toks, vstart).min(close.saturating_sub(1));
            let char_start = key_off;
            let char_end = toks[vend].end_off.max(char_start + 1);
            let sem = json_key_semantic(&key);
            if toks[vstart].kind == '[' {
                let items = json_array_items(toks, vstart, vend);
                if !items.is_empty() {
                    let total_chars = char_end.saturating_sub(char_start);
                    let seg_count = json_split_array_segments(items.len(), total_chars);
                    let per = ((items.len() + seg_count - 1) / seg_count).max(1);
                    let mut a = 0usize;
                    while a < items.len() {
                        let b = (a + per).min(items.len());
                        let seg_start = toks[items[a].0].off;
                        let seg_end = toks[items[b - 1].1].end_off.max(seg_start + 1);
                        let sample = json_item_summary(toks, items[a]);
                        let title = if seg_count == 1 {
                            match sem {
                                Some(s) => format!("{}数组（{}）", s, key),
                                None => format!("未命名数组（{}）", key),
                            }
                        } else {
                            match (sem, sample) {
                                (Some(s), Some(sm)) => format!("{}数组（{}：{}）", s, key, sm),
                                (Some(s), None) => format!("{}数组（{}）", s, key),
                                (None, Some(sm)) => format!("数组（{}：{}）", key, sm),
                                (None, None) => format!("数组（{}）", key),
                            }
                        };
                        let path = if seg_count == 1 {
                            format!("$.{}", key)
                        } else {
                            format!("$.{}[{}..{}]", key, a, b)
                        };
                        out.push(json_struct_sym(title, path, seg_start, seg_end));
                        a = b;
                    }
                } else {
                    let title = match sem {
                        Some(s) => format!("{}数组（{}）", s, key),
                        None => format!("未命名数组（{}）", key),
                    };
                    out.push(json_struct_sym(title, format!("$.{}", key), char_start, char_end));
                }
            } else {
                let title = match sem {
                    Some(s) => format!("{}（{}）", s, key),
                    None => format!("配置项（{}）", key),
                };
                out.push(json_struct_sym(title, format!("$.{}", key), char_start, char_end));
            }
            i = vend + 1;
        }
    } else if toks[0].kind == '[' {
        let close = json_value_end(toks, 0);
        let items = json_array_items(toks, 0, close);
        if !items.is_empty() {
            let total_chars = src_utf16_len;
            let seg_count = json_split_array_segments(items.len(), total_chars);
            let per = ((items.len() + seg_count - 1) / seg_count).max(1);
            let mut a = 0usize;
            while a < items.len() {
                let b = (a + per).min(items.len());
                let seg_start = toks[items[a].0].off;
                let seg_end = toks[items[b - 1].1].end_off.max(seg_start + 1);
                let title = if seg_count == 1 {
                    "根数组".to_string()
                } else {
                    match json_item_summary(toks, items[a]) {
                        Some(sm) => format!("顶层数组（{}）", sm),
                        None => format!("顶层数组（{} 项）", b - a),
                    }
                };
                let path = format!("$[{}..{}]", a, b);
                out.push(json_struct_sym(title, path, seg_start, seg_end));
                a = b;
            }
        }
    }
    if out.is_empty() {
        // 根节点不是对象/数组或结构无法识别：整段作为一个可读结构块，避免空切块
        out.push(json_struct_sym(
            format!("JSON 内容（字符 0–{}）", src_utf16_len),
            "$".to_string(),
            0,
            src_utf16_len,
        ));
    }
    out
}

fn parse_json(src: &str, lines: &[&str]) -> FileParse {
    let mut out = FileParse::default();
    let toks = json_tokens(src);
    if toks.is_empty() {
        return out;
    }
    let src_utf16_len: usize = src.chars().map(|c| c.len_utf16()).sum();
    let line_count = lines.len().max(1);
    let avg_chars = src_utf16_len / line_count;
    // 单行或平均行长 > 2000：按 key 路径 / 字符区间结构化切块
    if line_count <= 1 || avg_chars > 2000 {
        out.symbols = json_structural_symbols(&toks, src_utf16_len);
        return out;
    }
    let chunk = 40usize;
    if toks[0].kind == '{' {
        let close = json_value_end(&toks, 0);
        let mut i = 1usize;
        while i < close {
            if toks[i].kind != 's' {
                i += 1;
                continue;
            }
            let key = toks[i].text.clone();
            let key_line = toks[i].line;
            if i + 1 >= close || toks[i + 1].kind != ':' {
                i += 1;
                continue;
            }
            let vstart = i + 2;
            if vstart > close {
                break;
            }
            let vend = json_value_end(&toks, vstart).min(close.saturating_sub(1));
            let end_line = toks[vend].line.max(key_line);
            let qual = format!("json_key:{}:{}", key_line, key);
            let mut sym = section_sym(&key, "json_key", key_line, end_line, format!("\"{}\"", key), String::new());
            if toks[vstart].kind == '[' {
                let items = json_array_items(&toks, vstart, vend);
                if items.len() > chunk {
                    sym.children = json_array_part_symbols(&items, &qual, chunk);
                }
            }
            out.symbols.push(sym);
            i = vend + 1;
        }
    } else if toks[0].kind == '[' {
        let close = json_value_end(&toks, 0);
        let items = json_array_items(&toks, 0, close);
        let total_lines = lines.len().max(1);
        let chunk = if items.len() > 40 {
            40
        } else if total_lines > 60 && items.len() >= 4 {
            ((items.len() + 1) / 2).max(2)
        } else {
            items.len().max(1)
        };
        out.symbols = json_array_part_symbols(&items, "", chunk);
    }
    out
}

// ---------------- Shell / PowerShell ----------------

fn shell_strip_comment(line: &str, ps: bool) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::new();
    let mut in_s: Option<char> = None;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = in_s {
            out.push(c);
            if c == '\\' && q != '\'' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                in_s = None;
            }
            i += 1;
            continue;
        }
        if c == '"' || c == '\'' {
            in_s = Some(c);
            out.push(c);
            i += 1;
            continue;
        }
        if c == '#' {
            if ps || i == 0 || chars[i - 1].is_whitespace() {
                break;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn shell_brace_delta(code: &str) -> i32 {
    let chars: Vec<char> = code.chars().collect();
    let mut delta = 0i32;
    let mut in_s: Option<char> = None;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = in_s {
            if c == '\\' && q != '\'' && i + 1 < chars.len() {
                i += 2;
                continue;
            }
            if c == q {
                in_s = None;
            }
            i += 1;
            continue;
        }
        if c == '"' || c == '\'' {
            in_s = Some(c);
        } else if c == '{' {
            if !(i > 0 && chars[i - 1] == '$') {
                delta += 1;
            }
        } else if c == '}' {
            if !(i > 0 && chars[i - 1] == '$') {
                delta -= 1;
            }
        }
        i += 1;
    }
    delta
}

fn shell_fn_name(trimmed: &str, ps: bool) -> Option<String> {
    let l = trimmed;
    let lower = l.to_lowercase();
    if ps {
        for kw in ["function ", "filter ", "workflow "] {
            if lower.starts_with(kw) {
                let rest = l[kw.len()..].trim_start();
                let name: String = rest
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == ':')
                    .collect();
                if !name.is_empty() {
                    return Some(name);
                }
            }
        }
        return None;
    }
    if lower.starts_with("function ") {
        let rest = l["function ".len()..].trim_start();
        let name: String = rest
            .chars()
            .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !name.is_empty() {
            return Some(name);
        }
    }
    // name() {
    let mut name = String::new();
    for c in l.chars() {
        if c.is_alphanumeric() || c == '_' || c == '-' || c == ':' {
            name.push(c);
        } else {
            break;
        }
    }
    if name.is_empty() {
        return None;
    }
    let rest = l[name.len()..].trim_start();
    if rest.starts_with("()") {
        let after = rest[2..].trim_start();
        if after.is_empty() || after.starts_with('{') {
            return Some(name);
        }
    }
    None
}

fn shell_label_from_comment(line: &str) -> String {
    line.trim()
        .trim_start_matches('#')
        .trim_start_matches("//")
        .trim_start_matches("REM")
        .trim_start_matches("rem")
        .trim()
        .to_string()
}

fn parse_shell(src: &str, lines: &[&str], ps: bool) -> FileParse {
    let mut out = FileParse::default();
    let _ = src;
    let total = lines.len();
    let clean: Vec<String> = lines.iter().map(|l| shell_strip_comment(l, ps)).collect();
    let mut is_fn_line = vec![false; total];
    let mut starts: Vec<(usize, String)> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') || (ps && t.starts_with("<#")) {
            continue;
        }
        if let Some(name) = shell_fn_name(t, ps) {
            starts.push((i, name));
        }
    }
    let mut fns: Vec<(usize, usize, String)> = Vec::new();
    for (idx, (s, name)) in starts.iter().enumerate() {
        // 匹配花括号
        let mut depth = 0i32;
        let mut seen = false;
        let mut end = *s;
        for i in *s..total {
            let code = &clean[i];
            let d = shell_brace_delta(code);
            if d != 0 {
                seen = true;
            }
            depth += d;
            end = i;
            if seen && depth <= 0 {
                break;
            }
        }
        if !seen {
            end = *s;
        }
        let next_start = starts.get(idx + 1).map(|(n, _)| *n).unwrap_or(total);
        end = end.min(next_start.saturating_sub(1));
        for flag in is_fn_line.iter_mut().take(end + 1).skip(*s) {
            *flag = true;
        }
        fns.push((*s, end, name.clone()));
    }
    for (s, e, name) in &fns {
        out.symbols.push(section_sym(
            name,
            "shell_fn",
            *s + 1,
            *e + 1,
            name.clone(),
            String::new(),
        ));
    }
    // 非函数区域按空行 / 注释分组为主要命令序列
    let mut i = 0usize;
    while i < total {
        if is_fn_line[i] {
            i += 1;
            continue;
        }
        // 跳过前导空行与纯注释，收集紧邻注释作为标签
        let region_start = i;
        let mut group_start: Option<usize> = None;
        let mut group_end = i;
        let mut pending_label = String::new();
        while i < total && !is_fn_line[i] {
            let raw = lines[i];
            let t = raw.trim();
            if t.is_empty() {
                if let Some(gs) = group_start {
                    if i - gs >= 1 {
                        let label = if pending_label.is_empty() {
                            shell_label_from_comment(lines[gs])
                        } else {
                            pending_label.clone()
                        };
                        out.symbols.push(section_sym(
                            &label,
                            "shell_block",
                            gs + 1,
                            group_end + 1,
                            label.clone(),
                            pending_label.clone(),
                        ));
                        pending_label.clear();
                    }
                    group_start = None;
                }
                i += 1;
                continue;
            }
            let is_comment = t.starts_with('#') || t.starts_with("//") || t.starts_with("<#") || t.starts_with("#>");
            if is_comment {
                if group_start.is_none() {
                    let c = shell_label_from_comment(t);
                    if !c.is_empty() && c.chars().any(|ch| ch.is_alphabetic()) {
                        if pending_label.is_empty() {
                            pending_label = c;
                        }
                    } else if pending_label.is_empty() || pending_label.len() > 48 {
                        // 分隔线样式的注释：如果已有待处理标签则保留，否则忽略
                    }
                }
                i += 1;
                continue;
            }
            if group_start.is_none() {
                group_start = Some(i);
                group_end = i;
            } else {
                group_end = i;
            }
            // 过长强制切分
            if let Some(gs) = group_start {
                if i + 1 - gs >= 40 && clean[i].trim_end().ends_with(';') {
                    let label = if pending_label.is_empty() {
                        shell_label_from_comment(lines[gs])
                    } else {
                        pending_label.clone()
                    };
                    out.symbols.push(section_sym(
                        &label,
                        "shell_block",
                        gs + 1,
                        i + 1,
                        label.clone(),
                        pending_label.clone(),
                    ));
                    pending_label.clear();
                    group_start = None;
                }
            }
            i += 1;
        }
        if let Some(gs) = group_start {
            let label = if pending_label.is_empty() {
                shell_label_from_comment(lines[gs])
            } else {
                pending_label.clone()
            };
            out.symbols.push(section_sym(
                &label,
                "shell_block",
                gs + 1,
                group_end.max(gs) + 1,
                label.clone(),
                pending_label.clone(),
            ));
        }
        if i == region_start {
            i += 1;
        }
    }
    // 按起始行排序
    out.symbols.sort_by_key(|s| s.info.start_line);
    out
}

pub fn parse_file(file: &FileEntry, src: &str) -> FileParse {
    let ext = file.ext.to_lowercase();
    let lines: Vec<&str> = src.lines().collect();
    match ext.as_str() {
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" => parse_ts_like(src, &ext, file),
        "py" => parse_python(src, file),
        "rs" => parse_rust(src, file),
        "go" => parse_go(src, file),
        "java" => parse_java(src, file),
        "md" | "mdx" => parse_markdown(src, &lines),
        "css" | "scss" | "less" => parse_css(src, &lines),
        "html" | "htm" => parse_html(src, &lines),
        "json" | "jsonc" => parse_json(src, &lines),
        "sh" | "bash" | "zsh" | "ksh" => parse_shell(src, &lines, false),
        "ps1" | "psm1" | "psd1" => parse_shell(src, &lines, true),
        "bat" | "cmd" => parse_shell(src, &lines, true),
        _ => FileParse::default(),
    }
}

pub fn calls_for_range(_src: &str, _start: usize, _end: usize) -> Vec<String> {
    Vec::new()
}

#[allow(dead_code)]
fn _keep(_: &HashMap<String, String>) {}
