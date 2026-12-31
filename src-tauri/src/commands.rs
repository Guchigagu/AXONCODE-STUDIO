use crate::ai;
use crate::config;
use crate::db;
use crate::models::*;
use crate::scan;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

pub struct AppState {
    pub settings: Mutex<Settings>,
    pub scan: Arc<scan::ScanState>,
}

impl AppState {
    pub fn new() -> Self {
        AppState {
            settings: Mutex::new(config::load_settings()),
            scan: Arc::new(scan::ScanState::new()),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

fn read_settings(state: &State<'_, AppState>) -> Settings {
    state.settings.lock().map(|s| s.clone()).unwrap_or_default()
}

fn current_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let s = read_settings(state);
    match s.last_project {
        Some(p) if !p.trim().is_empty() => Ok(config::canonical_root(&PathBuf::from(p))),
        _ => Err("尚未打开项目。".into()),
    }
}

fn resolve_guard(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root_c = root.canonicalize().map_err(|e| format!("项目目录不可访问：{}", e))?;
    let candidate = root.join(rel);
    let cand = candidate.canonicalize().map_err(|e| format!("文件不可访问：{}", e))?;
    if !cand.starts_with(&root_c) {
        return Err("路径超出项目目录，已拒绝访问。".into());
    }
    Ok(cand)
}

fn open_project_db(root: &Path) -> Result<rusqlite::Connection, String> {
    db::open_db(&config::project_db_path(root))
}

#[tauri::command]
pub fn get_providers() -> Vec<ProviderPreset> {
    config::provider_presets()
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    read_settings(&state)
}

#[tauri::command]
pub fn update_settings(state: State<'_, AppState>, settings: Settings) -> Result<Settings, String> {
    config::save_settings(&settings)?;
    if let Ok(mut g) = state.settings.lock() {
        *g = settings.clone();
    }
    Ok(settings)
}

#[tauri::command]
pub fn save_api_key(provider: String, key: String) -> Result<(), String> {
    if key.trim().is_empty() {
        return Err("API Key 不能为空。".into());
    }
    config::save_api_key(&provider, &key)
}

#[tauri::command]
pub fn has_api_key(provider: String) -> bool {
    matches!(config::get_api_key(&provider), Ok(Some(k)) if !k.trim().is_empty())
}

#[tauri::command]
pub fn project_exists(root: String) -> bool {
    PathBuf::from(root).is_dir()
}

#[tauri::command]
pub fn delete_api_key(provider: String) -> Result<(), String> {
    config::delete_api_key(&provider)
}

#[tauri::command]
pub async fn verify_provider(
    provider: String,
    api_key: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    timeout_secs: Option<u64>,
    proxy: Option<String>,
) -> VerifyResult {
    let preset = config::preset_by_id(&provider);
    let base = base_url.unwrap_or_else(|| preset.as_ref().map(|p| p.base_url.clone()).unwrap_or_default());
    let mdl = model.unwrap_or_else(|| preset.as_ref().map(|p| p.default_model.clone()).unwrap_or_default());
    ai::verify_provider(
        &provider,
        api_key.as_deref().unwrap_or(""),
        &base,
        &mdl,
        timeout_secs.unwrap_or(60),
        proxy.as_deref().unwrap_or(""),
    )
    .await
}

#[tauri::command]
pub async fn estimate_project(root: String, ignore_rules: Option<Vec<String>>, has_key: Option<bool>) -> Result<Estimate, String> {
    let rules = ignore_rules.unwrap_or_else(|| Settings::default().ignore_rules);
    let p = PathBuf::from(root);
    if !p.is_dir() {
        return Err("所选路径不是文件夹。".into());
    }
    tauri::async_runtime::spawn_blocking(move || scan::estimate_project(&p, &rules, has_key.unwrap_or(false)))
        .await
        .map_err(|e| format!("估算失败：{}", e))?
}

#[tauri::command]
pub fn open_project(state: State<'_, AppState>, root: String) -> Result<ProjectSnapshot, String> {
    let p = PathBuf::from(&root);
    if !p.is_dir() {
        return Err("所选路径不是文件夹。".into());
    }
    let canonical = p.canonicalize().map_err(|e| format!("无法访问文件夹：{}", e))?;
    let mut settings = read_settings(&state);
    settings.last_project = Some(canonical.to_string_lossy().to_string());
    config::save_settings(&settings)?;
    if let Ok(mut g) = state.settings.lock() {
        *g = settings;
    }
    let scan_status = state.scan.snapshot();
    let db_path = config::project_db_path(&canonical);
    let (files, excluded) = if db_path.exists() {
        match open_project_db(&canonical) {
            Ok(conn) => {
                let files = db::load_files(&conn).unwrap_or_default();
                let excluded: Vec<String> = conn
                    .prepare("SELECT name FROM excluded ORDER BY name")
                    .ok()
                    .and_then(|mut stmt| {
                        stmt.query_map([], |r| r.get::<_, String>(0))
                            .ok()
                            .map(|rows| rows.filter_map(|r| r.ok()).collect())
                    })
                    .unwrap_or_default();
                (files, excluded)
            }
            Err(_) => (Vec::new(), Vec::new()),
        }
    } else {
        (Vec::new(), Vec::new())
    };
    let scanned = !files.is_empty();
    Ok(ProjectSnapshot {
        root: Some(canonical.to_string_lossy().to_string()),
        name: canonical.file_name().map(|s| s.to_string_lossy().to_string()),
        files,
        excluded,
        scanned,
        scan: scan_status,
    })
}

#[tauri::command]
pub fn get_project_snapshot(state: State<'_, AppState>) -> ProjectSnapshot {
    let scan_status = state.scan.snapshot();
    let settings = read_settings(&state);
    let root_opt = settings.last_project.clone();
    if let Some(root) = root_opt {
        let p0 = PathBuf::from(&root);
        if p0.is_dir() {
            let p = config::canonical_root(&p0);
            let canonical_root = p.to_string_lossy().to_string();
            let db_path = config::project_db_path(&p);
            if db_path.exists() {
                if let Ok(conn) = open_project_db(&p) {
                    let files = db::load_files(&conn).unwrap_or_default();
                    let excluded: Vec<String> = conn
                        .prepare("SELECT name FROM excluded ORDER BY name")
                        .ok()
                        .and_then(|mut stmt| {
                            stmt.query_map([], |r| r.get::<_, String>(0))
                                .ok()
                                .map(|rows| rows.filter_map(|r| r.ok()).collect())
                        })
                        .unwrap_or_default();
                    let scanned = !files.is_empty();
                    return ProjectSnapshot {
                        name: p.file_name().map(|s| s.to_string_lossy().to_string()),
                        root: Some(canonical_root),
                        files,
                        excluded,
                        scanned,
                        scan: scan_status,
                    };
                }
            }
            return ProjectSnapshot {
                name: p.file_name().map(|s| s.to_string_lossy().to_string()),
                root: Some(canonical_root),
                files: Vec::new(),
                excluded: Vec::new(),
                scanned: false,
                scan: scan_status,
            };
        }
    }
    ProjectSnapshot {
        root: None,
        name: None,
        files: Vec::new(),
        excluded: Vec::new(),
        scanned: false,
        scan: scan_status,
    }
}

#[tauri::command]
pub fn start_scan(app: AppHandle, state: State<'_, AppState>, root: Option<String>) -> Result<(), String> {
    let settings = read_settings(&state);
    let root_path = match root {
        Some(r) if !r.trim().is_empty() => PathBuf::from(r),
        _ => match &settings.last_project {
            Some(p) => PathBuf::from(p),
            None => return Err("尚未打开项目。".into()),
        },
    };
    if !root_path.is_dir() {
        return Err("项目目录不存在或不可访问。".into());
    }
    let root_canon = root_path.canonicalize().map_err(|e| format!("无法访问项目目录：{}", e))?;
    // 原子闸门：同一时刻只允许一个扫描任务（连点 / 排队残留都不会并行）
    if state.scan.active.swap(true, Ordering::SeqCst) {
        return Err("扫描正在进行中。".into());
    }
    state.scan.cancel.store(false, Ordering::Relaxed);
    state.scan.pause.store(false, Ordering::Relaxed);
    let scan = state.scan.clone();
    let app2 = app.clone();
    let settings_clone = settings.clone();
    {
        let mut g = scan.progress.lock().map_err(|_| "扫描状态不可用".to_string())?;
        *g = ScanProgress {
            running: true,
            paused: false,
            phase: "inventory".into(),
            message: "准备扫描".into(),
            ..Default::default()
        };
        let snapshot = g.clone();
        drop(g);
        let _ = app2.emit("scan-progress", &snapshot);
    }
    tauri::async_runtime::spawn(async move {
        let app_emit = app2.clone();
        let res = scan::run_scan(root_canon, settings_clone, scan.clone(), |p| {
            let _ = app_emit.emit("scan-progress", p);
        })
        .await;
        if let Err(e) = res {
            let mut p = scan.snapshot();
            p.phase = "error".into();
            p.running = false;
            p.paused = false;
            p.error = Some(e.clone());
            p.message = e;
            scan.set(p.clone());
            let _ = app2.emit("scan-progress", &p);
        }
        scan.active.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[tauri::command]
pub fn pause_scan(app: AppHandle, state: State<'_, AppState>, paused: bool) {
    if !state.scan.active.load(Ordering::SeqCst) {
        return;
    }
    state.scan.pause.store(paused, Ordering::Relaxed);
    let mut p = state.scan.snapshot();
    p.paused = paused;
    if !paused {
        p.running = true;
    }
    state.scan.set(p.clone());
    let _ = app.emit("scan-progress", &p);
}

#[tauri::command]
pub fn cancel_scan(app: AppHandle, state: State<'_, AppState>) {
    let was_active = state.scan.active.load(Ordering::SeqCst);
    state.scan.cancel.store(true, Ordering::Relaxed);
    state.scan.pause.store(false, Ordering::Relaxed);
    if !was_active {
        // 没有运行中的任务：直接清回可交互状态，避免残留取消标记影响下次扫描
        state.scan.cancel.store(false, Ordering::Relaxed);
        let mut p = state.scan.snapshot();
        p.phase = "cancelled".into();
        p.running = false;
        p.paused = false;
        p.current_file = None;
        p.message = "扫描已取消".into();
        state.scan.set(p.clone());
        let _ = app.emit("scan-progress", &p);
        return;
    }
    let mut p = state.scan.snapshot();
    p.paused = false;
    p.message = "正在取消".into();
    state.scan.set(p.clone());
    let _ = app.emit("scan-progress", &p);
}

#[tauri::command]
pub fn get_scan_status(state: State<'_, AppState>) -> ScanProgress {
    state.scan.snapshot()
}

#[tauri::command]
pub fn get_files(state: State<'_, AppState>) -> Result<FileList, String> {
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Ok(FileList {
            root: root.to_string_lossy().to_string(),
            name: root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            files: Vec::new(),
            excluded: Vec::new(),
            scanned: false,
        });
    }
    let conn = open_project_db(&root)?;
    let files = db::load_files(&conn)?;
    let excluded: Vec<String> = conn
        .prepare("SELECT name FROM excluded ORDER BY name")
        .ok()
        .and_then(|mut stmt| {
            stmt.query_map([], |r| r.get::<_, String>(0))
                .ok()
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
        })
        .unwrap_or_default();
    let scanned = !files.is_empty();
    Ok(FileList {
        root: root.to_string_lossy().to_string(),
        name: root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        files,
        excluded,
        scanned,
    })
}

#[tauri::command]
pub fn read_file(state: State<'_, AppState>, file_id: String) -> Result<FileContent, String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    let file = db::get_file(&conn, &file_id)?.ok_or_else(|| "文件不在项目索引中。".to_string())?;
    if file.sensitive {
        return Ok(FileContent {
            id: file.id.clone(),
            rel_path: file.rel_path.clone(),
            name: file.name.clone(),
            content: String::new(),
            language: file.language.clone(),
            monaco_language: file.monaco_language.clone(),
            lines: 0,
            large: false,
            sensitive: true,
            binary: false,
            notice: Some("敏感文件：仅标记存在，不读取内容".into()),
        });
    }
    if file.binary {
        return Ok(FileContent {
            id: file.id.clone(),
            rel_path: file.rel_path.clone(),
            name: file.name.clone(),
            content: String::new(),
            language: file.language.clone(),
            monaco_language: file.monaco_language.clone(),
            lines: 0,
            large: file.large,
            sensitive: false,
            binary: true,
            notice: Some("该文件不支持预览".into()),
        });
    }
    let abs = resolve_guard(&root, &file.rel_path)?;
    let bytes = std::fs::read(&abs).map_err(|e| format!("无法读取文件：{}", e))?;
    let content = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
    let lines = content.lines().count();
    Ok(FileContent {
        id: file.id.clone(),
        rel_path: file.rel_path.clone(),
        name: file.name.clone(),
        content,
        language: file.language.clone(),
        monaco_language: file.monaco_language.clone(),
        lines,
        large: file.large,
        sensitive: false,
        binary: false,
        notice: None,
    })
}

#[tauri::command]
pub fn get_pseudocode(state: State<'_, AppState>, file_id: String) -> Result<Option<PseudocodeFile>, String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    db::load_pseudocode(&conn, &file_id)
}

#[tauri::command]
pub fn get_file_detail(state: State<'_, AppState>, file_id: String) -> Result<Option<FileDetail>, String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    db::file_detail(&conn, &file_id)
}

#[tauri::command]
pub fn get_graph(state: State<'_, AppState>) -> Result<GraphData, String> {
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Ok(GraphData {
            nodes: Vec::new(),
            edges: Vec::new(),
            groups: Vec::new(),
            cycles: Vec::new(),
        });
    }
    let conn = open_project_db(&root)?;
    db::graph_data(&conn)
}

#[tauri::command]
pub fn get_glossary(state: State<'_, AppState>) -> Result<Vec<GlossaryTerm>, String> {
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Ok(Vec::new());
    }
    let conn = open_project_db(&root)?;
    db::load_all_glossary(&conn)
}

#[tauri::command]
pub fn save_line_note(state: State<'_, AppState>, file_id: String, line: usize, text: String, tokens: Option<u64>, elapsed_ms: Option<u64>) -> Result<Option<LineNote>, String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    if text.trim().is_empty() {
        conn.execute("DELETE FROM line_notes WHERE file_id=?1 AND line=?2", rusqlite::params![&file_id, line as i64]).ok();
        return Ok(None);
    }
    let file = db::get_file(&conn, &file_id)?.ok_or_else(|| "文件不存在。".to_string())?;
    let abs = resolve_guard(&root, &file.rel_path)?;
    let content = std::fs::read_to_string(&abs).unwrap_or_default().replace("\r\n", "\n");
    let line_text = content.lines().nth(line.saturating_sub(1)).unwrap_or("");
    let chash = &config::sha256_hex(line_text.as_bytes())[..16];
    let now = config::now_ts();
    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM line_notes WHERE file_id=?1 AND line=?2",
            rusqlite::params![&file_id, line as i64],
            |r| r.get(0),
        )
        .ok();
    let id = existing_id.unwrap_or_else(|| {
        format!("lu{}", &config::sha256_hex(format!("{}|{}", file_id, line).as_bytes())[..16])
    });
    conn.execute(
        "INSERT INTO line_notes(id, file_id, line, content_hash, text, source, updated_at, stale, tokens, elapsed_ms) VALUES (?1,?2,?3,?4,?5,'user',?6,0,?7,?8) ON CONFLICT(file_id, line) DO UPDATE SET content_hash=excluded.content_hash, text=excluded.text, source='user', updated_at=excluded.updated_at, stale=0, tokens=excluded.tokens, elapsed_ms=excluded.elapsed_ms",
        rusqlite::params![id, &file_id, line as i64, chash, text.trim(), now, tokens.unwrap_or(0) as i64, elapsed_ms.unwrap_or(0) as i64],
    )
    .map_err(|e| e.to_string())?;
    let notes = db::load_notes(&conn, &file_id)?;
    Ok(notes.into_iter().find(|n| n.line == line))
}

#[tauri::command]
pub fn delete_line_note(state: State<'_, AppState>, file_id: String, line: usize) -> Result<(), String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    conn.execute("DELETE FROM line_notes WHERE file_id=?1 AND line=?2", rusqlite::params![&file_id, line as i64]).ok();
    Ok(())
}

fn require_key(settings: &Settings) -> Result<String, String> {
    match config::get_api_key(&settings.provider) {
        Ok(Some(k)) if !k.trim().is_empty() => Ok(k),
        Ok(_) => Err("尚未配置 API Key，请先在设置中连接模型。".into()),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn explain_line(state: State<'_, AppState>, file_id: String, line: usize) -> Result<ExplainResult, String> {
    let settings = read_settings(&state);
    let key = require_key(&settings)?;
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    ai::explain_range(&settings, &key, &root, &db_path, &file_id, line, line).await
}

#[tauri::command]
pub async fn explain_range(state: State<'_, AppState>, file_id: String, start_line: usize, end_line: usize) -> Result<ExplainResult, String> {
    let settings = read_settings(&state);
    let key = require_key(&settings)?;
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    ai::explain_range(&settings, &key, &root, &db_path, &file_id, start_line, end_line).await
}

#[tauri::command]
pub async fn chat(
    state: State<'_, AppState>,
    messages: Vec<ChatMessage>,
    context: Option<ChatContext>,
) -> Result<ChatResult, String> {
    let settings = read_settings(&state);
    let key = require_key(&settings)?;
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    let ctx = context.unwrap_or_default();
    ai::chat_reply(&settings, &key, &root, &db_path, &messages, &ctx).await
}

#[tauri::command]
pub async fn generate_pseudocode(
    state: State<'_, AppState>,
    file_id: String,
    force: Option<bool>,
) -> Result<GenerateResult, String> {
    let _ = force;
    let settings = read_settings(&state);
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    let file = {
        let conn = open_project_db(&root)?;
        db::get_file(&conn, &file_id)?.ok_or_else(|| "文件不存在。".to_string())?
    };
    let key = match require_key(&settings) {
        Ok(k) => k,
        Err(e) => {
            let conn = open_project_db(&root)?;
            let pseudo = db::load_pseudocode(&conn, &file_id)?.ok_or_else(|| "文件不存在。".to_string())?;
            return Ok(GenerateResult {
                pseudocode: pseudo,
                ok: false,
                error: Some(e),
            });
        }
    };
    let outcome = ai::generate_for_file(&root, &db_path, &settings, &key, &file, None)
        .await
        .map_err(|e| e.message)?;
    let conn = open_project_db(&root)?;
    let pseudo = db::load_pseudocode(&conn, &file_id)?.ok_or_else(|| "文件不存在。".to_string())?;
    Ok(GenerateResult {
        pseudocode: pseudo,
        ok: outcome.ok,
        error: outcome.error,
    })
}

#[tauri::command]
pub fn clear_cache(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    let dir = config::project_cache_dir(&current_root(&state)?);
    let projects_dir = config::data_dir().join("projects");
    let _ = dir;
    if projects_dir.exists() {
        std::fs::remove_dir_all(&projects_dir).map_err(|e| format!("无法清理缓存：{}", e))?;
    }
    let _ = app.emit("scan-progress", ScanProgress::default());
    Ok(true)
}

#[tauri::command]
pub fn get_data_dir() -> String {
    config::data_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub fn get_cycle_files(state: State<'_, AppState>) -> Result<Vec<Vec<String>>, String> {
    let root = current_root(&state)?;
    let conn = open_project_db(&root)?;
    db::compute_cycles(&conn)
}

#[allow(dead_code)]
fn _unused(_: &HashSet<String>) {}

fn provider_base_url(settings: &Settings, store: &ModelStore, provider: &str) -> String {
    if provider.eq_ignore_ascii_case(&settings.provider) && !settings.base_url.trim().is_empty() {
        return settings.base_url.trim().to_string();
    }
    if let Some(u) = store.provider_base_url(provider) {
        return u;
    }
    config::preset_by_id(provider)
        .map(|p| p.base_url)
        .unwrap_or_default()
}

fn find_cache<'a>(store: &'a ModelStore, provider: &str) -> Option<&'a ProviderModelCache> {
    store
        .cache
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(provider))
        .map(|(_, v)| v)
}

fn build_catalog(
    settings: &Settings,
    store: &ModelStore,
    provider: &str,
    fetched_at: Option<i64>,
    stale: bool,
    error: Option<String>,
    models_unavailable: bool,
) -> ModelCatalog {
    let mut models: Vec<ModelEntry> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let cache = find_cache(store, provider);
    let ctx_of = |id: &str| -> Option<u32> {
        store.context_for(provider, id).or_else(|| {
            cache
                .and_then(|c| c.models.iter().find(|m| m.id.eq_ignore_ascii_case(id)))
                .and_then(|m| m.context_length)
        })
    };
    let is_current = |id: &str| -> bool {
        provider.eq_ignore_ascii_case(&settings.provider) && id.eq_ignore_ascii_case(&settings.model)
    };
    for m in store
        .added
        .iter()
        .filter(|m| m.provider.eq_ignore_ascii_case(provider))
    {
        if store.is_removed(provider, &m.id) {
            continue;
        }
        let key = m.id.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        models.push(ModelEntry {
            provider: provider.to_string(),
            id: m.id.clone(),
            context_length: m.context_length.or_else(|| ctx_of(&m.id)),
            manual: m.manual,
            added: true,
            is_current: is_current(&m.id),
        });
    }
    if is_current(&settings.model)
        && !settings.model.trim().is_empty()
        && !seen.contains(&settings.model.to_lowercase())
        && !store.is_removed(provider, &settings.model)
    {
        seen.insert(settings.model.to_lowercase());
        let manual = store
            .added_entry(provider, &settings.model)
            .map(|m| m.manual)
            .unwrap_or(false);
        models.push(ModelEntry {
            provider: provider.to_string(),
            id: settings.model.clone(),
            context_length: ctx_of(&settings.model),
            manual,
            added: true,
            is_current: true,
        });
    }
    if let Some(c) = cache {
        for m in &c.models {
            if store.is_removed(provider, &m.id) {
                continue;
            }
            let key = m.id.to_lowercase();
            if !seen.insert(key) {
                continue;
            }
            models.push(ModelEntry {
                provider: provider.to_string(),
                id: m.id.clone(),
                context_length: m.context_length.or_else(|| ctx_of(&m.id)),
                manual: false,
                added: false,
                is_current: is_current(&m.id),
            });
        }
    }
    ModelCatalog {
        provider: provider.to_string(),
        models,
        fetched_at,
        stale,
        error,
        models_unavailable,
        refresh_interval_secs: config::MODEL_CACHE_TTL_SECS,
    }
}

#[tauri::command]
pub async fn get_model_catalog(
    state: State<'_, AppState>,
    provider: Option<String>,
    refresh: Option<bool>,
) -> Result<ModelCatalog, String> {
    let (settings, provider) = {
        let s = read_settings(&state);
        let pid = provider.unwrap_or_else(|| s.provider.clone());
        (s, pid)
    };
    let store = config::load_model_store();
    let cached = find_cache(&store, &provider).cloned();
    let now = config::now_ts();
    let fresh = cached
        .as_ref()
        .map(|c| now - c.fetched_at < config::MODEL_CACHE_TTL_SECS)
        .unwrap_or(false);
    if !refresh.unwrap_or(false) && fresh {
        return Ok(build_catalog(
            &settings,
            &store,
            &provider,
            cached.map(|c| c.fetched_at),
            false,
            None,
            false,
        ));
    }
    let key_opt = config::get_api_key(&provider)
        .ok()
        .flatten()
        .filter(|k| !k.trim().is_empty());
    let preset = config::preset_by_id(&provider);
    let base = provider_base_url(&settings, &store, &provider);
    let adapter = preset
        .as_ref()
        .map(|p| p.adapter.clone())
        .unwrap_or_else(|| "openai".into());
    let mut error: Option<String> = None;
    let mut unavailable = false;
    if let Some(key) = key_opt {
        if base.trim().is_empty() {
            error = Some("Base URL 为空，请在「添加模型」的高级中填写。".into());
        } else {
            let cfg = ai::ApiConfig {
                provider: provider.clone(),
                adapter,
                base_url: base.trim().trim_end_matches('/').to_string(),
                model: settings.model.clone(),
                api_key: key,
                timeout_secs: settings.timeout_secs.max(5),
                proxy: settings.proxy.trim().to_string(),
                cancel: None,
            };
            match ai::list_models(&cfg).await {
                Ok(list) if !list.is_empty() => {
                    let mut store2 = config::load_model_store();
                    let ts = config::now_ts();
                    store2.cache.insert(
                        provider.clone(),
                        ProviderModelCache {
                            fetched_at: ts,
                            models: list,
                        },
                    );
                    let _ = config::save_model_store(&store2);
                    return Ok(build_catalog(
                        &settings, &store2, &provider, Some(ts), false, None, false,
                    ));
                }
                Ok(_) => {
                    unavailable = true;
                    error = Some("服务商未返回模型列表，可手动输入模型 id 添加。".into());
                }
                Err(e) => {
                    unavailable = matches!(e.kind.as_str(), "unsupported" | "models");
                    error = Some(e.message);
                }
            }
        }
    }
    let store2 = config::load_model_store();
    let cached2 = find_cache(&store2, &provider).cloned();
    let fetched_at = cached2.as_ref().map(|c| c.fetched_at);
    Ok(build_catalog(
        &settings,
        &store2,
        &provider,
        fetched_at,
        cached2.is_some(),
        error,
        unavailable,
    ))
}

#[tauri::command]
pub fn add_models(
    state: State<'_, AppState>,
    provider: String,
    models: Vec<NewModelInput>,
    base_url: Option<String>,
) -> Result<(), String> {
    let settings = read_settings(&state);
    let base_trim = base_url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    let mut store = config::load_model_store();
    if let Some(u) = &base_trim {
        store.base_urls.insert(provider.clone(), u.clone());
    }
    let mut added_any = false;
    for m in models {
        let id = m.id.trim().to_string();
        if id.is_empty() {
            continue;
        }
        added_any = true;
        store.removed.retain(|r| {
            !(r.provider.eq_ignore_ascii_case(&provider) && r.id.eq_ignore_ascii_case(&id))
        });
        if let Some(existing) = store
            .added
            .iter_mut()
            .find(|s| s.provider.eq_ignore_ascii_case(&provider) && s.id.eq_ignore_ascii_case(&id))
        {
            if m.context_length.is_some() {
                existing.context_length = m.context_length;
            }
            if m.manual {
                existing.manual = true;
            }
        } else {
            store.added.push(StoredModel {
                provider: provider.clone(),
                id,
                context_length: m.context_length,
                manual: m.manual,
            });
        }
    }
    if added_any {
        config::save_model_store(&store)?;
        if provider.eq_ignore_ascii_case(&settings.provider) {
            if let Some(u) = base_trim {
                if u != settings.base_url {
                    let mut next = settings.clone();
                    next.base_url = u;
                    config::save_settings(&next)?;
                    if let Ok(mut g) = state.settings.lock() {
                        *g = next;
                    }
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_current_model(
    state: State<'_, AppState>,
    provider: String,
    id: String,
) -> Result<Settings, String> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err("模型 id 不能为空。".into());
    }
    let mut settings = read_settings(&state);
    let preset = config::preset_by_id(&provider);
    let mut store = config::load_model_store();
    let prev_provider = settings.provider.clone();
    let prev_model = settings.model.trim().to_string();
    if !prev_model.is_empty()
        && !(prev_provider.eq_ignore_ascii_case(&provider) && prev_model.eq_ignore_ascii_case(&id))
        && !store.is_removed(&prev_provider, &prev_model)
    {
        if store.added_entry(&prev_provider, &prev_model).is_none() {
            let prev_ctx = store.context_for(&prev_provider, &prev_model);
            store.added.push(StoredModel {
                provider: prev_provider.clone(),
                id: prev_model.clone(),
                context_length: prev_ctx,
                manual: false,
            });
        }
    }
    let existed_ctx = store.context_for(&provider, &id);
    store
        .removed
        .retain(|r| !(r.provider.eq_ignore_ascii_case(&provider) && r.id.eq_ignore_ascii_case(&id)));
    if let Some(existing) = store
        .added
        .iter_mut()
        .find(|s| s.provider.eq_ignore_ascii_case(&provider) && s.id.eq_ignore_ascii_case(&id))
    {
        if existing.context_length.is_none() {
            existing.context_length = existed_ctx;
        }
    } else {
        store.added.push(StoredModel {
            provider: provider.clone(),
            id: id.clone(),
            context_length: existed_ctx,
            manual: false,
        });
    }
    if !provider.eq_ignore_ascii_case(&settings.provider) {
        settings.provider = provider.clone();
        settings.adapter = preset
            .as_ref()
            .map(|p| p.adapter.clone())
            .unwrap_or_else(|| "openai".into());
        settings.base_url = provider_base_url(&settings, &store, &provider);
    } else if settings.base_url.trim().is_empty() {
        settings.base_url = provider_base_url(&settings, &store, &provider);
    }
    settings.model = id;
    config::save_model_store(&store)?;
    config::save_settings(&settings)?;
    if let Ok(mut g) = state.settings.lock() {
        *g = settings.clone();
    }
    Ok(settings)
}

#[tauri::command]
pub fn remove_model(
    state: State<'_, AppState>,
    provider: String,
    id: String,
) -> Result<Settings, String> {
    let mut store = config::load_model_store();
    let mut settings = read_settings(&state);
    let was_current =
        settings.provider.eq_ignore_ascii_case(&provider) && settings.model.eq_ignore_ascii_case(&id);
    store
        .added
        .retain(|m| !(m.provider.eq_ignore_ascii_case(&provider) && m.id.eq_ignore_ascii_case(&id)));
    if !store.is_removed(&provider, &id) {
        store.removed.push(RemovedModel {
            provider: provider.clone(),
            id: id.clone(),
        });
    }
    config::save_model_store(&store)?;
    if was_current {
        let replacement = store
            .added
            .iter()
            .find(|m| {
                m.provider.eq_ignore_ascii_case(&provider) && !store.is_removed(&provider, &m.id)
            })
            .map(|m| m.id.clone())
            .or_else(|| {
                find_cache(&store, &provider).and_then(|c| {
                    c.models
                        .iter()
                        .find(|m| !store.is_removed(&provider, &m.id))
                        .map(|m| m.id.clone())
                })
            })
            .unwrap_or_default();
        settings.model = replacement;
        config::save_settings(&settings)?;
        if let Ok(mut g) = state.settings.lock() {
            *g = settings.clone();
        }
    }
    Ok(settings)
}

#[tauri::command]
pub fn get_roadmap(state: State<'_, AppState>) -> Result<Option<Roadmap>, String> {
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Ok(None);
    }
    let conn = open_project_db(&root)?;
    db::load_roadmap(&conn)
}

#[tauri::command]
pub fn get_guide(state: State<'_, AppState>) -> Result<Option<Guide>, String> {
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Ok(None);
    }
    let conn = open_project_db(&root)?;
    db::load_guide(&conn)
}

#[tauri::command]
pub async fn generate_guide(state: State<'_, AppState>) -> Result<Guide, String> {
    let settings = read_settings(&state);
    let key = require_key(&settings)?;
    let root = current_root(&state)?;
    let db_path = config::project_db_path(&root);
    if !db_path.exists() {
        return Err("尚未扫描当前项目。".into());
    }
    ai::generate_guide(&root, &db_path, &settings, &key, None)
        .await
        .map_err(|e| e.message)?;
    let conn = open_project_db(&root)?;
    db::load_guide(&conn)?.ok_or_else(|| "学习路径生成未通过校验，请重试。".to_string())
}
