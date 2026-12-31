use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 服务商预设：只描述接入方式，不内置模型能力参数。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProviderPreset {
    pub id: String,
    pub name: String,
    pub base_url: String,
    /// 默认模型 id，可为空；模型清单以服务商 `/models` 返回为准。
    pub default_model: String,
    pub adapter: String,
    pub key_url: Option<String>,
    pub supports_model_list: bool,
    pub host_hint: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub adapter: String,
    pub theme: String,
    pub font_size: u32,
    pub show_line_numbers: bool,
    pub pitfalls: bool,
    pub glossary: bool,
    pub line_note_limit: u32,
    pub ignore_rules: Vec<String>,
    pub concurrency: u32,
    pub timeout_secs: u64,
    pub proxy: String,
    pub onboarding_done: bool,
    pub last_project: Option<String>,
    /// 单次请求 token 预算（产品策略，独立于模型上下文窗口）。
    pub request_budget_tokens: u64,
    /// 扫描阶段 AI 生成累计预算上限。
    pub max_budget_tokens: u64,
    /// 价格表（每百万 token，美元）；未配置（三项全 0）时费用显示「无法估算」。
    /// 默认值来源：DeepSeek 官方价格页 https://api-docs.deepseek.com/quick_start/pricing
    /// 生效/抓取日期：2026-12-31；对应 deepseek-flash 非高峰价：
    /// 输入（缓存未命中）$0.15、缓存命中 $0.003、输出 $0.60（高峰时段 UTC 周一至周五 01:00–04:00、06:00–10:00 为 2 倍）。
    pub price_input_per_m: f64,
    pub price_output_per_m: f64,
    pub price_cache_per_m: f64,
    /// 价格表来源与生效日期（随配置持久化，便于追溯）
    pub price_source: String,
    pub price_effective: String,
    pub reduce_motion: bool,
    pub default_view: String,
    pub code_theme_light: String,
    pub code_theme_dark: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            provider: "deepseek".into(),
            base_url: "https://api.deepseek.com".into(),
            model: "deepseek-chat".into(),
            adapter: "openai".into(),
            theme: "system".into(),
            font_size: 13,
            show_line_numbers: true,
            pitfalls: true,
            glossary: true,
            line_note_limit: 8,
            ignore_rules: vec![
                "legacy".into(),
                "dist".into(),
                "build".into(),
                "node_modules".into(),
                "vendor".into(),
                ".git".into(),
                "target".into(),
                ".next".into(),
                ".nuxt".into(),
                "out".into(),
                "coverage".into(),
                "__pycache__".into(),
                ".venv".into(),
                "venv".into(),
                ".idea".into(),
                ".cache".into(),
            ],
            concurrency: 4,
            timeout_secs: 120,
            proxy: String::new(),
            onboarding_done: false,
            last_project: None,
            request_budget_tokens: 32_000,
            max_budget_tokens: 400_000,
            price_input_per_m: 0.15,
            price_output_per_m: 0.60,
            price_cache_per_m: 0.003,
            price_source: "DeepSeek 官方价格页 https://api-docs.deepseek.com/quick_start/pricing（deepseek-flash 非高峰价）".into(),
            price_effective: "2026-12-31；高峰时段 UTC 周一至周五 01:00–04:00、06:00–10:00 为 2 倍，请按实际服务商与时段调整".into(),
            reduce_motion: false,
            default_view: "files".into(),
            code_theme_light: "one-light".into(),
            code_theme_dark: "one-dark".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ScanFailure {
    pub file: String,
    /// 界面直接展示的一句话结论。
    pub reason: String,
    /// 分类：parse（静态解析）/ ai_incomplete（AI 未完成，不算失败）/ ai_error（AI 调用失败）。
    #[serde(default)]
    pub kind: String,
    /// 原始报文 / 底层错误，默认折叠，可复制。
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ScanSummary {
    pub files: usize,
    pub succeeded: usize,
    pub failed: usize,
    /// 跳过（二进制 / 超大 / 敏感 / 空文件）
    pub skipped: usize,
    /// 缓存命中：哈希未变、无需重新解析的文件数
    pub cache_hits: usize,
    pub blocks: usize,
    pub pseudocode: usize,
    pub edges: usize,
    pub elapsed_ms: u64,
    /// 本次扫描 AI 调用的 token 统计：
    /// prompt_tokens = 输入合计（缓存命中 + 未命中），completion_tokens = 输出，
    /// cached_tokens = 输入缓存命中（prompt_cache_hit_tokens / prompt_tokens_details.cached_tokens），
    /// cache_miss_tokens = 输入未命中（prompt_cache_miss_tokens 或 合计−命中）。
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub cached_tokens: u64,
    #[serde(default)]
    pub cache_miss_tokens: u64,
    /// 预估费用（美元）。未配置价格表或数据不足时为 None → 界面显示「无法估算」。
    pub cost_usd: Option<f64>,
    /// 本次扫描预算上限与是否因预算停止。
    pub budget_limit: u64,
    pub budget_hit: bool,
    pub failures: Vec<ScanFailure>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ScanProgress {
    pub running: bool,
    pub paused: bool,
    pub phase: String,
    /// 已完成（成功 + 失败）；与 total、skipped 一起对账：succeeded + failed + skipped == total
    pub done: usize,
    pub total: usize,
    pub ai_done: usize,
    pub ai_total: usize,
    pub current_file: Option<String>,
    pub message: String,
    pub error: Option<String>,
    #[serde(default)]
    pub concurrency: usize,
    #[serde(default)]
    pub succeeded: usize,
    #[serde(default)]
    pub failed: usize,
    #[serde(default)]
    pub skipped: usize,
    /// 已写入本地缓存（已分析）的文件数
    #[serde(default)]
    pub cached: usize,
    #[serde(default)]
    pub eta_secs: u64,
    #[serde(default)]
    pub failures: Vec<ScanFailure>,
    #[serde(default)]
    pub summary: Option<ScanSummary>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileEntry {
    pub id: String,
    pub rel_path: String,
    pub name: String,
    pub dir: String,
    pub ext: String,
    pub language: String,
    pub monaco_language: String,
    pub size: u64,
    pub lines: usize,
    pub sensitive: bool,
    pub binary: bool,
    pub large: bool,
    pub parse_degraded: bool,
    pub analyzed: bool,
    pub hash: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileList {
    pub root: String,
    pub name: String,
    pub files: Vec<FileEntry>,
    pub excluded: Vec<String>,
    pub scanned: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileContent {
    pub id: String,
    pub rel_path: String,
    pub name: String,
    pub content: String,
    pub language: String,
    pub monaco_language: String,
    pub lines: usize,
    pub large: bool,
    pub sensitive: bool,
    pub binary: bool,
    pub notice: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SymbolInfo {
    pub id: String,
    pub file_id: String,
    pub name: String,
    pub qualname: String,
    pub kind: String,
    pub start_line: usize,
    pub end_line: usize,
    pub signature: String,
    pub exported: bool,
    pub parent: Option<String>,
    pub calls: Vec<String>,
    pub doc: String,
    pub heritage: String,
    pub members: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ImportInfo {
    pub specifier: String,
    pub resolved: Option<String>,
    pub kind: String,
    pub names: Vec<String>,
    pub line: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ExportInfo {
    pub name: String,
    pub kind: String,
    pub signature: String,
    pub line: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FactField {
    pub field: String,
    pub label: String,
    pub value: String,
    pub source: String,
    pub confidence: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PseudoNode {
    pub id: String,
    pub file_id: String,
    pub parent_id: Option<String>,
    pub kind: String,
    pub level: usize,
    pub square: usize,
    pub title: String,
    pub symbol: Option<String>,
    pub symbol_kind: Option<String>,
    pub start_line: usize,
    pub end_line: usize,
    pub summary: String,
    pub source: String,
    pub confidence: String,
    pub stale: bool,
    pub order_index: i64,
    pub annotated: bool,
    pub fields: Vec<FactField>,
    /// 单行 JSON 结构切块：UTF-16 字符区间 [start, end)；普通文件为空
    #[serde(default)]
    pub char_start: Option<usize>,
    #[serde(default)]
    pub char_end: Option<usize>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ReadingStep {
    pub position: usize,
    pub node_id: String,
    pub label: String,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Pitfall {
    pub id: String,
    pub node_id: Option<String>,
    pub text: String,
    pub confidence: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ImpactEdge {
    pub node_id: String,
    pub target_file: String,
    pub kind: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LineNote {
    pub id: String,
    pub file_id: String,
    pub line: usize,
    pub content_hash: String,
    pub text: String,
    pub source: String,
    pub updated_at: i64,
    pub stale: bool,
    pub tokens: u64,
    pub elapsed_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GlossaryTerm {
    pub id: String,
    pub term: String,
    pub aliases: String,
    pub meaning: String,
    pub kind: String,
    pub first_file: Option<String>,
    pub first_line: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GuideStep {
    pub file_id: String,
    pub rel_path: String,
    pub file_name: String,
    pub symbol: Option<String>,
    pub line: usize,
    pub end_line: usize,
    pub problem: String,
    pub pattern: String,
    pub next: String,
    pub reason: String,
    /// 该条目的作用（确定性补齐：优先 AI 作用，其次摘要）
    #[serde(default)]
    pub role: String,
    /// 该条目回答的问题
    #[serde(default)]
    pub question: String,
    /// 谁调用 / 依赖它（直接引用它的文件）
    #[serde(default)]
    pub callers: Vec<String>,
    /// 它依赖谁（它导入的文件）
    #[serde(default)]
    pub deps: Vec<String>,
    /// 涉及的关键数据结构 / 状态存放位置
    #[serde(default)]
    pub state: String,
    /// 改动这里会影响什么
    #[serde(default)]
    pub impact: String,
    /// 读这一条目之前需要先懂的概念
    #[serde(default)]
    pub concepts: Vec<String>,
    /// 所在模块
    #[serde(default)]
    pub module: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Guide {
    pub summary: String,
    pub steps: Vec<GuideStep>,
    pub generated_at: Option<i64>,
    pub model: Option<String>,
    /// 阅读顺序的理由（为什么先看这些再看那些）
    #[serde(default)]
    pub order_reason: String,
    /// 读之前需要先掌握的概念（术语表摘录）
    #[serde(default)]
    pub concepts: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RoadmapStage {
    pub title: String,
    pub detail: String,
    pub files: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Roadmap {
    pub summary: String,
    pub detail: String,
    pub stages: Vec<RoadmapStage>,
    pub generated_at: Option<i64>,
    pub model: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PseudocodeFile {
    pub file_id: String,
    pub rel_path: String,
    pub name: String,
    pub ext: String,
    pub language: String,
    pub monaco_language: String,
    pub lines: usize,
    pub summary_one: String,
    pub summary_detail: String,
    pub summary_source: String,
    pub ai_status: String,
    pub ai_error: Option<String>,
    pub generated_model: Option<String>,
    pub generated_at: Option<i64>,
    pub needs_review: bool,
    pub nodes: Vec<PseudoNode>,
    pub reading_order: Vec<ReadingStep>,
    pub pitfalls: Vec<Pitfall>,
    pub impact: Vec<ImpactEdge>,
    pub notes: Vec<LineNote>,
    pub glossary: Vec<GlossaryTerm>,
    pub symbols: Vec<SymbolInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GraphNode {
    pub id: String,
    pub rel_path: String,
    pub name: String,
    pub dir: String,
    pub module: String,
    pub module_label: String,
    pub summary: String,
    pub lines: usize,
    pub language: String,
    pub exports_count: usize,
    pub imports_count: usize,
    pub importers_count: usize,
    pub cycle_count: usize,
    pub in_cycle: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    /// import / flow / logic
    pub kind: String,
    /// static / L1 / L2 / AI
    pub origin: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GraphGroup {
    pub id: String,
    /// 模块目录名（不带完整路径，如 components）
    pub label: String,
    /// 模块整体作用（≤24 字，提示词生成并缓存；未生成时为空字符串）
    pub summary: String,
    pub files: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub groups: Vec<GraphGroup>,
    pub cycles: Vec<Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ImporterInfo {
    pub file_id: String,
    pub symbols: Vec<String>,
    pub line: usize,
    pub kind: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileDetail {
    pub file: FileEntry,
    pub module: String,
    pub module_label: String,
    pub summary_one: String,
    pub summary_detail: String,
    pub summary_source: String,
    pub exports: Vec<ExportInfo>,
    pub imports: Vec<ImportInfo>,
    pub importers: Vec<ImporterInfo>,
    pub cycles: Vec<Vec<String>>,
    pub symbols: Vec<SymbolInfo>,
    pub notes_count: usize,
    pub reading_order: Vec<ReadingStep>,
    pub pitfalls: Vec<Pitfall>,
    pub impact: Vec<ImpactEdge>,
    pub glossary: Vec<GlossaryTerm>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelOption {
    pub id: String,
    /// 模型上下文窗口；None 表示未知（不臆测）。
    pub context_length: Option<u32>,
    pub note: String,
    pub json: bool,
    pub default: bool,
    pub manual: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct VerifyResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub models: Vec<ModelOption>,
    pub models_unavailable: bool,
    pub message: String,
    pub error: Option<String>,
    pub error_kind: Option<String>,
    /// 原始响应体 / 底层错误链，仅在界面「详情」折叠区展示与复制
    #[serde(default)]
    pub error_detail: Option<String>,
}

/// 模型目录条目（供设置页表格与对话模型选择器使用）。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelEntry {
    pub provider: String,
    pub id: String,
    pub context_length: Option<u32>,
    pub manual: bool,
    /// true = 已添加（用户显式添加或当前模型）；false = 服务商列表中的可选项。
    pub added: bool,
    pub is_current: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelCatalog {
    pub provider: String,
    pub models: Vec<ModelEntry>,
    pub fetched_at: Option<i64>,
    pub stale: bool,
    pub error: Option<String>,
    pub models_unavailable: bool,
    pub refresh_interval_secs: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StoredModel {
    pub provider: String,
    pub id: String,
    pub context_length: Option<u32>,
    pub manual: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RemovedModel {
    pub provider: String,
    pub id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ApiModelInfo {
    pub id: String,
    pub context_length: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProviderModelCache {
    pub fetched_at: i64,
    pub models: Vec<ApiModelInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct ModelStore {
    pub added: Vec<StoredModel>,
    pub removed: Vec<RemovedModel>,
    pub cache: HashMap<String, ProviderModelCache>,
    /// 用户在各服务商上填写过的 Base URL（自定义 / 本地模型）。
    pub base_urls: HashMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NewModelInput {
    pub id: String,
    pub context_length: Option<u32>,
    pub manual: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ChatAttachment {
    #[serde(default)]
    pub rel_path: String,
    #[serde(default)]
    pub start_line: usize,
    #[serde(default)]
    pub end_line: usize,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub breadcrumb: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub code: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ChatContext {
    #[serde(default)]
    pub file_id: Option<String>,
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub line: Option<usize>,
    #[serde(default)]
    pub attachments: Vec<ChatAttachment>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ChatResult {
    pub content: String,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub cost_usd: f64,
    pub elapsed_ms: u64,
    pub model: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ExplainResult {
    pub text: String,
    pub context_start: usize,
    pub context_end: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub cost_usd: f64,
    pub elapsed_ms: u64,
    pub model: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Estimate {
    pub files: usize,
    pub source_files: usize,
    pub batches: usize,
    pub est_input_tokens: u64,
    pub est_output_tokens: u64,
    pub est_cost_usd: f64,
    pub excluded: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProjectSnapshot {
    pub root: Option<String>,
    pub name: Option<String>,
    pub files: Vec<FileEntry>,
    pub excluded: Vec<String>,
    pub scanned: bool,
    pub scan: ScanProgress,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GenerateResult {
    pub pseudocode: PseudocodeFile,
    pub ok: bool,
    pub error: Option<String>,
}
