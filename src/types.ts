export interface ProviderPreset {
  id: string;
  name: string;
  base_url: string;
  default_model: string;
  adapter: string;
  key_url: string | null;
  supports_model_list: boolean;
  host_hint: string;
}

export interface Settings {
  provider: string;
  base_url: string;
  model: string;
  adapter: string;
  theme: string;
  font_size: number;
  show_line_numbers: boolean;
  pitfalls: boolean;
  glossary: boolean;
  line_note_limit: number;
  ignore_rules: string[];
  concurrency: number;
  timeout_secs: number;
  proxy: string;
  onboarding_done: boolean;
  last_project: string | null;
  request_budget_tokens: number;
  max_budget_tokens: number;
  /** 价格表（每百万 token，美元）；未配置（0）时费用显示「无法估算」。 */
  price_input_per_m: number;
  price_output_per_m: number;
  price_cache_per_m: number;
  /** 价格表来源与生效日期（随配置持久化） */
  price_source?: string;
  price_effective?: string;
  reduce_motion: boolean;
  default_view: string;
  code_theme_light: string;
  code_theme_dark: string;
}

export interface ScanFailure {
  file: string;
  reason: string;
  kind?: string;
  detail?: string | null;
}

export interface ScanSummary {
  files: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cache_hits: number;
  blocks: number;
  pseudocode: number;
  edges: number;
  elapsed_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
  cache_miss_tokens?: number;
  cost_usd?: number | null;
  budget_limit?: number;
  budget_hit?: boolean;
  failures: ScanFailure[];
}

export interface ScanProgress {
  running: boolean;
  paused: boolean;
  phase: string;
  done: number;
  total: number;
  ai_done: number;
  ai_total: number;
  current_file: string | null;
  message: string;
  error: string | null;
  concurrency?: number;
  succeeded?: number;
  failed?: number;
  skipped?: number;
  cached?: number;
  eta_secs?: number;
  failures?: ScanFailure[];
  summary?: ScanSummary | null;
}

export interface FileEntry {
  id: string;
  rel_path: string;
  name: string;
  dir: string;
  ext: string;
  language: string;
  monaco_language: string;
  size: number;
  lines: number;
  sensitive: boolean;
  binary: boolean;
  large: boolean;
  parse_degraded: boolean;
  analyzed: boolean;
  hash: string;
}

export interface FileList {
  root: string;
  name: string;
  files: FileEntry[];
  excluded: string[];
  scanned: boolean;
}

export interface FileContent {
  id: string;
  rel_path: string;
  name: string;
  content: string;
  language: string;
  monaco_language: string;
  lines: number;
  large: boolean;
  sensitive: boolean;
  binary: boolean;
  notice: string | null;
}

export interface SymbolInfo {
  id: string;
  file_id: string;
  name: string;
  qualname: string;
  kind: string;
  start_line: number;
  end_line: number;
  signature: string;
  exported: boolean;
  parent: string | null;
  calls: string[];
  doc: string;
  heritage: string;
  members: string[];
}

export interface ImportInfo {
  specifier: string;
  resolved: string | null;
  kind: string;
  names: string[];
  line: number;
}

export interface ExportInfo {
  name: string;
  kind: string;
  signature: string;
  line: number;
}

export interface FactField {
  field: string;
  label: string;
  value: string;
  source: string;
  confidence: string;
}

export interface PseudoNode {
  id: string;
  file_id: string;
  parent_id: string | null;
  kind: string;
  level: number;
  square: number;
  title: string;
  symbol: string | null;
  symbol_kind: string | null;
  start_line: number;
  end_line: number;
  summary: string;
  source: string;
  confidence: string;
  stale: boolean;
  order_index: number;
  annotated: boolean;
  fields: FactField[];
  char_start?: number | null;
  char_end?: number | null;
}

export interface ReadingStep {
  position: number;
  node_id: string;
  label: string;
  start_line: number;
  end_line: number;
}

export interface Pitfall {
  id: string;
  node_id: string | null;
  text: string;
  confidence: string;
}

export interface ImpactEdge {
  node_id: string;
  target_file: string;
  kind: string;
}

export interface LineNote {
  id: string;
  file_id: string;
  line: number;
  content_hash: string;
  text: string;
  source: string;
  updated_at: number;
  stale: boolean;
  tokens: number;
  elapsed_ms: number;
}

export interface GlossaryTerm {
  id: string;
  term: string;
  aliases: string;
  meaning: string;
  kind: string;
  first_file: string | null;
  first_line: number;
}

export interface RoadmapStage {
  title: string;
  detail: string;
  files: string[];
}

export interface Roadmap {
  summary: string;
  detail: string;
  stages: RoadmapStage[];
  generated_at: number | null;
  model: string | null;
}

export interface PseudocodeFile {
  file_id: string;
  rel_path: string;
  name: string;
  ext: string;
  language: string;
  monaco_language: string;
  lines: number;
  summary_one: string;
  summary_detail: string;
  summary_source: string;
  ai_status: string;
  ai_error: string | null;
  generated_model: string | null;
  generated_at: number | null;
  needs_review: boolean;
  nodes: PseudoNode[];
  reading_order: ReadingStep[];
  pitfalls: Pitfall[];
  impact: ImpactEdge[];
  notes: LineNote[];
  glossary: GlossaryTerm[];
  symbols: SymbolInfo[];
}

export interface GraphNode {
  id: string;
  rel_path: string;
  name: string;
  dir: string;
  module: string;
  module_label: string;
  summary: string;
  lines: number;
  language: string;
  exports_count: number;
  imports_count: number;
  importers_count: number;
  cycle_count: number;
  in_cycle: boolean;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "import" | "flow" | "logic" | string;
  origin: "static" | "L1" | "L2" | "AI" | string;
  reason: string;
}

export interface GraphGroup {
  id: string;
  label: string;
  summary?: string;
  files: string[];
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];
  cycles: string[][];
}

export interface ImporterInfo {
  file_id: string;
  symbols: string[];
  line: number;
  kind: string;
}

export interface FileDetail {
  file: FileEntry;
  module: string;
  module_label: string;
  summary_one: string;
  summary_detail: string;
  summary_source: string;
  exports: ExportInfo[];
  imports: ImportInfo[];
  importers: ImporterInfo[];
  cycles: string[][];
  symbols: SymbolInfo[];
  notes_count: number;
  reading_order: ReadingStep[];
  pitfalls: Pitfall[];
  impact: ImpactEdge[];
  glossary: GlossaryTerm[];
}

export interface ModelOption {
  id: string;
  context_length: number | null;
  note: string;
  json: boolean;
  default: boolean;
  manual: boolean;
}

export interface ModelEntry {
  provider: string;
  id: string;
  context_length: number | null;
  manual: boolean;
  added: boolean;
  is_current: boolean;
}

export interface ModelCatalog {
  provider: string;
  models: ModelEntry[];
  fetched_at: number | null;
  stale: boolean;
  error: string | null;
  models_unavailable: boolean;
  refresh_interval_secs: number;
}

export interface NewModelInput {
  id: string;
  context_length: number | null;
  manual: boolean;
}

export interface VerifyResult {
  ok: boolean;
  latency_ms: number;
  models: ModelOption[];
  models_unavailable: boolean;
  message: string;
  error: string | null;
  error_kind: string | null;
  error_detail?: string | null;
}

export interface ChatMessage {
  role: string;
  content: string;
}

export interface ContextAttachment {
  rel_path: string;
  start_line: number;
  end_line: number;
  title?: string | null;
  breadcrumb?: string | null;
  mode?: "pseudo" | "source" | string;
  code: string;
}

export interface ChatContext {
  file_id?: string | null;
  rel_path?: string | null;
  symbol?: string | null;
  line?: number | null;
  attachments?: ContextAttachment[];
}

export interface ChatResult {
  content: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  elapsed_ms: number;
  model: string;
}

export interface ExplainResult {
  text: string;
  context_start: number;
  context_end: number;
  start_line: number;
  end_line: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  elapsed_ms: number;
  model: string;
}

export interface Estimate {
  files: number;
  source_files: number;
  batches: number;
  est_input_tokens: number;
  est_output_tokens: number;
  est_cost_usd: number;
  excluded: string[];
}

export interface ProjectSnapshot {
  root: string | null;
  name: string | null;
  files: FileEntry[];
  excluded: string[];
  scanned: boolean;
  scan: ScanProgress;
}

export interface GenerateResult {
  pseudocode: PseudocodeFile;
  ok: boolean;
  error: string | null;
}

export type ThemeMode = "system" | "light" | "dark" | "gray";

export interface GuideStep {
  file_id: string;
  rel_path: string;
  file_name: string;
  symbol: string | null;
  line: number;
  end_line: number;
  problem: string;
  pattern: string;
  next: string;
  reason: string;
  role?: string;
  question?: string;
  callers?: string[];
  deps?: string[];
  state?: string;
  impact?: string;
  concepts?: string[];
  module?: string;
}

export interface Guide {
  summary: string;
  steps: GuideStep[];
  generated_at: number | null;
  model: string | null;
  order_reason?: string;
  concepts?: string[];
}

export type Rail = "files" | "guide" | "graph" | "settings";
