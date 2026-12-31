use crate::config::{self, adapter_for, preset_by_id, PROMPT_VERSION};
use crate::db;
use crate::models::*;
use crate::prompts;
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// SQLite 单写者闸门：并发子任务只在提交事务的短临界区内串行写库。
static AI_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 本进程内所有模型调用的 token 累计（扫描开始时由 scan.rs 归零，结束时读取）。
static TOK_PROMPT: AtomicU64 = AtomicU64::new(0);
static TOK_COMPLETION: AtomicU64 = AtomicU64::new(0);
static TOK_CACHED: AtomicU64 = AtomicU64::new(0);
static TOK_MISS: AtomicU64 = AtomicU64::new(0);

pub fn reset_token_usage() {
    TOK_PROMPT.store(0, Ordering::Relaxed);
    TOK_COMPLETION.store(0, Ordering::Relaxed);
    TOK_CACHED.store(0, Ordering::Relaxed);
    TOK_MISS.store(0, Ordering::Relaxed);
}

/// 返回 (输入合计 token, 输出 token, 缓存命中输入 token, 缓存未命中输入 token)。
/// 口径：prompt_tokens / completion_tokens / prompt_cache_hit_tokens / prompt_cache_miss_tokens，
/// 命中与未命中分开累计，输入合计 = 命中 + 未命中。
pub fn token_usage() -> (u64, u64, u64, u64) {
    (
        TOK_PROMPT.load(Ordering::Relaxed),
        TOK_COMPLETION.load(Ordering::Relaxed),
        TOK_CACHED.load(Ordering::Relaxed),
        TOK_MISS.load(Ordering::Relaxed),
    )
}

fn record_usage(prompt: u64, completion: u64, cached: u64, cache_miss: u64) {
    let total = prompt.max(cached + cache_miss);
    TOK_PROMPT.fetch_add(total, Ordering::Relaxed);
    TOK_COMPLETION.fetch_add(completion, Ordering::Relaxed);
    TOK_CACHED.fetch_add(cached.min(total), Ordering::Relaxed);
    TOK_MISS.fetch_add(cache_miss.min(total.saturating_sub(cached.min(total))), Ordering::Relaxed);
}

/// 把服务商原始 usage 字段追加到 logs/ai-usage.log，便于摘要数字回溯核对。
fn append_usage_log(model: &str, usage: &Value) {
    let dir = crate::config::data_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("ai-usage.log");
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let line = format!("{} {} {}\n", ts, model, serde_json::to_string(usage).unwrap_or_default());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = f.write_all(line.as_bytes());
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct UsageTokens {
    prompt_total: u64,
    completion: u64,
    cache_hit: u64,
    cache_miss: u64,
}

/// 解析 OpenAI 兼容 usage：prompt_tokens / completion_tokens /
/// prompt_cache_hit_tokens / prompt_cache_miss_tokens（或 prompt_tokens_details.cached_tokens）。
/// 命中与未命中分开取值；合计 = 命中 + 未命中，禁止把命中数当成总输入。
fn parse_openai_usage(v: &Value) -> UsageTokens {
    let completion = v
        .pointer("/usage/completion_tokens")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let raw_prompt = v.pointer("/usage/prompt_tokens").and_then(|x| x.as_u64());
    let hit_field = v
        .pointer("/usage/prompt_cache_hit_tokens")
        .and_then(|x| x.as_u64())
        .or_else(|| v.pointer("/usage/prompt_tokens_details/cached_tokens").and_then(|x| x.as_u64()))
        .or_else(|| v.pointer("/usage/cache_read_input_tokens").and_then(|x| x.as_u64()));
    let miss_field = v
        .pointer("/usage/prompt_cache_miss_tokens")
        .and_then(|x| x.as_u64());
    let total = raw_prompt.unwrap_or(hit_field.unwrap_or(0).saturating_add(miss_field.unwrap_or(0)));
    let hit = hit_field.unwrap_or_else(|| total.saturating_sub(miss_field.unwrap_or(0)));
    let miss = miss_field.unwrap_or_else(|| total.saturating_sub(hit));
    let prompt_total = total.max(hit.saturating_add(miss));
    UsageTokens {
        prompt_total,
        completion,
        cache_hit: hit.min(prompt_total),
        cache_miss: miss.min(prompt_total),
    }
}

/// 解析 Anthropic usage：input_tokens（未命中输入）+ cache_read_input_tokens（命中）+
/// cache_creation_input_tokens（按标准输入价计费的未命中输入），output_tokens。
fn parse_anthropic_usage(v: &Value) -> UsageTokens {
    let completion = v
        .pointer("/usage/output_tokens")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let input = v.pointer("/usage/input_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
    let creation = v
        .pointer("/usage/cache_creation_input_tokens")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let hit = v
        .pointer("/usage/cache_read_input_tokens")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let miss = input.saturating_add(creation);
    UsageTokens {
        prompt_total: hit.saturating_add(miss),
        completion,
        cache_hit: hit,
        cache_miss: miss,
    }
}

#[derive(Debug, Clone)]
pub struct AiError {
    pub kind: String,
    /// 界面直接展示的一句话结论 + 一句可执行建议（不含原始响应体）。
    pub message: String,
    /// 原始响应体 / 底层错误链，只在「详情」折叠区展示与复制。
    pub detail: Option<String>,
    pub status: Option<u16>,
    pub retryable: bool,
}

impl AiError {
    fn new(kind: &str, message: impl Into<String>, status: Option<u16>, retryable: bool) -> Self {
        AiError {
            kind: kind.into(),
            message: message.into(),
            detail: None,
            status,
            retryable,
        }
    }
    fn with_detail(mut self, detail: impl Into<String>) -> Self {
        let d = detail.into();
        let trimmed = d.trim();
        if !trimmed.is_empty() {
            self.detail = Some(trimmed.chars().take(8000).collect());
        }
        self
    }
}

#[derive(Clone, Debug)]
pub struct ApiConfig {
    pub provider: String,
    pub adapter: String,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    pub timeout_secs: u64,
    pub proxy: String,
    pub cancel: Option<Arc<AtomicBool>>,
}

impl ApiConfig {
    pub fn from_settings(settings: &Settings, key: &str) -> Self {
        ApiConfig {
            provider: settings.provider.clone(),
            adapter: adapter_for(&settings.provider, &settings.adapter),
            base_url: settings.base_url.trim().trim_end_matches('/').to_string(),
            model: settings.model.trim().to_string(),
            api_key: key.trim().to_string(),
            timeout_secs: settings.timeout_secs.max(5),
            proxy: settings.proxy.trim().to_string(),
            cancel: None,
        }
    }
    pub fn with_cancel(mut self, cancel: Option<Arc<AtomicBool>>) -> Self {
        self.cancel = cancel;
        self
    }
}

fn cancel_flag_set(cancel: &Option<Arc<AtomicBool>>) -> bool {
    cancel
        .as_ref()
        .map(|c| c.load(Ordering::Relaxed))
        .unwrap_or(false)
}

fn cancelled_error() -> AiError {
    AiError::new("cancelled", "扫描已取消", None, false)
}

async fn send_cancellable(
    req: reqwest::RequestBuilder,
    cancel: &Option<Arc<AtomicBool>>,
) -> Result<reqwest::Response, AiError> {
    if cancel_flag_set(cancel) {
        return Err(cancelled_error());
    }
    match cancel {
        None => req.send().await.map_err(|e| classify_reqwest(&e)),
        Some(_) => {
            let mut fut = Box::pin(req.send());
            loop {
                if cancel_flag_set(cancel) {
                    return Err(cancelled_error());
                }
                match tokio::time::timeout(Duration::from_millis(100), &mut fut).await {
                    Ok(res) => return res.map_err(|e| classify_reqwest(&e)),
                    Err(_) => {}
                }
            }
        }
    }
}

async fn text_cancellable(
    resp: reqwest::Response,
    cancel: &Option<Arc<AtomicBool>>,
) -> Result<String, AiError> {
    if cancel_flag_set(cancel) {
        return Err(cancelled_error());
    }
    match cancel {
        None => resp.text().await.map_err(|e| classify_reqwest(&e)),
        Some(_) => {
            let mut fut = Box::pin(resp.text());
            loop {
                if cancel_flag_set(cancel) {
                    return Err(cancelled_error());
                }
                match tokio::time::timeout(Duration::from_millis(100), &mut fut).await {
                    Ok(res) => return res.map_err(|e| classify_reqwest(&e)),
                    Err(_) => {}
                }
            }
        }
    }
}

pub struct Completion {
    pub content: String,
    /// 输入合计（缓存命中 + 缓存未命中）
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    /// 输入 token 中命中服务端提示缓存的命中量
    pub cached_tokens: u64,
    /// 输入 token 中未命中缓存的量（按标准输入价计费）
    pub cache_miss_tokens: u64,
}

fn build_client(cfg: &ApiConfig) -> Result<reqwest::Client, AiError> {
    let total = cfg.timeout_secs.max(5);
    // 连接超时固定上限 8s；校验场景由调用方把总超时设为 20s
    let connect = total.min(8).max(1);
    let mut b = reqwest::Client::builder()
        .timeout(Duration::from_secs(total))
        .connect_timeout(Duration::from_secs(connect))
        .user_agent("AXONCODE STUDIO/0.1");
    if !cfg.proxy.is_empty() {
        match reqwest::Proxy::all(&cfg.proxy) {
            Ok(p) => b = b.proxy(p),
            Err(e) => {
                return Err(AiError::new(
                    "config",
                    format!("代理地址无效：{}。请检查设置中的代理格式（如 http://127.0.0.1:7890）。", e),
                    None,
                    false,
                ))
            }
        }
    }
    b.build()
        .map_err(|e| AiError::new("network", format!("无法初始化网络客户端：{}", e), None, false))
}

fn classify_status(status: u16, body: &str, _context: &str) -> AiError {
    let low = body.to_lowercase();
    let (kind, msg, retryable) = match status {
        400 => {
            let hint = if low.contains("model") {
                "模型名不正确，请在「高级」中检查模型名称。"
            } else {
                "请求参数不被服务商接受，请检查服务端地址、模型名与参数设置。"
            };
            ("bad_request", format!("请求被服务商拒绝（HTTP 400）：{}", hint), false)
        }
        401 => (
            "auth",
            "鉴权失败（HTTP 401）：API Key 无效或没有权限，请检查是否复制完整。".to_string(),
            false,
        ),
        402 => (
            "balance",
            "额度不足（HTTP 402）：账户余额不足或额度已用尽，请充值或更换服务商。".to_string(),
            false,
        ),
        403 => (
            "auth",
            "访问被拒绝（HTTP 403）：API Key 没有访问权限，请检查服务商控制台的权限设置。".to_string(),
            false,
        ),
        404 => (
            "bad_request",
            "接口不存在（HTTP 404）：请检查服务端地址是否为该服务商的 OpenAI 兼容接口。".to_string(),
            false,
        ),
        405 => (
            "bad_request",
            "请求方法不被支持（HTTP 405）：请检查服务端地址是否为该服务商的 OpenAI 兼容接口。".to_string(),
            false,
        ),
        408 => (
            "timeout",
            "请求超时（HTTP 408）：服务商未及时响应，请检查网络、代理或稍后重试。".to_string(),
            true,
        ),
        415 => (
            "format",
            "连接被拒绝（HTTP 415）：请求格式不被服务商接受，请检查服务端地址是否为该家的 OpenAI 兼容接口。".to_string(),
            false,
        ),
        429 => (
            "rate_limit",
            "请求被限流（HTTP 429）：请稍后重试，或降低并发与请求频率。".to_string(),
            true,
        ),
        s if (500..600).contains(&s) => (
            "server",
            format!("服务商暂时不可用（HTTP {}）：请稍后重试，或检查服务商状态页。", s),
            true,
        ),
        _ => (
            "bad_request",
            format!("请求失败（HTTP {}）：请检查服务端地址与请求参数。", status),
            false,
        ),
    };
    let mut err = AiError::new(kind, msg, Some(status), retryable);
    if !body.trim().is_empty() {
        err = err.with_detail(format!("HTTP {}\n{}", status, body.trim()));
    }
    err
}

fn error_chain_text(e: &reqwest::Error) -> String {
    let mut text = format!("{}", e);
    let mut src: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(e);
    while let Some(s) = src {
        text.push_str(" | ");
        text.push_str(&s.to_string());
        src = s.source();
    }
    text
}

fn classify_reqwest(e: &reqwest::Error) -> AiError {
    let chain = error_chain_text(e);
    let low = chain.to_lowercase();
    let is_cert = low.contains("certificate")
        || low.contains("unknownissuer")
        || low.contains("handshake")
        || low.contains("tls");
    let (kind, msg, retryable) = if e.is_timeout() {
        (
            "timeout",
            "连接超时：服务商未在限定时间内响应，请检查网络、代理或稍后重试。".to_string(),
            true,
        )
    } else if is_cert {
        (
            "cert",
            "证书校验失败：TLS 证书不被信任或已过期，请检查系统时间、代理证书或网络环境。".to_string(),
            false,
        )
    } else if e.is_connect() {
        (
            "network",
            "网络不可达：无法连接到服务商，请检查网络连接、代理设置或服务端地址。".to_string(),
            true,
        )
    } else {
        (
            "network",
            "网络请求失败：连接被中断或响应异常，请检查网络与代理后重试。".to_string(),
            true,
        )
    };
    AiError::new(kind, msg, None, retryable).with_detail(chain)
}

fn endpoint_openai(base: &str, path: &str) -> String {
    let b = base.trim_end_matches('/');
    format!("{}{}", b, path)
}

fn endpoint_anthropic(base: &str, path: &str) -> String {
    let b = base.trim_end_matches('/');
    if b.ends_with("/v1") {
        format!("{}{}", b, path.trim_start_matches("/v1"))
    } else {
        format!("{}{}", b, path)
    }
}

/// 按设置里的价格表估算费用（美元）。三项价格均未配置时返回 None → 界面显示「无法估算」。
/// 输入 token 分两部分计费：缓存未命中按输入价，缓存命中按缓存价（未配置缓存价则按输入价），
/// 输出按输出价；分别乘各自单价，不拿输入合计乘单价。
pub fn estimate_cost_detailed(
    settings: &Settings,
    prompt: u64,
    completion: u64,
    cached: u64,
    cache_miss: u64,
) -> Option<f64> {
    let pi = settings.price_input_per_m;
    let po = settings.price_output_per_m;
    let pc = settings.price_cache_per_m;
    if pi <= 0.0 && po <= 0.0 && pc <= 0.0 {
        return None;
    }
    if prompt == 0 && completion == 0 && cached == 0 && cache_miss == 0 {
        return None;
    }
    let cache_price = if pc > 0.0 { pc } else { pi };
    let hit = cached.min(prompt.max(cached.saturating_add(cache_miss)));
    let miss = if cache_miss > 0 {
        cache_miss
    } else {
        prompt.saturating_sub(hit)
    };
    Some(
        (miss as f64 / 1_000_000.0) * pi
            + (hit as f64 / 1_000_000.0) * cache_price
            + (completion as f64 / 1_000_000.0) * po,
    )
}

pub fn estimate_cost(model: &str, prompt: u64, completion: u64) -> f64 {
    let m = model.to_lowercase();
    let (pi, po) = if m.contains("deepseek-reasoner") {
        (0.55, 2.19)
    } else if m.contains("deepseek") {
        (0.27, 1.10)
    } else if m.contains("gpt-4o-mini") {
        (0.15, 0.60)
    } else if m.contains("gpt-4o") {
        (2.50, 10.0)
    } else if m.contains("claude") {
        (3.0, 15.0)
    } else {
        (0.50, 1.50)
    };
    (prompt as f64 / 1_000_000.0) * pi + (completion as f64 / 1_000_000.0) * po
}

/// 当前模型的上下文窗口（来自 `/models` 返回或用户手动填写；未知则 None）。
pub fn context_window_for(settings: &Settings) -> Option<u32> {
    config::load_model_store().context_for(&settings.provider, &settings.model)
}

/// 发送前校验：单次请求预算不得超过已知的模型上下文窗口。
pub fn validate_request_budget(settings: &Settings) -> Result<(), String> {
    let budget = settings.request_budget_tokens;
    if budget == 0 {
        return Err("单次请求预算必须大于 0，请在设置中调整。".into());
    }
    if let Some(win) = context_window_for(settings) {
        if budget > win as u64 {
            return Err(format!(
                "单次请求预算 {} tokens 超过当前模型 {} 的上下文窗口 {} tokens，请在设置中调低预算或更换模型。",
                budget, settings.model, win
            ));
        }
    }
    Ok(())
}

/// 统一请求构造：
/// - GET：绝不发送 body、绝不设置 Content-Type，默认带 `Accept: application/json`
/// - POST/PUT：序列化 JSON body 并强制设置唯一的 `Content-Type: application/json`
async fn http_json(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    headers: &[(&str, String)],
    body: Option<&Value>,
    cancel: &Option<Arc<AtomicBool>>,
) -> Result<(u16, String), AiError> {
    let is_get = method == reqwest::Method::GET;
    let mut req = client.request(method.clone(), url);
    let mut has_accept = false;
    for (k, v) in headers {
        let kl = k.to_ascii_lowercase();
        if kl == "content-type" || kl == "content-length" {
            continue;
        }
        if kl == "accept" {
            has_accept = true;
        }
        req = req.header(*k, v);
    }
    if !has_accept {
        req = req.header(reqwest::header::ACCEPT, "application/json");
    }
    if !is_get {
        let payload = body.ok_or_else(|| {
            AiError::new("config", "请求体缺失，无法发送请求。", None, false)
        })?;
        let bytes = serde_json::to_vec(payload).map_err(|e| {
            AiError::new("config", format!("请求体序列化失败：{}", e), None, false)
        })?;
        req = req
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(bytes);
    }
    let resp = send_cancellable(req, cancel).await?;
    let status = resp.status().as_u16();
    let text = text_cancellable(resp, cancel).await?;
    Ok((status, text))
}

fn parse_model_context(item: &Value) -> Option<u32> {
    let candidates = [
        item.get("context_length"),
        item.get("context_window"),
        item.get("max_context_length"),
        item.get("max_input_tokens"),
        item.get("input_token_limit"),
        item.get("context_size"),
        item.get("max_model_len"),
        item.pointer("/top_provider/context_length"),
        item.pointer("/meta/n_ctx_train"),
    ];
    for c in candidates {
        if let Some(n) = c.and_then(|x| x.as_u64()) {
            if n > 0 && n <= u32::MAX as u64 {
                return Some(n as u32);
            }
        }
    }
    None
}

pub async fn list_models(cfg: &ApiConfig) -> Result<Vec<ApiModelInfo>, AiError> {
    let client = build_client(cfg)?;
    let (url, headers) = if cfg.adapter == "anthropic" {
        (
            endpoint_anthropic(&cfg.base_url, "/v1/models?limit=100"),
            vec![
                ("x-api-key", cfg.api_key.clone()),
                ("anthropic-version", "2023-06-01".to_string()),
            ],
        )
    } else {
        (
            endpoint_openai(&cfg.base_url, "/models"),
            vec![("Authorization", format!("Bearer {}", cfg.api_key))],
        )
    };
    // GET 请求：无 body、无 Content-Type，仅鉴权头 + Accept: application/json
    let (status, text) = http_json(&client, reqwest::Method::GET, &url, &headers, None, &cfg.cancel).await?;
    if status == 404 || status == 405 {
        let mut err = AiError::new(
            "unsupported",
            format!("该服务商不支持自动列出模型（HTTP {}），可在「添加模型 → 高级」中手动填写模型 id。", status),
            Some(status),
            false,
        );
        if !text.trim().is_empty() {
            err = err.with_detail(format!("HTTP {}\n{}", status, text.trim()));
        }
        return Err(err);
    }
    if !(200..300).contains(&status) {
        return Err(classify_status(status, &text, "models"));
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| {
        AiError::new("models", "模型列表解析失败：/models 返回格式异常，可手动输入模型 id 添加。", Some(status), false)
            .with_detail(text.clone())
    })?;
    let mut out: Vec<ApiModelInfo> = Vec::new();
    let arr = v
        .get("data")
        .and_then(|d| d.as_array())
        .or_else(|| v.as_array());
    if let Some(arr) = arr {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|x| x.as_str()) {
                let id = id.trim();
                if id.is_empty() {
                    continue;
                }
                out.push(ApiModelInfo {
                    id: id.to_string(),
                    context_length: parse_model_context(item),
                });
            }
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id.eq_ignore_ascii_case(&b.id));
    Ok(out)
}

async fn do_chat(
    cfg: &ApiConfig,
    system: Option<&str>,
    messages: &[ChatMessage],
    max_tokens: u32,
    json_mode: bool,
) -> Result<Completion, AiError> {
    if cfg.api_key.trim().is_empty() {
        return Err(AiError::new("no_key", "尚未配置 API Key，请先在设置中连接模型。", None, false));
    }
    if cfg.model.trim().is_empty() {
        return Err(AiError::new("bad_request", "模型名为空，请在设置或「高级」中填写模型。", None, false));
    }
    let client = build_client(cfg)?;
    let mut json_mode_on = json_mode;
    let mut attempt = 0usize;
    loop {
        attempt += 1;
        let (url, headers, body) = if cfg.adapter == "anthropic" {
            let mut msgs = Vec::new();
            for m in messages {
                let role = if m.role == "assistant" { "assistant" } else { "user" };
                msgs.push(json!({"role": role, "content": m.content}));
            }
            let mut b = json!({
                "model": cfg.model,
                "max_tokens": max_tokens,
                "temperature": 0.15,
                "messages": msgs,
            });
            if let Some(s) = system {
                b["system"] = json!(s);
            }
            (
                endpoint_anthropic(&cfg.base_url, "/v1/messages"),
                vec![
                    ("x-api-key", cfg.api_key.clone()),
                    ("anthropic-version", "2023-06-01".to_string()),
                ],
                b,
            )
        } else {
            let mut msgs = Vec::new();
            if let Some(s) = system {
                msgs.push(json!({"role": "system", "content": s}));
            }
            for m in messages {
                let role = if m.role == "assistant" { "assistant" } else { "user" };
                msgs.push(json!({"role": role, "content": m.content}));
            }
            let mut b = json!({
                "model": cfg.model,
                "messages": msgs,
                "max_tokens": max_tokens,
                "temperature": 0.15,
            });
            if json_mode_on {
                b["response_format"] = json!({"type": "json_object"});
            }
            (
                endpoint_openai(&cfg.base_url, "/chat/completions"),
                vec![("Authorization", format!("Bearer {}", cfg.api_key))],
                b,
            )
        };
        if cancel_flag_set(&cfg.cancel) {
            return Err(cancelled_error());
        }
        let (status, text) = match http_json(
            &client,
            reqwest::Method::POST,
            &url,
            &headers,
            Some(&body),
            &cfg.cancel,
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
                if e.kind == "cancelled" {
                    return Err(e);
                }
                if e.retryable && attempt < 3 {
                    for _ in 0..6 {
                        if cancel_flag_set(&cfg.cancel) {
                            return Err(cancelled_error());
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                    continue;
                }
                return Err(e);
            }
        };
        if cancel_flag_set(&cfg.cancel) {
            return Err(cancelled_error());
        }
        if status == 400 && json_mode_on && cfg.adapter != "anthropic" && text.to_lowercase().contains("response_format") {
            json_mode_on = false;
            continue;
        }
        if !(200..300).contains(&status) {
            let err = classify_status(status, &text, "chat");
            if err.retryable && attempt < 3 {
                for _ in 0..8 {
                    if cancel_flag_set(&cfg.cancel) {
                        return Err(cancelled_error());
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                continue;
            }
            return Err(err);
        }
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| AiError::new("parse", format!("服务商返回了无法解析的内容：{}", e), Some(status), false))?;
        if cfg.adapter == "anthropic" {
            let mut content = String::new();
            if let Some(arr) = v.get("content").and_then(|c| c.as_array()) {
                for item in arr {
                    if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                        if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
                            content.push_str(t);
                        }
                    }
                }
            }
            if let Some(u) = v.get("usage") {
                append_usage_log(&cfg.model, u);
            }
            let u = parse_anthropic_usage(&v);
            record_usage(u.prompt_total, u.completion, u.cache_hit, u.cache_miss);
            return Ok(Completion {
                content,
                prompt_tokens: u.prompt_total,
                completion_tokens: u.completion,
                cached_tokens: u.cache_hit,
                cache_miss_tokens: u.cache_miss,
            });
        }
        let content = v
            .pointer("/choices/0/message/content")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string();
        if content.is_empty() {
            if let Some(reason) = v.pointer("/choices/0/finish_reason").and_then(|r| r.as_str()) {
                if reason == "content_filter" {
                    return Err(AiError::new("parse", "服务商内容过滤拦截了本次输出。", Some(status), false));
                }
            }
        }
        if let Some(u) = v.get("usage") {
            append_usage_log(&cfg.model, u);
        }
        let u = parse_openai_usage(&v);
        record_usage(u.prompt_total, u.completion, u.cache_hit, u.cache_miss);
        return Ok(Completion {
            content,
            prompt_tokens: u.prompt_total,
            completion_tokens: u.completion,
            cached_tokens: u.cache_hit,
            cache_miss_tokens: u.cache_miss,
        });
    }
}

fn build_model_options(
    provider: &str,
    model_override: &str,
    api: &[ApiModelInfo],
    unavailable: bool,
) -> Vec<ModelOption> {
    let store = config::load_model_store();
    let mut options: Vec<ModelOption> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for m in api.iter().take(200) {
        let is_default = !model_override.is_empty() && m.id.eq_ignore_ascii_case(model_override);
        seen.insert(m.id.to_lowercase());
        options.push(ModelOption {
            id: m.id.clone(),
            context_length: m.context_length.or_else(|| store.context_for(provider, &m.id)),
            note: if is_default { "当前模型".into() } else { String::new() },
            json: true,
            default: is_default,
            manual: false,
        });
    }
    if !model_override.is_empty() && !seen.contains(&model_override.to_lowercase()) {
        let stored_manual = store
            .added_entry(provider, model_override)
            .map(|m| m.manual)
            .unwrap_or(true);
        options.insert(
            0,
            ModelOption {
                id: model_override.to_string(),
                context_length: store.context_for(provider, model_override),
                note: "当前模型".into(),
                json: true,
                default: true,
                manual: stored_manual || unavailable,
            },
        );
    }
    if !options.is_empty() && !options.iter().any(|m| m.default) {
        if let Some(first) = options.first_mut() {
            first.default = true;
        }
    }
    options
}

fn error_result(
    provider: &str,
    mdl: &str,
    message: String,
    kind: &str,
    detail: Option<String>,
    models_unavailable: bool,
) -> VerifyResult {
    VerifyResult {
        ok: false,
        latency_ms: 0,
        models: build_model_options(provider, mdl, &[], true),
        models_unavailable,
        message: String::new(),
        error: Some(message),
        error_kind: Some(kind.into()),
        error_detail: detail,
    }
}

/// 最小对话校验：POST /chat/completions（Anthropic 为 /v1/messages），
/// body 固定为 `{"model":<model>,"messages":[{"role":"user","content":"ping"}],"max_tokens":1}`。
/// 用于 `/models` 返回 404/405 时兜底验证 Key 与接口连通性。
async fn ping_provider(cfg: &ApiConfig) -> Result<u64, AiError> {
    let model = cfg.model.trim();
    if model.is_empty() {
        return Err(AiError::new(
            "bad_request",
            "未指定模型：未能获取模型列表，请在「高级」中填写模型 id。",
            None,
            false,
        ));
    }
    let client = build_client(cfg)?;
    let (url, headers, body) = if cfg.adapter == "anthropic" {
        (
            endpoint_anthropic(&cfg.base_url, "/v1/messages"),
            vec![
                ("x-api-key", cfg.api_key.clone()),
                ("anthropic-version", "2023-06-01".to_string()),
            ],
            json!({
                "model": model,
                "messages": [{"role": "user", "content": "ping"}],
                "max_tokens": 1
            }),
        )
    } else {
        (
            endpoint_openai(&cfg.base_url, "/chat/completions"),
            vec![("Authorization", format!("Bearer {}", cfg.api_key))],
            json!({
                "model": model,
                "messages": [{"role": "user", "content": "ping"}],
                "max_tokens": 1
            }),
        )
    };
    let start = Instant::now();
    let (status, text) = http_json(
        &client,
        reqwest::Method::POST,
        &url,
        &headers,
        Some(&body),
        &cfg.cancel,
    )
    .await?;
    if !(200..300).contains(&status) {
        return Err(classify_status(status, &text, "chat"));
    }
    Ok(start.elapsed().as_millis() as u64)
}

pub async fn verify_provider(
    provider_id: &str,
    api_key_input: &str,
    base_url: &str,
    model: &str,
    _timeout_secs: u64,
    proxy: &str,
) -> VerifyResult {
    let preset = preset_by_id(provider_id);
    let adapter = preset
        .as_ref()
        .map(|p| p.adapter.clone())
        .unwrap_or_else(|| "openai".into());
    let base = if base_url.trim().is_empty() {
        preset.as_ref().map(|p| p.base_url.clone()).unwrap_or_default()
    } else {
        base_url.trim().to_string()
    };
    let mdl = if model.trim().is_empty() {
        preset.as_ref().map(|p| p.default_model.clone()).unwrap_or_default()
    } else {
        model.trim().to_string()
    };
    let key = if !api_key_input.trim().is_empty() {
        api_key_input.trim().to_string()
    } else {
        match config::get_api_key(provider_id) {
            Ok(Some(k)) => k,
            Ok(None) => {
                return error_result(provider_id, &mdl, "请先填写 API Key。".into(), "no_key", None, false)
            }
            Err(e) => return error_result(provider_id, &mdl, e, "keyring", None, false),
        }
    };
    if key.trim().is_empty() {
        return error_result(provider_id, &mdl, "请先填写 API Key。".into(), "no_key", None, false);
    }
    if base.trim().is_empty() {
        return error_result(
            provider_id,
            &mdl,
            "Base URL 不能为空（缺少服务端地址）：请在「高级」中填写该服务商的 OpenAI 兼容接口地址。".into(),
            "bad_request",
            None,
            false,
        );
    }
    let cfg = ApiConfig {
        provider: provider_id.to_string(),
        adapter,
        base_url: base.trim_end_matches('/').to_string(),
        model: mdl.trim().to_string(),
        api_key: key,
        // 校验连接：总超时 20s，连接超时 8s（见 build_client）
        timeout_secs: 20,
        proxy: proxy.to_string(),
        cancel: None,
    };
    let mut models_unavailable = false;
    let mut api_models: Vec<ApiModelInfo> = Vec::new();
    match list_models(&cfg).await {
        Ok(list) if !list.is_empty() => {
            api_models = list;
            let mut store = config::load_model_store();
            store.cache.insert(
                provider_id.to_string(),
                ProviderModelCache {
                    fetched_at: config::now_ts(),
                    models: api_models.clone(),
                },
            );
            let _ = config::save_model_store(&store);
        }
        Ok(_) => {
            models_unavailable = true;
        }
        Err(e) => {
            // 只有 401/403 才直接判定 Key 无效；其余错误先尝试最小对话请求兜底校验
            if matches!(e.kind.as_str(), "auth" | "balance") {
                return error_result(provider_id, &mdl, e.message, &e.kind, e.detail, true);
            }
            // 网络不可达 / 证书 / 超时 / 限流 / 服务端错误：再发一次对话请求也无意义，直接返回结论
            if matches!(
                e.kind.as_str(),
                "timeout" | "cert" | "network" | "rate_limit" | "server" | "config"
            ) {
                return error_result(provider_id, &mdl, e.message, &e.kind, e.detail, false);
            }
            // 404/405/415、解析异常等：改用 POST /chat/completions 兜底
            models_unavailable = true;
        }
    }
    let test_model = if cfg.model.trim().is_empty() {
        if let Some(first) = api_models.first() {
            first.id.clone()
        } else if let Some(p) = &preset {
            p.default_model.clone()
        } else {
            String::new()
        }
    } else {
        cfg.model.clone()
    };
    if test_model.trim().is_empty() {
        return error_result(
            provider_id,
            "",
            "未能获取模型列表（HTTP 404/405），且未指定默认模型：请在「高级」中手动填写模型 id 后重试。".into(),
            "bad_request",
            None,
            models_unavailable,
        );
    }
    let cfg = ApiConfig {
        model: test_model.clone(),
        ..cfg
    };
    match ping_provider(&cfg).await {
        Ok(latency) => {
            let models = build_model_options(provider_id, &test_model, &api_models, models_unavailable);
            let msg = if models_unavailable {
                "该服务商不支持自动列出模型，已通过对话接口完成校验；可手动填写模型 id。".to_string()
            } else {
                String::new()
            };
            VerifyResult {
                ok: true,
                latency_ms: latency,
                models,
                models_unavailable,
                message: msg,
                error: None,
                error_kind: None,
                error_detail: None,
            }
        }
        Err(e) => error_result(
            provider_id,
            &test_model,
            e.message,
            &e.kind,
            e.detail,
            models_unavailable,
        ),
    }
}

pub async fn chat_reply(
    settings: &Settings,
    key: &str,
    root: &Path,
    db_path: &Path,
    messages: &[ChatMessage],
    context: &ChatContext,
) -> Result<ChatResult, String> {
    validate_request_budget(settings)?;
    let cfg = ApiConfig::from_settings(settings, key);
    let conn = db::open_db(db_path).map_err(|e| e)?;
    let files = db::load_files(&conn).unwrap_or_default();
    let mut project_lines = String::new();
    for f in files.iter().take(160) {
        let (one, has_ai): (String, String) = conn
            .query_row(
                "SELECT summary_one, ai_status FROM files WHERE id = ?1",
                params![&f.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((String::new(), "none".into()));
        let _ = has_ai;
        if !one.is_empty() {
            project_lines.push_str(&format!("- {}：{}\n", f.rel_path, one));
        } else {
            project_lines.push_str(&format!("- {}（{}）\n", f.rel_path, f.language));
        }
    }
    let mut ctx_block = format!("项目文件列表：\n{}\n", project_lines);
    if let Some(fid) = &context.file_id {
        if let Some(f) = db::get_file(&conn, fid).ok().flatten() {
            if let Ok(content) = std::fs::read_to_string(root.join(&f.rel_path)) {
                let clipped: String = content.chars().take(18000).collect();
                ctx_block.push_str(&format!(
                    "\n当前文件：{}（{} 行，{}）\n<file_content>\n{}\n</file_content>\n",
                    f.rel_path, f.lines, f.language, clipped
                ));
                if let Ok(Some(pseudo)) = db::load_pseudocode(&conn, &f.id) {
                    if !pseudo.summary_one.is_empty() {
                        ctx_block.push_str(&format!("文件一句话职责：{}\n", pseudo.summary_one));
                    }
                    if let Some(sym) = &context.symbol {
                        if let Some(node) = pseudo.nodes.iter().find(|n| n.symbol.as_deref() == Some(sym.as_str()) || n.title == *sym) {
                            ctx_block.push_str(&format!(
                                "当前选中的符号：{}（{}），行范围 L{}–{}，标题：{}\n",
                                node.symbol.clone().unwrap_or_default(),
                                node.symbol_kind.clone().unwrap_or_default(),
                                node.start_line,
                                node.end_line,
                                node.title
                            ));
                        }
                    }
                }
            }
        }
    }
    if let Some(line) = context.line {
        ctx_block.push_str(&format!("当前关注的行：第 {} 行\n", line));
    }
    if !context.attachments.is_empty() {
        ctx_block.push_str("\n用户加入对话的上下文（以下为结构化片段，不是用户提问正文；请结合它们回答）：\n");
        for (i, a) in context.attachments.iter().enumerate() {
            ctx_block.push_str(&format!(
                "\n片段 {}：文件 {} L{}–{}\n",
                i + 1,
                a.rel_path,
                a.start_line,
                a.end_line
            ));
            if let Some(t) = a.title.as_deref() {
                if !t.trim().is_empty() {
                    ctx_block.push_str(&format!("块标题：{}\n", t.trim()));
                }
            }
            if let Some(b) = a.breadcrumb.as_deref() {
                if !b.trim().is_empty() {
                    ctx_block.push_str(&format!("层级路径：{}\n", b.trim()));
                }
            }
            let code: String = a.code.chars().take(8000).collect();
            ctx_block.push_str(&format!("<snippet>\n{}\n</snippet>\n", code));
        }
    }
    let spec = prompts::chat_prompt(&ctx_block);
    let start = Instant::now();
    let (answer, prompt_tokens, completion_tokens) =
        json_field_chat(&cfg, &spec.system, messages, spec.max_tokens, "answer")
            .await
            .map_err(|e| e.message)?;
    let elapsed = start.elapsed().as_millis() as u64;
    Ok(ChatResult {
        content: answer,
        prompt_tokens,
        completion_tokens,
        cost_usd: estimate_cost(&cfg.model, prompt_tokens, completion_tokens),
        elapsed_ms: elapsed,
        model: cfg.model,
    })
}

/// 严格 JSON 字段对话：解析失败自动重试一次，再失败降级为原始文本（若为空则报错）。
async fn json_field_chat(
    cfg: &ApiConfig,
    system: &str,
    base_messages: &[ChatMessage],
    max_tokens: u32,
    field: &str,
) -> Result<(String, u64, u64), AiError> {
    let mut messages: Vec<ChatMessage> = base_messages.to_vec();
    let mut prompt_tokens = 0u64;
    let mut completion_tokens = 0u64;
    let mut last_raw = String::new();
    let mut last_err = String::new();
    for attempt in 0..2 {
        let comp = match do_chat(cfg, Some(system), &messages, max_tokens, true).await {
            Ok(c) => c,
            Err(e) if e.kind == "parse" && attempt == 0 => {
                last_err = e.message;
                continue;
            }
            Err(e) => return Err(e),
        };
        prompt_tokens += comp.prompt_tokens;
        completion_tokens += comp.completion_tokens;
        last_raw = comp.content.clone();
        match extract_json(&comp.content).map(|v| extract_field(&v, field)) {
            Ok(Ok(text)) if !text.trim().is_empty() => {
                return Ok((text.trim().to_string(), prompt_tokens, completion_tokens));
            }
            Ok(Ok(_)) => last_err = format!("字段 {} 为空", field),
            Ok(Err(e)) => last_err = e,
            Err(e) => last_err = e,
        }
        if attempt == 0 {
            let raw_reply: String = comp.content.chars().take(1200).collect();
            if !raw_reply.trim().is_empty() {
                messages.push(ChatMessage {
                    role: "assistant".into(),
                    content: raw_reply,
                });
            }
            messages.push(ChatMessage {
                role: "user".into(),
                content: format!(
                    "上次输出未通过校验：{}。请只输出一个严格合法的 JSON 对象，包含必填字符串字段 {}，不要输出任何解释文字或代码块围栏。",
                    last_err, field
                ),
            });
        }
    }
    let cleaned = strip_fences(&last_raw);
    if !cleaned.is_empty() {
        return Ok((cleaned.to_string(), prompt_tokens, completion_tokens));
    }
    Err(AiError::new(
        "parse",
        format!("模型返回格式无法解析：{}", last_err),
        None,
        false,
    ))
}

fn strip_fences(text: &str) -> &str {
    let trimmed = text.trim();
    if trimmed.starts_with("```") {
        let after = trimmed
            .trim_start_matches("```json")
            .trim_start_matches("```JSON")
            .trim_start_matches("```")
            .trim();
        after.trim_end_matches("```").trim()
    } else {
        trimmed
    }
}

fn extract_field(v: &Value, field: &str) -> Result<String, String> {
    match v.get(field) {
        Some(Value::String(s)) => Ok(s.clone()),
        Some(_) => Err(format!("字段 {} 不是字符串", field)),
        None => Err(format!("缺少字段 {}", field)),
    }
}

pub async fn explain_range(
    settings: &Settings,
    key: &str,
    root: &Path,
    db_path: &Path,
    file_id: &str,
    start_line: usize,
    end_line: usize,
) -> Result<ExplainResult, String> {
    validate_request_budget(settings)?;
    let cfg = ApiConfig::from_settings(settings, key);
    let conn = db::open_db(db_path)?;
    let file = db::get_file(&conn, file_id)?.ok_or_else(|| "文件不存在或已被移除。".to_string())?;
    if file.sensitive {
        return Err("敏感文件不读取内容，无法解释。".into());
    }
    let content = std::fs::read_to_string(root.join(&file.rel_path))
        .map_err(|e| format!("无法读取文件：{}", e))?
        .replace("\r\n", "\n");
    let lines: Vec<&str> = content.lines().collect();
    let total = lines.len().max(1);
    let s = start_line.max(1).min(total);
    let e = end_line.max(s).min(total);
    let is_range = e > s;
    let pad = if is_range { 3 } else { 11 };
    let cs = s.saturating_sub(pad).max(1);
    let ce = (e + pad).min(total);
    let mut numbered = String::new();
    for i in cs..=ce {
        let mark = if i >= s && i <= e { ">" } else { " " };
        numbered.push_str(&format!("{} {:>4} | {}\n", mark, i, lines.get(i - 1).copied().unwrap_or("")));
    }
    let spec = prompts::line_explain_prompt(
        is_range,
        &file.rel_path,
        &file.language,
        s,
        e,
        &numbered,
    );
    let msgs = vec![ChatMessage {
        role: "user".into(),
        content: spec.render_user(),
    }];
    let start = Instant::now();
    let (explanation, prompt_tokens, completion_tokens) =
        json_field_chat(&cfg, &spec.system, &msgs, spec.max_tokens, "explanation")
            .await
            .map_err(|e| e.message)?;
    let elapsed = start.elapsed().as_millis() as u64;
    Ok(ExplainResult {
        text: explanation,
        context_start: cs,
        context_end: ce,
        start_line: s,
        end_line: e,
        prompt_tokens,
        completion_tokens,
        cost_usd: estimate_cost(&cfg.model, prompt_tokens, completion_tokens),
        elapsed_ms: elapsed,
        model: cfg.model,
    })
}

/// 括号补齐修复：自动闭合未结束的字符串、补齐缺失的 `}` / `]`，去掉末尾多余逗号。
fn repair_json_text(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() || !s.starts_with('{') {
        return None;
    }
    let mut out = String::with_capacity(s.len() + 8);
    let mut stack: Vec<char> = Vec::new();
    let mut in_str = false;
    let mut esc = false;
    for ch in s.chars() {
        out.push(ch);
        if in_str {
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
        } else {
            match ch {
                '"' => in_str = true,
                '{' => stack.push('}'),
                '[' => stack.push(']'),
                '}' | ']' => {
                    stack.pop();
                }
                _ => {}
            }
        }
    }
    if in_str {
        out.push('"');
    }
    // 截断在尾逗号 / 冒号（键已写出但值没开始）时，回退到上一个分隔符，保证补齐后仍是合法对象
    loop {
        while out.ends_with(|c: char| c.is_whitespace()) {
            out.pop();
        }
        if out.ends_with(',') {
            out.pop();
            continue;
        }
        if out.ends_with(':') {
            let mut cut: Option<usize> = None;
            let mut q = false;
            let mut e = false;
            for (i, ch) in out.char_indices() {
                if q {
                    if e {
                        e = false;
                    } else if ch == '\\' {
                        e = true;
                    } else if ch == '"' {
                        q = false;
                    }
                } else if ch == '"' {
                    q = true;
                } else if ch == ',' || ch == '{' || ch == '[' {
                    cut = Some(if ch == ',' { i } else { i + ch.len_utf8() });
                }
            }
            if let Some(c) = cut {
                out.truncate(c);
                continue;
            }
        }
        break;
    }
    while let Some(close) = stack.pop() {
        out.push(close);
    }
    Some(out)
}

fn try_parse_object(text: &str) -> Option<Value> {
    // 直接解析；失败时去掉对象/数组尾部的逗号再试一次
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        if v.is_object() {
            return Some(v);
        }
    }
    let mut cleaned = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_str = false;
    let mut esc = false;
    while let Some(ch) = chars.next() {
        if in_str {
            cleaned.push(ch);
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
        } else if ch == '"' {
            in_str = true;
            cleaned.push(ch);
        } else if ch == ',' {
            let mut look = chars.clone();
            while let Some(&n) = look.peek() {
                if n.is_whitespace() {
                    look.next();
                } else {
                    break;
                }
            }
            if matches!(look.peek(), Some('}') | Some(']')) {
                // 跳过尾逗号
            } else {
                cleaned.push(ch);
            }
        } else {
            cleaned.push(ch);
        }
    }
    if let Ok(v) = serde_json::from_str::<Value>(&cleaned) {
        if v.is_object() {
            return Some(v);
        }
    }
    None
}

fn extract_json(text: &str) -> Result<Value, String> {
    let trimmed = text.trim();
    let cleaned = if trimmed.starts_with("```") {
        let after = trimmed.trim_start_matches("```json").trim_start_matches("```").trim();
        after.trim_end_matches("```").trim()
    } else {
        trimmed
    };
    if let Some(v) = try_parse_object(cleaned) {
        return Ok(v);
    }
    let start = cleaned.find('{');
    let end = cleaned.rfind('}');
    if let (Some(s), Some(e)) = (start, end) {
        if e > s {
            let sub = &cleaned[s..=e];
            if let Some(v) = try_parse_object(sub) {
                return Ok(v);
            }
        }
    }
    // 括号补齐修复：截断 / 缺右括号 / 未闭合字符串都能救回。
    // 注意必须从第一个 `{` 一直到文本末尾（不能截到最后一个 `}`，否则截断的中间对象会整段丢失）。
    let cand = match start {
        Some(s) => &cleaned[s..],
        None => cleaned,
    };
    if let Some(repaired) = repair_json_text(cand) {
        if let Some(v) = try_parse_object(&repaired) {
            return Ok(v);
        }
    }
    Err(format!("返回内容不是有效 JSON：{}", cleaned.chars().take(120).collect::<String>()))
}

struct ValidatedPseudo {
    summary_one: String,
    role_one: String,
    summary_detail: String,
    nodes: Vec<ValidatedNode>,
    symbols: Vec<ValidatedSymbol>,
    reading_order: Vec<String>,
    pitfalls: Vec<ValidatedPitfall>,
    glossary: Vec<ValidatedGlossary>,
    line_notes: Vec<(usize, String)>,
}

struct ValidatedNode {
    id: String,
    title: String,
    summary: String,
    confidence: String,
    why: String,
    gotcha: String,
}

/// v3 块注解（含 merge 判定：merge=true 的块不显示为方框，代码并入父块）。
struct BlockAnnotation {
    id: String,
    merged: bool,
    title: String,
    summary: String,
    why: String,
    gotcha: String,
}

struct ValidatedSymbol {
    id: String,
    role: String,
    details: String,
    io: String,
    side_effects: String,
    upstream: String,
    downstream: String,
    failure_modes: String,
    class_role: String,
    class_fields: String,
    class_inheritance: String,
    class_layer: String,
    confidence: String,
}

struct ValidatedPitfall {
    node_id: Option<String>,
    text: String,
    confidence: String,
}

struct ValidatedGlossary {
    term: String,
    aliases: String,
    meaning: String,
    kind: String,
    first_line: usize,
}

fn str_of(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn confidence_of(v: &Value) -> String {
    match str_of(v, "confidence").to_lowercase().as_str() {
        "high" => "high".into(),
        "low" => "low".into(),
        _ => "medium".into(),
    }
}

fn validate_response(
    value: &Value,
    pseudo: &PseudocodeFile,
    candidates: &HashSet<usize>,
    file_lines: usize,
) -> Result<ValidatedPseudo, String> {
    // static chunk invariants
    let mut by_id: HashMap<&str, &PseudoNode> = HashMap::new();
    for n in &pseudo.nodes {
        if n.start_line < 1 || n.end_line < n.start_line || n.end_line > file_lines.max(1) {
            return Err(format!("静态切块行号越界：节点 {} 的 L{}–{}", n.id, n.start_line, n.end_line));
        }
        by_id.insert(n.id.as_str(), n);
    }
    let mut children: HashMap<Option<&str>, Vec<&PseudoNode>> = HashMap::new();
    for n in &pseudo.nodes {
        if let Some(pid) = n.parent_id.as_deref() {
            if let Some(p) = by_id.get(pid) {
                if n.start_line < p.start_line || n.end_line > p.end_line {
                    return Err(format!("静态切块越界：子块 {} 超出父块 {}", n.id, pid));
                }
                if let (Some(ps), Some(pe), Some(cs), Some(ce)) =
                    (p.char_start, p.char_end, n.char_start, n.char_end)
                {
                    if cs < ps || ce > pe {
                        return Err(format!("静态结构块越界：子块 {} 超出父块 {}", n.id, pid));
                    }
                }
            }
        }
        // 未注解叶子块不参与渲染，其行区间会并入相邻可见兄弟块，
        // 因此只对可见（annotated）兄弟检查重叠，否则会误判为静态切块重叠。
        if n.kind != "file" && !n.annotated {
            continue;
        }
        children.entry(n.parent_id.as_deref()).or_default().push(n);
    }
    for (_, mut sibs) in children {
        sibs.sort_by_key(|n| (n.char_start.unwrap_or(0), n.start_line, n.end_line));
        for w in sibs.windows(2) {
            if let (Some(ae), Some(bs)) = (w[0].char_end, w[1].char_start) {
                if bs < ae && w[0].char_start.is_some() && w[1].char_start.is_some() {
                    return Err(format!("静态结构块重叠：{} 与 {}", w[0].id, w[1].id));
                }
            } else if w[1].start_line < w[0].end_line {
                return Err(format!("静态切块重叠：{} 与 {}", w[0].id, w[1].id));
            }
        }
    }

    let annotated_ids: HashSet<&str> = pseudo
        .nodes
        .iter()
        .filter(|n| n.annotated)
        .map(|n| n.id.as_str())
        .collect();
    let symbol_ids: HashSet<&str> = pseudo
        .nodes
        .iter()
        .filter(|n| n.kind == "symbol")
        .map(|n| n.id.as_str())
        .collect();

    let summary = value
        .get("summary")
        .and_then(|s| s.as_object())
        .ok_or_else(|| "缺少 summary 对象".to_string())?;
    let summary_one = summary
        .get("one_line")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if summary_one.is_empty() {
        return Err("summary.one_line 不能为空".into());
    }
    if has_english_sentence(&summary_one) {
        return Err("summary.one_line 出现了完整英文句子，请改用中文描述（标识符与技术名词可保留英文）".into());
    }
    let one_len = summary_one.chars().count();
    if one_len < 60 || one_len > 320 {
        return Err(format!(
            "summary.one_line 需为 2–5 句、60–300 字的完整说明（当前 {} 字）",
            one_len
        ));
    }
    if summary_one.contains("个符号")
        || summary_one.contains("包含 ") && summary_one.contains('、')
        || (summary_one.starts_with("定义 ") && summary_one.contains('、'))
        || summary_one.contains("等 ") && summary_one.contains(" 项")
    {
        return Err("summary.one_line 不能是符号清单或「等 N 项」式罗列，需改成可读的中文说明".into());
    }
    let role_raw = summary
        .get("role")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if role_raw.is_empty() {
        return Err("summary.role 不能为空（需给出一句话文件作用，≤20 字）".into());
    }
    if role_raw.starts_with("定义 ") || role_raw.starts_with("定义") && role_raw.contains('、') {
        return Err("summary.role 不能是符号声明或导出名罗列，需说明文件作用".into());
    }
    if has_english_sentence(&role_raw) {
        return Err("summary.role 出现了完整英文句子，请改用中文描述".into());
    }
    let role_one: String = role_raw.chars().take(20).collect();
    let summary_detail = summary
        .get("detail")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let nodes_arr = value
        .get("nodes")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "缺少 nodes 数组".to_string())?;
    let mut vnodes: Vec<ValidatedNode> = Vec::new();
    let mut seen_node_ids: HashSet<String> = HashSet::new();
    for item in nodes_arr {
        let id = str_of(item, "id");
        if id.is_empty() {
            return Err("nodes 中存在缺少 id 的项".into());
        }
        if !annotated_ids.contains(id.as_str()) {
            return Err(format!("nodes 中出现未知节点 id：{}", id));
        }
        if !seen_node_ids.insert(id.clone()) {
            return Err(format!("nodes 中节点 id 重复：{}", id));
        }
        if let Some(sn) = item.get("start_line").and_then(|x| x.as_u64()) {
            let expected = by_id.get(id.as_str()).map(|n| n.start_line).unwrap_or(0);
            if sn as usize != expected {
                return Err(format!("节点 {} 的行号被修改", id));
            }
        }
        if let Some(en) = item.get("end_line").and_then(|x| x.as_u64()) {
            let expected = by_id.get(id.as_str()).map(|n| n.end_line).unwrap_or(0);
            if en as usize != expected {
                return Err(format!("节点 {} 的行号被修改", id));
            }
        }
        let title = str_of(item, "title");
        if title.is_empty() {
            return Err(format!("节点 {} 的标题为空", id));
        }
        if title.contains('/') || title.contains('\\') || title.ends_with('›') {
            return Err(format!("节点 {} 的标题包含路径符号或尾随斜杠：{}", id, title));
        }
        vnodes.push(ValidatedNode {
            id,
            title,
            summary: str_of(item, "summary"),
            confidence: confidence_of(item),
            why: String::new(),
            gotcha: String::new(),
        });
    }
    for aid in &annotated_ids {
        if !seen_node_ids.contains(*aid) {
            return Err(format!("nodes 缺少节点 id：{}", aid));
        }
    }

    let mut vsymbols: Vec<ValidatedSymbol> = Vec::new();
    if let Some(arr) = value.get("symbols").and_then(|x| x.as_array()) {
        let mut seen_sym: HashSet<String> = HashSet::new();
        for item in arr {
            let id = str_of(item, "id");
            if id.is_empty() {
                continue;
            }
            if !symbol_ids.contains(id.as_str()) {
                // 模型偶尔把普通块节点 id 填进 symbols：已知节点忽略该项，完全不存在的 id 仍判失败。
                if annotated_ids.contains(id.as_str()) {
                    continue;
                }
                return Err(format!("symbols 中出现未知符号 id：{}", id));
            }
            if !seen_sym.insert(id.clone()) {
                return Err(format!("symbols 中 id 重复：{}", id));
            }
            if let Some(sn) = item.get("start_line").and_then(|x| x.as_u64()) {
                let expected = by_id.get(id.as_str()).map(|n| n.start_line).unwrap_or(0);
                if sn as usize != expected {
                    return Err(format!("符号 {} 的行号被修改", id));
                }
            }
            vsymbols.push(ValidatedSymbol {
                id,
                role: str_of(item, "role"),
                details: str_of(item, "details"),
                io: str_of(item, "io"),
                side_effects: str_of(item, "side_effects"),
                upstream: str_of(item, "upstream"),
                downstream: str_of(item, "downstream"),
                failure_modes: str_of(item, "failure_modes"),
                class_role: str_of(item, "class_role"),
                class_fields: str_of(item, "class_fields"),
                class_inheritance: str_of(item, "class_inheritance"),
                class_layer: str_of(item, "class_layer"),
                confidence: confidence_of(item),
            });
        }
    }

    let mut reading_order: Vec<String> = Vec::new();
    if let Some(arr) = value.get("reading_order").and_then(|x| x.as_array()) {
        for item in arr {
            if let Some(id) = item.as_str() {
                if !symbol_ids.contains(id) {
                    return Err(format!("reading_order 中出现未知符号 id：{}", id));
                }
                if !reading_order.iter().any(|x| x == id) {
                    reading_order.push(id.to_string());
                }
            } else if let Some(obj) = item.as_object() {
                if let Some(id) = obj.get("id").and_then(|x| x.as_str()) {
                    if !symbol_ids.contains(id) {
                        return Err(format!("reading_order 中出现未知符号 id：{}", id));
                    }
                    reading_order.push(id.to_string());
                }
            }
        }
        reading_order.truncate(10);
    }

    let mut pitfalls: Vec<ValidatedPitfall> = Vec::new();
    if let Some(arr) = value.get("pitfalls").and_then(|x| x.as_array()) {
        for item in arr {
            let text = str_of(item, "text");
            if text.is_empty() {
                continue;
            }
            let nid = str_of(item, "node_id");
            let node_id = if nid.is_empty() {
                None
            } else if by_id.contains_key(nid.as_str()) || nid == "file" {
                Some(nid)
            } else {
                return Err(format!("pitfalls 中出现未知节点 id：{}", nid));
            };
            pitfalls.push(ValidatedPitfall {
                node_id,
                text,
                confidence: confidence_of(item),
            });
            if pitfalls.len() >= 8 {
                break;
            }
        }
    }

    let mut glossary: Vec<ValidatedGlossary> = Vec::new();
    if let Some(arr) = value.get("glossary").and_then(|x| x.as_array()) {
        for item in arr {
            let term = str_of(item, "term");
            if term.is_empty() {
                continue;
            }
            let fl = item.get("first_line").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            if fl > file_lines {
                return Err(format!("glossary 中 {} 的 first_line 越界：{}", term, fl));
            }
            let kind = match str_of(item, "kind").as_str() {
                "synonym" => "synonym",
                "polysemy" => "polysemy",
                _ => "term",
            };
            glossary.push(ValidatedGlossary {
                term,
                aliases: str_of(item, "aliases"),
                meaning: str_of(item, "meaning"),
                kind: kind.into(),
                first_line: fl,
            });
            if glossary.len() >= 30 {
                break;
            }
        }
    }

    // 逐行注解功能已移除：即使旧模型返回 line_notes 也一律忽略，不写入数据库、不再消耗这部分 token
    let line_notes: Vec<(usize, String)> = Vec::new();

    Ok(ValidatedPseudo {
        summary_one,
        role_one,
        summary_detail,
        nodes: vnodes,
        symbols: vsymbols,
        reading_order,
        pitfalls,
        glossary,
        line_notes,
    })
}

/// v3 禁止词（B4）：出现即整块重写。
const B4_FORBIDDEN_WORDS: &[&str] = &[
    "处理", "操作", "相关", "逻辑", "功能", "进行", "一些", "若干", "各种",
];

/// 禁止短语/反例（B1/B2/反例清单）。
const BANNED_ANNOTATION_PHRASES: &[&str] = &[
    "执行操作",
    "处理数据",
    "准备变量",
    "初始化变量",
    "返回结果",
    "循环处理",
    "条件判断",
    "执行一组操作",
    "处理逻辑",
    "操作数据",
    "执行逻辑",
    "处理输入",
    "处理结果",
    "执行代码",
    "进行判断",
    "遍历数据",
    "循环遍历",
    "switch 分支",
    "按 kind 分支",
    "这里使用了一个",
    "这里使用了",
    "for 循环",
    "while 循环",
    "if 语句",
    "switch 语句",
    // 08:11 截图反例：模板化/空转说明，命中即重写或隐藏
    "完成当前代码步骤",
    "返回当前步骤结果",
    "按条件返回对应结果",
    "按取值返回对应结果",
    "遍历集合逐项累积",
    "完成当前步骤",
    "属于某个范围",
    "属于该范围",
    "是某段配置",
    "属于某段配置",
    "属于某个配置",
    "用于实现功能",
    "用于实现该功能",
    "用于实现这个功能",
    // 09:43 截图反例：功能分类 / 概括式空转说明
    "负责处理",
    "负责实现",
    "设置相关样式",
    "包含若干配置",
    "包含多个配置",
    "定义了一组",
    "用于存储配置",
    "用于保存配置",
    "用于展示数据",
    "用于渲染界面",
];

/// B3 开头禁用词 + 反例中的「调用 X / 判断 X」这类复述。
const B3_BAD_TITLE_PREFIXES: &[&str] = &[
    "这段代码", "该函数", "此方法", "用于", "主要是", "调用 ", "判断 ", "循环", "初始化", "准备",
    "执行", "处理", "返回结果",
];

const B3_BAD_SUMMARY_PREFIXES: &[&str] = &["这段代码", "该函数", "此方法", "用于", "主要是"];

fn cjk_count(s: &str) -> usize {
    s.chars()
        .filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c))
        .count()
}

/// 描述句里出现完整英文句子（3 个以上英文单词成句，且以英文句号结尾）才判失败；
/// 标识符 / 技术名词 / 英文短语夹在中文里允许。
fn has_english_sentence(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let n = bytes.len();
    while i < n {
        // 找候选英文句子片段：连续 [A-Za-z0-9_' -] 与空白
        if !bytes[i].is_ascii_alphabetic() {
            i += 1;
            continue;
        }
        let start = i;
        let mut j = i;
        while j < n
            && (bytes[j].is_ascii_alphanumeric()
                || matches!(bytes[j], b' ' | b'\t' | b'_' | b'-' | b'\''))
        {
            j += 1;
        }
        if j < n && bytes[j] == b'.' {
            let seg = &s[start..j];
            let words: Vec<&str> = seg.split_whitespace().filter(|w| w.chars().any(|c| c.is_ascii_alphabetic())).collect();
            if words.len() >= 3 {
                return true;
            }
        }
        i = j.max(i + 1);
    }
    false
}

/// 空转说明句式（08:11 反例）：泛泛描述、没有说清具体改动的数据/状态/影响对象
fn vacuous_annotation_reason(text: &str) -> Option<String> {
    let s = text.trim();
    if s.is_empty() {
        return None;
    }
    for p in [
        "完成当前代码步骤",
        "返回当前步骤结果",
        "按条件返回对应结果",
        "按取值返回对应结果",
        "遍历集合逐项累积",
        "完成当前步骤",
        "属于某个范围",
        "属于该范围",
        "是某段配置",
        "属于某段配置",
        "属于某个配置",
        "用于实现功能",
        "用于实现该功能",
        "用于实现这个功能",
        "负责处理",
        "负责实现",
        "设置相关样式",
        "包含若干配置",
        "包含多个配置",
        "定义了一组",
        "用于存储配置",
        "用于保存配置",
        "用于展示数据",
        "用于渲染界面",
    ] {
        if s.contains(p) {
            return Some(format!("命中空转反例「{}」", p));
        }
    }
    // 仅复述「用于实现…/负责处理…/设置相关…/包含若干…/定义了一组…」等句式且没有具体对象/动作词
    if (s.starts_with("用于") || s.starts_with("负责") || s.starts_with("包含若干") || s.starts_with("定义了一组"))
        && s.chars().count() <= 24
    {
        return Some("只给出功能分类/概括，没有说清具体行为与影响对象".into());
    }
    if s.contains("借助") && (s.contains("完成步骤") || s.contains("完成当前") || s.contains("实现步骤")) {
        return Some("命中空转反例「借助 X 完成步骤」".into());
    }
    if (s.contains("属于") && (s.contains("范围") || s.contains("配置"))) && s.chars().count() <= 30 {
        return Some("只泛泛说明归属范围/配置，没有说清具体行为与影响对象".into());
    }
    None
}

/// 判定文字是否在复述代码片段 / 签名 / 行范围预览。
fn looks_like_code_snippet(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    if let Some(rest) = t.strip_prefix('L') {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() && (rest.contains('–') || rest.contains('-')) {
            return true;
        }
    }
    let prefixes = [
        "function ", "const ", "let ", "var ", "export ", "import ", "return ", "if (", "for (",
        "while (", "switch (", "class ", "def ", "public ", "private ",
    ];
    if prefixes.iter().any(|p| t.starts_with(p)) {
        return true;
    }
    let markers = ["=>", "{", "}", "();", " == ", " != ", " && ", " || ", ";\n"];
    if markers.iter().any(|m| t.contains(m)) {
        return true;
    }
    t.ends_with(';') || t.ends_with('{') || t.ends_with('}')
}

fn normalize_for_diff(s: &str) -> Vec<char> {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = if ca == cb { 0 } else { 1 };
            cur[j + 1] = (prev[j + 1] + 1).min(cur[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 去标点后的相似度（1 - Levenshtein/max_len），阈值 0.6。
fn text_similarity(a: &str, b: &str) -> f64 {
    let a = normalize_for_diff(a);
    let b = normalize_for_diff(b);
    let max_len = a.len().max(b.len());
    if max_len == 0 {
        return 1.0;
    }
    1.0 - (levenshtein(&a, &b) as f64 / max_len as f64)
}

fn strip_punct_lower(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 19:52/19:53 标题硬校验：禁止复述键名/选择器/函数名的句式、结构前缀、代码符号与禁用空泛词
fn title_banned_reason(title: &str, node: &PseudoNode) -> Option<String> {
    let t = title.trim();
    if crate::chunk::contains_ordinal_naming(t) {
        return Some("标题含序号式命名（第X段/第X部分/（上）（下）/一、二、）".into());
    }
    if let Some(r) = vacuous_annotation_reason(t) {
        return Some(r);
    }
    let bad_subject_prefixes = [
        "配置项", "字段", "属性", "参数", "变量", "函数", "类", "方法", "定义", "模块",
    ];
    for p in bad_subject_prefixes {
        if t.starts_with(p) {
            return Some(format!("命中禁用句式「{} X」", p));
        }
    }
    for w in ["配置项", "命令序列", "语句序列", "代码块", "片段"] {
        if t.contains(w) {
            return Some(format!("标题含结构性前缀词「{}」", w));
        }
    }
    for p in ["处理", "执行", "操作", "关于", "这段代码", "该函数", "此方法", "用于", "主要是"] {
        if t.starts_with(p) {
            return Some(format!("标题以禁用短语「{}」开头", p));
        }
    }
    if t.contains("相关") || t.ends_with("的设置") {
        return Some("命中禁用句式「X 相关 / X 的设置」".into());
    }
    if t.contains('{') || t.contains('}') || t.contains(':') || t.contains(';') || t.contains('\u{2026}') || t.contains("...") {
        return Some("标题含代码符号 { } : ; 或省略号".into());
    }
    if looks_like_code_snippet(t) {
        return Some("标题像原始代码片段".into());
    }
    let t_norm = strip_punct_lower(t);
    let mut ids: Vec<String> = Vec::new();
    if let Some(sym) = &node.symbol {
        let s = sym.trim();
        if !s.is_empty() {
            ids.push(s.to_string());
        }
    }
    if let Some(sk) = &node.symbol_kind {
        if !sk.is_empty() {
            ids.push(sk.clone());
        }
    }
    for id in ids {
        let id_norm = strip_punct_lower(&id);
        if id_norm.chars().count() >= 2 && t_norm == id_norm {
            return Some(format!("标题去掉标点后等于标识符「{}」", id));
        }
        if id.chars().count() >= 3 && text_similarity(t, &id) >= 0.6 {
            return Some(format!("标题与标识符「{}」相似度 ≥ 0.6", id));
        }
    }
    if cjk_count(t) < 2 {
        return Some("标题未用中文说明作用（把标识符删掉后没有有效内容）".into());
    }
    None
}

/// 一句话作用不能只是标识符 + 空动词，如「设置了 settings」「定义了 name」
fn summary_is_boilerplate(summary: &str, node: &PseudoNode) -> bool {
    let s = summary.trim();
    if s.is_empty() {
        return false;
    }
    let sn = strip_punct_lower(s);
    if let Some(sym) = &node.symbol {
        let idn = strip_punct_lower(sym);
        if !idn.is_empty() && sn == idn {
            return true;
        }
    }
    let verbs = [
        "设置了", "定义了", "配置了", "包含了", "保存了", "存储了", "声明了", "指定了", "表示为", "指的是", "用于",
    ];
    for v in verbs {
        if let Some(rest) = s.strip_prefix(v) {
            let rest = rest.trim().trim_matches(|c: char| c == '。' || c == '.' || c.is_whitespace());
            if rest.is_empty() || cjk_count(rest) == 0 {
                return true;
            }
            if let Some(sym) = &node.symbol {
                if strip_punct_lower(rest) == strip_punct_lower(sym) {
                    return true;
                }
            }
        }
    }
    if s.chars().count() <= 2 {
        return true;
    }
    false
}

/// 20:05 补充说明行硬校验：禁止源码/注释原文、装饰线、英文短语、选择器原文与空洞空话
fn summary_invalid_reason(summary: &str, node: &PseudoNode, title: &str) -> Option<String> {
    let s = summary.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(r) = vacuous_annotation_reason(s) {
        return Some(r);
    }
    if s.contains("---") || s.contains("===") || s.contains("***") {
        return Some("含 --- / === / *** 装饰线".into());
    }
    if s.contains("/*") || s.contains("*/") || s.contains("//") || s.contains("<!--") || s.contains("-->") {
        return Some("照搬源码注释".into());
    }
    if s.contains('{') || s.contains('}') || s.contains(';') {
        return Some("照搬源码片段".into());
    }
    let cjk = cjk_count(s);
    let non_space = s.chars().filter(|c| !c.is_whitespace()).count().max(1);
    if cjk < 3 || (cjk as f64 / non_space as f64) < 0.35 {
        return Some("不是中文人话句子（英文短语/原文直译）".into());
    }
    if let Some(sym) = &node.symbol {
        let sym = sym.trim();
        if !sym.is_empty() && text_similarity(s, sym) >= 0.6 {
            return Some(format!("只是复述选择器/标识符「{}」", sym));
        }
    }
    let orig = node.summary.trim();
    if !orig.is_empty() && orig != "无" && !orig.starts_with("分段降级") && !orig.starts_with("解析降级") {
        if text_similarity(s, orig) >= 0.6 {
            return Some("与源码注释原文相似度 ≥ 0.6".into());
        }
    }
    if !title.is_empty() && text_similarity(s, title) >= 0.6 {
        return Some("与标题相似度 ≥ 0.6".into());
    }
    for empty in ["定义了样式", "样式规则", "定义了该结构", "定义了一个配置项", "无"] {
        if s == empty {
            return Some("是空洞空话".into());
        }
    }
    None
}

fn check_annotation_text(
    id: &str,
    field: &str,
    text: &str,
    bad_prefixes: &[&str],
    errors: &mut Vec<String>,
) {
    if let Some(prefix) = bad_prefixes.iter().find(|p| text.starts_with(**p)) {
        errors.push(format!("块 {} 的 {} 以禁用词「{}」开头（B3）：{}", id, field, prefix, text));
    }
    if let Some(word) = B4_FORBIDDEN_WORDS.iter().find(|w| text.contains(**w)) {
        errors.push(format!("块 {} 的 {} 出现禁止词「{}」（B4）：{}", id, field, word, text));
    }
    if let Some(phrase) = BANNED_ANNOTATION_PHRASES.iter().find(|p| text.contains(**p)) {
        errors.push(format!("块 {} 的 {} 命中禁用反例「{}」：{}", id, field, phrase, text));
    }
    if let Some(reason) = vacuous_annotation_reason(text) {
        errors.push(format!("块 {} 的 {} {}：{}", id, field, reason, text));
    }
    if looks_like_code_snippet(text) {
        errors.push(format!("块 {} 的 {} 是代码片段/首行预览而非中文讲解：{}", id, field, text));
    }
}

/// v3 确定性校验：返回（接受的注解含 merge 项，逐块失败原因）。
/// 结构性错误（缺少 blocks 数组）返回 Err，触发重试/失败。
fn validate_block_annotations(
    value: &Value,
    pseudo: &PseudocodeFile,
) -> Result<(Vec<BlockAnnotation>, Vec<String>), String> {
    let arr = value
        .get("blocks")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "缺少 blocks 数组".to_string())?;
    let annotated: HashMap<&str, &PseudoNode> = pseudo
        .nodes
        .iter()
        .filter(|n| n.annotated)
        .map(|n| (n.id.as_str(), n))
        .collect();
    let mut out: Vec<BlockAnnotation> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for item in arr {
        let id = str_of(item, "id");
        if id.is_empty() {
            errors.push("blocks 中存在缺少 id 的项".into());
            continue;
        }
        let Some(node) = annotated.get(id.as_str()) else {
            errors.push(format!("出现未知或未切块的节点 id：{}", id));
            continue;
        };
        if !seen.insert(id.clone()) {
            errors.push(format!("块 {} 的 id 重复（B7）", id));
            continue;
        }
        let mut range_ok = true;
        for key in ["startLine", "start_line"] {
            if let Some(v) = item.get(key).and_then(|x| x.as_u64()) {
                if v as usize != node.start_line {
                    errors.push(format!(
                        "块 {} 的起始行被修改（C4）：输出 {}，输入 {}",
                        id, v, node.start_line
                    ));
                    range_ok = false;
                }
            }
        }
        for key in ["endLine", "end_line"] {
            if let Some(v) = item.get(key).and_then(|x| x.as_u64()) {
                if v as usize != node.end_line {
                    errors.push(format!(
                        "块 {} 的结束行被修改（C4）：输出 {}，输入 {}",
                        id, v, node.end_line
                    ));
                    range_ok = false;
                }
            }
        }
        if !range_ok {
            continue;
        }
        let merged = item.get("merge").and_then(|x| x.as_bool()).unwrap_or(false);
        if merged {
            // merge=true：其余字段留空字符串；阅读器不显示方框，代码并入父块
            out.push(BlockAnnotation {
                id,
                merged: true,
                title: String::new(),
                summary: String::new(),
                why: String::new(),
                gotcha: String::new(),
            });
            continue;
        }
        let title = crate::chunk::tidy_title(str_of(item, "title").trim());
        let mut summary = str_of(item, "summary").trim().to_string();
        let why = str_of(item, "why").trim().to_string();
        let gotcha = str_of(item, "gotcha").trim().to_string();
        let mut local: Vec<String> = Vec::new();
        if title.is_empty() {
            local.push(format!("块 {} 的 title 为空", id));
        } else {
            let tl = title.chars().count();
            if !(6..=14).contains(&tl) {
                local.push(format!(
                    "块 {} 的 title 长度需为 6–14 字（当前 {} 字）：{}",
                    id, tl, title
                ));
            }
            if title.contains('/') || title.contains('\\') || title.ends_with('›') {
                local.push(format!("块 {} 的 title 包含路径符号：{}", id, title));
            }
            if tl < 4 {
                local.push(format!("块 {} 的 title 少于 4 字：{}", id, title));
            }
            if let Some(reason) = title_banned_reason(&title, node) {
                local.push(format!("块 {} 的 title 不合格（{}）：{}", id, reason, title));
            }
            check_annotation_text(&id, "title", &title, B3_BAD_TITLE_PREFIXES, &mut local);
        }
        // summary 与 title 重复（相似度 ≥ 0.6 或互相包含且长度接近）直接丢弃 summary，不判失败
        if !summary.is_empty() && !title.is_empty() {
            let sim = text_similarity(&title, &summary);
            let nt = strip_punct_lower(&title);
            let ns = strip_punct_lower(&summary);
            let close_len = if nt.is_empty() || ns.is_empty() {
                false
            } else {
                let a = nt.chars().count().min(ns.chars().count()) as f64;
                let b = nt.chars().count().max(ns.chars().count()) as f64;
                a / b >= 0.5
            };
            let containment = !nt.is_empty() && !ns.is_empty() && (nt.contains(&ns) || ns.contains(&nt));
            if sim >= 0.6 || (containment && close_len) {
                summary.clear();
            }
        }
        let mut soft: Vec<String> = Vec::new();
        if !summary.is_empty() {
            let sl = summary.chars().count();
            if sl > 40 {
                soft.push(format!(
                    "块 {} 的 summary 超过 40 字（当前 {} 字）",
                    id, sl
                ));
            }
            if summary_is_boilerplate(&summary, node) {
                soft.push(format!("块 {} 的 summary 只有标识符和空动词：{}", id, summary));
            }
            if let Some(reason) = summary_invalid_reason(&summary, node, &title) {
                soft.push(format!("块 {} 的 summary 不合格（{}）：{}", id, reason, summary));
            }
            check_annotation_text(&id, "summary", &summary, B3_BAD_SUMMARY_PREFIXES, &mut soft);
        }
        if local.is_empty() {
            // 补充说明行校验失败：触发重写；若重写后仍失败，则该块只保留标题、隐藏补充行
            if !soft.is_empty() {
                summary.clear();
            }
            out.push(BlockAnnotation {
                id,
                merged: false,
                title,
                summary,
                why: why.chars().take(200).collect(),
                gotcha: gotcha.chars().take(200).collect(),
            });
            errors.extend(soft);
        } else {
            errors.extend(local);
        }
    }
    // 20:31 标题去重：同一文件内任意两个块标题不得完全相同，相似度也必须 < 0.6
    let mut dup_pairs: Vec<(usize, usize)> = Vec::new();
    for i in 0..out.len() {
        if out[i].merged || out[i].title.trim().is_empty() {
            continue;
        }
        for j in (i + 1)..out.len() {
            if out[j].merged || out[j].title.trim().is_empty() {
                continue;
            }
            let a = out[i].title.trim();
            let b = out[j].title.trim();
            if a == b || text_similarity(a, b) >= 0.6 {
                dup_pairs.push((i, j));
                let ra = annotated
                    .get(out[i].id.as_str())
                    .map(|n| format!("L{}–{}", n.start_line, n.end_line))
                    .unwrap_or_default();
                let rb = annotated
                    .get(out[j].id.as_str())
                    .map(|n| format!("L{}–{}", n.start_line, n.end_line))
                    .unwrap_or_default();
                errors.push(format!(
                    "标题重复：块 {}（{}，{}）与块 {}（{}，{}）标题相同或相似度 ≥ 0.6，请用具体对象与具体状态/条件区分",
                    out[i].id, ra, a, out[j].id, rb, b
                ));
            }
        }
    }
    for aid in annotated.keys() {
        if !seen.contains(*aid) {
            errors.push(format!("块 {} 缺少输出（C4/B7）", aid));
        }
    }
    Ok((out, errors))
}

fn block_type_zh(n: &PseudoNode) -> &'static str {
    match n.kind.as_str() {
        "file" => "文件",
        "symbol" => match n.symbol_kind.as_deref() {
            Some("function") | Some("method") => "函数",
            Some("class") => "类",
            Some("interface") => "接口",
            Some("type") | Some("enum") => "类型",
            _ => "区块",
        },
        _ => {
            if n.title.contains("分流") || n.title.contains("分支") || n.title.contains("成立时") {
                "分支"
            } else if n.title.contains("遍历") || n.title.contains("循环") {
                "循环"
            } else {
                "区块"
            }
        }
    }
}

/// 重写两轮后仍重复：在这些块标题后追加（Lxx–yy）区分（主体仍描述内容）
fn dedupe_ai_block_titles(blocks: &mut [BlockAnnotation], pseudo: &PseudocodeFile) {
    let by_id: HashMap<&str, &PseudoNode> = pseudo.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut seen: Vec<String> = Vec::new();
    for b in blocks.iter_mut() {
        if b.merged || b.title.trim().is_empty() {
            continue;
        }
        let base = crate::chunk::strip_ordinal_naming(&crate::chunk::tidy_title(&b.title));
        let base = if base.is_empty() { crate::chunk::tidy_title(&b.title) } else { base };
        let collision = |cand: &str, seen: &[String]| -> bool {
            seen.iter().any(|t| t == cand || text_similarity(t, cand) >= 0.6)
        };
        let exact = |cand: &str, seen: &[String]| -> bool { seen.iter().any(|t| t == cand) };
        if !collision(&base, &seen) {
            b.title = base.clone();
            seen.push(base);
            continue;
        }
        let node = by_id.get(b.id.as_str());
        let sym = node.and_then(|n| n.symbol.as_deref()).unwrap_or("");
        let is_at = sym.trim_start().starts_with('@');
        let short = if is_at { None } else { crate::chunk::css_selector_qualifier(sym) };
        let full = if is_at { None } else { crate::chunk::css_full_qualifier(sym) };
        let stem = crate::chunk::strip_selector_parens(&base);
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
        // 去重不再追加「（第N段）」序号；无内容可区分时保留原标题
        let final_title = cand.unwrap_or(base);
        b.title = final_title.clone();
        if !exact(&final_title, &seen) {
            seen.push(final_title);
        }
    }
}

/// 块注解失败/merge 时：不带注解但保留代码（不出现方框）。
fn unannotated_ids(annotated_nodes: &[&PseudoNode], accepted: &[BlockAnnotation]) -> Vec<String> {
    let kept: HashSet<&str> = accepted
        .iter()
        .filter(|b| !b.merged)
        .map(|b| b.id.as_str())
        .collect();
    annotated_nodes
        .iter()
        .filter(|n| !kept.contains(n.id.as_str()))
        .map(|n| n.id.clone())
        .collect()
}

fn line_hash(line_text: &str) -> String {
    let h = config::sha256_hex(line_text.as_bytes());
    h[..16].to_string()
}

pub struct GenOutcome {
    pub ok: bool,
    pub status: String,
    pub error: Option<String>,
    pub tokens_used: u64,
}

pub async fn generate_for_file(
    root: &Path,
    db_path: &Path,
    settings: &Settings,
    key: &str,
    file: &FileEntry,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<GenOutcome, AiError> {
    if file.sensitive {
        return Err(AiError::new("skip", "敏感文件不发送到模型。", None, false));
    }
    if file.binary {
        return Err(AiError::new("skip", "二进制文件不发送到模型。", None, false));
    }
    let (pseudo, complex): (PseudocodeFile, Vec<(usize, String)>) = {
        let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
        let pseudo = db::load_pseudocode(&conn, &file.id)
            .map_err(|e| AiError::new("db", e, None, false))?
            .ok_or_else(|| AiError::new("db", "找不到该文件的伪代码结构。", None, false))?;
        let mut stmt = conn
            .prepare("SELECT line, reason FROM complex_lines WHERE file_id = ?1 ORDER BY line")
            .map_err(|e| AiError::new("db", e.to_string(), None, false))?;
        let rows = stmt
            .query_map(params![&file.id], |r| {
                Ok((r.get::<_, i64>(0)? as usize, r.get::<_, String>(1)?))
            })
            .map_err(|e| AiError::new("db", e.to_string(), None, false))?;
        let mut out = Vec::new();
        for r in rows {
            if let Ok((l, re)) = r {
                out.push((l, re));
            }
        }
        (pseudo, out)
    };
    let content = std::fs::read_to_string(root.join(&file.rel_path))
        .map_err(|e| AiError::new("io", format!("无法读取文件：{}", e), None, false))?
        .replace("\r\n", "\n");
    let lines: Vec<&str> = content.lines().collect();
    let total = lines.len().max(1);
    let candidate_lines: HashSet<usize> = complex.iter().map(|(l, _)| *l).collect();

    validate_request_budget(settings).map_err(|e| AiError::new("config", e, None, false))?;
    let cfg = ApiConfig::from_settings(settings, key).with_cancel(cancel.clone());
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let budget = settings.request_budget_tokens.max(1000) as usize;
    let max_prompt_chars = (budget * 2).clamp(8000, 200_000);
    let mut numbered = String::new();
    let structural = pseudo.nodes.iter().any(|n| n.char_start.is_some());
    if structural {
        // 单行 / 超长 JSON：按结构块的字符区间展示关键片段，避免整行被预算直接整段省略
        let mut pos = 0usize;
        let chars: Vec<char> = content.chars().collect();
        let mut u16pos = 0usize;
        let u16_of: Vec<usize> = chars
            .iter()
            .map(|c| {
                let p = u16pos;
                u16pos += c.len_utf16();
                p
            })
            .collect();
        let total_u16 = u16pos;
        let slice_u16 = |start: usize, end: usize| -> String {
            let mut out = String::new();
            let mut i = 0usize;
            while i < chars.len() && u16_of[i] < end {
                if u16_of[i] >= start {
                    out.push(chars[i]);
                }
                i += 1;
            }
            out
        };
        let _ = pos;
        for n in pseudo.nodes.iter().filter(|n| n.char_start.is_some()) {
            let cs = n.char_start.unwrap_or(0).min(total_u16);
            let ce = n.char_end.unwrap_or(cs).min(total_u16).max(cs);
            let path = n.symbol.clone().unwrap_or_default();
            numbered.push_str(&format!(
                "[结构块] {}（{}，字符 {}–{}，字符区间 {}–{}）\n",
                n.title, path, cs, ce, cs, ce
            ));
            let excerpt: String = slice_u16(cs, ce).chars().take(900).collect();
            numbered.push_str(&format!("{}\n", excerpt));
            if ce.saturating_sub(cs) > 900 {
                numbered.push_str("[该结构块后续内容按字符区间由静态切块记录]\n");
            }
            numbered.push('\n');
            pos += 1;
        }
    } else {
        let mut used_chars = 0usize;
        for (i, line) in lines.iter().enumerate() {
            let row = format!("{:>5} | {}\n", i + 1, line);
            if used_chars + row.chars().count() > max_prompt_chars {
                numbered.push_str("<代码超出单次请求预算，未包含的后续内容>\n");
                break;
            }
            used_chars += row.chars().count();
            numbered.push_str(&row);
        }
    }

    let node_list: Vec<Value> = pseudo
        .nodes
        .iter()
        .filter(|n| n.annotated)
        .map(|n| {
            let path = if n.char_start.is_some() { n.symbol.clone() } else { None };
            json!({
                "id": n.id,
                "kind": n.kind,
                "level": n.level,
                "symbol": if n.char_start.is_some() { Value::Null } else { json!(n.symbol) },
                "symbol_kind": n.symbol_kind,
                "start_line": n.start_line,
                "end_line": n.end_line,
                "static_title": n.title,
                "char_start": n.char_start,
                "char_end": n.char_end,
                "json_path": path,
            })
        })
        .collect();
    let symbol_list: Vec<Value> = pseudo
        .nodes
        .iter()
        .filter(|n| n.kind == "symbol")
        .map(|n| {
            let calls = pseudo
                .symbols
                .iter()
                .find(|s| s.name == n.symbol.clone().unwrap_or_default() && s.start_line == n.start_line)
                .map(|s| s.calls.clone())
                .unwrap_or_default();
            json!({
                "id": n.id,
                "name": n.symbol,
                "kind": n.symbol_kind,
                "lines": format!("L{}–{}", n.start_line, n.end_line),
                "calls": calls,
            })
        })
        .collect();
    let complex_list: Vec<Value> = complex
        .iter()
        .map(|(l, reason)| {
            json!({
                "line": l,
                "code": lines.get(l.saturating_sub(1)).unwrap_or(&""),
                "reason": reason,
            })
        })
        .collect();

    let pitfalls_on = settings.pitfalls;
    let glossary_on = settings.glossary;
    let spec = prompts::generate_file_prompt(
        &file.rel_path,
        &file.language,
        total,
        &serde_json::to_string(&node_list).unwrap_or_default(),
        &serde_json::to_string(&symbol_list).unwrap_or_default(),
        &serde_json::to_string(&complex_list).unwrap_or_default(),
        &numbered,
        pitfalls_on,
        glossary_on,
    );
    let system = spec.system.clone();
    let user_prompt = spec.render_user();

    let mut messages = vec![ChatMessage {
        role: "user".into(),
        content: user_prompt.clone(),
    }];
    let mut total_tokens = 0u64;
    let mut last_err: Option<String> = None;
    let mut validated: Option<ValidatedPseudo> = None;
    for attempt in 0..2 {
        let comp = match do_chat(&cfg, Some(&system), &messages, spec.max_tokens, true).await {
            Ok(c) => c,
            Err(e) => {
                if e.kind == "parse" && attempt == 0 {
                    last_err = Some(e.message);
                    continue;
                }
                return Err(e);
            }
        };
        total_tokens += comp.prompt_tokens + comp.completion_tokens;
        match extract_json(&comp.content).and_then(|v| validate_response(&v, &pseudo, &candidate_lines, total)) {
            Ok(v) => {
                validated = Some(v);
                break;
            }
            Err(err) => {
                last_err = Some(err.clone());
                if attempt == 0 {
                    // one repair retry
                    let raw_reply = if comp.content.trim().is_empty() {
                        "{}".to_string()
                    } else {
                        comp.content.chars().take(1500).collect::<String>()
                    };
                    messages.push(ChatMessage {
                        role: "assistant".into(),
                        content: raw_reply,
                    });
                    messages.push(ChatMessage {
                        role: "user".into(),
                        content: format!(
                            "上次输出未通过校验：{}。请修正后重新输出完整的 JSON 对象，覆盖全部节点 id，不要输出任何解释文字，也不要修改任何行号。",
                            err
                        ),
                    });
                }
            }
        }
    }
    let now = config::now_ts();
    let mut validated = match validated {
        Some(v) => v,
        None => {
            let err = last_err.unwrap_or_else(|| "校验失败".into());
            if cancel_flag_set(&cancel) {
                return Err(cancelled_error());
            }
            if let Ok(conn) = db::open_db(db_path) {
                conn.execute(
                    "UPDATE files SET ai_status='needs_review', ai_error=?1, ai_model=?2, ai_prompt_version=?3, ai_generated_at=?4, updated_at=?5 WHERE id=?6",
                    params![err, &cfg.model, PROMPT_VERSION, now, now, &file.id],
                )
                .ok();
            }
            return Ok(GenOutcome {
                ok: false,
                status: "needs_review".into(),
                error: Some(err),
                tokens_used: total_tokens,
            });
        }
    };

    // 文档 / 清单 / 忽略规则类文件的作用走确定性映射，不允许模型改写（避免 .gitignore 被写成「交互逻辑」）
    if crate::chunk::is_doc_or_manifest(&file.name) {
        let det_role = crate::chunk::static_role_for(file, &content);
        if !det_role.trim().is_empty() {
            validated.role_one = det_role;
        }
    }

    // 块注解主流程：v3 提示词（逐字接入），支持 merge 判定；
    // 确定性校验失败自动重试一次（回灌失败原因），仍失败的块不带注解但保留代码。
    let annotated_nodes: Vec<&PseudoNode> = pseudo.nodes.iter().filter(|n| n.annotated).collect();
    let mut merged_or_failed_ids: Vec<String> = Vec::new();
    let mut accepted_blocks: Vec<BlockAnnotation> = Vec::new();
    if !annotated_nodes.is_empty() {
        let blocks_input: Vec<Value> = annotated_nodes
            .iter()
            .map(|n| {
                let s = n.start_line.max(1).min(lines.len().max(1));
                let e = n.end_line.max(s).min(lines.len().max(1)).min(s + 59);
                let mut snippet = String::new();
                for ln in s..=e {
                    snippet.push_str(&format!("{:>5} | {}\n", ln, lines.get(ln - 1).copied().unwrap_or("")));
                }
                json!({
                    "id": n.id,
                    "type": block_type_zh(n),
                    "startLine": n.start_line,
                    "endLine": n.end_line,
                    "parentId": n.parent_id,
                    "symbol": n.symbol,
                    "code": snippet,
                })
            })
            .collect();
        let blocks_json = serde_json::to_string(&blocks_input).unwrap_or_default();
        let bspec = prompts::block_annotations_prompt(&file.rel_path, &file.language, &blocks_json, &numbered);
        let mut bmsgs = vec![ChatMessage {
            role: "user".into(),
            content: bspec.render_user(),
        }];
        let mut block_validated: Option<Vec<BlockAnnotation>> = None;
        let mut block_err: Option<String> = None;
        for attempt in 0..2 {
            let comp = match do_chat(&cfg, Some(&bspec.system), &bmsgs, bspec.max_tokens, true).await {
                Ok(c) => c,
                Err(e) => {
                    block_err = Some(e.message.clone());
                    if e.kind == "parse" && attempt == 0 {
                        continue;
                    }
                    return Err(e);
                }
            };
            total_tokens += comp.prompt_tokens + comp.completion_tokens;
            let parsed = extract_json(&comp.content);
            let validated_res = parsed.and_then(|v| validate_block_annotations(&v, &pseudo));
            match validated_res {
                Ok((accepted, errors)) => {
                    if errors.is_empty() {
                        block_validated = Some(accepted);
                        block_err = None;
                        break;
                    }
                    block_err = Some(errors.join("；"));
                    if attempt == 0 {
                        let raw_reply = if comp.content.trim().is_empty() {
                            "{}".to_string()
                        } else {
                            comp.content.chars().take(1500).collect::<String>()
                        };
                        bmsgs.push(ChatMessage {
                            role: "assistant".into(),
                            content: raw_reply,
                        });
                        let reason_text: String = errors.join("；").chars().take(900).collect();
                        bmsgs.push(ChatMessage {
                            role: "user".into(),
                            content: format!(
                                "上次输出未通过校验：{}。请严格按 v3 提示词逐块重写完整的 blocks JSON，覆盖全部块 id；merge=true 的块其余字段留空字符串；title 6–14 字且不得命中禁止清单；summary ≤40 字且不得与 title 重复；不要输出任何解释文字，不得修改 id 与行范围。",
                                reason_text
                            ),
                        });
                    } else {
                        // 重试后仍有不合格块：接受合格块，其余块不带注解但保留代码
                        block_validated = Some(accepted);
                    }
                }
                Err(err) => {
                    block_err = Some(err.clone());
                    if attempt == 0 {
                        let raw_reply = if comp.content.trim().is_empty() {
                            "{}".to_string()
                        } else {
                            comp.content.chars().take(1500).collect::<String>()
                        };
                        bmsgs.push(ChatMessage {
                            role: "assistant".into(),
                            content: raw_reply,
                        });
                        bmsgs.push(ChatMessage {
                            role: "user".into(),
                            content: format!(
                                "上次输出未通过校验：{}。请严格按 v3 提示词重新输出完整的 blocks JSON，覆盖全部块 id，不要输出任何解释文字，不得修改 id 与行范围。",
                                err
                            ),
                        });
                    }
                }
            }
        }
        match block_validated {
            Some(mut vblocks) => {
                dedupe_ai_block_titles(&mut vblocks, &pseudo);
                merged_or_failed_ids = unannotated_ids(&annotated_nodes, &vblocks);
                accepted_blocks = vblocks.into_iter().filter(|b| !b.merged).collect();
            }
            None => {
                let err = format!(
                    "伪代码块注解校验失败：{}",
                    block_err.unwrap_or_else(|| "未知错误".into())
                );
                if cancel_flag_set(&cancel) {
                    return Err(cancelled_error());
                }
                if let Ok(conn) = db::open_db(db_path) {
                    conn.execute(
                        "UPDATE files SET ai_status='needs_review', ai_error=?1, ai_model=?2, ai_prompt_version=?3, ai_generated_at=?4, updated_at=?5 WHERE id=?6",
                        params![err, &cfg.model, PROMPT_VERSION, now, now, &file.id],
                    )
                    .ok();
                }
                return Ok(GenOutcome {
                    ok: false,
                    status: "needs_review".into(),
                    error: Some(err),
                    tokens_used: total_tokens,
                });
            }
        }
    }

    // apply validated result in a transaction
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let _write_guard = AI_WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
    let tx = conn.unchecked_transaction().map_err(|e| AiError::new("db", e.to_string(), None, false))?;
    tx.execute(
        "UPDATE files SET summary_one=?1, summary_detail=?2, role_one=?3, summary_source='model', ai_status='generated', ai_error=NULL, ai_model=?4, ai_prompt_version=?5, ai_generated_at=?6, updated_at=?6 WHERE id=?7",
        params![validated.summary_one, validated.summary_detail, validated.role_one, &cfg.model, PROMPT_VERSION, now, &file.id],
    )
    .map_err(|e| AiError::new("db", e.to_string(), None, false))?;

    for vn in &validated.nodes {
        tx.execute(
            "UPDATE pseudocode_nodes SET title=?1, summary=?2, source='static+model', confidence=?3 WHERE id=?4 AND file_id=?5",
            params![vn.title, vn.summary, vn.confidence, vn.id, file.id],
        )
        .map_err(|e| AiError::new("db", e.to_string(), None, false))?;
        if let Some(node) = pseudo.nodes.iter().find(|n| n.id == vn.id) {
            if node.kind == "block" || node.kind == "symbol" {
                let role_val = if vn.summary.trim().is_empty() { vn.title.clone() } else { vn.summary.clone() };
                let mut detail_parts: Vec<String> = Vec::new();
                if !vn.why.trim().is_empty() {
                    detail_parts.push(format!("为什么：{}", vn.why.trim()));
                }
                if !vn.gotcha.trim().is_empty() {
                    detail_parts.push(format!("易错：{}", vn.gotcha.trim()));
                }
                let details_val = if detail_parts.is_empty() {
                    role_val.clone()
                } else {
                    detail_parts.join("\n")
                };
                tx.execute(
                    "UPDATE symbol_facts SET value=?1, source='model', confidence=?2 WHERE node_id=?3 AND field='role'",
                    params![role_val, vn.confidence, vn.id],
                )
                .ok();
                tx.execute(
                    "UPDATE symbol_facts SET value=?1, source='model', confidence=?2 WHERE node_id=?3 AND field='details'",
                    params![details_val, vn.confidence, vn.id],
                )
                .ok();
            }
        }
    }

    // v3 块注解结果覆盖：合格块写回标题/摘要；merge 或校验仍失败块不带注解（annotated=0），代码保留。
    for b in &accepted_blocks {
        tx.execute(
            "UPDATE pseudocode_nodes SET title=?1, summary=?2, source='static+model', confidence='high', annotated=1 WHERE id=?3 AND file_id=?4",
            params![b.title, b.summary, b.id, file.id],
        )
        .map_err(|e| AiError::new("db", e.to_string(), None, false))?;
        if let Some(node) = pseudo.nodes.iter().find(|n| n.id == b.id) {
            if node.kind == "block" || node.kind == "symbol" {
                let role_val = if b.summary.trim().is_empty() { b.title.clone() } else { b.summary.clone() };
                let mut detail_parts: Vec<String> = Vec::new();
                if !b.why.trim().is_empty() {
                    detail_parts.push(format!("为什么：{}", b.why.trim()));
                }
                if !b.gotcha.trim().is_empty() {
                    detail_parts.push(format!("易错：{}", b.gotcha.trim()));
                }
                let details_val = if detail_parts.is_empty() { role_val.clone() } else { detail_parts.join("\n") };
                tx.execute(
                    "UPDATE symbol_facts SET value=?1, source='model', confidence='high' WHERE node_id=?2 AND field='role'",
                    params![role_val, b.id],
                )
                .ok();
                tx.execute(
                    "UPDATE symbol_facts SET value=?1, source='model', confidence='high' WHERE node_id=?2 AND field='details'",
                    params![details_val, b.id],
                )
                .ok();
            }
        }
    }
    for id in &merged_or_failed_ids {
        tx.execute(
            "UPDATE pseudocode_nodes SET annotated=0, summary='' WHERE id=?1 AND file_id=?2",
            params![id, file.id],
        )
        .map_err(|e| AiError::new("db", e.to_string(), None, false))?;
    }

    for vs in &validated.symbols {
        let update = |field: &str, label: &str, value: &str, order: i64| -> rusqlite::Result<usize> {
            let v = if value.trim().is_empty() { "无" } else { value.trim() };
            tx.execute(
                "INSERT INTO symbol_facts(node_id, field, label, value, source, confidence, order_index) VALUES (?1,?2,?3,?4,'model',?5,?6) ON CONFLICT(node_id, field) DO UPDATE SET value=excluded.value, source='model', confidence=excluded.confidence",
                params![vs.id, field, label, v, vs.confidence, order],
            )
        };
        let _ = update("role", "作用", &vs.role, 0);
        let _ = update("details", "功能细节", &vs.details, 1);
        let _ = update("io", "输入输出", &vs.io, 2);
        let _ = update("side_effects", "副作用", &vs.side_effects, 3);
        let upstream_val = format!(
            "上游：{}\n下游：{}",
            if vs.upstream.trim().is_empty() { "无" } else { vs.upstream.trim() },
            if vs.downstream.trim().is_empty() { "无" } else { vs.downstream.trim() }
        );
        let _ = update("upstream", "上下游", &upstream_val, 4);
        let _ = update("failure_modes", "失败模式", &vs.failure_modes, 5);
        if !vs.class_role.trim().is_empty() || !vs.class_fields.trim().is_empty() || !vs.class_inheritance.trim().is_empty() || !vs.class_layer.trim().is_empty() {
            let _ = update("class_role", "职责边界", &vs.class_role, 6);
            let _ = update("class_fields", "关键字段", &vs.class_fields, 7);
            let _ = update("class_inheritance", "继承关系", &vs.class_inheritance, 8);
            let _ = update("class_layer", "架构位置", &vs.class_layer, 9);
        }
        tx.execute(
            "UPDATE pseudocode_nodes SET source='static+model', confidence=?1 WHERE id=?2",
            params![vs.confidence, vs.id],
        )
        .ok();
    }

    if !validated.reading_order.is_empty() {
        tx.execute("DELETE FROM reading_order WHERE file_id=?1", params![&file.id]).ok();
        for (i, id) in validated.reading_order.iter().enumerate() {
            let label: String = tx
                .query_row(
                    "SELECT title FROM pseudocode_nodes WHERE id=?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            tx.execute(
                "INSERT INTO reading_order(file_id, position, node_id, label) VALUES (?1,?2,?3,?4)",
                params![&file.id, (i + 1) as i64, id, label],
            )
            .ok();
        }
    }

    if pitfalls_on || !validated.pitfalls.is_empty() {
        tx.execute("DELETE FROM pitfalls WHERE file_id=?1", params![&file.id]).ok();
        for (i, p) in validated.pitfalls.iter().enumerate() {
            let pid = format!("pf{}", &config::sha256_hex(format!("{}|{}|{}", file.id, i, p.text).as_bytes())[..16]);
            tx.execute(
                "INSERT INTO pitfalls(id, file_id, node_id, text, confidence) VALUES (?1,?2,?3,?4,?5)",
                params![pid, &file.id, p.node_id, p.text, p.confidence],
            )
            .ok();
        }
    }
    if glossary_on {
        tx.execute("DELETE FROM glossary WHERE file_id=?1", params![&file.id]).ok();
        for g in &validated.glossary {
            let gid = format!("gl{}", &config::sha256_hex(format!("{}|{}", file.id, g.term).as_bytes())[..16]);
            let first_file: Option<String> = if g.first_line > 0 { Some(file.id.clone()) } else { Some(file.id.clone()) };
            tx.execute(
                "INSERT OR REPLACE INTO glossary(id, file_id, term, aliases, meaning, kind, first_file, first_line) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![gid, &file.id, g.term, g.aliases, g.meaning, g.kind, first_file, g.first_line as i64],
            )
            .ok();
        }
    }

    // 逐行注解已停止生成：不再写入 line_notes（旧缓存仍可只读加载）
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    tx.commit().map_err(|e| AiError::new("db", e.to_string(), None, false))?;

    Ok(GenOutcome {
        ok: true,
        status: "generated".into(),
        error: None,
        tokens_used: total_tokens,
    })
}

fn validate_roadmap(
    value: &Value,
    valid_paths: &HashSet<String>,
) -> Result<(String, String, Vec<RoadmapStage>), String> {
    let summary = str_of(value, "summary");
    if summary.trim().is_empty() {
        return Err("roadmap.summary 不能为空".into());
    }
    let detail = str_of(value, "detail");
    let stages_v = value
        .get("stages")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "缺少 stages 数组".to_string())?;
    let mut stages: Vec<RoadmapStage> = Vec::new();
    for (i, s) in stages_v.iter().enumerate() {
        if stages.len() >= 12 {
            break;
        }
        let title = str_of(s, "title");
        if title.trim().is_empty() {
            return Err(format!("stages[{}].title 不能为空", i));
        }
        if title.contains('/') || title.contains('\\') || title.ends_with(' ') {
            return Err(format!("stages[{}].title 含路径符号或尾随空格", i));
        }
        let stage_detail = str_of(s, "detail");
        let mut files: Vec<String> = Vec::new();
        if let Some(arr) = s.get("files").and_then(|x| x.as_array()) {
            for f in arr {
                if let Some(p) = f.as_str() {
                    let p = p.trim();
                    if p.is_empty() {
                        continue;
                    }
                    if !valid_paths.contains(p) {
                        return Err(format!("stages[{}].files 引用了不存在的路径：{}", i, p));
                    }
                    if !files.iter().any(|x| x == p) {
                        files.push(p.to_string());
                    }
                }
            }
        }
        stages.push(RoadmapStage {
            title,
            detail: stage_detail,
            files,
        });
    }
    if stages.is_empty() {
        return Err("stages 不能为空".into());
    }
    Ok((summary, detail, stages))
}

/// 生成模块整体作用（≤24 字），缓存到 module_summaries；缓存键含提示词版本与输入哈希。
pub async fn generate_module_summaries(
    db_path: &Path,
    settings: &Settings,
    key: &str,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<(), AiError> {
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    validate_request_budget(settings).map_err(|e| AiError::new("config", e, None, false))?;
    let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
    let files = db::load_files(&conn).map_err(|e| AiError::new("db", e, None, false))?;
    let mut by_module: HashMap<String, Vec<Value>> = HashMap::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        let (role_one, one_line): (String, String) = conn
            .query_row(
                "SELECT role_one, summary_one FROM files WHERE id = ?1",
                params![&f.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((String::new(), String::new()));
        let role = if !role_one.trim().is_empty() {
            role_one.trim().to_string()
        } else {
            one_line.trim().chars().take(40).collect()
        };
        let m = db::module_key(&f.rel_path);
        let arr = by_module.entry(m).or_default();
        if arr.len() < 20 {
            arr.push(json!({ "path": f.rel_path, "role": role }));
        }
    }
    if by_module.is_empty() {
        return Ok(());
    }
    let mut keys: Vec<String> = by_module.keys().cloned().collect();
    keys.sort();
    let mut cached_all = true;
    for k in &keys {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT prompt_version, input_hash FROM module_summaries WHERE module_key = ?1 AND summary <> ''",
                params![k],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if row.is_none() {
            cached_all = false;
            break;
        }
    }
    // 即使缓存命中也要确认输入未变化，故先构造输入
    let modules_input: Vec<Value> = keys
        .iter()
        .map(|k| {
            json!({
                "id": k,
                "name": k.split('/').last().unwrap_or(k.as_str()),
                "files": by_module[k],
            })
        })
        .collect();
    let modules_json = serde_json::to_string(&modules_input).unwrap_or_default();
    let input_hash = config::sha256_hex(modules_json.as_bytes());
    if cached_all {
        let mut same = true;
        for k in &keys {
            let h: String = conn
                .query_row(
                    "SELECT input_hash FROM module_summaries WHERE module_key = ?1 AND prompt_version = ?2 AND summary <> ''",
                    params![k, PROMPT_VERSION],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            if h != input_hash {
                same = false;
                break;
            }
        }
        if same {
            return Ok(());
        }
    }
    let cfg = ApiConfig::from_settings(settings, key).with_cancel(cancel.clone());
    let spec = prompts::module_summary_prompt(&modules_json);
    let mut messages = vec![ChatMessage { role: "user".into(), content: spec.render_user() }];
    let mut accepted: HashMap<String, String> = HashMap::new();
    let mut last_err = String::new();
    for attempt in 0..2 {
        let comp = match do_chat(&cfg, Some(&spec.system), &messages, spec.max_tokens, true).await {
            Ok(c) => c,
            Err(e) if e.kind == "parse" && attempt == 0 => {
                last_err = e.message;
                continue;
            }
            Err(e) => return Err(e),
        };
        let parsed = extract_json(&comp.content);
        let mut out: HashMap<String, String> = HashMap::new();
        let mut errors: Vec<String> = Vec::new();
        match parsed {
            Ok(v) => {
                let arr = v.get("modules").and_then(|x| x.as_array());
                if let Some(arr) = arr {
                    for item in arr {
                        let id = str_of(item, "id");
                        if !by_module.contains_key(&id) {
                            errors.push(format!("未知模块 id：{}", id));
                            continue;
                        }
                        let s = str_of(item, "summary").trim().to_string();
                        if s.is_empty() {
                            errors.push(format!("模块 {} 的 summary 为空", id));
                            continue;
                        }
                        if s.chars().count() > 24 {
                            errors.push(format!("模块 {} 的 summary 超过 24 字（{} 字）", id, s.chars().count()));
                            continue;
                        }
                        if out.contains_key(&id) {
                            errors.push(format!("模块 {} 重复输出", id));
                            continue;
                        }
                        out.insert(id, s);
                    }
                    for k in &keys {
                        if !out.contains_key(k) {
                            errors.push(format!("缺少模块 {} 的输出", k));
                        }
                    }
                } else {
                    errors.push("缺少 modules 数组".into());
                }
            }
            Err(e) => errors.push(format!("JSON 解析失败：{}", e)),
        }
        last_err = errors.join("；");
        if errors.is_empty() {
            accepted = out;
            break;
        }
        if attempt == 0 {
            let raw_reply: String = comp.content.chars().take(1200).collect();
            if !raw_reply.trim().is_empty() {
                messages.push(ChatMessage { role: "assistant".into(), content: raw_reply });
            }
            messages.push(ChatMessage {
                role: "user".into(),
                content: format!(
                    "上次输出未通过校验：{}。请严格输出 JSON，原样覆盖全部模块 id，summary 为中文短句且 ≤24 字，不要输出解释文字。",
                    errors.join("；").chars().take(700).collect::<String>()
                ),
            });
        } else if !out.is_empty() {
            accepted = out;
        }
    }
    let _ = last_err;
    if accepted.is_empty() {
        return Ok(());
    }
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let now = config::now_ts();
    for (k, s) in accepted {
        conn.execute(
            "INSERT INTO module_summaries(module_key, summary, model, prompt_version, input_hash, generated_at) VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(module_key) DO UPDATE SET summary=excluded.summary, model=excluded.model, prompt_version=excluded.prompt_version, input_hash=excluded.input_hash, generated_at=excluded.generated_at",
            params![k, s, &cfg.model, PROMPT_VERSION, input_hash, now],
        )
        .ok();
    }
    Ok(())
}

/// 生成 L3 逻辑相邻边（AI 推断），端点校验、理由 ≤24 字、与 import / L1 / L2 去重；缓存键含提示词版本与输入哈希。
pub async fn generate_logic_edges(
    root: &Path,
    db_path: &Path,
    settings: &Settings,
    key: &str,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<(), AiError> {
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    validate_request_budget(settings).map_err(|e| AiError::new("config", e, None, false))?;
    let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
    let files = db::load_files(&conn).map_err(|e| AiError::new("db", e, None, false))?;
    let mut rel_to_id: HashMap<String, String> = HashMap::new();
    let mut lines_by_path: HashMap<String, Vec<String>> = HashMap::new();
    let mut inputs: Vec<Value> = Vec::new();
    for f in &files {
        if f.sensitive || f.binary {
            continue;
        }
        rel_to_id.insert(f.rel_path.clone(), f.id.clone());
        let (role_one, one_line): (String, String) = conn
            .query_row(
                "SELECT role_one, summary_one FROM files WHERE id = ?1",
                params![&f.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((String::new(), String::new()));
        let role = if !role_one.trim().is_empty() {
            role_one.trim().to_string()
        } else {
            one_line.trim().chars().take(40).collect()
        };
        let mut symbols: Vec<Value> = Vec::new();
        let mut sym_lines: Vec<usize> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT name, kind, start_line FROM symbols WHERE file_id = ?1 ORDER BY start_line LIMIT 14",
        ) {
            if let Ok(rows) = stmt.query_map(params![&f.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? as usize))
            }) {
                for (name, kind, line) in rows.flatten() {
                    symbols.push(json!({ "name": name, "kind": kind, "line": line }));
                    if line > 0 {
                        sym_lines.push(line);
                    }
                }
            }
        }
        let source_text = std::fs::read_to_string(root.join(&f.rel_path)).unwrap_or_default().replace("\r\n", "\n");
        let lines: Vec<String> = source_text.split('\n').map(|s| s.to_string()).collect();
        // 带行号摘录：符号定义行 + 事件/写入/调用等关键行，最多 60 行，便于模型引用两侧真实行号
        let mut chosen: std::collections::BTreeSet<usize> = std::collections::BTreeSet::new();
        for l in &sym_lines {
            for k in 0..3usize {
                if l + k <= lines.len() {
                    chosen.insert(l + k);
                }
            }
        }
        for (li, line) in lines.iter().enumerate() {
            let t = line.trim();
            if t.is_empty() || t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') {
                continue;
            }
            if t.contains("addEventListener")
                || t.contains("dispatchEvent")
                || t.contains("CustomEvent")
                || t.contains("emit(")
                || t.contains("window.")
                || t.contains("globalThis.")
                || t.contains("export ")
                || t.contains(" = ")
                || t.contains('(')
            {
                chosen.insert(li + 1);
            }
            if chosen.len() >= 60 {
                break;
            }
        }
        let mut excerpts: Vec<String> = Vec::new();
        for ln in chosen.into_iter().take(60) {
            if let Some(l) = lines.get(ln - 1) {
                let txt: String = l.chars().take(180).collect();
                excerpts.push(format!("L{}: {}", ln, txt));
            }
        }
        lines_by_path.insert(f.rel_path.clone(), lines);
        if inputs.len() < 80 {
            inputs.push(json!({
                "path": f.rel_path,
                "role": role,
                "symbols": symbols,
                "excerpts": excerpts
            }));
        }
    }
    if inputs.len() < 2 {
        return Ok(());
    }
    let files_json = serde_json::to_string(&inputs).unwrap_or_default();
    let input_hash = config::sha256_hex(files_json.as_bytes());
    let cached_ver: String = conn
        .query_row("SELECT value FROM meta WHERE key='logic_edges_version'", [], |r| r.get(0))
        .unwrap_or_default();
    let cached_hash: String = conn
        .query_row("SELECT value FROM meta WHERE key='logic_edges_hash'", [], |r| r.get(0))
        .unwrap_or_default();
    if cached_ver == prompts::LOGIC_EDGES_VERSION && cached_hash == input_hash {
        return Ok(());
    }
    let mut static_logic_pairs: HashSet<(String, String)> = HashSet::new();
    if let Ok(mut stmt) = conn.prepare("SELECT src, dst, kind, origin FROM graph_edges") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        }) {
            for (src, dst, kind, origin) in rows.flatten() {
                if kind == "logic" && origin != "AI" {
                    let key = if src <= dst { (src, dst) } else { (dst, src) };
                    static_logic_pairs.insert(key);
                }
            }
        }
    }
    let cfg = ApiConfig::from_settings(settings, key).with_cancel(cancel.clone());
    let spec = prompts::logic_edges_prompt(&files_json);
    let mut messages = vec![ChatMessage { role: "user".into(), content: spec.render_user() }];
    let mut accepted: Option<Vec<(String, String, String)>> = None;
    for attempt in 0..2 {
        let comp = match do_chat(&cfg, Some(&spec.system), &messages, spec.max_tokens, true).await {
            Ok(c) => c,
            Err(e) if e.kind == "parse" && attempt == 0 => continue,
            Err(e) => return Err(e),
        };
        let mut edges_out: Vec<(String, String, String)> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        match extract_json(&comp.content) {
            Ok(v) => {
                if let Some(arr) = v.get("edges").and_then(|x| x.as_array()) {
                    let mut seen: HashSet<(String, String)> = HashSet::new();
                    let banned_label = ["同属", "同一模块", "同层", "共同依赖", "相似"];
                    let evidence_ok = |path: &str, sym: &str, line: usize| -> bool {
                        let sym = sym.trim();
                        if sym.is_empty() || line == 0 {
                            return false;
                        }
                        let Some(lines) = lines_by_path.get(path) else {
                            return false;
                        };
                        let Some(src_line) = lines.get(line - 1) else {
                            return false;
                        };
                        src_line.contains(sym)
                    };
                    for item in arr {
                        let from = str_of(item, "from");
                        let to = str_of(item, "to");
                        let Some(fid) = rel_to_id.get(&from) else {
                            continue;
                        };
                        let Some(tid) = rel_to_id.get(&to) else {
                            continue;
                        };
                        if fid == tid {
                            continue;
                        }
                        // 方向只接受 from→to（先发生 → 后发生）
                        let dir: String = str_of(item, "direction")
                            .chars()
                            .filter(|c| !c.is_whitespace())
                            .collect::<String>()
                            .to_lowercase();
                        if dir != "from→to" && dir != "from->to" {
                            continue;
                        }
                        let label = str_of(item, "label").trim().to_string();
                        if label.chars().count() < 6 {
                            continue;
                        }
                        if banned_label.iter().any(|w| label.contains(w)) {
                            continue;
                        }
                        if label.contains("同属于") || label.contains("属于同") {
                            continue;
                        }
                        // evidence 必须在两侧源码中都能定位到符号名 + 行号
                        let ev = match item.get("evidence") {
                            Some(e) => e,
                            None => continue,
                        };
                        let fev = match ev.get("from") {
                            Some(e) => e,
                            None => continue,
                        };
                        let tev = match ev.get("to") {
                            Some(e) => e,
                            None => continue,
                        };
                        let fsym = str_of(fev, "symbol").trim().to_string();
                        let fline = fev.get("line").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                        let tsym = str_of(tev, "symbol").trim().to_string();
                        let tline = tev.get("line").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                        if !evidence_ok(&from, &fsym, fline) || !evidence_ok(&to, &tsym, tline) {
                            continue;
                        }
                        let pkey = if fid <= tid { (fid.clone(), tid.clone()) } else { (tid.clone(), fid.clone()) };
                        if static_logic_pairs.contains(&pkey) || !seen.insert(pkey) {
                            continue;
                        }
                        if edges_out.len() < 40 {
                            let reason = format!("{}（L{} → L{}）", label, fline, tline);
                            edges_out.push((fid.clone(), tid.clone(), reason));
                        }
                    }
                } else {
                    errors.push("缺少 edges 数组".into());
                }
            }
            Err(e) => errors.push(format!("JSON 解析失败：{}", e)),
        }
        if errors.is_empty() {
            accepted = Some(edges_out);
            break;
        }
        if attempt == 0 {
            let raw_reply: String = comp.content.chars().take(1200).collect();
            if !raw_reply.trim().is_empty() {
                messages.push(ChatMessage { role: "assistant".into(), content: raw_reply });
            }
            messages.push(ChatMessage {
                role: "user".into(),
                content: format!(
                    "上次输出未通过校验：{}。请严格按规则输出 JSON：每条边必须含 from/to/direction/evidence(两侧 symbol+line)/label，direction 固定 from→to，evidence 两侧行号必须能在给出的带行号摘录中定位到，label 不得出现同属/同一模块/同层/共同依赖/相似，不要输出解释文字。",
                    errors.join("；").chars().take(700).collect::<String>()
                ),
            });
        } else {
            accepted = Some(edges_out);
        }
    }
    let Some(edges_out) = accepted else {
        return Ok(());
    };
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let now = config::now_ts();
    let tx = conn.unchecked_transaction().map_err(|e| AiError::new("db", e.to_string(), None, false))?;
    tx.execute("DELETE FROM graph_edges WHERE origin = 'AI'", []).ok();
    for (src, dst, reason) in edges_out {
        tx.execute(
            "INSERT OR IGNORE INTO graph_edges(src,dst,kind,origin,reason,prompt_version,input_hash) VALUES (?1,?2,'logic','AI',?3,?4,?5)",
            params![src, dst, reason, prompts::LOGIC_EDGES_VERSION, input_hash],
        )
        .ok();
    }
    for (k, v) in [("logic_edges_version", prompts::LOGIC_EDGES_VERSION.to_string()), ("logic_edges_hash", input_hash)] {
        tx.execute(
            "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![k, v],
        )
        .ok();
    }
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    tx.commit().map_err(|e| AiError::new("db", e.to_string(), None, false))?;
    let _ = now;
    Ok(())
}

/// 生成项目整体路线图并写入 meta；失败重试一次后降级为静态分组路线图。
pub async fn generate_roadmap(
    root: &Path,
    db_path: &Path,
    settings: &Settings,
    key: &str,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<(), AiError> {
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    validate_request_budget(settings).map_err(|e| AiError::new("config", e, None, false))?;
    let (project_name, files_count, digest, valid_paths, static_stages): (
        String,
        usize,
        String,
        HashSet<String>,
        Vec<RoadmapStage>,
    ) = {
        let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
        let files = db::load_files(&conn).unwrap_or_default();
        let mut digest = String::new();
        let mut valid: HashSet<String> = HashSet::new();
        let mut by_module: HashMap<String, Vec<String>> = HashMap::new();
        let mut source_count = 0usize;
        for f in &files {
            if f.sensitive || f.binary || f.lines == 0 {
                continue;
            }
            source_count += 1;
            valid.insert(f.rel_path.clone());
            let one: String = conn
                .query_row(
                    "SELECT summary_one FROM files WHERE id = ?1",
                    params![&f.id],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            let text = if one.trim().is_empty() {
                format!("（{}，{} 行）", f.language, f.lines)
            } else {
                one.trim().to_string()
            };
            digest.push_str(&format!("- {}：{}\n", f.rel_path, text));
            if digest.chars().count() > 14000 {
                digest.push_str("- ...\n");
                break;
            }
            let m = db::module_key(&f.rel_path);
            by_module.entry(m).or_default().push(f.rel_path.clone());
        }
        let mut mods: Vec<String> = by_module.keys().cloned().collect();
        mods.sort();
        let mut stages: Vec<RoadmapStage> = Vec::new();
        for m in mods {
            let mut fs = by_module.remove(&m).unwrap_or_default();
            fs.sort();
            fs.truncate(12);
            stages.push(RoadmapStage {
                title: format!("{} 模块", db::module_zh(&m)),
                detail: String::new(),
                files: fs,
            });
            if stages.len() >= 8 {
                break;
            }
        }
        let name = settings
            .last_project
            .as_ref()
            .and_then(|p| Path::new(p).file_name().map(|s| s.to_string_lossy().to_string()))
            .unwrap_or_else(|| {
                root.file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            });
        (name, source_count, digest, valid, stages)
    };
    let now = config::now_ts();
    if digest.trim().is_empty() || files_count == 0 {
        return Ok(());
    }
    let cfg = ApiConfig::from_settings(settings, key).with_cancel(cancel.clone());
    let spec = prompts::roadmap_prompt(&project_name, &digest, files_count);
    let mut messages = vec![ChatMessage {
        role: "user".into(),
        content: spec.render_user(),
    }];
    let mut validated: Option<(String, String, Vec<RoadmapStage>)> = None;
    let mut last_err = String::new();
    for attempt in 0..2 {
        let comp = match do_chat(&cfg, Some(&spec.system), &messages, spec.max_tokens, true).await {
            Ok(c) => c,
            Err(e) if e.kind == "parse" && attempt == 0 => {
                last_err = e.message;
                continue;
            }
            Err(e) => return Err(e),
        };
        match extract_json(&comp.content).and_then(|v| validate_roadmap(&v, &valid_paths)) {
            Ok(v) => {
                validated = Some(v);
                break;
            }
            Err(err) => {
                last_err = err.clone();
                if attempt == 0 {
                    let raw_reply: String = comp.content.chars().take(1500).collect();
                    if !raw_reply.trim().is_empty() {
                        messages.push(ChatMessage {
                            role: "assistant".into(),
                            content: raw_reply,
                        });
                    }
                    messages.push(ChatMessage {
                        role: "user".into(),
                        content: format!(
                            "上次输出未通过校验：{}。请只输出严格合法的 JSON 对象，stages 的 files 只能原样使用给出的相对路径，不要输出解释文字。",
                            err
                        ),
                    });
                }
            }
        }
    }
    let (summary, detail, stages, model_used) = match validated {
        Some((s, d, st)) => (s, d, st, cfg.model.clone()),
        None => {
            let _ = last_err;
            let detail = "路线图由本地静态分组生成；配置模型后可重新扫描获得完整讲解。".to_string();
            (
                format!("项目包含 {} 个源码文件", files_count),
                detail,
                static_stages,
                "static".to_string(),
            )
        }
    };
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let stages_json = serde_json::to_string(&stages).unwrap_or_else(|_| "[]".into());
    let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
    let pairs = [
        ("roadmap_summary", summary),
        ("roadmap_detail", detail),
        ("roadmap_stages", stages_json),
        ("roadmap_model", model_used),
        ("roadmap_at", now.to_string()),
        ("roadmap_version", PROMPT_VERSION.to_string()),
    ];
    for (k, v) in pairs {
        let _ = conn.execute(
            "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![k, v],
        );
    }
    Ok(())
}

#[derive(Debug)]
struct PathStepDraft {
    file: String,
    symbol: String,
    problem: String,
    pattern: String,
    next: String,
    reason: String,
}

fn validate_guide(
    value: &Value,
    valid_files: &HashSet<String>,
    symbols_by_file: &HashMap<String, HashSet<String>>,
) -> Result<(String, Vec<PathStepDraft>), String> {
    let summary = str_of(value, "summary");
    if summary.trim().is_empty() {
        return Err("guide.summary 不能为空".into());
    }
    let steps_v = value
        .get("steps")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "缺少 steps 数组".to_string())?;
    if steps_v.is_empty() {
        return Err("steps 不能为空".into());
    }
    if steps_v.len() > 12 {
        return Err("steps 超过 12 步".into());
    }
    let mut steps: Vec<PathStepDraft> = Vec::new();
    for (i, s) in steps_v.iter().enumerate() {
        if steps.len() >= 12 {
            break;
        }
        let file = str_of(s, "file");
        if file.is_empty() {
            return Err(format!("steps[{}].file 不能为空", i));
        }
        if !valid_files.contains(&file) {
            return Err(format!("steps[{}].file 不在扫描结果中：{}", i, file));
        }
        let symbol = str_of(s, "symbol");
        if !symbol.is_empty() {
            let ok = symbols_by_file
                .get(&file)
                .map(|set| set.contains(&symbol))
                .unwrap_or(false);
            if !ok {
                return Err(format!("steps[{}].symbol 不在该文件符号中：{}", i, symbol));
            }
        }
        let problem = str_of(s, "problem");
        let pattern = str_of(s, "pattern");
        let next = str_of(s, "next");
        let reason = str_of(s, "reason");
        if problem.is_empty() {
            return Err(format!("steps[{}].problem 不能为空", i));
        }
        if pattern.is_empty() {
            return Err(format!("steps[{}].pattern 不能为空", i));
        }
        steps.push(PathStepDraft {
            file,
            symbol,
            problem,
            pattern,
            next,
            reason,
        });
    }
    Ok((summary, steps))
}

/// 生成学习路径（导览）并写入 meta；严格校验文件与符号来自扫描结果，失败重试一次后降级为静态路径。
pub async fn generate_guide(
    root: &Path,
    db_path: &Path,
    settings: &Settings,
    key: &str,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<(), AiError> {
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    validate_request_budget(settings).map_err(|e| AiError::new("config", e, None, false))?;
    let (project_name, digest, valid_files, symbols_by_file, static_steps): (
        String,
        String,
        HashSet<String>,
        HashMap<String, HashSet<String>>,
        Vec<GuideStep>,
    ) = {
        let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
        let files = db::load_files(&conn).unwrap_or_default();
        let mut digest = String::new();
        let mut valid: HashSet<String> = HashSet::new();
        let mut sym_map: HashMap<String, HashSet<String>> = HashMap::new();
        let mut source_files: Vec<&FileEntry> = files
            .iter()
            .filter(|f| !f.sensitive && !f.binary && f.lines > 0)
            .collect();
        source_files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        for f in source_files.iter().take(60) {
            valid.insert(f.rel_path.clone());
            let one: String = conn
                .query_row(
                    "SELECT summary_one FROM files WHERE id = ?1",
                    params![&f.id],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            let syms = db::load_symbols(&conn, &f.id).unwrap_or_default();
            let mut sym_set: HashSet<String> = HashSet::new();
            let mut sym_parts: Vec<String> = Vec::new();
            for s in syms.iter().filter(|s| s.kind != "variable" && s.kind != "init") {
                if sym_parts.len() >= 18 {
                    break;
                }
                sym_set.insert(s.name.clone());
                sym_set.insert(s.qualname.clone());
                if s.kind == "method" {
                    sym_set.insert(s.qualname.clone());
                }
                let calls = if s.calls.is_empty() {
                    String::new()
                } else {
                    format!("→{}", s.calls.iter().take(6).cloned().collect::<Vec<_>>().join(","))
                };
                sym_parts.push(format!(
                    "{}({},{}){}",
                    s.name, s.kind, format!("L{}–{}", s.start_line, s.end_line), calls
                ));
            }
            sym_map.insert(f.rel_path.clone(), sym_set);
            let summary_text = if one.trim().is_empty() {
                format!("{} 行", f.lines)
            } else {
                one.trim().to_string()
            };
            let line = format!(
                "- {}：{}；符号：{}",
                f.rel_path,
                summary_text,
                if sym_parts.is_empty() {
                    "无".to_string()
                } else {
                    sym_parts.join("; ")
                }
            );
            if digest.chars().count() + line.chars().count() > 15000 {
                digest.push_str("- ...\n");
                break;
            }
            digest.push_str(&line);
            digest.push('\n');
        }
        // 静态兜底：入口文件按导出数量挑选，沿调用关系近似排序
        let mut fallback: Vec<GuideStep> = Vec::new();
        let mut scored: Vec<(&FileEntry, usize)> = Vec::new();
        for f in source_files.iter() {
            let imp_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM file_imports WHERE resolved = ?1",
                    params![f.rel_path],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let exp_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM file_exports WHERE file_id = ?1",
                    params![&f.id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let score = (exp_count as usize) * 2 + if imp_count == 0 { 3 } else { 0 };
            scored.push((f, score));
        }
        scored.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.rel_path.cmp(&b.0.rel_path)));
        for (f, _) in scored.iter().take(5) {
            let syms = db::load_symbols(&conn, &f.id).unwrap_or_default();
            let first = syms
                .iter()
                .find(|s| matches!(s.kind.as_str(), "function" | "class" | "interface" | "type"));
            let (symbol, line, end_line) = match first {
                Some(s) => (
                    Some(s.name.clone()),
                    s.start_line,
                    s.end_line,
                ),
                None => (None, 1, 1),
            };
            let one: String = conn
                .query_row(
                    "SELECT summary_one FROM files WHERE id = ?1",
                    params![&f.id],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            fallback.push(GuideStep {
                file_id: f.id.clone(),
                rel_path: f.rel_path.clone(),
                file_name: f.name.clone(),
                symbol,
                line,
                end_line,
                problem: if one.trim().is_empty() {
                    format!("处理 {} 的主要逻辑", f.name)
                } else {
                    one.trim().to_string()
                },
                pattern: "静态结构先按文件与符号组织，等待模型补充写法说明".to_string(),
                next: String::new(),
                reason: String::new(),
                role: String::new(),
                question: String::new(),
                callers: Vec::new(),
                deps: Vec::new(),
                state: String::new(),
                impact: String::new(),
                concepts: Vec::new(),
                module: String::new(),
            });
        }
        let name = root
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        (name, digest, valid, sym_map, fallback)
    };
    let now = config::now_ts();
    if digest.trim().is_empty() || valid_files.is_empty() {
        return Ok(());
    }
    let cfg = ApiConfig::from_settings(settings, key).with_cancel(cancel.clone());
    let spec = prompts::learning_path_prompt(&project_name, &digest);
    let mut messages = vec![ChatMessage {
        role: "user".into(),
        content: spec.render_user(),
    }];
    let mut validated: Option<(String, Vec<PathStepDraft>)> = None;
    let mut last_err = String::new();
    for attempt in 0..2 {
        let comp = match do_chat(&cfg, Some(&spec.system), &messages, spec.max_tokens, true).await {
            Ok(c) => c,
            Err(e) if e.kind == "parse" && attempt == 0 => {
                last_err = e.message;
                continue;
            }
            Err(e) => return Err(e),
        };
        match extract_json(&comp.content).and_then(|v| validate_guide(&v, &valid_files, &symbols_by_file)) {
            Ok(v) => {
                validated = Some(v);
                break;
            }
            Err(err) => {
                last_err = err.clone();
                if attempt == 0 {
                    let raw_reply: String = comp.content.chars().take(1500).collect();
                    if !raw_reply.trim().is_empty() {
                        messages.push(ChatMessage {
                            role: "assistant".into(),
                            content: raw_reply,
                        });
                    }
                    messages.push(ChatMessage {
                        role: "user".into(),
                        content: format!(
                            "上次输出未通过校验：{}。请只输出严格合法的 JSON 对象，file 与 symbol 必须原样来自给出的静态扫描结果，不要输出解释文字。",
                            err
                        ),
                    });
                }
            }
        }
    }
    let (summary, steps, model_used): (String, Vec<GuideStep>, String) = match validated {
        Some((summary, drafts)) => {
            let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
            let files = db::load_files(&conn).unwrap_or_default();
            let file_map: HashMap<String, &FileEntry> = files.iter().map(|f| (f.rel_path.clone(), f)).collect();
            let mut out: Vec<GuideStep> = Vec::new();
            for (i, d) in drafts.iter().enumerate() {
                let Some(f) = file_map.get(&d.file) else { continue };
                let syms = db::load_symbols(&conn, &f.id).unwrap_or_default();
                let sym_match = if d.symbol.is_empty() {
                    None
                } else {
                    syms.iter()
                        .find(|s| s.name == d.symbol || s.qualname == d.symbol)
                        .cloned()
                };
                if !d.symbol.is_empty() && sym_match.is_none() {
                    continue;
                }
                let (line, end_line) = match &sym_match {
                    Some(s) => (s.start_line, s.end_line),
                    None => (1, 1),
                };
                let next = if i + 1 < drafts.len() {
                    if d.next.is_empty() {
                        format!("{} · {}", drafts[i + 1].file, drafts[i + 1].symbol)
                    } else {
                        d.next.clone()
                    }
                } else {
                    d.next.clone()
                };
                let reason = if d.reason.is_empty() && i + 1 < drafts.len() {
                    String::new()
                } else {
                    d.reason.clone()
                };
                out.push(GuideStep {
                    file_id: f.id.clone(),
                    rel_path: f.rel_path.clone(),
                    file_name: f.name.clone(),
                    symbol: sym_match.as_ref().map(|s| s.name.clone()).or(if d.symbol.is_empty() { None } else { Some(d.symbol.clone()) }),
                    line,
                    end_line,
                    problem: d.problem.clone(),
                    pattern: d.pattern.clone(),
                    next,
                    reason,
                    role: String::new(),
                    question: String::new(),
                    callers: Vec::new(),
                    deps: Vec::new(),
                    state: String::new(),
                    impact: String::new(),
                    concepts: Vec::new(),
                    module: String::new(),
                });
            }
            if out.is_empty() {
                let _ = last_err;
                ("尚未生成学习路径".to_string(), static_steps, "static".to_string())
            } else {
                (summary, out, cfg.model.clone())
            }
        }
        None => {
            let _ = last_err;
            (
                "学习路径由本地静态结构降级生成".to_string(),
                static_steps,
                "static".to_string(),
            )
        }
    };
    if cancel_flag_set(&cancel) {
        return Err(cancelled_error());
    }
    let steps_json = serde_json::to_string(&steps).unwrap_or_else(|_| "[]".into());
    let conn = db::open_db(db_path).map_err(|e| AiError::new("db", e, None, false))?;
    let pairs = [
        ("guide_summary", summary),
        ("guide_steps", steps_json),
        ("guide_model", model_used),
        ("guide_at", now.to_string()),
        ("guide_version", PROMPT_VERSION.to_string()),
    ];
    for (k, v) in pairs {
        let _ = conn.execute(
            "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![k, v],
        );
    }
    Ok(())
}

#[cfg(test)]
mod repair_tests {
    use super::*;

    #[test]
    fn repairs_truncated_object() {
        // 模拟超长 JSON 输出被 max_tokens 截断：字符串未闭合、括号缺失
        let raw = r#"{"summary_one":"读取数据清单","nodes":[{"id":"n1","title":"加载来源"},{"id":"n2","title":"解析内容"#;
        let v = extract_json(raw).expect("截断输出应被补齐修复");
        assert_eq!(v["summary_one"], "读取数据清单");
        assert_eq!(v["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(v["nodes"][1]["id"], "n2");
    }

    #[test]
    fn repairs_trailing_comma_and_fence() {
        let raw = "```json\n{\"stages\":[{\"title\":\"准备\",\"detail\":\"读配置\",},],}\n```";
        let v = extract_json(raw).expect("尾逗号与围栏应被修复");
        assert_eq!(v["stages"][0]["title"], "准备");
    }

    #[test]
    fn repairs_dangling_key_colon() {
        // 截断恰好停在 "key": 之后（值未开始）
        let raw = r##"{"blocks":[{"id":"b1","title":"入口"}],"role_one":"#123"##;
        // 未闭合字符串会被补成空/半截值，仍应是合法对象
        let v = extract_json(raw).expect("未闭合字符串应被补齐");
        assert!(v.get("blocks").is_some());
    }

    #[test]
    fn repairs_large_single_line_payload() {
        // 近似超长单行 JSON（含 180 组对象）的截断修复
        let mut raw = String::from("{\"version\":1,\"groups\":[");
        for i in 0..180 {
            if i > 0 {
                raw.push(',');
            }
            raw.push_str(&format!(
                "{{\"id\":\"g{}\",\"name\":\"分组 {}\",\"items\":[{{\"k\":\"alpha_{}\",\"v\":{}}}]}}",
                i, i, i, i
            ));
        }
        raw.push_str("],\"edges\":[");
        // 故意截断在数组中间
        raw.push_str("{\"from\":\"a\",\"to\":\"b\"},{\"from\":\"b\",\"to\":");
        let v = extract_json(&raw).expect("单行超长 JSON 截断应被修复");
        let groups = v["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 180);
        assert!(v.get("edges").and_then(|e| e.as_array()).is_some());
    }

    #[test]
    fn rejects_plain_text_and_handles_english() {
        let err = extract_json("not json at all").unwrap_err();
        assert!(err.contains("不是有效 JSON"));
        let raw = "{\"note\":\"This is a complete English sentence. Please rewrite in Chinese.\"}";
        let v = extract_json(raw).unwrap();
        assert!(has_english_sentence(v["note"].as_str().unwrap()));
    }
}
