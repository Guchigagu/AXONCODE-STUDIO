use crate::ai;
use crate::chunk;
use crate::config::{self, is_binary_bytes, is_ignored, is_sensitive_name, language_from_name};
use crate::db;
use crate::models::*;
use crate::parser::{self, ParsedSymbol};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct ScanState {
    pub progress: Mutex<ScanProgress>,
    pub pause: AtomicBool,
    pub cancel: Arc<AtomicBool>,
    pub active: AtomicBool,
}

impl ScanState {
    pub fn new() -> Self {
        ScanState {
            progress: Mutex::new(ScanProgress::default()),
            pause: AtomicBool::new(false),
            cancel: Arc::new(AtomicBool::new(false)),
            active: AtomicBool::new(false),
        }
    }
    pub fn snapshot(&self) -> ScanProgress {
        self.progress.lock().map(|p| p.clone()).unwrap_or_default()
    }
    pub fn set(&self, p: ScanProgress) {
        if let Ok(mut g) = self.progress.lock() {
            *g = p;
        }
    }
}

impl Default for ScanState {
    fn default() -> Self {
        Self::new()
    }
}

fn emit_progress<F: FnMut(&ScanProgress)>(state: &Arc<ScanState>, mut p: ScanProgress, cb: &mut F) {
    state.set(p.clone());
    p.running = p.phase != "done" && p.phase != "error" && p.phase != "cancelled";
    cb(&p);
}

fn is_cancelled(state: &Arc<ScanState>) -> bool {
    state.cancel.load(Ordering::Relaxed)
}

/// 跳过解析与 AI 的文件：敏感 / 二进制 / 空文件 / 超大文件。
pub fn is_skipped_file(f: &FileEntry) -> bool {
    f.sensitive || f.binary || f.lines == 0 || f.size > 1_500_000 || f.lines > 20_000
}

const SKIPPED_SQL: &str =
    "sensitive=1 OR binary=1 OR lines=0 OR size>1500000 OR lines>20000";

/// 从数据库读取对账口径：(文件总数, 跳过数, 已写入缓存数)。
fn db_accounting(db_path: &Path) -> Option<(usize, usize, usize)> {
    let conn = db::open_db(db_path).ok()?;
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
        .ok()?;
    let skipped: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM files WHERE {}", SKIPPED_SQL),
            [],
            |r| r.get(0),
        )
        .ok()?;
    let cached: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM files WHERE analyzed=1 AND NOT ({})", SKIPPED_SQL),
            [],
            |r| r.get(0),
        )
        .ok()?;
    Some((total as usize, skipped as usize, cached as usize))
}

/// 失败数：按文件去重；「AI 未完成」属于提示项，不计入失败。
fn failed_count(list: &[ScanFailure]) -> usize {
    let mut seen = HashSet::new();
    list.iter()
        .filter(|f| f.kind != "ai_incomplete")
        .filter(|f| seen.insert(f.file.clone()))
        .count()
}

/// 把一次扫描摘要的原始字段追加到 logs/scan.log：界面显示值可逐项回溯到此处。
fn append_scan_log(summary: &ScanSummary) {
    let dir = config::data_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("scan.log");
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let line = format!("[scan] ts={} summary={}\n", ts, serde_json::to_string(summary).unwrap_or_default());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = f.write_all(line.as_bytes());
    }
}

fn push_failure(list: &mut Vec<ScanFailure>, f: ScanFailure) {
    if !list.iter().any(|x| x.file == f.file && x.kind == f.kind) {
        list.push(f);
    }
}

/// 统一把「已完成 / 成功 / 失败 / 跳过 / 已写入缓存」写进进度。
/// 对账关系：succeeded + failed + skipped == total；done == succeeded + failed。
fn apply_accounting(p: &mut ScanProgress, db_path: &Path, failures: &[ScanFailure], pending: usize) {
    let (total, skipped, cached) = db_accounting(db_path).unwrap_or((p.total, p.skipped, p.cached));
    if total > 0 {
        p.total = total;
    }
    p.skipped = skipped;
    let failed = failed_count(failures);
    let done = p.total.saturating_sub(skipped).saturating_sub(pending);
    p.done = done;
    p.failed = failed;
    p.succeeded = done.saturating_sub(failed);
    p.cached = cached;
    p.failures = failures.to_vec();
}

async fn wait_if_paused<F: FnMut(&ScanProgress)>(state: &Arc<ScanState>, cb: &mut F) -> bool {
    if state.cancel.load(Ordering::Relaxed) {
        return false;
    }
    if !state.pause.load(Ordering::Relaxed) {
        return true;
    }
    let mut p = state.snapshot();
    p.paused = true;
    p.running = true;
    emit_progress(state, p, cb);
    while state.pause.load(Ordering::Relaxed) {
        if state.cancel.load(Ordering::Relaxed) {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    let mut p = state.snapshot();
    p.paused = false;
    emit_progress(state, p, cb);
    true
}

pub fn normalize_rel(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    s.trim_start_matches("./").to_string()
}

pub fn walk_paths(
    root: &Path,
    dir: &Path,
    rules: &[String],
    excluded: &mut Vec<String>,
    excluded_set: &mut HashSet<String>,
    out: &mut Vec<String>,
) -> Result<(), String> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(|e| format!("无法读取目录 {}：{}", dir.display(), e))?
        .filter_map(|e| e.ok())
        .collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
    for ent in entries {
        let path = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        let ft = match ent.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        let rel = path
            .strip_prefix(root)
            .map(normalize_rel)
            .unwrap_or_else(|_| normalize_rel(&path));
        if is_ignored(&name, &rel, rules) {
            if !excluded_set.contains(&name) {
                excluded_set.insert(name.clone());
                excluded.push(name);
            }
            continue;
        }
        if ft.is_dir() {
            if ft.is_symlink() {
                continue;
            }
            walk_paths(root, &path, rules, excluded, excluded_set, out)?;
        } else if ft.is_file() {
            out.push(rel);
        }
    }
    Ok(())
}

pub fn list_rel_paths(root: &Path, rules: &[String]) -> Result<(Vec<String>, Vec<String>), String> {
    let mut excluded = Vec::new();
    let mut set = HashSet::new();
    let mut out = Vec::new();
    walk_paths(root, root, rules, &mut excluded, &mut set, &mut out)?;
    excluded.sort();
    Ok((out, excluded))
}

pub fn build_entry(root: &Path, rel: &str) -> Result<FileEntry, String> {
    let abs = root.join(rel);
    let meta = std::fs::metadata(&abs).map_err(|e| format!("无法读取文件信息 {}：{}", rel, e))?;
    let size = meta.len();
    let name = abs
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| rel.to_string());
    let dir = match rel.rfind('/') {
        Some(i) => rel[..i].to_string(),
        None => String::new(),
    };
    let ext = match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => name[i + 1..].to_lowercase(),
        _ => String::new(),
    };
    let (language, monaco_language) = language_from_name(&name, &ext);
    let unsupported_ext = config::is_unsupported_binary_ext(&ext);
    let (language, monaco_language) = if unsupported_ext {
        ("二进制", "plaintext")
    } else {
        (language, monaco_language)
    };
    let sensitive = is_sensitive_name(&name);
    let mut binary = unsupported_ext;
    let mut large = false;
    let mut lines = 0usize;
    let mut hash = String::new();
    if sensitive {
        // 只标记存在，不读取内容、不计算哈希
    } else if size > 20 * 1024 * 1024 {
        binary = true;
        large = true;
    } else if binary {
        // 已知非文本扩展：只取大小与哈希，不解析
        if let Ok(bytes) = std::fs::read(&abs) {
            hash = config::sha256_hex(&bytes);
        }
    } else {
        let bytes = std::fs::read(&abs).map_err(|e| format!("无法读取文件 {}：{}", rel, e))?;
        hash = config::sha256_hex(&bytes);
        if is_binary_bytes(&bytes) {
            binary = true;
        } else {
            let text = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
            lines = text.lines().count();
            large = size > 1_048_576 || lines > 5000;
        }
    }
    Ok(FileEntry {
        id: rel.to_string(),
        rel_path: rel.to_string(),
        name,
        dir,
        ext,
        language: language.to_string(),
        monaco_language: monaco_language.to_string(),
        size,
        lines,
        sensitive,
        binary,
        large,
        parse_degraded: false,
        analyzed: false,
        hash,
    })
}

pub fn estimate_project(root: &Path, rules: &[String], has_key: bool) -> Result<Estimate, String> {
    let (paths, excluded) = list_rel_paths(root, rules)?;
    let mut source_files = 0usize;
    let mut est_input = 0u64;
    for rel in &paths {
        let abs = root.join(rel);
        let name = abs.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if is_sensitive_name(&name) {
            continue;
        }
        let meta = match std::fs::metadata(&abs) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.len() > 1_500_000 {
            continue;
        }
        let ext = abs.extension().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
        let (_, mono) = language_from_name(&name, &ext);
        if mono == "plaintext" {
            continue;
        }
        source_files += 1;
        est_input += (meta.len() as u64 / 3).clamp(150, 9000);
    }
    let batches = (source_files + 5) / 6;
    let est_output = source_files as u64 * 350;
    let est_cost = if has_key {
        ai::estimate_cost("deepseek-chat", est_input, est_output)
    } else {
        0.0
    };
    Ok(Estimate {
        files: paths.len(),
        source_files,
        batches: batches.max(if source_files > 0 { 1 } else { 0 }),
        est_input_tokens: est_input,
        est_output_tokens: if has_key { est_output } else { 0 },
        est_cost_usd: est_cost,
        excluded,
    })
}

pub fn resolve_specifier(file_rel: &str, ext: &str, spec: &str, all: &HashSet<String>) -> Option<String> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let file_dir = match file_rel.rfind('/') {
        Some(i) => &file_rel[..i],
        None => "",
    };
    let norm_join = |base: &str, rel: &str| -> String {
        let mut parts: Vec<&str> = base.split('/').filter(|s| !s.is_empty()).collect();
        for seg in rel.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                s => parts.push(s),
            }
        }
        parts.join("/")
    };
    match ext {
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" => {
            if !spec.starts_with('.') {
                return None;
            }
            let base = norm_join(file_dir, spec);
            let mut cands: Vec<String> = Vec::new();
            let exts = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".d.ts", ".json"];
            for e in exts {
                cands.push(format!("{}{}", base, e));
            }
            // TS ESM：./foo.js 实际指向 ./foo.ts
            for suffix in [".js", ".jsx", ".mjs", ".cjs"] {
                if let Some(stripped) = base.strip_suffix(suffix) {
                    for e in [".ts", ".tsx", ".js", ".jsx"] {
                        cands.push(format!("{}{}", stripped, e));
                    }
                }
            }
            for idx in [
                "/index.ts",
                "/index.tsx",
                "/index.js",
                "/index.jsx",
                "/index.mjs",
                "/index.cjs",
            ] {
                cands.push(format!("{}{}", base, idx));
            }
            for c in cands {
                if all.contains(&c) {
                    return Some(c);
                }
            }
            None
        }
        "py" => {
            if spec.starts_with('.') {
                let dots = spec.chars().take_while(|c| *c == '.').count();
                let rest = &spec[dots..];
                let mut parts: Vec<&str> = file_dir.split('/').filter(|s| !s.is_empty()).collect();
                for _ in 1..dots {
                    parts.pop();
                }
                let mut base = parts.join("/");
                if !rest.is_empty() {
                    let rel = rest.replace('.', "/");
                    if !base.is_empty() {
                        base.push('/');
                    }
                    base.push_str(&rel);
                }
                for c in [format!("{}.py", base), format!("{}/__init__.py", base)] {
                    if all.contains(&c) {
                        return Some(c);
                    }
                }
                return None;
            }
            let rel = spec.replace('.', "/");
            let mut cands = vec![
                format!("{}.py", rel),
                format!("{}/__init__.py", rel),
                format!("src/{}.py", rel),
                format!("src/{}/__init__.py", rel),
            ];
            for c in cands.drain(..) {
                if all.contains(&c) {
                    return Some(c);
                }
            }
            let suffix_py = format!("/{}.py", rel);
            let suffix_init = format!("/{}/__init__.py", rel);
            let mut hits: Vec<&String> = all
                .iter()
                .filter(|f| f.ends_with(&suffix_py) || f.ends_with(&suffix_init))
                .collect();
            hits.sort();
            hits.first().map(|s| (*s).clone())
        }
        "rs" => {
            if let Some(rest) = spec.strip_prefix("crate::") {
                let rel = rest.replace("::", "/");
                for c in [format!("src/{}.rs", rel), format!("src/{}/mod.rs", rel)] {
                    if all.contains(&c) {
                        return Some(c);
                    }
                }
                return None;
            }
            if let Some(rest) = spec.strip_prefix("self::") {
                let rel = rest.replace("::", "/");
                for c in [norm_join(file_dir, &format!("{}.rs", rel)), norm_join(file_dir, &format!("{}/mod.rs", rel))] {
                    if all.contains(&c) {
                        return Some(c);
                    }
                }
                return None;
            }
            if spec.starts_with("super::") {
                let mut s = spec;
                let mut dir = file_dir.to_string();
                while let Some(rest) = s.strip_prefix("super::") {
                    if let Some(i) = dir.rfind('/') {
                        dir.truncate(i);
                    } else {
                        dir.clear();
                    }
                    s = rest;
                }
                let rel = s.replace("::", "/");
                for c in [norm_join(&dir, &format!("{}.rs", rel)), norm_join(&dir, &format!("{}/mod.rs", rel))] {
                    if all.contains(&c) {
                        return Some(c);
                    }
                }
                return None;
            }
            if let Some(rest) = spec.strip_prefix("crate") {
                let _ = rest;
            }
            None
        }
        "go" => {
            let suffix = format!("/{}", spec);
            let mut hits: Vec<&String> = all
                .iter()
                .filter(|f| {
                    f.ends_with(".go")
                        && (f.as_str() == spec
                            || f.starts_with(&format!("{}/", spec))
                            || f.ends_with(&suffix)
                            || f.contains(&format!("{}/", spec)))
                })
                .collect();
            hits.sort();
            hits.first().map(|s| (*s).clone())
        }
        "java" => {
            let rel = spec.replace('.', "/");
            if rel.ends_with("/*") {
                let dir = rel.trim_end_matches("/*");
                let mut hits: Vec<&String> = all
                    .iter()
                    .filter(|f| f.ends_with(".java") && (f.starts_with(&format!("{}/", dir)) || f.contains(&format!("/{}/", dir))))
                    .collect();
                hits.sort();
                return hits.first().map(|s| (*s).clone());
            }
            let target = format!("{}.java", rel);
            all.iter()
                .find(|f| f.as_str() == target.as_str() || f.ends_with(&format!("/{}", target)))
                .cloned()
        }
        _ => None,
    }
}

fn key_hash(parts: &[&str]) -> String {
    let raw = parts.join("|");
    config::sha256_hex(raw.as_bytes())[..16].to_string()
}

fn flatten_symbols<'a>(syms: &'a [ParsedSymbol], out: &mut Vec<&'a ParsedSymbol>) {
    for s in syms {
        out.push(s);
        flatten_symbols(&s.children, out);
    }
}

fn delete_file_derived(conn: &Connection, file_id: &str) -> Result<(), String> {
    let _ = conn.execute(
        "DELETE FROM symbol_facts WHERE node_id IN (SELECT id FROM pseudocode_nodes WHERE file_id = ?1)",
        params![file_id],
    );
    let _ = conn.execute("DELETE FROM pseudocode_nodes WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM symbols WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM file_imports WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM file_exports WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM reading_order WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM pitfalls WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM impact_edges WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM glossary WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM complex_lines WHERE file_id = ?1", params![file_id]);
    Ok(())
}

fn purge_removed_file(conn: &Connection, file_id: &str) {
    let _ = conn.execute(
        "DELETE FROM symbol_facts WHERE node_id IN (SELECT id FROM pseudocode_nodes WHERE file_id = ?1)",
        params![file_id],
    );
    let _ = conn.execute("DELETE FROM pseudocode_nodes WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM symbols WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM file_imports WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM file_exports WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM reading_order WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM pitfalls WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM impact_edges WHERE file_id = ?1 OR node_id IN (SELECT id FROM pseudocode_nodes WHERE file_id = ?1)", params![file_id]);
    let _ = conn.execute("DELETE FROM glossary WHERE file_id = ?1 OR first_file = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM complex_lines WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM line_notes WHERE file_id = ?1", params![file_id]);
    let _ = conn.execute("DELETE FROM files WHERE id = ?1", params![file_id]);
}

fn parse_and_store(
    conn: &Connection,
    root: &Path,
    settings: &Settings,
    file: &FileEntry,
    cancel: &Arc<AtomicBool>,
) -> Result<bool, String> {
    if cancel.load(Ordering::Relaxed) {
        return Ok(false);
    }
    if file.sensitive || file.binary {
        conn.execute(
            "UPDATE files SET parse_degraded = 0, analyzed = 1 WHERE id = ?1",
            params![&file.id],
        )
        .ok();
        return Ok(false);
    }
    if file.size > 1_500_000 || file.lines > 20000 {
        conn.execute("UPDATE files SET analyzed = 1 WHERE id = ?1", params![&file.id]).ok();
        return Ok(false);
    }
    let path = root.join(&file.rel_path);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(_) => return Ok(false),
    };
    let content = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
    let parsed = parser::parse_file(file, &content);
    if cancel.load(Ordering::Relaxed) {
        return Ok(false);
    }
    // 切块计算在事务外完成；取消时不进入写库
    let chunks = chunk::build_chunks(file, &parsed, &content, 0);
    if cancel.load(Ordering::Relaxed) {
        return Ok(false);
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    {
    let conn: &Connection = &tx;
    delete_file_derived(conn, &file.id)?;

    // symbols
    let mut flat = Vec::new();
    flatten_symbols(&parsed.symbols, &mut flat);
    for (i, sym) in flat.iter().enumerate() {
        let sid = format!("s{}", key_hash(&[&file.id, &sym.info.qualname, &sym.info.start_line.to_string(), &i.to_string()]));
        conn.execute(
            "INSERT OR REPLACE INTO symbols(id, file_id, name, qualname, kind, start_line, end_line, signature, exported, parent, calls_json, doc, heritage, members_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![
                sid,
                &file.id,
                &sym.info.name,
                &sym.info.qualname,
                &sym.info.kind,
                sym.info.start_line as i64,
                sym.info.end_line as i64,
                &sym.info.signature,
                if sym.info.exported { 1 } else { 0 },
                &sym.info.parent,
                serde_json::to_string(&sym.info.calls).unwrap_or_else(|_| "[]".into()),
                &sym.info.doc,
                &sym.info.heritage,
                serde_json::to_string(&sym.info.members).unwrap_or_else(|_| "[]".into()),
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for imp in &parsed.imports {
        conn.execute(
            "INSERT INTO file_imports(file_id, specifier, resolved, kind, names_json, line) VALUES (?1,?2,NULL,?3,?4,?5)",
            params![
                &file.id,
                &imp.specifier,
                &imp.kind,
                serde_json::to_string(&imp.names).unwrap_or_else(|_| "[]".into()),
                imp.line as i64,
            ],
        )
        .ok();
    }
    for ex in &parsed.exports {
        conn.execute(
            "INSERT INTO file_exports(file_id, name, kind, signature, line) VALUES (?1,?2,?3,?4,?5)",
            params![&file.id, &ex.name, &ex.kind, &ex.signature, ex.line as i64],
        )
        .ok();
    }

    // pseudocode chunks
    for node in &chunks.nodes {
        conn.execute(
            "INSERT OR REPLACE INTO pseudocode_nodes(id, file_id, parent_id, kind, level, square, title, symbol, symbol_kind, start_line, end_line, source, confidence, stale, order_index, summary, annotated, char_start, char_end) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
            params![
                &node.id,
                &node.file_id,
                &node.parent_id,
                &node.kind,
                node.level as i64,
                node.square as i64,
                &node.title,
                &node.symbol,
                &node.symbol_kind,
                node.start_line as i64,
                node.end_line as i64,
                &node.source,
                &node.confidence,
                if node.stale { 1 } else { 0 },
                node.order_index,
                &node.summary,
                if node.annotated { 1 } else { 0 },
                node.char_start.map(|v| v as i64),
                node.char_end.map(|v| v as i64),
            ],
        )
        .ok();
        for (idx, f) in node.fields.iter().enumerate() {
            conn.execute(
                "INSERT OR REPLACE INTO symbol_facts(node_id, field, label, value, source, confidence, order_index) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![&node.id, &f.field, &f.label, &f.value, &f.source, &f.confidence, idx as i64],
            )
            .ok();
        }
    }
    for step in &chunks.reading_order {
        conn.execute(
            "INSERT INTO reading_order(file_id, position, node_id, label) VALUES (?1,?2,?3,?4)",
            params![&file.id, step.position as i64, &step.node_id, &step.label],
        )
        .ok();
    }
    for (line, score, reason) in &chunks.complex_lines {
        conn.execute(
            "INSERT OR REPLACE INTO complex_lines(file_id, line, score, reason) VALUES (?1,?2,?3,?4)",
            params![&file.id, *line as i64, *score, reason],
        )
        .ok();
    }

    // summary + degraded
    let (one, detail, role) = chunk::static_file_summary(file, &parsed, &content);
    conn.execute(
        "UPDATE files SET parse_degraded=?1, analyzed=1, summary_one=?2, summary_detail=?3, role_one=?4, summary_source='static', ai_status='none', ai_error=NULL, ai_model=NULL, ai_prompt_version=NULL, ai_generated_at=NULL WHERE id=?5",
        params![if parsed.degraded || chunks.segmented_degraded { 1 } else { 0 }, one, detail, role, &file.id],
    )
    .ok();

    // refresh stale flags for line notes based on content hash
    let line_hash = |line: usize| -> String {
        let t = content.lines().nth(line.saturating_sub(1)).unwrap_or("");
        config::sha256_hex(t.as_bytes())[..16].to_string()
    };
    let notes = db::load_notes(conn, &file.id)?;
    for n in notes {
        if n.source == "user" {
            continue;
        }
        let cur = line_hash(n.line);
        let stale = if cur != n.content_hash { 1 } else { 0 };
        conn.execute("UPDATE line_notes SET stale=?1 WHERE id=?2", params![stale, &n.id]).ok();
    }
    }
    if cancel.load(Ordering::Relaxed) {
        // 取消：未完成文件不提交任何半成品（事务回滚）
        return Ok(false);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(parsed.degraded)
}

fn get_importers(conn: &Connection, file_id: &str) -> Result<Vec<(String, Vec<String>, String, usize)>, String> {
    let mut stmt = conn
        .prepare("SELECT file_id, names_json, kind, line FROM file_imports WHERE resolved = ?1 ORDER BY file_id, line")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |r| {
            let names: String = r.get(1)?;
            Ok((
                r.get::<_, String>(0)?,
                serde_json::from_str::<Vec<String>>(&names).unwrap_or_default(),
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? as usize,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn file_stem_from_name(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((s, _)) if !s.is_empty() => s.to_string(),
        _ => name.to_string(),
    }
}

fn contains_symbol_usage(text: &str, name: &str) -> bool {
    if name.is_empty() || name.len() < 2 {
        return false;
    }
    text.contains(&format!("{}(", name))
        || text.contains(&format!("<{}", name))
        || text.contains(&format!("{}<", name))
}

/// 三类边落库：import（静态 import）、flow（跨文件调用）、logic（L1 共享符号 / L2 同功能簇）。
fn rebuild_static_graph_edges(conn: &Connection, root: &Path) -> Result<(), String> {
    let files = db::load_files(conn)?;
    let mut name_by_id: HashMap<String, String> = HashMap::new();
    let mut path_by_id: HashMap<String, String> = HashMap::new();
    for f in &files {
        name_by_id.insert(f.id.clone(), f.name.clone());
        path_by_id.insert(f.id.clone(), f.rel_path.clone());
    }
    conn.execute("DELETE FROM graph_edges WHERE origin <> 'AI'", []).ok();
    conn.execute(
        "INSERT OR IGNORE INTO graph_edges(src,dst,kind,origin,reason) SELECT file_id,resolved,'import','static','' FROM file_imports WHERE resolved IS NOT NULL AND resolved != file_id",
        [],
    )
    .ok();

    let mut calls_by_file: HashMap<String, HashSet<String>> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT file_id, calls_json FROM symbols") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for (fid, cj) in rows.flatten() {
                let list: Vec<String> = serde_json::from_str(&cj).unwrap_or_default();
                let set = calls_by_file.entry(fid).or_default();
                for c in list {
                    set.insert(c);
                }
            }
        }
    }

    let mut import_pairs: HashSet<(String, String)> = HashSet::new();
    let mut shared: HashMap<(String, String), Vec<String>> = HashMap::new();
    let mut flow_reason: HashMap<(String, String), String> = HashMap::new();
    let mut imports_rows: Vec<(String, String, String, String)> = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT file_id, resolved, names_json, kind FROM file_imports WHERE resolved IS NOT NULL AND resolved != file_id",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))) {
            for r in rows.flatten() {
                imports_rows.push(r);
            }
        }
    }
    let mut exports_cache: HashMap<String, Vec<String>> = HashMap::new();
    let mut source_cache: HashMap<String, String> = HashMap::new();
    let mut export_names_of = |target_id: &str, conn: &Connection| -> Vec<String> {
        if let Some(v) = exports_cache.get(target_id) {
            return v.clone();
        }
        let mut list: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT name FROM symbols WHERE file_id = ?1 AND exported = 1 ORDER BY start_line LIMIT 12",
        ) {
            if let Ok(rows) = stmt.query_map(params![target_id], |r| r.get::<_, String>(0)) {
                for n in rows.flatten() {
                    if !list.contains(&n) {
                        list.push(n);
                    }
                }
            }
        }
        exports_cache.insert(target_id.to_string(), list.clone());
        list
    };
    for (src, dst, names_json, kind) in imports_rows {
        import_pairs.insert((src.clone(), dst.clone()));
        import_pairs.insert((dst.clone(), src.clone()));
        if kind == "type" {
            continue;
        }
        let mut names: Vec<String> = serde_json::from_str(&names_json).unwrap_or_default();
        if names.is_empty() {
            names = export_names_of(&dst, conn);
        }
        if names.is_empty() {
            continue;
        }
        // 读入 import 方源码（缓存），静态判断真实调用 / JSX 使用，而不是仅凭 import 声明
        let text = source_cache.entry(src.clone()).or_insert_with(|| {
            let p = path_by_id
                .get(&src)
                .map(|rp| root.join(rp))
                .unwrap_or_default();
            std::fs::read_to_string(p).unwrap_or_default()
        });
        let calls = calls_by_file.get(&src);
        for name in names {
            if name.is_empty() {
                continue;
            }
            let used = contains_symbol_usage(text, &name)
                || calls
                    .map(|set| set.iter().any(|c| c == &name || c.ends_with(&format!(".{}", name))))
                    .unwrap_or(false);
            if !used {
                continue;
            }
            shared.entry((dst.clone(), name.clone())).or_default().push(src.clone());
            let stem = name_by_id
                .get(&dst)
                .map(|n| file_stem_from_name(n))
                .unwrap_or_else(|| "模块".into());
            flow_reason
                .entry((src.clone(), dst.clone()))
                .or_insert_with(|| format!("调用 {}.{}", stem, name));
        }
    }
    for ((src, dst), reason) in flow_reason {
        conn.execute(
            "INSERT OR IGNORE INTO graph_edges(src,dst,kind,origin,reason) VALUES (?1,?2,'flow','static',?3)",
            params![src, dst, reason],
        )
        .ok();
    }

    // 逻辑边（唯一口径）：仅当 A 的产出被 B 消费，或 A 的判定决定 B 是否执行时连 A → B。
    // 反例（同属模块 / 同目录 / 同层 / 命名相似 / 共同依赖）一律不连。
    let mut logic_best: HashMap<(String, String), (i32, String)> = HashMap::new();
    let mut insert_logic = |src: String, dst: String, prio: i32, label: String| {
        if src == dst || label.trim().is_empty() {
            return;
        }
        let e = logic_best.entry((src, dst)).or_insert((prio, label.clone()));
        if prio > e.0 {
            e.0 = prio;
            e.1 = label;
        }
    };
    let mut sources: HashMap<String, Vec<String>> = HashMap::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(root.join(&f.rel_path)) {
            sources.insert(f.id.clone(), text.replace("\r\n", "\n").split('\n').map(|s| s.to_string()).collect());
        }
    }
    let stem_by_id = |id: &str| -> String {
        name_by_id
            .get(id)
            .map(|n| file_stem_from_name(n))
            .unwrap_or_else(|| "文件".into())
    };

    // 1) 调用流 / 数据流：跨文件符号定义 → 调用或读取（必须给出两侧真实行号）
    struct SymDef {
        file_id: String,
        name: String,
        kind: String,
        start_line: usize,
        end_line: usize,
        exported: bool,
    }
    let mut defs: Vec<SymDef> = Vec::new();
    let mut file_langs: HashMap<String, String> = HashMap::new();
    for f in &files {
        file_langs.insert(f.id.clone(), f.language.clone());
    }
    let code_lang = |lang: &str| -> bool {
        matches!(
            lang,
            "TypeScript" | "JavaScript" | "Rust" | "Python" | "Java" | "Go" | "C" | "C++" | "C#" | "Ruby" | "PHP" | "Swift" | "Kotlin" | "Vue" | "Svelte" | "Shell"
        )
    };
    if let Ok(mut stmt) = conn.prepare("SELECT file_id, name, kind, start_line, end_line, exported FROM symbols") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? as usize,
                r.get::<_, i64>(4)? as usize,
                r.get::<_, i64>(5)? != 0,
            ))
        }) {
            for (file_id, name, kind, start_line, end_line, exported) in rows.flatten() {
                let ok_lang = file_langs.get(&file_id).map(|l| code_lang(l)).unwrap_or(false);
                if ok_lang && name.chars().count() >= 3 {
                    defs.push(SymDef { file_id, name, kind, start_line, end_line, exported });
                }
            }
        }
    }
    let stop_names: HashSet<&str> = [
        "render", "init", "main", "constructor", "tostring", "valueof", "usestate", "useeffect",
        "usememo", "usecallback", "useref", "map", "filter", "reduce", "foreach", "length", "push",
        "pop", "slice", "split", "join", "trim", "replace", "match", "test", "keys", "values",
        "entries", "assign", "create", "update", "read", "write", "open", "close", "start", "stop",
        "run", "index", "data", "config", "props", "state", "style", "value", "name", "type", "item",
        "items", "list", "error", "result", "response", "request", "document", "window", "console",
        "string", "number", "object", "array", "boolean", "promise", "default", "export", "import",
        "class", "function", "const", "let", "var", "return", "print", "println", "format", "clone",
    ]
    .into_iter()
    .collect();
    let mut defs_by_name: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, d) in defs.iter().enumerate() {
        if stop_names.contains(d.name.to_lowercase().as_str()) {
            continue;
        }
        if d.name.chars().any(|c| !(c.is_alphanumeric() || c == '_' || c == '$')) {
            continue;
        }
        defs_by_name.entry(d.name.clone()).or_default().push(i);
    }
    let is_ident_char = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let find_ident = |line: &str, name: &str| -> Option<usize> {
        let bytes = line.as_bytes();
        let mut from = 0usize;
        while let Some(pos) = line[from..].find(name) {
            let idx = from + pos;
            let pre_ok = line[..idx].chars().next_back().map(|c| !is_ident_char(c)).unwrap_or(true);
            let end_idx = idx + name.len();
            let post_ok = line[end_idx..].chars().next().map(|c| !is_ident_char(c)).unwrap_or(true);
            if pre_ok && post_ok {
                let _ = bytes;
                return Some(idx);
            }
            from = end_idx;
            if from >= line.len() {
                break;
            }
        }
        None
    };
    let line_is_ignorable = |line: &str| -> bool {
        let t = line.trim();
        if t.is_empty() {
            return true;
        }
        if t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') || t.starts_with('#') || t.starts_with("<!--") {
            return true;
        }
        if t.starts_with("import ") || t.starts_with("export ") && t.contains(" from ") || t.starts_with("from ") {
            return true;
        }
        if t.starts_with("use ") || t.starts_with("require(") || t.starts_with("pub use ") {
            return true;
        }
        false
    };
    let mut caller_of = |file_id: &str, line: usize| -> String {
        let mut best: Option<(usize, String)> = None;
        for (i, d) in defs.iter().enumerate() {
            if &d.file_id != file_id || !(d.start_line <= line && line <= d.end_line) {
                continue;
            }
            let span = d.end_line.saturating_sub(d.start_line);
            if best.as_ref().map(|(s, _)| span < *s).unwrap_or(true) {
                best = Some((span, d.name.clone()));
            }
        }
        best.map(|(_, n)| n).unwrap_or_else(|| stem_by_id(file_id))
    };
    let names_snapshot: Vec<(String, Vec<usize>)> = defs_by_name.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    for (name, idxs) in names_snapshot {
        // 同名符号只在极少数文件中出现时才允许，避免通用标识符噪音
        let def_files: HashSet<&str> = idxs.iter().map(|&i| defs[i].file_id.as_str()).collect();
        if idxs.len() > 2 || def_files.len() > 2 {
            continue;
        }
        for &di in &idxs {
            let d = &defs[di];
            if !d.exported && defs.len() > 1 && idxs.iter().any(|&j| j != di && defs[j].file_id != d.file_id) {
                continue;
            }
            for (other_id, lines) in &sources {
                if other_id == &d.file_id || def_files.contains(other_id.as_str()) {
                    continue;
                }
                if let Some(lang) = file_langs.get(other_id) {
                    if !code_lang(lang) {
                        continue;
                    }
                }
                let mut hit: Option<(usize, bool)> = None;
                for (li, line) in lines.iter().enumerate() {
                    if line_is_ignorable(line) {
                        continue;
                    }
                    if let Some(pos) = find_ident(line, &name) {
                        let after = line[pos + name.len()..].trim_start();
                        let is_call = after.starts_with('(');
                        hit = Some((li + 1, is_call));
                        break;
                    }
                }
                let Some((ref_line, is_call)) = hit else {
                    continue;
                };
                let caller = caller_of(other_id, ref_line);
                let a_stem = stem_by_id(&d.file_id);
                let b_stem = stem_by_id(other_id);
                if is_call || matches!(d.kind.as_str(), "function" | "method") && is_call {
                    let label = if caller == b_stem {
                        format!("{} 在 L{} 调用 {}（{} 在 L{} 定义）", b_stem, ref_line, name, a_stem, d.start_line)
                    } else {
                        format!("{} 的 {} 在 L{} 调用 {}（{} 在 L{} 定义）", b_stem, caller, ref_line, name, a_stem, d.start_line)
                    };
                    insert_logic(d.file_id.clone(), other_id.clone(), 30, label);
                } else {
                    let label = format!(
                        "{} 在 L{} 产出 {}，{} 在 L{} 读取使用",
                        a_stem, d.start_line, name, b_stem, ref_line
                    );
                    insert_logic(d.file_id.clone(), other_id.clone(), 20, label);
                }
            }
        }
    }

    // 2) 事件/回调流：A 触发事件，B 注册监听器响应
    let dom_events: HashSet<&str> = [
        "click", "dblclick", "mousedown", "mouseup", "mousemove", "mouseenter", "mouseleave",
        "mouseover", "mouseout", "keydown", "keyup", "keypress", "input", "change", "submit",
        "focus", "blur", "scroll", "resize", "load", "unload", "error", "contextmenu", "wheel",
        "touchstart", "touchmove", "touchend", "pointerdown", "pointerup", "pointermove",
    ]
    .into_iter()
    .collect();
    let mut ev_triggers: HashMap<String, Vec<(String, usize)>> = HashMap::new();
    let mut ev_handlers: HashMap<String, Vec<(String, usize)>> = HashMap::new();
    let extract_event_name = |line: &str, pat: &str| -> Option<String> {
        let idx = line.find(pat)?;
        let rest = &line[idx + pat.len()..];
        let quote = rest.chars().next()?;
        if quote != '"' && quote != '\'' && quote != '`' {
            return None;
        }
        let tail = &rest[quote.len_utf8()..];
        let end = tail.find(quote)?;
        let name = tail[..end].trim().to_string();
        if name.len() >= 2 && name.len() <= 48 && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-' || c == ':' || c == '.') {
            Some(name)
        } else {
            None
        }
    };
    for (fid, lines) in &sources {
        for (li, line) in lines.iter().enumerate() {
            let ln = li + 1;
            for pat in ["new CustomEvent(", "CustomEvent(", "new Event(", "emit(", ".emit(", "trigger(", ".trigger("] {
                if let Some(ev) = extract_event_name(line, pat) {
                    if !dom_events.contains(ev.as_str()) && !ev.contains("${") {
                        ev_triggers.entry(ev).or_default().push((fid.clone(), ln));
                    }
                    break;
                }
            }
            for pat in ["addEventListener(", ".addEventListener(", ".on(", "on("] {
                if let Some(ev) = extract_event_name(line, pat) {
                    if !dom_events.contains(ev.as_str()) {
                        ev_handlers.entry(ev).or_default().push((fid.clone(), ln));
                    }
                    break;
                }
            }
        }
    }
    for (ev, trigs) in &ev_triggers {
        let Some(handlers) = ev_handlers.get(ev) else {
            continue;
        };
        for (tf, tl) in trigs.iter().take(8) {
            for (hf, hl) in handlers.iter().take(8) {
                if tf == hf {
                    continue;
                }
                let label = format!(
                    "{} 在 L{} 触发 {} 事件，{} 在 L{} 监听并响应",
                    stem_by_id(tf), tl, ev, stem_by_id(hf), hl
                );
                insert_logic(tf.clone(), hf.clone(), 25, label);
            }
        }
    }

    // 3) 全局状态写入 → 读取（window / globalThis / localStorage）
    let mut glob_writes: HashMap<String, Vec<(String, usize)>> = HashMap::new();
    let mut glob_reads: HashMap<String, Vec<(String, usize)>> = HashMap::new();
    let extract_global_name = |line: &str, prefixes: &[&str]| -> Option<String> {
        for pre in prefixes {
            if let Some(idx) = line.find(pre) {
                let rest = &line[idx + pre.len()..];
                let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$' || *c == '-').collect();
                if name.len() >= 3 {
                    return Some(name);
                }
            }
        }
        None
    };
    for (fid, lines) in &sources {
        for (li, line) in lines.iter().enumerate() {
            let ln = li + 1;
            let t = line.trim();
            if line_is_ignorable(t) {
                continue;
            }
            if let Some(key) = extract_event_name(line, "localStorage.setItem(") {
                glob_writes.entry(key).or_default().push((fid.clone(), ln));
                continue;
            }
            if let Some(key) = extract_event_name(line, "localStorage.getItem(") {
                glob_reads.entry(key).or_default().push((fid.clone(), ln));
                continue;
            }
            let gname = extract_global_name(line, &["window.", "globalThis."]);
            if let Some(name) = gname {
                if line.contains(&format!("{} =", name)) || line.contains(&format!("{}=", name)) {
                    glob_writes.entry(name).or_default().push((fid.clone(), ln));
                } else {
                    glob_reads.entry(name).or_default().push((fid.clone(), ln));
                }
            }
        }
    }
    for (key, writes) in &glob_writes {
        let Some(reads) = glob_reads.get(key) else {
            continue;
        };
        for (wf, wl) in writes.iter().take(8) {
            for (rf, rl) in reads.iter().take(8) {
                if wf == rf {
                    continue;
                }
                let label = format!(
                    "{} 在 L{} 写入 {}，{} 在 L{} 读取",
                    stem_by_id(wf), wl, key, stem_by_id(rf), rl
                );
                insert_logic(wf.clone(), rf.clone(), 22, label);
            }
        }
    }

    // 单向约束：同一对文件若双向都有证据，保留优先级更高的一条
    let mut undirected: HashMap<(String, String), ((String, String), i32, String)> = HashMap::new();
    for ((src, dst), (prio, label)) in logic_best {
        let key = if src <= dst { (src.clone(), dst.clone()) } else { (dst.clone(), src.clone()) };
        let entry = undirected.entry(key).or_insert(((src.clone(), dst.clone()), prio, label.clone()));
        if prio > entry.1 || (prio == entry.1 && (src.clone(), dst.clone()) < (entry.0.clone())) {
            *entry = ((src, dst), prio, label);
        }
    }
    let mut final_logic: Vec<((String, String), i32, String)> = undirected
        .into_values()
        .map(|(pair, prio, label)| (pair, prio, label))
        .collect();
    final_logic.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    final_logic.truncate(80);
    for ((src, dst), _prio, label) in final_logic {
        conn.execute(
            "INSERT OR IGNORE INTO graph_edges(src,dst,kind,origin,reason) VALUES (?1,?2,'logic','static',?3)",
            params![src, dst, label],
        )
        .ok();
    }
    let _ = shared;
    Ok(())
}

fn resolve_and_graph(conn: &Connection, root: &Path) -> Result<(), String> {
    let files = db::load_files(conn)?;
    let all: HashSet<String> = files.iter().map(|f| f.id.clone()).collect();
    let mut imps: Vec<(i64, String, String, String)> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, file_id, specifier, kind FROM file_imports")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        for r in rows {
            imps.push(r.map_err(|e| e.to_string())?);
        }
    }
    let file_ext: HashMap<String, String> = files
        .iter()
        .map(|f| (f.id.clone(), f.ext.clone()))
        .collect();
    for (id, file_id, spec, _kind) in imps {
        let ext = file_ext.get(&file_id).cloned().unwrap_or_default();
        let resolved = resolve_specifier(&file_id, &ext, &spec, &all);
        conn.execute(
            "UPDATE file_imports SET resolved = ?1 WHERE id = ?2",
            params![resolved, id],
        )
        .ok();
    }
    conn.execute("DELETE FROM deps", []).ok();
    conn.execute(
        "INSERT OR IGNORE INTO deps(src, dst, kind) SELECT file_id, resolved, kind FROM file_imports WHERE resolved IS NOT NULL AND resolved != file_id",
        [],
    )
    .ok();
    rebuild_static_graph_edges(conn, root)?;

    // rebuild impact edges
    conn.execute("DELETE FROM impact_edges", []).ok();
    let rev = db::reachable_reverse(conn)?;
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        let importers = get_importers(conn, &f.id)?;
        let nodes: Vec<(String, String, Option<String>, usize, usize)> = {
            let mut stmt = conn
                .prepare("SELECT id, kind, symbol, start_line, end_line FROM pseudocode_nodes WHERE file_id = ?1 ORDER BY order_index")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![&f.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, i64>(3)? as usize,
                        r.get::<_, i64>(4)? as usize,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        for (nid, kind, sym, _s, _e) in nodes {
            let direct_src: Vec<String> = if kind == "file" {
                let mut v: Vec<String> = importers.iter().map(|(s, _, _, _)| s.clone()).collect();
                v.sort();
                v.dedup();
                v
            } else if kind == "symbol" {
                let name = sym.unwrap_or_default();
                let mut v = Vec::new();
                for (src, names, _k, _l) in &importers {
                    let matched = names.is_empty()
                        || names.iter().any(|n| n == "*" || n == &name || n.ends_with(&format!("{}", name)));
                    if matched && !v.contains(src) {
                        v.push(src.clone());
                    }
                }
                v.sort();
                v
            } else {
                Vec::new()
            };
            if direct_src.is_empty() {
                continue;
            }
            let (direct, indirect) = db::impact_files(&direct_src, &rev);
            for t in direct {
                conn.execute(
                    "INSERT INTO impact_edges(file_id, node_id, target_file, kind) VALUES (?1,?2,?3,'direct')",
                    params![&f.id, &nid, &t],
                )
                .ok();
            }
            for t in indirect {
                conn.execute(
                    "INSERT INTO impact_edges(file_id, node_id, target_file, kind) VALUES (?1,?2,?3,'indirect')",
                    params![&f.id, &nid, &t],
                )
                .ok();
            }
        }
    }
    Ok(())
}

fn recompute_static_upstreams(conn: &Connection) -> Result<(), String> {
    let files = db::load_files(conn)?;
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        let symbols = db::load_symbols(conn, &f.id)?;
        let mut sym_map: HashMap<(String, usize), &SymbolInfo> = HashMap::new();
        for s in &symbols {
            sym_map.insert((s.name.clone(), s.start_line), s);
        }
        let importers = get_importers(conn, &f.id)?;
        let nodes: Vec<(String, Option<String>)> = {
            let mut stmt = conn
                .prepare("SELECT id, symbol FROM pseudocode_nodes WHERE file_id = ?1 AND kind = 'symbol'")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![&f.id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        for (nid, sym_opt) in nodes {
            let sym_name = match sym_opt {
                Some(s) => s,
                None => continue,
            };
            let source: Option<String> = conn
                .query_row(
                    "SELECT source FROM symbol_facts WHERE node_id=?1 AND field='upstream'",
                    params![&nid],
                    |r| r.get(0),
                )
                .ok();
            if source.as_deref() != Some("static") {
                continue;
            }
            let mut up: Vec<String> = Vec::new();
            for (src, names, _k, _l) in &importers {
                let matched = names.iter().any(|n| n == "*" || n == &sym_name);
                if matched && !up.contains(src) {
                    up.push(src.clone());
                }
            }
            let mut same_file_callers: Vec<String> = Vec::new();
            for s in &symbols {
                if s.name == sym_name {
                    continue;
                }
                if s.calls.iter().any(|c| c == &sym_name || c.ends_with(&format!(".{}", sym_name)) || c.contains(&format!("{}(", sym_name))) {
                    if !same_file_callers.contains(&s.name) {
                        same_file_callers.push(s.name.clone());
                    }
                }
            }
            let up_text = if !up.is_empty() {
                up.join("、")
            } else if !same_file_callers.is_empty() {
                format!("本文件内调用：{}", same_file_callers.join("、"))
            } else {
                "无".to_string()
            };
            let down_text = symbols
                .iter()
                .find(|s| s.name == sym_name)
                .map(|s| {
                    if s.calls.is_empty() {
                        "无".to_string()
                    } else {
                        s.calls.iter().take(8).cloned().collect::<Vec<_>>().join("、")
                    }
                })
                .unwrap_or_else(|| "无".into());
            let val = format!("上游：{}\n下游：{}", up_text, down_text);
            conn.execute(
                "UPDATE symbol_facts SET value=?1 WHERE node_id=?2 AND field='upstream' AND source='static'",
                params![val, &nid],
            )
            .ok();
        }
    }
    Ok(())
}

fn ensure_static_summaries(conn: &Connection) -> Result<(), String> {
    let files = db::load_files(conn)?;
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        let (one, status): (String, String) = conn
            .query_row(
                "SELECT summary_one, ai_status FROM files WHERE id=?1",
                params![&f.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((String::new(), "none".into()));
        if !one.trim().is_empty() || status == "generated" {
            continue;
        }
        let syms = db::load_symbols(conn, &f.id)?;
        if syms.is_empty() {
            continue;
        }
        let one = format!(
            "这是一个 {} 文件，承载项目中的一部分结构与逻辑。文件内的定义会被其他模块读取或调用，并参与整体流程；改动其中的定义会影响依赖它的功能。",
            f.language
        );
        conn.execute(
            "UPDATE files SET summary_one=?1 WHERE id=?2",
            params![one, &f.id],
        )
        .ok();
    }
    Ok(())
}

pub async fn run_scan<F: FnMut(&ScanProgress)>(
    root: PathBuf,
    settings: Settings,
    state: Arc<ScanState>,
    mut on_progress: F,
) -> Result<(), String> {
    state.pause.store(false, Ordering::Relaxed);
    let scan_started = std::time::Instant::now();
    ai::reset_token_usage();
    let max_concurrency = (settings.concurrency as usize).clamp(1, 8);
    let mut concurrency = max_concurrency;
    let mut budget_used: u64 = 0;
    let mut budget_stopped = false;
    let mut scan_failures: Vec<ScanFailure> = Vec::new();
    let db_path = config::project_db_path(&root);
    {
        let conn = db::open_db(&db_path)?;
        let _ = conn.execute(
            "DELETE FROM meta WHERE key LIKE 'roadmap_%' OR key LIKE 'guide_%'",
            [],
        );
    }

    let finish_error = |state: &Arc<ScanState>, cb: &mut F, msg: String| {
        let mut p = state.snapshot();
        p.phase = "error".into();
        p.running = false;
        p.paused = false;
        p.error = Some(msg.clone());
        p.message = msg;
        emit_progress(state, p, cb);
    };

    let cancelled = |state: &Arc<ScanState>, cb: &mut F| {
        let mut p = state.snapshot();
        p.phase = "cancelled".into();
        p.running = false;
        p.paused = false;
        p.message = "扫描已取消".into();
        emit_progress(state, p, cb);
    };

    // ---------- 1. inventory ----------
    let mut p = ScanProgress {
        running: true,
        paused: false,
        phase: "inventory".into(),
        message: "枚举项目文件".into(),
        concurrency,
        ..Default::default()
    };
    emit_progress(&state, p.clone(), &mut on_progress);
    let (paths, excluded) = match list_rel_paths(&root, &settings.ignore_rules) {
        Ok(v) => v,
        Err(e) => {
            finish_error(&state, &mut on_progress, e.clone());
            return Err(e);
        }
    };
    p.total = paths.len();
    emit_progress(&state, p.clone(), &mut on_progress);

    let existing: HashMap<String, (String, bool)> = {
        let conn = db::open_db(&db_path)?;
        let mut map = HashMap::new();
        let mut stmt = conn.prepare("SELECT id, hash, analyzed FROM files").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            if let Ok((id, h, a)) = r {
                map.insert(id, (h, a));
            }
        }
        conn.execute("DELETE FROM excluded", []).ok();
        for ex in &excluded {
            conn.execute("INSERT OR IGNORE INTO excluded(name) VALUES (?1)", params![ex]).ok();
        }
        map
    };
    let mut current_ids: HashSet<String> = HashSet::new();
    let mut changed: HashSet<String> = HashSet::new();
    let mut done = 0usize;
    let mut cache_hits = 0usize;
    let mut changed_non_skipped = 0usize;
    for rel in &paths {
        if is_cancelled(&state) {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        if !wait_if_paused(&state, &mut on_progress).await {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        let entry = match build_entry(&root, rel) {
            Ok(e) => e,
            Err(_) => {
                done += 1;
                continue;
            }
        };
        if is_cancelled(&state) {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        current_ids.insert(entry.id.clone());
        // 上次被取消而 analyzed=0 的文件即使哈希相同也要重新解析（续跑/重扫）
        let is_changed = match existing.get(&entry.id) {
            Some((h, analyzed)) => h != &entry.hash || entry.hash.is_empty() || !*analyzed,
            None => true,
        };
        if is_changed {
            changed.insert(entry.id.clone());
            if !is_skipped_file(&entry) {
                changed_non_skipped += 1;
            }
        } else if !is_skipped_file(&entry) {
            cache_hits += 1;
        }
        {
            let conn = db::open_db(&db_path)?;
            conn.execute(
                "INSERT INTO files(id, rel_path, name, dir, ext, language, monaco_language, size, lines, hash, sensitive, binary, large, parse_degraded, analyzed, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,0,0,?14) ON CONFLICT(id) DO UPDATE SET rel_path=excluded.rel_path, name=excluded.name, dir=excluded.dir, ext=excluded.ext, language=excluded.language, monaco_language=excluded.monaco_language, size=excluded.size, lines=excluded.lines, hash=excluded.hash, sensitive=excluded.sensitive, binary=excluded.binary, large=excluded.large, updated_at=excluded.updated_at",
                params![
                    &entry.id,
                    &entry.rel_path,
                    &entry.name,
                    &entry.dir,
                    &entry.ext,
                    &entry.language,
                    &entry.monaco_language,
                    entry.size as i64,
                    entry.lines as i64,
                    &entry.hash,
                    if entry.sensitive { 1 } else { 0 },
                    if entry.binary { 1 } else { 0 },
                    if entry.large { 1 } else { 0 },
                    config::now_ts(),
                ],
            )
            .ok();
            if is_changed {
                // 未完成（analyzed=0 或哈希变化）的文件先标记未分析；解析事务提交后才置回 1
                conn.execute(
                    "UPDATE files SET parse_degraded=0, analyzed=0, summary_one='', summary_detail='', role_one='', summary_source='static', ai_status='none', ai_error=NULL, ai_model=NULL, ai_prompt_version=NULL, ai_generated_at=NULL WHERE id=?1",
                    params![&entry.id],
                )
                .ok();
            }
        }
        done += 1;
        if done % 5 == 0 || done == paths.len() {
            let mut p = state.snapshot();
            p.phase = "inventory".into();
            p.done = done;
            p.total = paths.len();
            let failed_n = failed_count(&scan_failures);
            p.failed = failed_n;
            p.succeeded = done.saturating_sub(failed_n);
            p.skipped = 0;
            p.cached = db_accounting(&db_path).map(|x| x.2).unwrap_or(p.cached);
            p.current_file = Some(entry.rel_path.clone());
            p.message = "枚举项目文件".into();
            p.concurrency = concurrency;
            emit_progress(&state, p, &mut on_progress);
        }
    }

    let changed_list: Vec<FileEntry> = {
        let conn = db::open_db(&db_path)?;
        for old_id in existing.keys() {
            if !current_ids.contains(old_id) {
                purge_removed_file(&conn, old_id);
            }
        }
        changed = changed.into_iter().filter(|id| current_ids.contains(id)).collect();
        let all = db::load_files(&conn)?;
        all.into_iter().filter(|f| changed.contains(&f.id)).collect()
    };

    // ---------- 2. parse ----------
    let parse_total = changed_list.len();
    let mut parse_done = 0usize;
    let mut parsed_non_skipped = 0usize;
    {
        let mut p = state.snapshot();
        p.phase = "parse".into();
        p.current_file = None;
        p.paused = false;
        p.message = "切块解析".into();
        p.concurrency = concurrency;
        apply_accounting(&mut p, &db_path, &scan_failures, changed_non_skipped);
        emit_progress(&state, p, &mut on_progress);
    }
    for f in &changed_list {
        if is_cancelled(&state) {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        if !wait_if_paused(&state, &mut on_progress).await {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        {
            let conn = db::open_db(&db_path)?;
            if let Err(e) = parse_and_store(&conn, &root, &settings, f, &state.cancel) {
                let mut detail = None;
                let mut reason = e.clone();
                if let Some((msg, raw)) = e.split_once("\n---\n") {
                    reason = msg.trim().to_string();
                    detail = Some(raw.trim().to_string());
                }
                push_failure(
                    &mut scan_failures,
                    ScanFailure {
                        file: f.rel_path.clone(),
                        reason,
                        kind: "parse".into(),
                        detail,
                    },
                );
            }
        }
        if is_cancelled(&state) {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
        parse_done += 1;
        if !is_skipped_file(f) {
            parsed_non_skipped += 1;
        }
        let pending = changed_non_skipped.saturating_sub(parsed_non_skipped);
        let mut p = state.snapshot();
        p.phase = "parse".into();
        p.current_file = Some(f.rel_path.clone());
        p.message = "切块解析".into();
        p.concurrency = concurrency;
        apply_accounting(&mut p, &db_path, &scan_failures, pending);
        emit_progress(&state, p, &mut on_progress);
    }

    // ---------- 3. graph ----------
    {
        let mut p = state.snapshot();
        p.phase = "graph".into();
        p.current_file = None;
        p.message = "生成关系：解析依赖与调用".into();
        p.concurrency = concurrency;
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
    }
    if is_cancelled(&state) {
        cancelled(&state, &mut on_progress);
        return Ok(());
    }
    if !wait_if_paused(&state, &mut on_progress).await {
        cancelled(&state, &mut on_progress);
        return Ok(());
    }
    {
        let mut was_cancelled = false;
        {
            let conn = db::open_db(&db_path)?;
            if let Ok(tx) = conn.unchecked_transaction() {
                resolve_and_graph(&tx, &root)?;
                {
                    let mut p = state.snapshot();
                    p.phase = "graph".into();
                    p.message = "生成关系：计算上游与图谱边".into();
                    p.concurrency = concurrency;
                    apply_accounting(&mut p, &db_path, &scan_failures, 0);
                    emit_progress(&state, p, &mut on_progress);
                }
                recompute_static_upstreams(&tx)?;
                ensure_static_summaries(&tx)?;
                if is_cancelled(&state) {
                    was_cancelled = true; // tx 未提交，离开作用域回滚
                } else {
                    tx.commit().map_err(|e| e.to_string())?;
                }
            };
        }
        if was_cancelled {
            cancelled(&state, &mut on_progress);
            return Ok(());
        }
    }
    {
        let mut p = state.snapshot();
        p.phase = "graph".into();
        p.message = "生成关系：图谱与依赖完成".into();
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
    }

    // ---------- 4. AI ----------
    let key_opt = config::get_api_key(&settings.provider).unwrap_or(None);
    let key = match key_opt {
        Some(k) if !k.trim().is_empty() => Some(k),
        _ => None,
    };
    let candidates: Vec<FileEntry> = if key.is_some() {
        let conn = db::open_db(&db_path)?;
        let all_files = db::load_files(&conn)?;
        let mut status_map: HashMap<String, (String, Option<String>, Option<String>)> = HashMap::new();
        if let Ok(mut stmt) = conn.prepare("SELECT id, ai_status, ai_model, ai_prompt_version FROM files") {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            }) {
                for r in rows.flatten() {
                    status_map.insert(r.0, (r.1, r.2, r.3));
                }
            }
        }
        all_files
            .iter()
            .filter(|f| {
                if f.sensitive || f.binary || f.lines == 0 {
                    return false;
                }
                match status_map.get(&f.id) {
                    Some((status, model, ver)) => {
                        if status == "generated"
                            && model.as_deref() == Some(settings.model.as_str())
                            && ver.as_deref() == Some(config::PROMPT_VERSION)
                        {
                            return false;
                        }
                        if status == "needs_review"
                            && model.as_deref() == Some(settings.model.as_str())
                            && ver.as_deref() == Some(config::PROMPT_VERSION)
                        {
                            return false;
                        }
                        true
                    }
                    None => true,
                }
            })
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    if key.is_none() {
        let mut p = state.snapshot();
        p.phase = "ai".into();
        p.ai_done = 0;
        p.ai_total = 0;
        p.message = "未配置模型密钥，已跳过 AI 讲解".into();
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
    } else {
        // 文件规模：候选文件平均行数很大时，初始并发减半，避免同时压太多大上下文
        let avg_lines = if candidates.is_empty() {
            0.0
        } else {
            candidates.iter().map(|f| f.lines as f64).sum::<f64>() / candidates.len() as f64
        };
        concurrency = if candidates.len() <= 2 {
            1
        } else if avg_lines > 1500.0 {
            (max_concurrency / 2).max(1)
        } else {
            max_concurrency
        };
        let mut p = state.snapshot();
        p.phase = "ai".into();
        p.ai_done = 0;
        p.ai_total = candidates.len();
        p.concurrency = concurrency;
        p.message = if candidates.is_empty() {
            "讲解已是最新".into()
        } else {
            "生成伪代码与关系".into()
        };
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
        let key_str = key.clone().unwrap_or_default();
        let mut ai_done = 0usize;
        struct AiTaskResult {
            idx: usize,
            rel: String,
            dur_ms: f64,
            res: Result<ai::GenOutcome, ai::AiError>,
        }
        let mut queue: VecDeque<(usize, FileEntry, u32)> = candidates
            .iter()
            .cloned()
            .enumerate()
            .map(|(i, f)| (i, f, 0u32))
            .collect();
        let mut delayed: Vec<(std::time::Instant, usize, FileEntry)> = Vec::new();
        let mut retry_counts: HashMap<usize, u32> = HashMap::new();
        let mut set: tokio::task::JoinSet<AiTaskResult> = tokio::task::JoinSet::new();
        let mut active_tokens: Vec<Arc<AtomicBool>> = Vec::new();
        let mut running = 0usize;
        let mut current_rels: Vec<String> = Vec::new();
        // 自适应并发：滑动窗口记录最近结果，失败率升高或触发限流退避时降并发，连续成功后再恢复
        let mut ok_streak = 0usize;
        let mut recent_ok: VecDeque<bool> = VecDeque::new();
        let mut recent_durs: VecDeque<f64> = VecDeque::new();
        let mut rate_backoff_until: Option<std::time::Instant> = None;
        loop {
            if is_cancelled(&state) {
                for t in &active_tokens {
                    t.store(true, Ordering::Relaxed);
                }
                set.abort_all();
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            if !wait_if_paused(&state, &mut on_progress).await {
                for t in &active_tokens {
                    t.store(true, Ordering::Relaxed);
                }
                set.abort_all();
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            let now_i = std::time::Instant::now();
            let mut di = 0usize;
            while di < delayed.len() {
                if delayed[di].0 <= now_i {
                    let (_, idx, f) = delayed.remove(di);
                    queue.push_back((idx, f, *retry_counts.get(&idx).unwrap_or(&0)));
                } else {
                    di += 1;
                }
            }
            let budget_hit = budget_used >= settings.max_budget_tokens;
            while running < concurrency && !queue.is_empty() && !budget_hit {
                let (idx, f, _retry) = queue.pop_front().unwrap();
                let tok = Arc::new(AtomicBool::new(false));
                active_tokens.push(tok.clone());
                let root_c = root.clone();
                let db_c = db_path.clone();
                let settings_c = settings.clone();
                let key_c = key_str.clone();
                let f_c = f.clone();
                let rel = f.rel_path.clone();
                current_rels.push(rel.clone());
                set.spawn(async move {
                    let t0 = std::time::Instant::now();
                    let res = ai::generate_for_file(&root_c, &db_c, &settings_c, &key_c, &f_c, Some(tok)).await;
                    let dur_ms = t0.elapsed().as_secs_f64() * 1000.0;
                    AiTaskResult { idx, rel, dur_ms, res }
                });
                running += 1;
            }
            if running == 0 {
                if queue.is_empty() && delayed.is_empty() {
                    break;
                }
                if budget_hit {
                    budget_stopped = true;
                    let mut p = state.snapshot();
                    p.message = "已达到预算上限，AI 讲解已停止".into();
                    apply_accounting(&mut p, &db_path, &scan_failures, 0);
                    emit_progress(&state, p, &mut on_progress);
                    break;
                }
                if !delayed.is_empty() {
                    let wait = delayed.iter().map(|d| d.0).min().unwrap();
                    let dur = wait.saturating_duration_since(std::time::Instant::now());
                    tokio::time::sleep(dur.min(Duration::from_millis(800))).await;
                }
                continue;
            }
            let joined = set.join_next().await;
            let Some(joined) = joined else {
                break;
            };
            running = running.saturating_sub(1);
            match joined {
                Ok(task) => {
                    if let Some(pos) = current_rels.iter().position(|r| r == &task.rel) {
                        current_rels.remove(pos);
                    }
                    match task.res {
                        Ok(outcome) => {
                            budget_used += outcome.tokens_used;
                            ai_done += 1;
                            recent_durs.push_back(task.dur_ms);
                            while recent_durs.len() > 20 {
                                recent_durs.pop_front();
                            }
                            recent_ok.push_back(outcome.ok);
                            while recent_ok.len() > 20 {
                                recent_ok.pop_front();
                            }
                            if outcome.ok {
                                ok_streak += 1;
                                // 连续成功（且不在限流冷却中）逐步恢复到用户配置的上限
                                let cooling = rate_backoff_until.map(|t| t > std::time::Instant::now()).unwrap_or(false);
                                if !cooling && concurrency < max_concurrency && ok_streak >= concurrency * 2 {
                                    concurrency += 1;
                                    ok_streak = 0;
                                }
                            } else {
                                ok_streak = 0;
                            }
                            if !outcome.ok {
                                // AI 未完成：保留静态结果，不计入失败，仅作提示
                                push_failure(
                                    &mut scan_failures,
                                    ScanFailure {
                                        file: task.rel.clone(),
                                        reason: outcome
                                            .error
                                            .clone()
                                            .unwrap_or_else(|| "AI 未完成".into()),
                                        kind: "ai_incomplete".into(),
                                        detail: None,
                                    },
                                );
                            }
                            let mut p = state.snapshot();
                            p.phase = "ai".into();
                            p.ai_done = ai_done;
                            p.ai_total = candidates.len();
                            p.concurrency = concurrency;
                            p.current_file = current_rels
                                .last()
                                .cloned()
                                .or_else(|| Some(task.rel.clone()));
                            apply_accounting(&mut p, &db_path, &scan_failures, 0);
                            // ETA 按最近 20 个任务的滑动平均耗时 × 剩余文件 / 当前并发
                            let remain = (candidates.len() as f64 - ai_done as f64).max(0.0);
                            if !recent_durs.is_empty() && remain > 0.0 {
                                let avg_ms = recent_durs.iter().sum::<f64>() / recent_durs.len() as f64;
                                p.eta_secs = ((remain * avg_ms / 1000.0) / concurrency.max(1) as f64).ceil() as u64;
                            } else {
                                p.eta_secs = 0;
                            }
                            p.message = "生成伪代码与关系".into();
                            emit_progress(&state, p, &mut on_progress);
                        }
                        Err(e) => {
                            if e.kind == "cancelled" || is_cancelled(&state) {
                                for t in &active_tokens {
                                    t.store(true, Ordering::Relaxed);
                                }
                                set.abort_all();
                                cancelled(&state, &mut on_progress);
                                return Ok(());
                            }
                            if e.kind == "skip" {
                                ai_done += 1;
                                let mut p = state.snapshot();
                                p.phase = "ai".into();
                                p.ai_done = ai_done;
                                p.ai_total = candidates.len();
                                apply_accounting(&mut p, &db_path, &scan_failures, 0);
                                emit_progress(&state, p, &mut on_progress);
                                continue;
                            }
                            if e.retryable && !is_cancelled(&state) {
                                // 429 / 超时：降并发 + 冷却，再指数退避把该分片重排到队尾（最多重试 3 次）
                                ok_streak = 0;
                                concurrency = (concurrency.saturating_sub(1)).max(1);
                                rate_backoff_until = Some(
                                    std::time::Instant::now() + Duration::from_millis(1200),
                                );
                                recent_ok.push_back(false);
                                while recent_ok.len() > 20 {
                                    recent_ok.pop_front();
                                }
                                let f_back = candidates.get(task.idx).cloned();
                                if let Some(fb) = f_back {
                                    let prev_retry = *retry_counts.get(&task.idx).unwrap_or(&0);
                                    if prev_retry < 3 {
                                        let backoff = Duration::from_millis(
                                            (800u64.saturating_mul(1u64 << prev_retry)).min(8000),
                                        );
                                        retry_counts.insert(task.idx, prev_retry + 1);
                                        delayed.push((
                                            std::time::Instant::now() + backoff,
                                            task.idx,
                                            fb,
                                        ));
                                        let mut p = state.snapshot();
                                        p.message = format!(
                                            "限流/超时，并发降至 {}，退避重试 {}（{}）",
                                            concurrency, task.rel, e.message
                                        );
                                        p.concurrency = concurrency;
                                        apply_accounting(&mut p, &db_path, &scan_failures, 0);
                                        emit_progress(&state, p, &mut on_progress);
                                        continue;
                                    }
                                }
                            }
                            // 非重试失败：计入滑动窗口，失败率 > 30% 时降低并发
                            ok_streak = 0;
                            recent_ok.push_back(false);
                            while recent_ok.len() > 20 {
                                recent_ok.pop_front();
                            }
                            if recent_ok.len() >= 4 {
                                let fails = recent_ok.iter().filter(|v| !**v).count();
                                if (fails as f64) / (recent_ok.len() as f64) > 0.3 {
                                    concurrency = (concurrency.saturating_sub(1)).max(1);
                                }
                            }
                            ai_done += 1;
                            push_failure(
                                &mut scan_failures,
                                ScanFailure {
                                    file: task.rel.clone(),
                                    reason: e.message.clone(),
                                    kind: if e.kind == "parse" || e.kind == "format" {
                                        "ai_incomplete".into()
                                    } else {
                                        "ai_error".into()
                                    },
                                    detail: e.detail.clone(),
                                },
                            );
                            let mut p = state.snapshot();
                            p.phase = "ai".into();
                            p.ai_done = ai_done;
                            p.ai_total = candidates.len();
                            p.concurrency = concurrency;
                            p.current_file = Some(task.rel.clone());
                            p.message = format!("{} 失败：{}", task.rel, e.message);
                            apply_accounting(&mut p, &db_path, &scan_failures, 0);
                            emit_progress(&state, p, &mut on_progress);
                        }
                    }
                }
                Err(_) => {}
            }
        }
        if !is_cancelled(&state) && budget_used < settings.max_budget_tokens {
            // 落库前去重：同模块内 3 个以上文件描述完全相同 → 降级为「<文件名> · <语言> 文件」
            if let Ok(conn) = db::open_db(&db_path) {
                if let Ok(all_files) = db::load_files(&conn) {
                    let mut groups: HashMap<(String, String), Vec<(String, String, String)>> = HashMap::new();
                    for f in &all_files {
                        let role: String = conn
                            .query_row("SELECT role_one FROM files WHERE id=?1", params![&f.id], |r| r.get(0))
                            .unwrap_or_default();
                        let role = role.trim().to_string();
                        if role.is_empty() {
                            continue;
                        }
                        groups
                            .entry((db::module_key(&f.rel_path), role))
                            .or_default()
                            .push((f.id.clone(), f.name.clone(), f.language.clone()));
                    }
                    for (_key, items) in groups {
                        if items.len() >= 3 {
                            for (fid, name, lang) in items {
                                let fb: String = format!("{} · {} 文件", name, lang).chars().take(20).collect();
                                conn.execute("UPDATE files SET role_one=?1 WHERE id=?2", params![fb, fid]).ok();
                            }
                        }
                    }
                }
            }
            let cancel = Some(state.cancel.clone());
            if is_cancelled(&state) {
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            {
                let mut p = state.snapshot();
                p.phase = "ai".into();
                p.current_file = None;
                p.message = "生成模块说明".into();
                emit_progress(&state, p, &mut on_progress);
            }
            let _ = ai::generate_module_summaries(&db_path, &settings, &key_str, cancel.clone()).await;
            if is_cancelled(&state) {
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            {
                let mut p = state.snapshot();
                p.phase = "ai".into();
                p.current_file = None;
                p.message = "生成调用关系".into();
                emit_progress(&state, p, &mut on_progress);
            }
            let _ = ai::generate_logic_edges(&root, &db_path, &settings, &key_str, cancel.clone()).await;
            if is_cancelled(&state) {
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            let mut p = state.snapshot();
            p.phase = "ai".into();
            p.current_file = None;
            p.message = "生成项目路线图".into();
            emit_progress(&state, p, &mut on_progress);
            let _ = ai::generate_roadmap(&root, &db_path, &settings, &key_str, cancel.clone()).await;
            if is_cancelled(&state) {
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
            let mut p = state.snapshot();
            p.phase = "ai".into();
            p.message = "生成学习路径".into();
            emit_progress(&state, p, &mut on_progress);
            let _ = ai::generate_guide(&root, &db_path, &settings, &key_str, cancel.clone()).await;
            if is_cancelled(&state) {
                cancelled(&state, &mut on_progress);
                return Ok(());
            }
        }
    }

    // ---------- 5. write：汇总结果并写入摘要 ----------
    {
        let mut p = state.snapshot();
        p.phase = "write".into();
        p.running = true;
        p.paused = false;
        p.current_file = None;
        p.message = "写入扫描结果".into();
        p.concurrency = concurrency;
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
    }
    let (tok_prompt, tok_completion, tok_cached, tok_miss) = ai::token_usage();
    let estimated_cost = ai::estimate_cost_detailed(&settings, tok_prompt, tok_completion, tok_cached, tok_miss);
    let budget_hit_flag = budget_stopped || (settings.max_budget_tokens > 0 && budget_used >= settings.max_budget_tokens);
    {
        let mut p = state.snapshot();
        p.phase = "write".into();
        p.running = true;
        p.paused = false;
        p.current_file = None;
        p.message = "生成摘要与计数".into();
        p.concurrency = concurrency;
        apply_accounting(&mut p, &db_path, &scan_failures, 0);
        emit_progress(&state, p, &mut on_progress);
    }
    let summary = (|| -> Option<ScanSummary> {
        let conn = db::open_db(&db_path).ok()?;
        let files_n: i64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
            .unwrap_or(0);
        let blocks: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pseudocode_nodes WHERE kind <> 'file'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let pseudo_n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pseudocode_nodes WHERE kind <> 'file' AND annotated = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let edges: i64 = conn
            .query_row("SELECT COUNT(*) FROM graph_edges", [], |r| r.get(0))
            .unwrap_or(0);
        let skipped_n: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM files WHERE {}", SKIPPED_SQL),
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let failed_n = failed_count(&scan_failures);
        let succeeded_n = (files_n as usize)
            .saturating_sub(skipped_n as usize)
            .saturating_sub(failed_n);
        Some(ScanSummary {
            files: files_n as usize,
            succeeded: succeeded_n,
            failed: failed_n,
            skipped: skipped_n as usize,
            cache_hits,
            blocks: blocks as usize,
            pseudocode: pseudo_n as usize,
            edges: edges as usize,
            elapsed_ms: scan_started.elapsed().as_millis() as u64,
            prompt_tokens: tok_prompt,
            completion_tokens: tok_completion,
            cached_tokens: tok_cached,
            cache_miss_tokens: tok_miss,
            cost_usd: estimated_cost,
            budget_limit: settings.max_budget_tokens,
            budget_hit: budget_hit_flag,
            failures: scan_failures.clone(),
        })
    })();

    if let Some(s) = &summary {
        append_scan_log(s);
    }
    let mut p = state.snapshot();
    p.phase = "done".into();
    p.running = false;
    p.paused = false;
    p.current_file = None;
    p.concurrency = concurrency;
    apply_accounting(&mut p, &db_path, &scan_failures, 0);
    p.eta_secs = 0;
    p.summary = summary;
    if p.message.starts_with("生成中文讲解") || p.message.starts_with("解析") || p.message.starts_with("读取") || p.message.starts_with("枚举") || p.message.starts_with("切块") || p.message.starts_with("生成") || p.message.starts_with("计算") || p.message == "讲解已是最新" || p.message == "写入扫描结果" {
        p.message = String::new();
    }
    emit_progress(&state, p, &mut on_progress);
    Ok(())
}


pub fn level_label(_kind: &str) -> String {
    String::new()
}

pub fn unused_queue() -> VecDeque<String> {
    VecDeque::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Settings;
    use std::sync::Arc;

    #[test]
    fn smoke_scan_project_without_ai() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let settings = Settings::default();
        let state = Arc::new(ScanState::new());
        let res = tauri::async_runtime::block_on(run_scan(
            root.clone(),
            settings,
            state,
            |_p| {},
        ));
        assert!(res.is_ok(), "scan failed: {:?}", res.err());
        let db_path = config::project_db_path(&root);
        let conn = db::open_db(&db_path).expect("open db");
        let files = db::load_files(&conn).expect("load files");
        assert!(files.len() > 10, "too few files: {}", files.len());
        let mut checked_nodes = 0usize;
        let mut checked_pseudo = 0usize;
        for f in files.iter().filter(|f| !f.sensitive && !f.binary && f.lines > 0) {
            if let Some(p) = db::load_pseudocode(&conn, &f.id).expect("pseudo") {
                if p.nodes.is_empty() {
                    continue;
                }
                checked_pseudo += 1;
                let root_nodes = p.nodes.iter().filter(|n| n.kind == "file").count();
                assert!(root_nodes <= 1);
                for n in &p.nodes {
                    assert!(n.start_line >= 1 && n.start_line <= n.end_line, "bad range {} {} {}", f.rel_path, n.start_line, n.end_line);
                    assert!(n.end_line <= f.lines.max(1), "out of file range {} {} {}", f.rel_path, n.end_line, f.lines);
                }
                checked_nodes += p.nodes.len();
                if checked_pseudo >= 5 {
                    break;
                }
            }
        }
        assert!(checked_pseudo >= 1, "no pseudocode generated");
        assert!(checked_nodes >= 5, "too few nodes: {}", checked_nodes);
        // 其它读取路径不应报 SQL/参数错误
        let graph = db::graph_data(&conn).expect("graph");
        assert!(!graph.nodes.is_empty());
        assert!(!graph.groups.is_empty());
        let _ = db::load_all_glossary(&conn).expect("glossary");
        for f in files.iter().take(40) {
            let _ = db::load_symbols(&conn, &f.id).expect("symbols");
            let _ = db::load_imports(&conn, &f.id).expect("imports");
            let _ = db::load_exports(&conn, &f.id).expect("exports");
            let _ = db::load_notes(&conn, &f.id).expect("notes");
            let _ = db::file_detail(&conn, &f.id).expect("detail");
            let _ = db::load_pseudocode(&conn, &f.id).expect("pseudo");
            let _ = db::load_reading_order(&conn, &f.id).expect("order");
            let _ = db::load_pitfalls(&conn, &f.id).expect("pitfalls");
            let _ = db::load_impact(&conn, &f.id).expect("impact");
            let _ = db::load_glossary_for_file(&conn, &f.id).expect("file glossary");
        }
        // roadmap / guide should be cleared without AI
        assert!(db::load_roadmap(&conn).unwrap().is_none());
        assert!(db::load_guide(&conn).unwrap().is_none());
    }
}
