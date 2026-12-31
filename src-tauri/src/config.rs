use crate::models::{ModelStore, ProviderPreset, Settings};
use std::fs;
use std::path::{Path, PathBuf};

pub const KEYRING_SERVICE: &str = "AXONCODE STUDIO";
pub use crate::prompts::PROMPT_VERSION;

pub fn data_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("AXONCODE STUDIO");
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        return PathBuf::from(home)
            .join("AppData")
            .join("Local")
            .join("AXONCODE STUDIO");
    }
    std::env::temp_dir().join("AXONCODE STUDIO")
}

pub fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn canonical_root(root: &Path) -> PathBuf {
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

pub fn load_settings() -> Settings {
    let path = config_path();
    let mut s = match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str::<Settings>(&text).unwrap_or_default(),
        Err(_) => Settings::default(),
    };
    // 启动时统一把 last_project 规范化（如 D:\X -> \\?\D:\X），与 open_project/扫描的缓存哈希保持一致，
    // 避免非 canonical 路径启动后按错误哈希找不到缓存而导致文件树为空。
    if let Some(lp) = s.last_project.clone() {
        let p = PathBuf::from(&lp);
        if p.is_dir() {
            let canonical = canonical_root(&p);
            let cs = canonical.to_string_lossy().to_string();
            if cs != lp {
                s.last_project = Some(cs);
                let _ = save_settings(&s);
            }
        }
    }
    s
}

pub fn save_settings(settings: &Settings) -> Result<(), String> {
    let dir = data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录：{}", e))?;
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let path = dir.join("config.json");
    let tmp = dir.join("config.json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("无法写入配置：{}", e))?;
    fs::rename(&tmp, &path).or_else(|_| {
        fs::copy(&tmp, &path)
            .map(|_| ())
            .map_err(|e| format!("无法保存配置：{}", e))
    })?;
    let _ = fs::remove_file(&tmp);
    Ok(())
}

/// 服务商预设：仅名称、Base URL、认证/适配方式与可选默认模型 id；
/// 模型清单与上下文窗口一律来自服务商 `/models` 或用户手动填写。
pub fn provider_presets() -> Vec<ProviderPreset> {
    vec![
        ProviderPreset {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            base_url: "https://api.deepseek.com".into(),
            default_model: "deepseek-chat".into(),
            adapter: "openai".into(),
            key_url: Some("https://platform.deepseek.com/api_keys".into()),
            supports_model_list: true,
            host_hint: "api.deepseek.com".into(),
        },
        ProviderPreset {
            id: "openai".into(),
            name: "OpenAI".into(),
            base_url: "https://api.openai.com/v1".into(),
            default_model: "gpt-4o-mini".into(),
            adapter: "openai".into(),
            key_url: Some("https://platform.openai.com/api-keys".into()),
            supports_model_list: true,
            host_hint: "api.openai.com".into(),
        },
        ProviderPreset {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            base_url: "https://api.anthropic.com".into(),
            default_model: "claude-3-5-haiku-latest".into(),
            adapter: "anthropic".into(),
            key_url: Some("https://console.anthropic.com/settings/keys".into()),
            supports_model_list: true,
            host_hint: "api.anthropic.com".into(),
        },
        ProviderPreset {
            id: "qwen".into(),
            name: "通义千问".into(),
            base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
            default_model: "qwen-plus".into(),
            adapter: "openai".into(),
            key_url: Some("https://bailian.console.aliyun.com/".into()),
            supports_model_list: true,
            host_hint: "dashscope.aliyuncs.com".into(),
        },
        ProviderPreset {
            id: "zhipu".into(),
            name: "智谱 GLM".into(),
            base_url: "https://open.bigmodel.cn/api/paas/v4".into(),
            default_model: "glm-4-flash".into(),
            adapter: "openai".into(),
            key_url: Some("https://open.bigmodel.cn/usercenter/apikeys".into()),
            supports_model_list: true,
            host_hint: "open.bigmodel.cn".into(),
        },
        ProviderPreset {
            id: "moonshot".into(),
            name: "Moonshot".into(),
            base_url: "https://api.moonshot.cn/v1".into(),
            default_model: "moonshot-v1-8k".into(),
            adapter: "openai".into(),
            key_url: Some("https://platform.moonshot.cn/console/api-keys".into()),
            supports_model_list: true,
            host_hint: "api.moonshot.cn".into(),
        },
        ProviderPreset {
            id: "openrouter".into(),
            name: "OpenRouter".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
            default_model: "openai/gpt-4o-mini".into(),
            adapter: "openai".into(),
            key_url: Some("https://openrouter.ai/keys".into()),
            supports_model_list: true,
            host_hint: "openrouter.ai".into(),
        },
        ProviderPreset {
            id: "custom".into(),
            name: "自定义".into(),
            base_url: "".into(),
            default_model: "".into(),
            adapter: "openai".into(),
            key_url: None,
            supports_model_list: true,
            host_hint: "自定义或本地模型（Ollama / LM Studio）".into(),
        },
    ]
}

pub fn preset_by_id(id: &str) -> Option<ProviderPreset> {
    provider_presets().into_iter().find(|p| p.id == id)
}

pub fn adapter_for(provider: &str, settings_adapter: &str) -> String {
    if let Some(p) = preset_by_id(provider) {
        if p.adapter == "anthropic" || provider == "custom" {
            return p.adapter;
        }
    }
    if settings_adapter == "anthropic" {
        "anthropic".into()
    } else {
        "openai".into()
    }
}

pub fn save_api_key(provider: &str, key: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &format!("provider:{}", provider))
        .map_err(|e| format!("无法访问 Windows 凭据管理器：{}", e))?;
    entry
        .set_password(key.trim())
        .map_err(|e| format!("无法写入 Windows 凭据管理器：{}", e))
}

pub fn get_api_key(provider: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &format!("provider:{}", provider))
        .map_err(|e| format!("无法访问 Windows 凭据管理器：{}", e))?;
    match entry.get_password() {
        Ok(pw) => {
            if pw.trim().is_empty() {
                Ok(None)
            } else {
                Ok(Some(pw))
            }
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("无法读取 Windows 凭据管理器：{}", e)),
    }
}

pub fn delete_api_key(provider: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &format!("provider:{}", provider))
        .map_err(|e| format!("无法访问 Windows 凭据管理器：{}", e))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("无法删除凭据：{}", e)),
    }
}

pub fn project_cache_dir(root: &Path) -> PathBuf {
    let mut hasher = sha2::Sha256::new();
    use sha2::Digest;
    // 所有入口统一按 canonical 路径计算缓存目录，非 canonical 路径与 canonical 路径命中同一份缓存
    let normalized = canonical_root(root);
    hasher.update(normalized.to_string_lossy().to_lowercase().as_bytes());
    let digest = hex::encode(hasher.finalize());
    data_dir().join("projects").join(&digest[..16])
}

pub fn project_db_path(root: &Path) -> PathBuf {
    project_cache_dir(root).join("cache.db")
}

pub fn now_ts() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub const MODEL_CACHE_TTL_SECS: i64 = 24 * 3600;

pub fn model_store_path() -> PathBuf {
    data_dir().join("models.json")
}

pub fn load_model_store() -> ModelStore {
    match fs::read_to_string(model_store_path()) {
        Ok(text) => serde_json::from_str::<ModelStore>(&text).unwrap_or_default(),
        Err(_) => ModelStore::default(),
    }
}

pub fn save_model_store(store: &ModelStore) -> Result<(), String> {
    let dir = data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录：{}", e))?;
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    let path = model_store_path();
    let tmp = dir.join("models.json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("无法写入模型记录：{}", e))?;
    fs::rename(&tmp, &path).or_else(|_| {
        fs::copy(&tmp, &path)
            .map(|_| ())
            .map_err(|e| format!("无法保存模型记录：{}", e))
    })?;
    let _ = fs::remove_file(&tmp);
    Ok(())
}

impl ModelStore {
    fn same(a: &str, b: &str) -> bool {
        a.eq_ignore_ascii_case(b)
    }

    pub fn is_removed(&self, provider: &str, id: &str) -> bool {
        self.removed
            .iter()
            .any(|r| Self::same(&r.provider, provider) && Self::same(&r.id, id))
    }

    pub fn added_entry(&self, provider: &str, id: &str) -> Option<&crate::models::StoredModel> {
        self.added
            .iter()
            .find(|m| Self::same(&m.provider, provider) && Self::same(&m.id, id))
    }

    pub fn context_for(&self, provider: &str, id: &str) -> Option<u32> {
        if let Some(m) = self.added_entry(provider, id) {
            if m.context_length.is_some() {
                return m.context_length;
            }
        }
        if let Some(cache) = self
            .cache
            .iter()
            .find(|(k, _)| Self::same(k, provider))
            .map(|(_, v)| v)
        {
            if let Some(m) = cache.models.iter().find(|m| Self::same(&m.id, id)) {
                return m.context_length;
            }
        }
        None
    }

    pub fn provider_base_url(&self, provider: &str) -> Option<String> {
        self.base_urls
            .iter()
            .find(|(k, _)| Self::same(k, provider))
            .map(|(_, v)| v.clone())
            .filter(|v| !v.trim().is_empty())
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::Digest;
    let mut hasher = sha2::Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

pub fn language_for_ext(ext: &str) -> (&'static str, &'static str) {
    match ext.to_lowercase().as_str() {
        "ts" | "mts" | "cts" => ("TypeScript", "typescript"),
        "tsx" => ("TypeScript", "typescript"),
        "js" | "mjs" | "cjs" => ("JavaScript", "javascript"),
        "jsx" => ("JavaScript", "javascript"),
        "json" | "jsonc" => ("JSON", "json"),
        "md" | "mdx" => ("Markdown", "markdown"),
        "py" => ("Python", "python"),
        "rs" => ("Rust", "rust"),
        "go" => ("Go", "go"),
        "java" => ("Java", "java"),
        "css" | "scss" | "less" => ("CSS", "css"),
        "html" | "htm" | "vue" | "svelte" => ("HTML", "html"),
        "xml" | "svg" => ("XML", "xml"),
        "yml" | "yaml" => ("YAML", "yaml"),
        "sql" => ("SQL", "sql"),
        "sh" | "bash" | "zsh" => ("Shell", "shell"),
        "ps1" => ("PowerShell", "powershell"),
        "c" | "h" => ("C", "c"),
        "cpp" | "cc" | "cxx" | "hpp" => ("C++", "cpp"),
        "cs" => ("C#", "csharp"),
        "php" => ("PHP", "php"),
        "rb" => ("Ruby", "ruby"),
        "toml" => ("TOML", "ini"),
        "ini" | "cfg" | "conf" | "properties" => ("INI", "ini"),
        "dockerfile" => ("Dockerfile", "dockerfile"),
        "txt" | "log" => ("纯文本", "plaintext"),
        _ => ("纯文本", "plaintext"),
    }
}

pub fn monaco_language_for(ext: &str, name: &str) -> String {
    if name.eq_ignore_ascii_case("dockerfile") {
        return "dockerfile".into();
    }
    let (_, m) = language_for_ext(ext);
    m.into()
}

pub fn language_from_name(name: &str, ext: &str) -> (&'static str, &'static str) {
    if name.eq_ignore_ascii_case("dockerfile") {
        return ("Dockerfile", "dockerfile");
    }
    language_for_ext(ext)
}

pub fn is_sensitive_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_dsa")
        || lower.starts_with("id_ed25519")
        || lower.starts_with("secrets.")
        || lower.ends_with(".p12")
        || lower.ends_with(".pfx")
        || lower == ".npmrc"
        || lower == ".netrc"
        || lower.contains("service-account")
}

/// 已知非文本资产 / 二进制扩展名：不读内容、不支持预览（如 AliceSoft 的 .sav/.asd/.vsd/.msk）。
pub fn is_unsupported_binary_ext(ext: &str) -> bool {
    matches!(
        ext.to_lowercase().as_str(),
        "sav" | "asd" | "vsd" | "msk"
            | "exe" | "dll" | "so" | "dylib" | "bin" | "dat" | "db" | "sqlite"
            | "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "tga" | "psd"
            | "pdf" | "zip" | "gz" | "7z" | "rar" | "tar" | "xz"
            | "mp3" | "mp4" | "wav" | "ogg" | "flac" | "avi" | "mkv" | "webm"
            | "ttf" | "otf" | "woff" | "woff2" | "eot"
            | "class" | "jar" | "pyc" | "o" | "obj" | "lib" | "a" | "wasm"
    )
}

pub fn is_binary_bytes(data: &[u8]) -> bool {
    if data.is_empty() {
        return false;
    }
    let take = data.len().min(8192);
    if data[..take].contains(&0) {
        return true;
    }
    let mut non_text = 0usize;
    for b in &data[..take] {
        if *b < 9 || (*b > 13 && *b < 32) {
            non_text += 1;
        }
    }
    non_text * 100 / take > 15
}

pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    fn go(p: &[char], t: &[char]) -> bool {
        if p.is_empty() {
            return t.is_empty();
        }
        match p[0] {
            '*' => {
                if go(&p[1..], t) {
                    return true;
                }
                if !t.is_empty() {
                    return go(p, &t[1..]);
                }
                false
            }
            '?' => !t.is_empty() && go(&p[1..], &t[1..]),
            c => !t.is_empty() && t[0].eq_ignore_ascii_case(&c) && go(&p[1..], &t[1..]),
        }
    }
    go(&p, &t)
}

pub fn is_ignored(name: &str, rel_path: &str, rules: &[String]) -> bool {
    if name == ".git" || name == ".axoncode" {
        return true;
    }
    for rule in rules {
        let r = rule.trim();
        if r.is_empty() {
            continue;
        }
        if r.contains('/') || r.contains('\\') {
            let norm = r.replace('\\', "/");
            let path = rel_path.replace('\\', "/");
            if glob_match(&norm, &path) || glob_match(&format!("{}/**", norm.trim_end_matches('/')), &path) {
                return true;
            }
        } else if glob_match(r, name) {
            return true;
        }
    }
    false
}
