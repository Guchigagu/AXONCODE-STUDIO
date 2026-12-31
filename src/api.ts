import { invoke } from "@tauri-apps/api/core";
import type {
  ChatContext,
  ChatMessage,
  ChatResult,
  Estimate,
  ExplainResult,
  FileContent,
  FileDetail,
  FileList,
  GenerateResult,
  GlossaryTerm,
  GraphData,
  Guide,
  LineNote,
  ModelCatalog,
  NewModelInput,
  ProjectSnapshot,
  ProviderPreset,
  PseudocodeFile,
  Roadmap,
  ScanProgress,
  Settings,
  VerifyResult,
} from "./types";

export const api = {
  getProviders: () => invoke<ProviderPreset[]>("get_providers"),
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (settings: Settings) => invoke<Settings>("update_settings", { settings }),
  saveApiKey: (provider: string, key: string) => invoke<void>("save_api_key", { provider, key }),
  hasApiKey: (provider: string) => invoke<boolean>("has_api_key", { provider }),
  deleteApiKey: (provider: string) => invoke<void>("delete_api_key", { provider }),
  verifyProvider: (args: {
    provider: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    timeoutSecs?: number;
    proxy?: string;
  }) =>
    invoke<VerifyResult>("verify_provider", {
      provider: args.provider,
      apiKey: args.apiKey ?? null,
      baseUrl: args.baseUrl ?? null,
      model: args.model ?? null,
      timeoutSecs: args.timeoutSecs ?? null,
      proxy: args.proxy ?? null,
    }),
  estimateProject: (root: string, ignoreRules: string[], hasKey: boolean) =>
    invoke<Estimate>("estimate_project", { root, ignoreRules, hasKey }),
  openProject: (root: string) => invoke<ProjectSnapshot>("open_project", { root }),
  projectExists: (root: string) => invoke<boolean>("project_exists", { root }),
  getSnapshot: () => invoke<ProjectSnapshot>("get_project_snapshot"),
  startScan: (root?: string) => invoke<void>("start_scan", { root: root ?? null }),
  pauseScan: (paused: boolean) => invoke<void>("pause_scan", { paused }),
  cancelScan: () => invoke<void>("cancel_scan"),
  getScanStatus: () => invoke<ScanProgress>("get_scan_status"),
  getFiles: () => invoke<FileList>("get_files"),
  readFile: (fileId: string) => invoke<FileContent>("read_file", { fileId }),
  getPseudocode: (fileId: string) => invoke<PseudocodeFile | null>("get_pseudocode", { fileId }),
  getFileDetail: (fileId: string) => invoke<FileDetail | null>("get_file_detail", { fileId }),
  getGraph: () => invoke<GraphData>("get_graph"),
  getGlossary: () => invoke<GlossaryTerm[]>("get_glossary"),
  saveLineNote: (fileId: string, line: number, text: string, tokens?: number, elapsedMs?: number) =>
    invoke<LineNote | null>("save_line_note", { fileId, line, text, tokens: tokens ?? null, elapsedMs: elapsedMs ?? null }),
  deleteLineNote: (fileId: string, line: number) => invoke<void>("delete_line_note", { fileId, line }),
  explainLine: (fileId: string, line: number) => invoke<ExplainResult>("explain_line", { fileId, line }),
  explainRange: (fileId: string, startLine: number, endLine: number) =>
    invoke<ExplainResult>("explain_range", { fileId, startLine, endLine }),
  chat: (messages: ChatMessage[], context: ChatContext) => invoke<ChatResult>("chat", { messages, context }),
  generatePseudocode: (fileId: string, force: boolean) =>
    invoke<GenerateResult>("generate_pseudocode", { fileId, force }),
  clearCache: () => invoke<boolean>("clear_cache"),
  getDataDir: () => invoke<string>("get_data_dir"),
  getModelCatalog: (provider?: string, refresh?: boolean) =>
    invoke<ModelCatalog>("get_model_catalog", { provider: provider ?? null, refresh: refresh ?? false }),
  addModels: (provider: string, models: NewModelInput[], baseUrl?: string) =>
    invoke<void>("add_models", { provider, models, baseUrl: baseUrl ?? null }),
  setCurrentModel: (provider: string, id: string) =>
    invoke<Settings>("set_current_model", { provider, id }),
  removeModel: (provider: string, id: string) =>
    invoke<Settings>("remove_model", { provider, id }),
  getRoadmap: () => invoke<Roadmap | null>("get_roadmap"),
  getGuide: () => invoke<Guide | null>("get_guide"),
  generateGuide: () => invoke<Guide>("generate_guide"),
};
