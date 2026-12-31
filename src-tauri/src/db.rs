use crate::models::*;
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;

pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建缓存目录：{}", e))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("无法打开本地缓存：{}", e))?;
    conn.pragma_update(None, "journal_mode", "WAL").ok();
    conn.pragma_update(None, "synchronous", "NORMAL").ok();
    conn.busy_timeout(std::time::Duration::from_millis(5000)).ok();
    init_schema(&conn)?;
    Ok(conn)
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY,
  rel_path TEXT NOT NULL,
  name TEXT NOT NULL,
  dir TEXT NOT NULL,
  ext TEXT NOT NULL,
  language TEXT NOT NULL,
  monaco_language TEXT NOT NULL,
  size INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  hash TEXT NOT NULL,
  sensitive INTEGER NOT NULL DEFAULT 0,
  binary INTEGER NOT NULL DEFAULT 0,
  large INTEGER NOT NULL DEFAULT 0,
  parse_degraded INTEGER NOT NULL DEFAULT 0,
  analyzed INTEGER NOT NULL DEFAULT 1,
  summary_one TEXT NOT NULL DEFAULT '',
  summary_detail TEXT NOT NULL DEFAULT '',
  role_one TEXT NOT NULL DEFAULT '',
  summary_source TEXT NOT NULL DEFAULT 'static',
  ai_status TEXT NOT NULL DEFAULT 'none',
  ai_error TEXT,
  ai_model TEXT,
  ai_prompt_version TEXT,
  ai_generated_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS symbols(
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qualname TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  exported INTEGER NOT NULL DEFAULT 0,
  parent TEXT,
  calls_json TEXT NOT NULL DEFAULT '[]',
  doc TEXT NOT NULL DEFAULT '',
  heritage TEXT NOT NULL DEFAULT '',
  members_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_id);
CREATE TABLE IF NOT EXISTS file_imports(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id TEXT NOT NULL,
  specifier TEXT NOT NULL,
  resolved TEXT,
  kind TEXT NOT NULL DEFAULT 'runtime',
  names_json TEXT NOT NULL DEFAULT '[]',
  line INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_imports_file ON file_imports(file_id);
CREATE TABLE IF NOT EXISTS file_exports(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL DEFAULT '',
  line INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS deps(
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY(src, dst, kind)
);
CREATE TABLE IF NOT EXISTS pseudocode_nodes(
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  parent_id TEXT,
  kind TEXT NOT NULL,
  level INTEGER NOT NULL,
  square INTEGER NOT NULL,
  title TEXT NOT NULL,
  symbol TEXT,
  symbol_kind TEXT,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'static',
  confidence TEXT NOT NULL DEFAULT 'medium',
  stale INTEGER NOT NULL DEFAULT 0,
  order_index INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  annotated INTEGER NOT NULL DEFAULT 1,
  char_start INTEGER,
  char_end INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pnodes_file ON pseudocode_nodes(file_id);
CREATE TABLE IF NOT EXISTS symbol_facts(
  node_id TEXT NOT NULL,
  field TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'static',
  confidence TEXT NOT NULL DEFAULT 'medium',
  order_index INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(node_id, field)
);
CREATE TABLE IF NOT EXISTS reading_order(
  file_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  node_id TEXT,
  label TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS pitfalls(
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  node_id TEXT,
  text TEXT NOT NULL,
  confidence TEXT NOT NULL DEFAULT 'medium'
);
CREATE TABLE IF NOT EXISTS impact_edges(
  file_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  target_file TEXT NOT NULL,
  kind TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_impact_node ON impact_edges(node_id);
CREATE TABLE IF NOT EXISTS glossary(
  id TEXT PRIMARY KEY,
  file_id TEXT,
  term TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '',
  meaning TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'term',
  first_file TEXT,
  first_line INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS line_notes(
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'on_demand',
  updated_at INTEGER NOT NULL DEFAULT 0,
  stale INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE(file_id, line)
);
CREATE TABLE IF NOT EXISTS complex_lines(
  file_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(file_id, line)
);
CREATE TABLE IF NOT EXISTS excluded(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS graph_edges(
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  kind TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'static',
  reason TEXT NOT NULL DEFAULT '',
  prompt_version TEXT NOT NULL DEFAULT '',
  input_hash TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(src, dst, kind, origin)
);
CREATE TABLE IF NOT EXISTS module_summaries(
  module_key TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  model TEXT,
  prompt_version TEXT,
  input_hash TEXT,
  generated_at INTEGER
);
"#,
    )
    .map_err(|e| format!("初始化本地缓存失败：{}", e))?;
    // 旧库迁移：补 files.role_one（图谱节点作用 ≤20 字，来自文件职责提示词）
    let _ = conn.execute("ALTER TABLE files ADD COLUMN role_one TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE files ADD COLUMN analyzed INTEGER NOT NULL DEFAULT 1", []);
    // 旧库迁移：单行 JSON 结构切块的字符区间 [char_start, char_end)
    let _ = conn.execute("ALTER TABLE pseudocode_nodes ADD COLUMN char_start INTEGER", []);
    let _ = conn.execute("ALTER TABLE pseudocode_nodes ADD COLUMN char_end INTEGER", []);
    Ok(())
}

fn row_to_file(row: &rusqlite::Row) -> rusqlite::Result<FileEntry> {
    Ok(FileEntry {
        id: row.get(0)?,
        rel_path: row.get(1)?,
        name: row.get(2)?,
        dir: row.get(3)?,
        ext: row.get(4)?,
        language: row.get(5)?,
        monaco_language: row.get(6)?,
        size: row.get::<_, i64>(7)? as u64,
        lines: row.get::<_, i64>(8)? as usize,
        hash: row.get(9)?,
        sensitive: row.get::<_, i64>(10)? != 0,
        binary: row.get::<_, i64>(11)? != 0,
        large: row.get::<_, i64>(12)? != 0,
        parse_degraded: row.get::<_, i64>(13)? != 0,
        analyzed: row.get::<_, i64>(14)? != 0,
    })
}

pub const FILE_COLS: &str = "id, rel_path, name, dir, ext, language, monaco_language, size, lines, hash, sensitive, binary, large, parse_degraded, analyzed";

pub fn load_files(conn: &Connection) -> Result<Vec<FileEntry>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {} FROM files ORDER BY rel_path", FILE_COLS))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row_to_file(row))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn get_file(conn: &Connection, id: &str) -> Result<Option<FileEntry>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {} FROM files WHERE id = ?1", FILE_COLS))
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![id]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        Ok(Some(row_to_file(row).map_err(|e| e.to_string())?))
    } else {
        Ok(None)
    }
}

pub fn load_symbols(conn: &Connection, file_id: &str) -> Result<Vec<SymbolInfo>, String> {
    let mut stmt = conn
        .prepare("SELECT id, file_id, name, qualname, kind, start_line, end_line, signature, exported, parent, calls_json, doc, heritage, members_json FROM symbols WHERE file_id = ?1 ORDER BY start_line, id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            let calls: String = row.get(10)?;
            let members: String = row.get(13)?;
            Ok(SymbolInfo {
                id: row.get(0)?,
                file_id: row.get(1)?,
                name: row.get(2)?,
                qualname: row.get(3)?,
                kind: row.get(4)?,
                start_line: row.get::<_, i64>(5)? as usize,
                end_line: row.get::<_, i64>(6)? as usize,
                signature: row.get(7)?,
                exported: row.get::<_, i64>(8)? != 0,
                parent: row.get(9)?,
                calls: serde_json::from_str(&calls).unwrap_or_default(),
                doc: row.get(11)?,
                heritage: row.get(12)?,
                members: serde_json::from_str(&members).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_imports(conn: &Connection, file_id: &str) -> Result<Vec<ImportInfo>, String> {
    let mut stmt = conn
        .prepare("SELECT specifier, resolved, kind, names_json, line FROM file_imports WHERE file_id = ?1 ORDER BY line, id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            let names: String = row.get(3)?;
            Ok(ImportInfo {
                specifier: row.get(0)?,
                resolved: row.get(1)?,
                kind: row.get(2)?,
                names: serde_json::from_str(&names).unwrap_or_default(),
                line: row.get::<_, i64>(4)? as usize,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_exports(conn: &Connection, file_id: &str) -> Result<Vec<ExportInfo>, String> {
    let mut stmt = conn
        .prepare("SELECT name, kind, signature, line FROM file_exports WHERE file_id = ?1 ORDER BY line, id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(ExportInfo {
                name: row.get(0)?,
                kind: row.get(1)?,
                signature: row.get(2)?,
                line: row.get::<_, i64>(3)? as usize,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_notes(conn: &Connection, file_id: &str) -> Result<Vec<LineNote>, String> {
    let mut stmt = conn
        .prepare("SELECT id, file_id, line, content_hash, text, source, updated_at, stale, tokens, elapsed_ms FROM line_notes WHERE file_id = ?1 ORDER BY line")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(LineNote {
                id: row.get(0)?,
                file_id: row.get(1)?,
                line: row.get::<_, i64>(2)? as usize,
                content_hash: row.get(3)?,
                text: row.get(4)?,
                source: row.get(5)?,
                updated_at: row.get(6)?,
                stale: row.get::<_, i64>(7)? != 0,
                tokens: row.get::<_, i64>(8)? as u64,
                elapsed_ms: row.get::<_, i64>(9)? as u64,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn is_ascii_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c == b'$'
}

pub fn prefix_match(line: &str, symbol: &str) -> bool {
    if symbol.is_empty() {
        return false;
    }
    let b = line.as_bytes();
    let s = symbol.as_bytes();
    if s.len() > b.len() {
        return false;
    }
    let mut i = 0;
    while i + s.len() <= b.len() {
        if &b[i..i + s.len()] == s {
            let left_ok = i == 0 || !is_ascii_word(b[i - 1]);
            let right = i + s.len();
            let right_ok = right >= b.len() || !is_ascii_word(b[right]) || symbol.contains('.');
            if left_ok && right_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

pub fn load_pseudocode(conn: &Connection, file_id: &str) -> Result<Option<PseudocodeFile>, String> {
    let file = match get_file(conn, file_id)? {
        Some(f) => f,
        None => return Ok(None),
    };
    let (summary_one, summary_detail, summary_source, ai_status, ai_error, ai_model, ai_generated_at): (
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<i64>,
    ) = conn
        .query_row(
            "SELECT summary_one, summary_detail, summary_source, ai_status, ai_error, ai_model, ai_generated_at FROM files WHERE id = ?1",
            params![file_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;

    let mut fields_map: HashMap<String, Vec<FactField>> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT node_id, field, label, value, source, confidence FROM symbol_facts WHERE node_id IN (SELECT id FROM pseudocode_nodes WHERE file_id = ?1) ORDER BY node_id, order_index")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![file_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    FactField {
                        field: row.get(1)?,
                        label: row.get(2)?,
                        value: row.get(3)?,
                        source: row.get(4)?,
                        confidence: row.get(5)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let (nid, f) = r.map_err(|e| e.to_string())?;
            fields_map.entry(nid).or_default().push(f);
        }
    }

    let mut nodes = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, file_id, parent_id, kind, level, square, title, symbol, symbol_kind, start_line, end_line, source, confidence, stale, order_index, summary, annotated, char_start, char_end FROM pseudocode_nodes WHERE file_id = ?1 ORDER BY order_index, start_line")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![file_id], |row| {
                let id: String = row.get(0)?;
                Ok(PseudoNode {
                    fields: Vec::new(),
                    id: id.clone(),
                    file_id: row.get(1)?,
                    parent_id: row.get(2)?,
                    kind: row.get(3)?,
                    level: row.get::<_, i64>(4)? as usize,
                    square: row.get::<_, i64>(5)? as usize,
                    title: row.get(6)?,
                    symbol: row.get(7)?,
                    symbol_kind: row.get(8)?,
                    start_line: row.get::<_, i64>(9)? as usize,
                    end_line: row.get::<_, i64>(10)? as usize,
                    source: row.get(11)?,
                    confidence: row.get(12)?,
                    stale: row.get::<_, i64>(13)? != 0,
                    order_index: row.get(14)?,
                    summary: row.get(15)?,
                    annotated: row.get::<_, i64>(16)? != 0,
                    char_start: row.get::<_, Option<i64>>(17)?.map(|v| v as usize),
                    char_end: row.get::<_, Option<i64>>(18)?.map(|v| v as usize),
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let mut n = r.map_err(|e| e.to_string())?;
            if let Some(fs) = fields_map.remove(&n.id) {
                n.fields = fs;
            }
            nodes.push(n);
        }
    }

    let reading_order = load_reading_order(conn, file_id)?;
    let pitfalls = load_pitfalls(conn, file_id)?;
    let impact = load_impact(conn, file_id)?;
    let notes = load_notes(conn, file_id)?;
    let glossary = load_glossary_for_file(conn, file_id)?;
    let symbols = load_symbols(conn, file_id)?;
    let needs_review = ai_status == "needs_review";
    let monotonic_now = if ai_status == "generated" { summary_source.clone() } else { summary_source.clone() };
    let _ = monotonic_now;

    Ok(Some(PseudocodeFile {
        file_id: file_id.to_string(),
        rel_path: file.rel_path.clone(),
        name: file.name.clone(),
        ext: file.ext.clone(),
        language: file.language.clone(),
        monaco_language: file.monaco_language.clone(),
        lines: file.lines,
        summary_one,
        summary_detail,
        summary_source,
        ai_status,
        ai_error,
        generated_model: ai_model,
        generated_at: ai_generated_at,
        needs_review,
        nodes,
        reading_order,
        pitfalls,
        impact,
        notes,
        glossary,
        symbols,
    }))
}

pub fn load_reading_order(conn: &Connection, file_id: &str) -> Result<Vec<ReadingStep>, String> {
    let mut stmt = conn
        .prepare("SELECT r.position, r.node_id, r.label, COALESCE(n.start_line,0), COALESCE(n.end_line,0) FROM reading_order r LEFT JOIN pseudocode_nodes n ON n.id = r.node_id WHERE r.file_id = ?1 ORDER BY r.position")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(ReadingStep {
                position: row.get::<_, i64>(0)? as usize,
                node_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                label: row.get(2)?,
                start_line: row.get::<_, i64>(3)? as usize,
                end_line: row.get::<_, i64>(4)? as usize,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_pitfalls(conn: &Connection, file_id: &str) -> Result<Vec<Pitfall>, String> {
    let mut stmt = conn
        .prepare("SELECT id, node_id, text, confidence FROM pitfalls WHERE file_id = ?1 ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(Pitfall {
                id: row.get(0)?,
                node_id: row.get(1)?,
                text: row.get(2)?,
                confidence: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_impact(conn: &Connection, file_id: &str) -> Result<Vec<ImpactEdge>, String> {
    let mut stmt = conn
        .prepare("SELECT node_id, target_file, kind FROM impact_edges WHERE file_id = ?1 ORDER BY kind, target_file")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(ImpactEdge {
                node_id: row.get(0)?,
                target_file: row.get(1)?,
                kind: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_glossary_for_file(conn: &Connection, file_id: &str) -> Result<Vec<GlossaryTerm>, String> {
    let mut stmt = conn
        .prepare("SELECT id, term, aliases, meaning, kind, first_file, first_line FROM glossary WHERE first_file = ?1 OR file_id = ?1 ORDER BY term")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![file_id], |row| {
            Ok(GlossaryTerm {
                id: row.get(0)?,
                term: row.get(1)?,
                aliases: row.get(2)?,
                meaning: row.get(3)?,
                kind: row.get(4)?,
                first_file: row.get(5)?,
                first_line: row.get::<_, i64>(6)? as usize,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load_all_glossary(conn: &Connection) -> Result<Vec<GlossaryTerm>, String> {
    let mut stmt = conn
        .prepare("SELECT id, term, aliases, meaning, kind, first_file, first_line FROM glossary ORDER BY term")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(GlossaryTerm {
                id: row.get(0)?,
                term: row.get(1)?,
                aliases: row.get(2)?,
                meaning: row.get(3)?,
                kind: row.get(4)?,
                first_file: row.get(5)?,
                first_line: row.get::<_, i64>(6)? as usize,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn module_key(rel_path: &str) -> String {
    let mut parts: Vec<&str> = rel_path.split('/').collect();
    if parts.is_empty() {
        return "root".into();
    }
    parts.pop();
    if parts.is_empty() {
        return "root".into();
    }
    if parts.first() == Some(&"src") && parts.len() > 1 {
        parts.remove(0);
    }
    if parts.is_empty() {
        return "root".into();
    }
    parts.join("/")
}

pub fn module_zh(key: &str) -> String {
    let last = key.rsplit('/').next().unwrap_or(key);
    let zh = match last.to_lowercase().as_str() {
        "api" => "接口",
        "ui" => "界面",
        "core" => "核心",
        "workers" | "worker" => "后台任务",
        "assets" => "资源",
        "auth" => "认证",
        "tasks" | "task" => "任务",
        "db" | "database" => "数据",
        "tests" | "test" | "__tests__" => "测试",
        "components" => "组件",
        "pages" => "页面",
        "hooks" => "钩子",
        "utils" | "helpers" => "工具",
        "lib" => "核心",
        "config" => "配置",
        "routes" | "router" => "路由",
        "models" => "模型",
        "services" => "服务",
        "store" | "stores" => "状态",
        "styles" => "样式",
        "types" => "类型",
        "src" => "源码",
        "docs" => "文档",
        "scripts" => "脚本",
        "public" => "资源",
        "root" => "根目录",
        _ => "",
    };
    if key == "root" {
        "根目录".into()
    } else if zh.is_empty() {
        last.to_string()
    } else if last == zh {
        zh.to_string()
    } else {
        format!("{} · {}", zh, last)
    }
}

pub fn module_label(key: &str, count: Option<usize>) -> String {
    let base = module_zh(key);
    match count {
        Some(c) => format!("{}（{} 个文件）", base, c),
        None => base,
    }
}

pub fn compute_cycles(conn: &Connection) -> Result<Vec<Vec<String>>, String> {
    let mut stmt = conn
        .prepare("SELECT src, dst FROM deps ORDER BY src, dst")
        .map_err(|e| e.to_string())?;
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    let mut nodes: HashSet<String> = HashSet::new();
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in rows {
        let (s, d) = r.map_err(|e| e.to_string())?;
        nodes.insert(s.clone());
        nodes.insert(d.clone());
        adj.entry(s).or_default().push(d);
    }
    // Tarjan SCC
    struct Tarjan<'a> {
        adj: &'a HashMap<String, Vec<String>>,
        index: usize,
        indices: HashMap<String, usize>,
        low: HashMap<String, usize>,
        on_stack: HashSet<String>,
        stack: Vec<String>,
        sccs: Vec<Vec<String>>,
    }
    impl<'a> Tarjan<'a> {
        fn strong(&mut self, v: &str) {
            self.indices.insert(v.to_string(), self.index);
            self.low.insert(v.to_string(), self.index);
            self.index += 1;
            self.stack.push(v.to_string());
            self.on_stack.insert(v.to_string());
            let neighbors = self.adj.get(v).cloned().unwrap_or_default();
            for w in neighbors {
                if !self.indices.contains_key(&w) {
                    self.strong(&w);
                    let lw = *self.low.get(&w).unwrap_or(&0);
                    let lv = *self.low.get(v).unwrap_or(&0);
                    if lw < lv {
                        self.low.insert(v.to_string(), lw);
                    }
                } else if self.on_stack.contains(&w) {
                    let iw = *self.indices.get(&w).unwrap_or(&0);
                    let lv = *self.low.get(v).unwrap_or(&0);
                    if iw < lv {
                        self.low.insert(v.to_string(), iw);
                    }
                }
            }
            let lv = *self.low.get(v).unwrap_or(&0);
            let iv = *self.indices.get(v).unwrap_or(&0);
            if lv == iv {
                let mut comp = Vec::new();
                while let Some(w) = self.stack.pop() {
                    self.on_stack.remove(&w);
                    comp.push(w.clone());
                    if w == v {
                        break;
                    }
                }
                comp.sort();
                self.sccs.push(comp);
            }
        }
    }
    let mut t = Tarjan {
        adj: &adj,
        index: 0,
        indices: HashMap::new(),
        low: HashMap::new(),
        on_stack: HashSet::new(),
        stack: Vec::new(),
        sccs: Vec::new(),
    };
    let mut ns: Vec<String> = nodes.into_iter().collect();
    ns.sort();
    for n in &ns {
        if !t.indices.contains_key(n) {
            t.strong(n);
        }
    }
    let mut cycles: Vec<Vec<String>> = t
        .sccs
        .into_iter()
        .filter(|c| c.len() > 1 || (c.len() == 1 && adj.get(&c[0]).map(|v| v.contains(&c[0])).unwrap_or(false)))
        .collect();
    cycles.sort();
    Ok(cycles)
}

fn is_graph_language(lang: &str) -> bool {
    matches!(
        lang,
        "TypeScript" | "JavaScript" | "Rust" | "Python" | "Java" | "Go" | "C" | "C++" | "C#"
            | "Ruby" | "PHP" | "Swift" | "Kotlin" | "HTML" | "CSS" | "SCSS" | "Shell" | "Vue"
            | "Svelte"
    )
}

fn is_graph_file(f: &FileEntry) -> bool {
    if f.sensitive || f.binary {
        return false;
    }
    // 排除工具附件目录（.trae/attachments 等非项目源码）
    if f.rel_path.starts_with(".trae/") || f.rel_path.starts_with(".trae\\") {
        return false;
    }
    if is_graph_language(&f.language) {
        return true;
    }
    let lower = f.name.to_lowercase();
    matches!(
        lower.as_str(),
        "cargo.toml" | "cargo.lock" | "package.json" | "package-lock.json" | "tauri.conf.json" | ".gitignore"
    ) || (lower.starts_with("tsconfig") && lower.ends_with(".json"))
        || lower.starts_with("vite.config.")
        || (lower.starts_with("tauri.") && lower.ends_with(".json"))
        || lower.ends_with(".md")
}

pub fn graph_data(conn: &Connection) -> Result<GraphData, String> {
    // 图谱保留代码文件 + 清单/配置 + Markdown 文档；其余素材类 JSON / 纯文本不参与依赖图
    let files: Vec<FileEntry> = load_files(conn)?
        .into_iter()
        .filter(is_graph_file)
        .collect();
    let mut symbols_by_file: HashMap<String, Vec<SymbolInfo>> = HashMap::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        symbols_by_file.insert(f.id.clone(), load_symbols(conn, &f.id)?);
    }
    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut imports_count: HashMap<String, usize> = HashMap::new();
    let mut importers: HashMap<String, usize> = HashMap::new();
    let valid_files: HashSet<String> = files.iter().map(|f| f.id.clone()).collect();
    let mut import_pairs: HashSet<(String, String)> = HashSet::new();
    let mut logic_candidates: Vec<GraphEdge> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT src, dst, kind, origin, reason, prompt_version FROM graph_edges ORDER BY src, dst, kind, origin")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let (src, dst, kind, origin, reason, version) = r.map_err(|e| e.to_string())?;
            if src == dst || !valid_files.contains(&src) || !valid_files.contains(&dst) {
                continue;
            }
            if kind == "import" {
                import_pairs.insert((src.clone(), dst.clone()));
                import_pairs.insert((dst.clone(), src.clone()));
            }
            if origin == "AI" && version != crate::config::PROMPT_VERSION && version != crate::prompts::LOGIC_EDGES_VERSION {
                continue;
            }
            let e = GraphEdge { source: src, target: dst, kind, origin, reason };
            if e.kind == "logic" {
                // 硬过滤旧的「同属 / 同层 / 共同依赖 / 相似」类伪逻辑边
                if ["同属", "同一模块", "同层", "共同依赖", "相似"].iter().any(|w| e.reason.contains(w)) {
                    continue;
                }
                logic_candidates.push(e);
            } else {
                *imports_count.entry(e.source.clone()).or_default() += 1;
                *importers.entry(e.target.clone()).or_default() += 1;
                edges.push(e);
            }
        }
    }
    // 恢复逻辑边：同一对文件只留一条（静态证据优先于 AI），不再因 import 关系丢弃真实交接边
    logic_candidates.sort_by_key(|e| (if e.origin == "AI" { 1 } else { 0 }, e.origin.clone(), e.source.clone(), e.target.clone()));
    let mut logic_seen: HashSet<(String, String)> = HashSet::new();
    for e in logic_candidates {
        let key = if e.source <= e.target {
            (e.source.clone(), e.target.clone())
        } else {
            (e.target.clone(), e.source.clone())
        };
        if logic_seen.insert(key) {
            edges.push(e);
        }
    }
    if edges.is_empty() {
        // 兼容旧缓存：尚未重建 graph_edges 时退回 file_imports
        if let Ok(mut stmt) = conn.prepare("SELECT file_id, resolved, kind FROM file_imports WHERE resolved IS NOT NULL") {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            }) {
                for r in rows.flatten() {
                    let (src, dst, _k) = r;
                    if src == dst {
                        continue;
                    }
                    edges.push(GraphEdge {
                        source: src.clone(),
                        target: dst.clone(),
                        kind: "import".into(),
                        origin: "static".into(),
                        reason: String::new(),
                    });
                    *imports_count.entry(src).or_default() += 1;
                    *importers.entry(dst).or_default() += 1;
                }
            }
        }
    }
    let cycles = compute_cycles(conn)?;
    let mut cycle_count_map: HashMap<String, usize> = HashMap::new();
    for c in &cycles {
        for f in c {
            *cycle_count_map.entry(f.clone()).or_default() += 1;
        }
    }
    let mut group_files: HashMap<String, Vec<String>> = HashMap::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        group_files
            .entry(module_key(&f.rel_path))
            .or_default()
            .push(f.id.clone());
    }
    let mut group_keys: Vec<String> = group_files.keys().cloned().collect();
    group_keys.sort();
    let mut module_summary_map: HashMap<String, String> = HashMap::new();
    {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT module_key, summary FROM module_summaries WHERE prompt_version = ?1 AND summary <> ''",
        ) {
            if let Ok(rows) = stmt.query_map(params![crate::config::PROMPT_VERSION], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) {
                for r in rows.flatten() {
                    module_summary_map.insert(r.0, r.1);
                }
            }
        }
    }
    let groups: Vec<GraphGroup> = group_keys
        .iter()
        .map(|k| {
            let dir_name = k.split('/').last().unwrap_or(k.as_str()).to_string();
            GraphGroup {
                id: k.clone(),
                label: dir_name,
                summary: module_summary_map.get(k).cloned().unwrap_or_default(),
                files: group_files[k].clone(),
            }
        })
        .collect();

    let mut nodes = Vec::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        let key = module_key(&f.rel_path);
        let (summary, exports_count) = {
            // 图谱节点作用：只用文件职责提示词生成的一句话（≤20 字）；未生成时留空（界面保留空格位）
            let role: String = conn
                .query_row(
                    "SELECT role_one FROM files WHERE id = ?1",
                    params![f.id],
                    |r| r.get::<_, String>(0),
                )
                .unwrap_or_default();
            let syms = symbols_by_file.get(&f.id);
            let exported = syms
                .map(|v| v.iter().filter(|s| s.exported).count())
                .unwrap_or(0);
            let role_trim: String = role.trim().chars().take(20).collect();
            (role_trim, exported)
        };
        nodes.push(GraphNode {
            id: f.id.clone(),
            rel_path: f.rel_path.clone(),
            name: f.name.clone(),
            dir: f.dir.clone(),
            module: key.clone(),
            module_label: module_zh(&key),
            summary,
            lines: f.lines,
            language: f.language.clone(),
            exports_count,
            imports_count: *imports_count.get(&f.id).unwrap_or(&0),
            importers_count: *importers.get(&f.id).unwrap_or(&0),
            cycle_count: *cycle_count_map.get(&f.id).unwrap_or(&0),
            in_cycle: cycle_count_map.contains_key(&f.id),
        });
    }
    Ok(GraphData {
        nodes,
        edges,
        groups,
        cycles,
    })
}

pub fn file_detail(conn: &Connection, file_id: &str) -> Result<Option<FileDetail>, String> {
    let file = match get_file(conn, file_id)? {
        Some(f) => f,
        None => return Ok(None),
    };
    let (summary_one, summary_detail, summary_source): (String, String, String) = conn
        .query_row(
            "SELECT summary_one, summary_detail, summary_source FROM files WHERE id = ?1",
            params![file_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    let imports = load_imports(conn, file_id)?;
    let exports = load_exports(conn, file_id)?;
    let symbols = load_symbols(conn, file_id)?;
    let notes = load_notes(conn, file_id)?;
    let mut importers = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT file_id, names_json, line, kind FROM file_imports WHERE resolved = ?1 ORDER BY file_id, line")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![file_id], |row| {
                let names: String = row.get(1)?;
                Ok(ImporterInfo {
                    file_id: row.get(0)?,
                    symbols: serde_json::from_str(&names).unwrap_or_default(),
                    line: row.get::<_, i64>(2)? as usize,
                    kind: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            importers.push(r.map_err(|e| e.to_string())?);
        }
    }
    let cycles = compute_cycles(conn)?;
    let cycle_count_map: HashMap<String, usize> = {
        let mut m = HashMap::new();
        for c in &cycles {
            for f in c {
                *m.entry(f.clone()).or_insert(0) += 1;
            }
        }
        m
    };
    let _ = cycle_count_map;
    let file_cycles: Vec<Vec<String>> = cycles.into_iter().filter(|c| c.contains(&file_id.to_string())).collect();
    let key = module_key(&file.rel_path);
    let reading_order = load_reading_order(conn, file_id)?;
    let pitfalls = load_pitfalls(conn, file_id)?;
    let impact = load_impact(conn, file_id)?;
    let glossary = load_glossary_for_file(conn, file_id)?;
    Ok(Some(FileDetail {
        file,
        module: key.clone(),
        module_label: module_zh(&key),
        summary_one,
        summary_detail,
        summary_source,
        exports,
        imports,
        importers,
        cycles: file_cycles,
        symbols,
        notes_count: notes.len(),
        reading_order,
        pitfalls,
        impact,
        glossary,
    }))
}

pub fn reachable_reverse(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
    let mut rev: HashMap<String, Vec<String>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT src, dst FROM deps").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for r in rows {
        let (s, d) = r.map_err(|e| e.to_string())?;
        rev.entry(d).or_default().push(s);
    }
    Ok(rev)
}

pub fn impact_files(importers: &[String], rev: &HashMap<String, Vec<String>>) -> (Vec<String>, Vec<String>) {
    let mut direct: Vec<String> = importers.to_vec();
    direct.sort();
    direct.dedup();
    let mut indirect: HashSet<String> = HashSet::new();
    let mut q: VecDeque<String> = direct.iter().cloned().collect();
    let direct_set: HashSet<String> = direct.iter().cloned().collect();
    while let Some(cur) = q.pop_front() {
        if let Some(ups) = rev.get(&cur) {
            for u in ups {
                if !direct_set.contains(u) && indirect.insert(u.clone()) {
                    q.push_back(u.clone());
                }
            }
        }
    }
    let mut indirect_vec: Vec<String> = indirect.into_iter().collect();
    indirect_vec.sort();
    (direct, indirect_vec)
}

/// 把导览条目锚定到具体文件/符号上，并确定性补齐「作用、谁调用、依赖谁、关键状态、改动影响、前置概念」，
/// 让完全没接触过项目的人也能直接回答入口 / 数据流 / 影响面 / 状态位置。旧版已生成的导览在读取时也会补齐。
fn enrich_guide(conn: &Connection, steps: &mut [GuideStep]) -> (String, Vec<String>) {
    // 项目级前置概念：术语表前 8 条
    let mut concepts: Vec<String> = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT term, meaning FROM glossary ORDER BY term LIMIT 8") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for (term, meaning) in rows.flatten() {
                let m: String = meaning.chars().take(56).collect();
                concepts.push(format!("{}：{}", term.trim(), m.trim()));
            }
        }
    }
    for s in steps.iter_mut() {
        let (role_one, summary_one, module): (String, String, String) = conn
            .query_row(
                "SELECT role_one, summary_one FROM files WHERE id = ?1",
                params![&s.file_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .map(|(a, b)| (a, b, module_zh(&module_key(&s.rel_path))))
            .unwrap_or_else(|_| (String::new(), String::new(), module_zh(&module_key(&s.rel_path))));
        s.module = module;
        let role = {
            let a = role_one.trim();
            let b = summary_one.trim();
            if !a.is_empty() {
                a.to_string()
            } else if !b.is_empty() {
                b.to_string()
            } else {
                format!("{} 文件", s.file_name)
            }
        };
        s.role = role;
        s.question = match s.symbol.as_deref().map(|x| x.trim()).filter(|x| !x.is_empty()) {
            Some(sym) => format!("「{}」在整体流程里承担什么？", sym),
            None => format!("{} 在项目里负责什么？", s.file_name),
        };
        let mut deps: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT resolved FROM file_imports WHERE file_id = ?1 AND resolved IS NOT NULL AND TRIM(resolved) <> '' ORDER BY resolved LIMIT 8",
        ) {
            if let Ok(rows) = stmt.query_map(params![&s.file_id], |r| r.get::<_, String>(0)) {
                for v in rows.flatten() {
                    if v != s.rel_path {
                        deps.push(v);
                    }
                }
            }
        }
        s.deps = deps;
        let mut callers: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT f.rel_path FROM file_imports fi JOIN files f ON f.id = fi.file_id WHERE fi.resolved = ?1 AND f.id <> ?2 ORDER BY f.rel_path LIMIT 8",
        ) {
            if let Ok(rows) = stmt.query_map(params![&s.rel_path, &s.file_id], |r| r.get::<_, String>(0)) {
                for v in rows.flatten() {
                    callers.push(v);
                }
            }
        }
        s.callers = callers;
        // 状态 / 数据结构：类、接口、类型优先，其次顶层变量
        let mut state_names: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT name, kind FROM symbols WHERE file_id = ?1 AND kind IN ('class','interface','type','enum','struct') ORDER BY start_line LIMIT 6",
        ) {
            if let Ok(rows) = stmt.query_map(params![&s.file_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for (name, kind) in rows.flatten() {
                    let kz = match kind.as_str() {
                        "class" => "类",
                        "interface" => "接口",
                        "type" => "类型",
                        "enum" => "枚举",
                        "struct" => "结构体",
                        other => other,
                    };
                    state_names.push(format!("{}（{}）", name, kz));
                }
            }
        }
        if state_names.is_empty() {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT name FROM symbols WHERE file_id = ?1 AND kind IN ('variable','const') ORDER BY start_line LIMIT 4",
            ) {
                if let Ok(rows) = stmt.query_map(params![&s.file_id], |r| r.get::<_, String>(0)) {
                    for name in rows.flatten() {
                        state_names.push(name);
                    }
                }
            }
        }
        s.state = if state_names.is_empty() {
            "没有显式类型/状态定义；数据随函数入参与外部读写流动".to_string()
        } else {
            format!("关键数据结构/状态：{}", state_names.join("、"))
        };
        s.impact = if s.callers.is_empty() {
            "当前没有其他文件直接引用本文件；改动主要影响本文件内部实现，若它是入口文件则会牵动整条启动流程。".to_string()
        } else {
            format!(
                "改动本文件会直接影响 {} 个直接引用它的文件：{}（位于「{}」模块）。",
                s.callers.len(),
                s.callers.join("、"),
                s.module
            )
        };
        // 本条目涉及的前置概念
        let mut step_concepts: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT term, meaning FROM glossary WHERE file_id = ?1 OR first_file = ?1 ORDER BY term LIMIT 3",
        ) {
            if let Ok(rows) = stmt.query_map(params![&s.file_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for (term, meaning) in rows.flatten() {
                    let m: String = meaning.chars().take(48).collect();
                    step_concepts.push(format!("{}：{}", term.trim(), m.trim()));
                }
            }
        }
        s.concepts = step_concepts;
    }
    let order_reason = {
        let first = steps
            .first()
            .map(|s| s.file_name.clone())
            .unwrap_or_else(|| "入口文件".into());
        let last = steps
            .last()
            .map(|s| s.file_name.clone())
            .unwrap_or_else(|| "核心实现".into());
        format!(
            "按「入口 → 主流程 → 支撑模块」由外向内排列：先读 {} 建立整体印象，再一步步走到 {}；每一步都标注了它依赖谁、谁引用它，读之前先弄清顶部列出的概念。",
            first, last
        )
    };
    (order_reason, concepts)
}

pub fn load_guide(conn: &Connection) -> Result<Option<Guide>, String> {
    let steps_json: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'guide_steps'", [], |r| r.get(0))
        .unwrap_or_default();
    if steps_json.trim().is_empty() {
        return Ok(None);
    }
    let mut steps: Vec<GuideStep> = match serde_json::from_str(&steps_json) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    if steps.is_empty() {
        return Ok(None);
    }
    let (order_reason, concepts) = enrich_guide(conn, &mut steps);
    let summary: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'guide_summary'", [], |r| r.get(0))
        .unwrap_or_default();
    let model: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = 'guide_model'", [], |r| r.get::<_, String>(0))
        .ok();
    let generated_at: Option<i64> = conn
        .query_row("SELECT value FROM meta WHERE key = 'guide_at'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| s.parse::<i64>().ok());
    Ok(Some(Guide {
        summary,
        steps,
        generated_at,
        model,
        order_reason,
        concepts,
    }))
}

pub fn load_roadmap(conn: &Connection) -> Result<Option<Roadmap>, String> {
    let stages_json: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'roadmap_stages'", [], |r| r.get(0))
        .unwrap_or_default();
    if stages_json.trim().is_empty() {
        return Ok(None);
    }
    let stages: Vec<RoadmapStage> = serde_json::from_str(&stages_json).unwrap_or_default();
    let summary: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'roadmap_summary'", [], |r| r.get(0))
        .unwrap_or_default();
    let detail: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'roadmap_detail'", [], |r| r.get(0))
        .unwrap_or_default();
    if summary.trim().is_empty() && stages.is_empty() {
        return Ok(None);
    }
    let model: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = 'roadmap_model'", [], |r| r.get::<_, String>(0))
        .ok();
    let generated_at: Option<i64> = conn
        .query_row("SELECT value FROM meta WHERE key = 'roadmap_at'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| s.parse::<i64>().ok());
    Ok(Some(Roadmap {
        summary,
        detail,
        stages,
        generated_at,
        model,
    }))
}
