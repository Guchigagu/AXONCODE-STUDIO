const KNOWN: Record<string, string> = {
  "deepseek-chat": "DeepSeek-V4.1-Flash",
  "deepseek-reasoner": "DeepSeek-V4.1-Pro",
  "deepseek-v3": "DeepSeek-V3",
  "deepseek-r1": "DeepSeek-R1",
  "gpt-4o-mini": "GPT-4o mini",
  "gpt-4o": "GPT-4o",
  "gpt-4.1": "GPT-4.1",
  "gpt-4.1-mini": "GPT-4.1 mini",
  "o3-mini": "o3-mini",
  "claude-3-5-sonnet": "Claude 3.5 Sonnet",
  "claude-3-5-haiku": "Claude 3.5 Haiku",
  "claude-sonnet-4": "Claude Sonnet 4",
  "qwen-plus": "通义千问 Plus",
  "qwen-turbo": "通义千问 Turbo",
  "qwen-max": "通义千问 Max",
  "glm-4-flash": "智谱 GLM-4 Flash",
  "glm-4-plus": "智谱 GLM-4 Plus",
  "glm-4-air": "智谱 GLM-4 Air",
  "moonshot-v1-8k": "Moonshot V1 8K",
  "moonshot-v1-32k": "Moonshot V1 32K",
  "moonshot-v1-128k": "Moonshot V1 128K",
};

const VENDOR_LABEL: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
  google: "Google",
  "meta-llama": "Llama",
  meta: "Llama",
  mistralai: "Mistral",
  qwen: "通义千问",
  alibaba: "通义千问",
  zhipu: "智谱",
  moonshot: "Moonshot",
  xai: "Grok",
  cohere: "Cohere",
};

function prettifySegment(seg: string): string {
  return seg
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d/.test(part)) {
        return part
          .replace(/b$/, "B")
          .replace(/k$/, "K")
          .replace(/m$/, "M");
      }
      if (part.length <= 3 && part.toLowerCase() === part) {
        return part.charAt(0).toUpperCase() + part.slice(1);
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

export function modelDisplayName(id: string): string {
  const raw = (id ?? "").trim();
  if (!raw) return "未配置模型";
  const lower = raw.toLowerCase();
  if (KNOWN[lower]) return KNOWN[lower];
  if (raw.includes("/")) {
    const idx = raw.lastIndexOf("/");
    const vendor = raw.slice(0, idx).toLowerCase();
    const model = raw.slice(idx + 1);
    const mKnown = KNOWN[model.toLowerCase()];
    if (mKnown) {
      if (vendor === "deepseek") return mKnown;
      const prefix = VENDOR_LABEL[vendor];
      return prefix ? `${prefix} ${mKnown}` : mKnown;
    }
    const prefix = VENDOR_LABEL[vendor] ?? prettifySegment(vendor);
    const name = prettifySegment(model);
    return prefix && !name.toLowerCase().startsWith(prefix.toLowerCase()) ? `${prefix} ${name}` : name;
  }
  return prettifySegment(raw);
}

export interface ModelChoice {
  id: string;
  context_length?: number | null;
  note?: string;
}

const SESSION_KEY = "axoncode.model.session.v1";

function readSessionMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return {};
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function rememberSessionModel(sessionKey: string, modelId: string) {
  try {
    const map = readSessionMap();
    map[sessionKey] = modelId;
    localStorage.setItem(SESSION_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function recallSessionModel(sessionKey: string): string | null {
  try {
    return readSessionMap()[sessionKey] ?? null;
  } catch {
    return null;
  }
}

export { VENDOR_LABEL };
