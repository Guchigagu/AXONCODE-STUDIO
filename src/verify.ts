import type { VerifyResult } from "./types";

/** 校验成功：真实请求通过（/models 成功，或 404/405 后由 POST /chat/completions 兜底校验成功）。 */
export function isVerifySuccess(res: VerifyResult | null | undefined): boolean {
  return !!res && res.ok;
}

export function normalizeVerifyResult(res: VerifyResult): VerifyResult {
  return res;
}

export function networkVerifyResult(e: unknown): VerifyResult {
  const raw = String(e ?? "").replace(/^Error:\s*/i, "").trim();
  return {
    ok: false,
    latency_ms: 0,
    models: [],
    models_unavailable: false,
    message: "",
    error: raw
      ? `请求失败：${raw}。请检查网络与代理后重试。`
      : "请求失败：请检查网络与代理后重试。",
    error_kind: "network",
    error_detail: raw || null,
  };
}

export function verifyFailureLabel(kind?: string | null): string {
  switch (kind) {
    case "auth":
      return "鉴权失败";
    case "network":
      return "网络不可达";
    case "cert":
      return "证书校验失败";
    case "timeout":
      return "连接超时";
    case "balance":
      return "余额或配额不足";
    case "rate_limit":
      return "请求被限流";
    case "models_unavailable":
      return "模型列表获取失败";
    case "unsupported":
      return "不支持自动列出模型";
    case "models":
      return "模型列表解析失败";
    case "format":
      return "请求格式错误";
    case "bad_request":
      return "配置有误";
    case "server":
      return "服务端错误";
    case "no_key":
      return "未配置 API Key";
    case "keyring":
      return "凭据读写失败";
    default:
      return "连接校验失败";
  }
}

export function verifyFailureText(res: VerifyResult | null | undefined): string {
  if (!res) return "连接校验失败：请重试或更换服务商。";
  const detail = (res.error || "").trim();
  const label = verifyFailureLabel(res.error_kind);
  if (detail) {
    // 后端 message 已是「结论（HTTP xxx）：可执行建议」的一句话，直接展示
    if (detail.includes("：") || detail.startsWith(label)) return detail;
    return `${label}：${detail}`;
  }
  return `${label}：请检查配置后重试，或更换服务商。`;
}
