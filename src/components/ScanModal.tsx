import React, { useEffect, useRef, useState } from "react";
import type { ScanProgress } from "../types";

interface Props {
  open: boolean;
  scan: ScanProgress;
  onClose: () => void;
  onCancel: () => void;
  /** 价格表来源与生效日期（随配置持久化，摘要里一并展示便于追溯） */
  priceInfo?: { source?: string; effective?: string } | null;
}

function phaseZh(scan: ScanProgress): string {
  if (scan.phase === "done") return "扫描完成";
  if (scan.phase === "cancelled") return "已取消";
  if (scan.phase === "error") return "扫描中断";
  if (scan.phase === "write") return "写入结果";
  if (scan.phase === "inventory") return "枚举文件";
  if (scan.phase === "parse") return "切块解析";
  if (scan.phase === "graph") return "生成关系";
  if (scan.phase === "ai") {
    if (
      scan.message.includes("路线图") ||
      scan.message.includes("学习路径") ||
      scan.message.includes("模块") ||
      scan.message.includes("调用关系") ||
      scan.message.includes("逻辑")
    ) {
      return "生成关系";
    }
    if (scan.ai_total === 0 && scan.message.includes("最新")) return "生成伪代码";
    return "生成伪代码";
  }
  return "扫描中";
}

function progressPct(scan: ScanProgress): number {
  if (scan.phase === "done" || scan.phase === "write") return 100;
  if (scan.phase === "ai" && (scan.ai_total ?? 0) > 0) {
    const ratio = (scan.ai_done ?? 0) / (scan.ai_total ?? 1);
    return Math.min(99, 88 + Math.round(ratio * 11));
  }
  if (scan.total > 0) {
    const accounted = (scan.succeeded ?? 0) + (scan.failed ?? 0) + (scan.skipped ?? 0);
    const used = scan.phase === "inventory" ? scan.done : Math.max(scan.done, accounted);
    return Math.min(95, Math.round((used / Math.max(1, scan.total)) * 100));
  }
  return 4;
}

function failKindLabel(kind?: string): string {
  if (kind === "ai_incomplete") return "AI 未完成";
  if (kind === "ai_error") return "AI 调用失败";
  if (kind === "parse") return "静态解析失败";
  return "失败";
}

function useCanvasLoop(
  active: boolean,
  fps: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, tick: number) => void,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fit = () => {
      const r = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width));
      const h = Math.max(1, Math.round(r.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
    };
    fit();
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let tick = 0;
    const step = () => {
      fit();
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawRef.current(ctx, w, h, tick++);
    };
    step();
    const id = window.setInterval(step, Math.max(60, Math.round(1000 / fps)));
    const onResize = () => fit();
    window.addEventListener("resize", onResize);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", onResize);
    };
  }, [active, fps]);
  return canvasRef;
}

function SnakeCanvas({ active }: { active: boolean }) {
  const cell = 12;
  const cols = 22;
  const rows = 18;
  const stateRef = useRef({
    snake: [
      { x: 6, y: 6 },
      { x: 5, y: 6 },
      { x: 4, y: 6 },
    ],
    dir: { x: 1, y: 0 },
    pending: [] as { x: number; y: number }[],
    food: { x: 14, y: 8 },
    dead: 0,
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(k)) return;
      const root = document.querySelector(".scan-modal");
      if (!root || !root.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      const st = stateRef.current;
      const map: Record<string, { x: number; y: number }> = {
        ArrowUp: { x: 0, y: -1 },
        ArrowDown: { x: 0, y: 1 },
        ArrowLeft: { x: -1, y: 0 },
        ArrowRight: { x: 1, y: 0 },
      };
      const nd = map[k];
      if (!nd) return;
      if (nd.x === -st.dir.x && nd.y === -st.dir.y) return;
      const last = st.pending[st.pending.length - 1] || st.dir;
      if (nd.x === last.x && nd.y === last.y) return;
      if (st.pending.length < 2) st.pending.push(nd);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  const canvasRef = useCanvasLoop(active, 9, (ctx, w, h) => {
    const st = stateRef.current;
    if (st.pending.length) {
      st.dir = st.pending.shift()!;
    }
    const head = st.snake[0];
    let next = { x: head.x + st.dir.x, y: head.y + st.dir.y };
    if (next.x < 0 || next.y < 0 || next.x >= cols || next.y >= rows || st.snake.some((s) => s.x === next.x && s.y === next.y)) {
      st.snake = [
        { x: 6, y: 6 },
        { x: 5, y: 6 },
        { x: 4, y: 6 },
      ];
      st.dir = { x: 1, y: 0 };
      st.pending = [];
      next = { x: 7, y: 6 };
    }
    st.snake.unshift(next);
    if (next.x === st.food.x && next.y === st.food.y) {
      st.food = { x: Math.floor(Math.random() * cols), y: Math.floor(Math.random() * rows) };
    } else {
      st.snake.pop();
    }
    const padX = Math.max(0, (w - cols * cell) / 2);
    const padY = Math.max(0, (h - rows * cell) / 2);
    ctx.fillStyle = "#0c0c0c";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= cols; x++) {
      ctx.beginPath();
      ctx.moveTo(padX + x * cell + 0.5, padY);
      ctx.lineTo(padX + x * cell + 0.5, padY + rows * cell);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      ctx.beginPath();
      ctx.moveTo(padX, padY + y * cell + 0.5);
      ctx.lineTo(padX + cols * cell, padY + y * cell + 0.5);
      ctx.stroke();
    }
    ctx.fillStyle = "#8a8a8a";
    ctx.fillRect(padX + st.food.x * cell + 2, padY + st.food.y * cell + 2, cell - 4, cell - 4);
    st.snake.forEach((s, i) => {
      ctx.fillStyle = i === 0 ? "#f4f4f4" : i < 4 ? "#cfcfcf" : "#a3a3a3";
      ctx.fillRect(padX + s.x * cell + 1, padY + s.y * cell + 1, cell - 2, cell - 2);
    });
  });

  return <canvas ref={canvasRef} className="scan-canvas" />;
}

export function ScanModal({ open, scan, onClose, onCancel, priceInfo }: Props) {
  const [winActive, setWinActive] = useState(true);
  const [showFailures, setShowFailures] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    cancelledRef.current = false;
    setShowFailures(false);
    setWinActive(document.visibilityState === "visible" && document.hasFocus());
    const onBlur = () => setWinActive(false);
    const onFocus = () => setWinActive(true);
    const onVis = () => setWinActive(document.visibilityState === "visible" && document.hasFocus());
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    const t = window.setTimeout(() => modalRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [open]);

  if (!open) return null;

  const pct = progressPct(scan);
  const running = scan.running;
  const done = scan.phase === "done";
  const summary = scan.summary ?? null;
  const failures = summary?.failures ?? scan.failures ?? [];
  const total = scan.total;
  const current = scan.done;
  const failed = scan.failed ?? failures.filter((f) => f.kind !== "ai_incomplete").length;
  const succeeded = scan.succeeded ?? Math.max(0, current - failed);
  const skipped = scan.skipped ?? 0;
  const cached = scan.cached ?? 0;
  const incomplete = failures.filter((f) => f.kind === "ai_incomplete").length;
  const conc = scan.concurrency ?? 1;
  const copyFailure = (idx: number, f: { file: string; reason: string; kind?: string; detail?: string | null }) => {
    const text = `${f.file}\t${failKindLabel(f.kind)}：${f.reason}${f.detail ? `\n${f.detail}` : ""}`;
    const doneCb = () => {
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx((v) => (v === idx ? null : v)), 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(doneCb).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* ignore */
      }
      document.body.removeChild(ta);
      doneCb();
    }
  };
  const etaText = (() => {
    if (!running) return "";
    if (scan.eta_secs && scan.eta_secs > 0) {
      // 与「总耗时」统一使用「秒」并保留 1 位小数
      return `预计剩余 ${Number(scan.eta_secs).toFixed(1)} 秒`;
    }
    return "正在估算剩余时间";
  })();
  const fmtInt = (n: number | undefined | null) => Number(n ?? 0).toLocaleString("en-US");
  const tokPrompt = summary?.prompt_tokens ?? 0;
  const tokHit = summary?.cached_tokens ?? 0;
  const tokMiss = summary?.cache_miss_tokens ?? Math.max(0, tokPrompt - tokHit);
  const tokCompletion = summary?.completion_tokens ?? 0;
  const elapsedSec = summary ? summary.elapsed_ms / 1000 : 0;
  const statCell = (label: string, num: string, unit?: string, cls?: string) => (
    <div className={`scan-stat ${cls ?? ""}`.trim()}>
      <span className="stat-label">{label}</span>
      <b className="stat-val">
        <span className="stat-num">{num}</span>
        {unit ? <span className="stat-unit">{unit}</span> : null}
      </b>
    </div>
  );

  return (
    <div className="scan-backdrop">
      <div className="scan-modal" ref={modalRef} tabIndex={-1}>
        <div className="scan-modal-head" data-tauri-drag-region>
          <span className="scan-modal-title">项目扫描</span>
          <span className="scan-modal-sub">{scan.paused ? "已暂停" : phaseZh(scan)}</span>
          <span className="grow" />
          <span className="scan-modal-conc">并发 {conc}</span>
        </div>
        <div className="scan-modal-body">
          <div className="scan-info">
            {done && summary ? (
              <div className="scan-summary">
                <div className="scan-summary-title">扫描完成</div>
                <div className="scan-summary-grid">
                  {statCell("总文件数", fmtInt(summary.files), "个")}
                  {statCell("成功", fmtInt(summary.succeeded), "个")}
                  {statCell("失败", fmtInt(summary.failed), "个", summary.failed > 0 ? "scan-fail-count" : "")}
                  {statCell("跳过（二进制 / 超大）", fmtInt(summary.skipped), "个")}
                  {statCell("内容块", fmtInt(summary.blocks), "块")}
                  {statCell("伪代码块", fmtInt(summary.pseudocode), "块")}
                  {statCell("关系边", fmtInt(summary.edges), "条")}
                  {statCell("解析缓存命中", fmtInt(summary.cache_hits), "个")}
                  {statCell("总耗时", elapsedSec.toFixed(1), "秒")}
                  {statCell("输入 token（缓存命中）", fmtInt(tokHit), "tokens")}
                  {statCell("输入 token（未命中）", fmtInt(tokMiss), "tokens")}
                  {statCell("输入 token（合计）", fmtInt(tokPrompt), "tokens")}
                  {statCell("输出 token", fmtInt(tokCompletion), "tokens")}
                  {statCell(
                    "预估费用",
                    summary.cost_usd === null || summary.cost_usd === undefined
                      ? "无法估算"
                      : `$${summary.cost_usd.toFixed(4)}`,
                    undefined,
                    "scan-cost-cell",
                  )}
                </div>
                {summary.cost_usd === null || summary.cost_usd === undefined ? (
                  <div className="scan-cost-hint">
                    未配置价格表（设置 → 扫描 → 高级 → 价格表），无法估算本次费用。
                  </div>
                ) : null}
                {priceInfo ? (
                  <div className="scan-price-info">
                    价格来源：{priceInfo.source || "未配置"}；生效日期：{priceInfo.effective || "未配置"}
                  </div>
                ) : null}
                {summary.budget_hit ? (
                  <div className="scan-budget-hit">
                    已达到预算上限（{summary.budget_limit ?? 0} tokens），超出部分的 AI 讲解已停止，静态解析结果保留。
                  </div>
                ) : null}
                {failures.length > 0 ? (
                  <button className="btn scan-fail-toggle" onClick={() => setShowFailures((v) => !v)}>
                    {showFailures ? "收起失败明细" : `查看失败明细（失败 ${summary.failed}${incomplete > 0 ? ` · AI 未完成 ${incomplete}` : ""}）`}
                  </button>
                ) : null}
                {showFailures && failures.length > 0 ? (
                  <div className="scan-fail-list">
                    {failures.slice(0, 80).map((f, i) => (
                      <div className="scan-fail-row" key={`${f.file}-${f.kind ?? ""}-${i}`}>
                        <div className="scan-fail-head">
                          <span className="mono scan-fail-file">{f.file}</span>
                          <span className={`scan-fail-kind ${f.kind ?? ""}`}>{failKindLabel(f.kind)}</span>
                          <span className="scan-fail-reason">{f.reason}</span>
                          <button
                            className="btn scan-copy-btn"
                            onClick={() => copyFailure(i, f)}
                            title="复制失败原因"
                          >
                            {copiedIdx === i ? "已复制" : "复制"}
                          </button>
                        </div>
                        {f.detail ? (
                          <details className="scan-fail-detail">
                            <summary>原始报文</summary>
                            <pre>{f.detail}</pre>
                          </details>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <div className="scan-phase-row">
                  <span className="scan-phase-name">{scan.paused ? "已暂停" : phaseZh(scan)}</span>
                  <span className="scan-pct">{pct}%</span>
                </div>
                <div className="scan-bar-big">
                  <i style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
                <div className="scan-count-row">
                  <span>
                    <b>{current}</b> / {total}
                  </span>
                  <span>成功 {succeeded}</span>
                  <span className={failed > 0 ? "scan-fail-count" : ""}>失败 {failed}</span>
                  <span>跳过 {skipped}</span>
                </div>
                <div className="scan-cache-row">
                  已写入缓存 <b>{cached}</b> 个文件
                  {scan.phase === "ai" && (scan.ai_total ?? 0) > 0 ? (
                    <span className="scan-ai-row">
                      {" · "}AI 讲解 {scan.ai_done ?? 0} / {scan.ai_total}
                    </span>
                  ) : null}
                </div>
                <div className="scan-stage-msg" title={scan.message}>
                  {scan.message || phaseZh(scan)}
                </div>
                {scan.current_file ? (
                  <div className="scan-current" title={scan.current_file}>
                    {scan.current_file}
                  </div>
                ) : null}
                <div className="scan-eta">{etaText}</div>
                {scan.error ? <div className="scan-error">{scan.error}</div> : null}
              </>
            )}
          </div>
          <div className="scan-anim">
            <div
              className="scan-anim-stage"
              onMouseDown={() => {
                modalRef.current?.focus();
              }}
            >
              <SnakeCanvas active={winActive && open} />
            </div>
            <div className="scan-anim-hint">点击动画区后用方向键操作</div>
          </div>
        </div>
        <div className="scan-modal-foot">
          {done ? (
            <>
              <span className="scan-foot-note">结果已写入本地缓存</span>
              <span className="grow" />
              <button
                className="btn primary"
                onClick={() => {
                  cancelledRef.current = false;
                  onClose();
                }}
              >
                查看结果
              </button>
            </>
          ) : (
            <>
              <span className="scan-foot-note">{scan.message || phaseZh(scan)}</span>
              <span className="grow" />
              <button
                className="btn scan-cancel-btn"
                onClick={() => {
                  if (cancelledRef.current) return;
                  cancelledRef.current = true;
                  onCancel();
                }}
              >
                取消扫描
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
