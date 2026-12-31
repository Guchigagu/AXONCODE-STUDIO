import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as d3 from "d3-force";
import { Icon } from "../icons";
import type { GraphData, GraphEdge, GraphNode } from "../types";
import { cssFont } from "../utils";

/** 名称过长时依次：去扩展名/目录 -> 保留完整主干；不使用省略号截断。 */
function nodeLabelText(n: VNode): string {
  if (n.kind === "module") return n.label;
  return n.file?.name || n.label;
}

/** 估算世界坐标中的标签宽度（用于布局碰撞半径与框包围盒，保证固定下方标签不重叠） */
function estimateLabelW(n: { kind: "module" | "file"; label?: string; name?: string }): number {
  const text = n.kind === "module" ? n.label || "" : n.name || n.label || "";
  let w = 0;
  for (const ch of text) w += /[\u4e00-\u9fff]/.test(ch) ? 14 : 7.6;
  if (n.kind === "module") w = Math.max(w, 84);
  return Math.max(36, w + 10);
}

/* ---------- 标签矩形（圆点 + 固定下方标签，世界坐标）----------
 * 标签宽度随文件名变化；过长时在命名边界折成两行完整显示（不截断），换行后的高度同样计入碰撞矩形与框包围盒。
 */
const NAME_PX = 12.5;
const MOD_PX = 14;
const SUB_PX = 12;
const LABEL_LINE_H = 16;
const LABEL_GAP = 6;
const FILE_LABEL_MAX_W = 132;
const MOD_LABEL_MAX_W = 168;
const SHAPE_MIN_GAP = 8;

function glyphW(ch: string, px: number): number {
  if (ch === " ") return px * 0.32;
  if (/[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) return px;
  if (/[ilI1.,:;'|]/.test(ch)) return px * 0.34;
  if (/[mwMW]/.test(ch)) return px * 0.86;
  if (/[A-Z]/.test(ch)) return px * 0.66;
  return px * 0.6;
}
function textAdvance(text: string, px: number): number {
  let w = 0;
  for (const ch of text) w += glyphW(ch, px);
  return w;
}
function wrapLabelLines(text: string, px: number, maxW: number): string[] {
  if (textAdvance(text, px) <= maxW) return [text];
  const chars = [...text];
  if (chars.length <= 4) return [text];
  let best = Math.ceil(chars.length / 2);
  let bestScore = -Infinity;
  for (let i = 2; i <= chars.length - 2; i++) {
    const prev = chars[i - 1];
    const cur = chars[i];
    let score = 1;
    if (cur === "_" || cur === "-" || cur === "." || cur === "/") score = 4;
    else if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(cur)) score = 3;
    score -= (Math.abs(i - chars.length / 2) / chars.length) * 2;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return [chars.slice(0, best).join(""), chars.slice(best).join("")];
}
interface LabelMetrics {
  lines: string[];
  second: string;
  px: number;
  w: number;
  h: number;
}
const labelMetricsCache = new Map<string, LabelMetrics>();
let labelMetricHits = 0;
let labelMetricMisses = 0;
/** 最近一帧绘制的分项耗时（用于性能剖面：框/边/节点与标签/悬停框） */
let lastDrawProfile = {
  boxesMs: 0,
  edgesMs: 0,
  nodesMs: 0,
  tipMs: 0,
  totalMs: 0,
  measureTextCalls: 0,
  labelCacheHits: 0,
  labelCacheMisses: 0,
};
function labelMetricsOf(node: { kind: "module" | "file"; label?: string; file?: { name?: string } | null; count?: number }): LabelMetrics {
  const isModule = node.kind === "module";
  const name = isModule ? node.label || "" : node.file?.name || node.label || "";
  const count = isModule ? node.count ?? 0 : 0;
  const key = `${isModule ? "m" : "f"}|${name}|${count}`;
  const hit = labelMetricsCache.get(key);
  if (hit) {
    labelMetricHits++;
    return hit;
  }
  labelMetricMisses++;
  if (labelMetricsCache.size > 4000) labelMetricsCache.clear();
  const px = isModule ? MOD_PX : NAME_PX;
  const maxW = isModule ? MOD_LABEL_MAX_W : FILE_LABEL_MAX_W;
  const lines = wrapLabelLines(name, px, maxW);
  const nameW = Math.max(1, ...lines.map((l) => textAdvance(l, px)));
  const second = isModule ? `${count} 个文件` : "";
  const subW = second ? textAdvance(second, SUB_PX) : 0;
  const w = Math.max(nameW, subW) + 6;
  const h = lines.length * LABEL_LINE_H + (second ? LABEL_LINE_H : 0);
  const m: LabelMetrics = { lines, second, px, w, h };
  labelMetricsCache.set(key, m);
  return m;
}
/** 节点整体矩形：圆点 + 下方标签（含两行折行高度），用于碰撞检测与框包围盒 */
function shapeRectOf(n: { x: number; y: number; r: number; kind: "module" | "file"; label?: string; file?: { name?: string } | null; count?: number }): Rect {
  const m = labelMetricsOf(n);
  const hw = Math.max(n.r, m.w / 2 + 3);
  return {
    x1: n.x - hw,
    y1: n.y - n.r,
    x2: n.x + hw,
    y2: n.y + n.r + LABEL_GAP + m.h + 2,
  };
}

function cleanNodeName(n: VNode): string {
  const label = n.label.trim();
  if (n.kind === "module") return label;
  if (label.length <= 12) return label;
  const base = label.replace(/^.*[\\/]/, "");
  const stem = base.replace(/\.[^.]+$/, "");
  return stem || base;
}

interface Props {
  graph: GraphData;
  selectedId: string | null;
  theme: "light" | "dark" | "gray";
  active: boolean;
  onSelectFile: (fileId: string | null, openCode?: boolean) => void;
}

type EdgeKind = "import" | "flow" | "logic";
type Filter = "import" | "flow" | "logic" | "all";

const MAX_MODULE_FILES = 40;
const MAX_NODES_SCREEN = 120;
/** 框内边距 8px、框顶标题区按实际文字高度（12px 一行）留 16px、框间最小间隙 12px（框尺寸严格=成员内容包围盒+内边距） */
const BOX_PAD = 8;
const BOX_HEADER = 16;
const BOX_GAP = 12;
/** 框内成员紧凑栅格间距：行距 = 节点本体+标签高度 + 8px，列距 = 形状宽度 + 8px */
const PACK_GAP = 8;

/** 向心力等模拟参数（可配置）：孤立节点加强向心避免离群；有连线结构只受弱向心，保持自然散开 */
const GRAPH_FORCE_CONFIG = {
  /** 展开节点向本模块锚点的簇内聚力（收紧同簇节点） */
  fileAnchor: 0.1,
  /** 连接到中心区域的弱向心力 */
  fileCenter: 0.012,
  /** 孤立文件：在本模块锚点上额外加强向心（留在簇内，不到处飘）；孤立模块拉回中心 */
  isolatedFile: 0.09,
  isolatedModule: 0.14,
  isolatedModuleExtra: 0.08,
  /** 拖动时向模块质心的簇内聚力 */
  liveCentroid: 0.01,
  /** 拖动时孤立节点向中心的向心力 */
  liveIsolated: 0.012,
  rootX: 0,
  rootY: 0,
};
/** 离线预热步数：先跑若干步再绘制首帧（warm start），之后 alpha 衰减继续收敛到稳定 */
const WARM_START_FRAMES = 40;

/** 框顶标题「模块名 · N 个文件」的最小宽度（属于内容，不是预留空白） */
function estimateHeaderW(label: string, count: number): number {
  const text = `${label} · ${count} 个文件`;
  let w = 0;
  for (const ch of text) w += /[\u4e00-\u9fff]/.test(ch) ? 12 : 6.8;
  return w + BOX_PAD * 2 + 4;
}

interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 空间网格邻域查询：节点多时只比较相邻格子里的节点对，避免 O(n²) */
function neighborPairs(rects: Rect[], cell: number): [number, number][] {
  const pairs: [number, number][] = [];
  const grid = new Map<string, number[]>();
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const cx = Math.floor((r.x1 + r.x2) / 2 / cell);
    const cy = Math.floor((r.y1 + r.y2) / 2 / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get(`${cx + dx},${cy + dy}`);
        if (arr) for (const j of arr) pairs.push([j, i]);
      }
    }
    const key = `${cx},${cy}`;
    const arr = grid.get(key);
    if (arr) arr.push(i);
    else grid.set(key, [i]);
  }
  return pairs;
}

/** 节点整体矩形（圆点 + 下方标签）两两保持最小间距；返回剩余冲突数 */
function resolveShapeOverlaps(
  nodes: any[],
  gap: number,
  fixed: Set<string> | null,
  maxPasses: number,
): number {
  let conflicts = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    let any = false;
    conflicts = 0;
    const rects = nodes.map((n) => shapeRectOf(n));
    const pairs: [number, number][] = [];
    if (nodes.length > 40) {
      for (const p of neighborPairs(rects, 190)) pairs.push(p);
    } else {
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) pairs.push([i, j]);
    }
    for (const [i, j] of pairs) {
      const a = nodes[i];
      const b = nodes[j];
      const push = boxPushVector(rects[i], rects[j], gap);
      if (!push) continue;
      conflicts++;
      const aFix = !!(fixed && fixed.has(a.id));
      const bFix = !!(fixed && fixed.has(b.id));
      if (aFix && bFix) continue;
      const moveA = aFix ? 0 : bFix ? 1 : 0.5;
      a.x += push.dx * moveA;
      a.y += push.dy * moveA;
      b.x -= push.dx * (1 - moveA);
      b.y -= push.dy * (1 - moveA);
      rects[i] = shapeRectOf(a);
      rects[j] = shapeRectOf(b);
      any = true;
    }
    if (!any || conflicts === 0) {
      if (!any) conflicts = 0;
      break;
    }
  }
  return conflicts;
}

function countShapeConflicts(nodes: any[], gap: number): number {
  const rects = nodes.map((n) => shapeRectOf(n));
  let conflicts = 0;
  const pairs: [number, number][] = [];
  if (nodes.length > 40) {
    for (const p of neighborPairs(rects, 190)) pairs.push(p);
  } else {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) pairs.push([i, j]);
  }
  for (const [i, j] of pairs) {
    if (boxPushVector(rects[i], rects[j], gap)) conflicts++;
  }
  return conflicts;
}

/**
 * 标签/节点整体矩形的软排斥力：重叠（含最小间隙内）时按穿透量施加很弱的速度脉冲，
 * 由时间与阻尼自然分开；不再做每帧硬 snap，避免与力模型互相对拉形成极限环。
 */
function applyShapeSoftForces(nodes: any[], strength = 0.05, maxImpulse = 0.9): number {
  const rects = nodes.map((n) => shapeRectOf(n));
  const pairs: [number, number][] = [];
  if (nodes.length > 40) {
    for (const p of neighborPairs(rects, 190)) pairs.push(p);
  } else {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) pairs.push([i, j]);
  }
  let touched = 0;
  for (const [i, j] of pairs) {
    const a = nodes[i];
    const b = nodes[j];
    const push = boxPushVector(rects[i], rects[j], SHAPE_MIN_GAP);
    if (!push) continue;
    touched++;
    const ix = Math.max(-maxImpulse, Math.min(maxImpulse, push.dx * strength));
    const iy = Math.max(-maxImpulse, Math.min(maxImpulse, push.dy * strength));
    if (a.fx == null) {
      a.vx = (a.vx || 0) + ix;
      a.vy = (a.vy || 0) + iy;
    }
    if (b.fx == null) {
      b.vx = (b.vx || 0) - ix;
      b.vy = (b.vy || 0) - iy;
    }
  }
  return touched;
}

/**
 * 确定性「出框修复」：遍历非成员节点，若其形状矩形（圆点 + 标签）与任意框相交，
 * 沿最近边界方向把它推到框外（含内边距 pad），同时把该框反向轻推一点避免连锁。
 * 返回修复次数；节点被锁定无法移动时改为把框推离。调用方需保证 shiftBox 同步更新框矩形。
 */
function repairNodesOutOfBoxes(
  nodes: any[],
  boxes: { id: string; x: number; y: number; w: number; h: number }[],
  ownerOf: (n: any) => string | null,
  locked: Set<string> | null,
  pad: number,
  shiftBox: (boxId: string, dx: number, dy: number) => void,
  maxBoxShift = 4,
): number {
  let fixes = 0;
  const eps = 0.05;
  for (const n of nodes) {
    for (let guard = 0; guard < 6; guard++) {
      const owner = ownerOf(n);
      const sr = shapeRectOf(n);
      let hit: { id: string; dx: number; dy: number } | null = null;
      let bestPen = Infinity;
      for (const b of boxes) {
        if (b.id === owner) continue;
        const bx1 = b.x - pad;
        const by1 = b.y - pad;
        const bx2 = b.x + b.w + pad;
        const by2 = b.y + b.h + pad;
        if (!(sr.x1 < bx2 - eps && sr.x2 > bx1 + eps && sr.y1 < by2 - eps && sr.y2 > by1 + eps)) continue;
        // 穿透深度（相对真实框）用于优先处理夹得最深的框
        const pen = Math.min(sr.x2 - b.x, b.x + b.w - sr.x1, sr.y2 - b.y, b.y + b.h - sr.y1);
        if (pen >= bestPen) continue;
        bestPen = pen;
        const dL = sr.x2 - bx1;
        const dR = bx2 - sr.x1;
        const dT = sr.y2 - by1;
        const dB = by2 - sr.y1;
        const m = Math.min(dL, dR, dT, dB);
        if (m === dL) hit = { id: b.id, dx: -dL, dy: 0 };
        else if (m === dR) hit = { id: b.id, dx: dR, dy: 0 };
        else if (m === dT) hit = { id: b.id, dx: 0, dy: -dT };
        else hit = { id: b.id, dx: 0, dy: dB };
      }
      if (!hit) break;
      const isLocked = !!(locked && locked.has(n.id));
      if (isLocked) {
        // 锁定节点不动：把框整体反向推开直到覆盖距离消失
        shiftBox(hit.id, -hit.dx, -hit.dy);
      } else {
        n.x += hit.dx;
        n.y += hit.dy;
        const mag = Math.abs(hit.dx) + Math.abs(hit.dy);
        const s = mag > 0.5 ? Math.min(maxBoxShift, mag * 0.22) / mag : 0;
        if (s) shiftBox(hit.id, -hit.dx * s, -hit.dy * s);
      }
      fixes++;
    }
  }
  return fixes;
}

/** 矩形间带最小间隙的推离：返回两框相对穿透量，已满足间隙时返回 null */
function boxPushVector(a: Rect, b: Rect, gap: number): { dx: number; dy: number; axis: "x" | "y"; dir: number } | null {
  const gx = Math.max(b.x1 - a.x2, a.x1 - b.x2);
  const gy = Math.max(b.y1 - a.y2, a.y1 - b.y2);
  // 浮点容差：恰好推到目标间隙时不再算冲突（避免 7.9999 < 8 的假冲突导致无限修正/抖动）
  const eps = 0.05;
  if (gx >= gap - eps || gy >= gap - eps) return null;
  // 选择穿透更小（间隙更大）的轴推开，推离量 = 目标间隙 − 当前间隙
  if (gx >= gy) {
    const dir = a.x1 + a.x2 <= b.x1 + b.x2 ? -1 : 1;
    return { dx: dir * (gap - gx), dy: 0, axis: "x", dir };
  }
  const dir = a.y1 + a.y2 <= b.y1 + b.y2 ? -1 : 1;
  return { dx: 0, dy: dir * (gap - gy), axis: "y", dir };
}

interface ModuleAgg {
  id: string;
  label: string;
  summary: string;
  count: number;
  fileIds: string[];
  r: number;
}

interface VNode {
  id: string;
  kind: "module" | "file";
  moduleId: string;
  label: string;
  count: number;
  role: string;
  x: number;
  y: number;
  r: number;
  degree: number;
  file?: GraphNode;
}

interface VEdge {
  key: string;
  a: string;
  b: string;
  counts: Record<EdgeKind, number>;
  total: number;
  kind: EdgeKind;
  reasons: string[];
  origins: string[];
}

interface VBox {
  id: string;
  label: string;
  count: number;
  hidden: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface VLayout {
  nodes: VNode[];
  byId: Map<string, VNode>;
  edges: VEdge[];
  edgeByKey: Map<string, VEdge>;
  boxes: VBox[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  /** 模块级坐标（用于方向键在展开模块之间跳转） */
  modulePositions: Map<string, { x: number; y: number; r: number }>;
  /** 临时自检数据（收尾清理时移除） */
}

interface Palette {
  bg: string;
  boxFill: string;
  boxStroke: string;
  boxStrokeActive: string;
  boxLabel: string;
  boxSub: string;
  edgeImport: string;
  edgeFlow: string;
  edgeLogic: string;
  /** 悬停 / 与锁定节点相连的边：中灰 */
  edgeIncident: string;
  /** 选中（hover 激活）的边：近黑 */
  edgeSelected: string;
  edgeHover: string;
  edgeMuted: string;
  nodeDefault: string;
  nodeMuted: string;
  nodeFocused: string;
  labelDefault: string;
  labelMuted: string;
  labelFocused: string;
  labelSub: string;
  halo: string;
  ring: string;
  tipBg: string;
  tipBorder: string;
  tipFg: string;
}

function paletteFor(theme: "light" | "dark" | "gray"): Palette {
  if (theme === "dark") {
    return {
      bg: "#1e1e1e",
      boxFill: "rgba(255,255,255,0.02)",
      boxStroke: "rgba(255,255,255,0.18)",
      boxStrokeActive: "rgba(255,255,255,0.45)",
      boxLabel: "#c8c8c8",
      boxSub: "#8a8a8a",
      edgeImport: "#8e8e95",
      edgeFlow: "#8e8e95",
      edgeLogic: "#8e8e95",
      edgeIncident: "#b8b8c0",
      edgeSelected: "#f2f2f2",
      edgeHover: "#ffffff",
      edgeMuted: "#3a3a3f",
      nodeDefault: "#9a9a9a",
      nodeMuted: "#5a5a5e",
      nodeFocused: "#f5f5f5",
      labelDefault: "#b8b8b8",
      labelMuted: "#6a6a6e",
      labelFocused: "#f5f5f5",
      labelSub: "#8a8a8e",
      halo: "#1e1e1e",
      ring: "#8a8a8a",
      tipBg: "#2a2a2d",
      tipBorder: "#46464a",
      tipFg: "#dedede",
    };
  }
  const gray = theme === "gray";
  return {
    bg: gray ? "#fafafa" : "#ffffff",
    boxFill: gray ? "rgba(0,0,0,0.015)" : "rgba(0,0,0,0.012)",
    boxStroke: gray ? "rgba(0,0,0,0.13)" : "rgba(0,0,0,0.12)",
    boxStrokeActive: gray ? "rgba(0,0,0,0.38)" : "rgba(0,0,0,0.32)",
    boxLabel: gray ? "#5a5a5a" : "#555555",
    boxSub: gray ? "#9a9a9a" : "#9a9a9a",
    edgeImport: "#b8b8bd",
    edgeFlow: "#b8b8bd",
    edgeLogic: "#b8b8bd",
    edgeIncident: "#7a7a82",
    edgeSelected: "#111111",
    edgeHover: "#0a0a0a",
    edgeMuted: "#e2e2e2",
    nodeDefault: "#a8a8a8",
    nodeMuted: "#d4d4d4",
    nodeFocused: "#111111",
    labelDefault: "#6f6f6f",
    labelMuted: "#b0b0b0",
    labelFocused: "#111111",
    labelSub: "#9a9a9a",
    halo: gray ? "#fafafa" : "#ffffff",
    ring: "#555555",
    tipBg: "#ffffff",
    tipBorder: "#d7d7d7",
    tipFg: "#333333",
  };
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function edgeKindOf(k: string): EdgeKind {
  return k === "flow" ? "flow" : k === "logic" ? "logic" : "import";
}

function kindLabel(k: EdgeKind): string {
  return k === "import" ? "引入" : k === "flow" ? "调用" : "逻辑";
}

/** 收集模块聚合信息；模块名使用中文标签，按模块 id 稳定排序。 */
function buildModules(graph: GraphData): ModuleAgg[] {
  const groups = new Map<string, { label: string; summary: string; files: string[] }>();
  for (const g of graph.groups) {
    groups.set(g.id, { label: g.label, summary: g.summary ?? "", files: [...g.files] });
  }
  for (const n of graph.nodes) {
    const mod = n.module || "root";
    if (!groups.has(mod)) {
      groups.set(mod, { label: n.module_label || mod, summary: "", files: [] });
    }
  }
  const ids = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const out: ModuleAgg[] = [];
  for (const id of ids) {
    const g = groups.get(id)!;
    const fileIds = graph.nodes.filter((n) => (n.module || "root") === id).map((n) => n.id);
    if (!fileIds.length) continue;
    const zh = graph.nodes.find((n) => (n.module || "root") === id)?.module_label;
    const label = (zh && zh.trim()) || g.label || id;
    out.push({
      id,
      label,
      summary: g.summary,
      count: fileIds.length,
      fileIds,
      r: 10 + Math.min(14, Math.sqrt(fileIds.length) * 2.1),
    });
  }
  return out;
}

function addEdge(
  map: Map<string, VEdge>,
  a: string,
  b: string,
  kind: EdgeKind,
  origin: string,
  reason: string,
) {
  if (!a || !b || a === b) return;
  const [x, y] = a < b ? [a, b] : [b, a];
  const key = `${x}~${y}`;
  let e = map.get(key);
  if (!e) {
    e = {
      key,
      a: x,
      b: y,
      counts: { import: 0, flow: 0, logic: 0 },
      total: 0,
      kind,
      reasons: [],
      origins: [],
    };
    map.set(key, e);
  }
  e.counts[kind] += 1;
  e.total += 1;
  if (e.reasons.length < 4 && reason && !e.reasons.includes(reason)) e.reasons.push(reason);
  if (origin && !e.origins.includes(origin)) e.origins.push(origin);
  if (e.counts[kind] > e.counts[e.kind]) e.kind = kind;
}

function edgesForFilter(edges: VEdge[], filter: Filter): VEdge[] {
  if (filter === "all") return edges.filter((e) => e.total > 0);
  return edges.filter((e) => e.counts[filter] > 0);
}

function visibleCount(edges: VEdge[], filter: Filter): number {
  if (filter === "all") return edges.reduce((acc, e) => acc + e.total, 0);
  return edges.reduce((acc, e) => acc + e.counts[filter], 0);
}

/** 模块级力导向布局：碰撞半径 = 节点半径 + 8px。 */
function layoutModulePositions(
  modules: ModuleAgg[],
  moduleEdges: VEdge[],
  targetAspect = 1.5,
): Map<string, { x: number; y: number; r: number }> {
  const pos = new Map<string, { x: number; y: number; r: number }>();
  if (!modules.length) return pos;
  const isRootModule = (m: ModuleAgg) => m.id === "root" || /根目录|^根$/.test(m.label || "");
  const degOf = new Map<string, number>();
  for (const e of moduleEdges) {
    degOf.set(e.a, (degOf.get(e.a) ?? 0) + e.total);
    degOf.set(e.b, (degOf.get(e.b) ?? 0) + e.total);
  }
  const simNodes = modules.map((m, i) => {
    const ang = (i / Math.max(1, modules.length)) * Math.PI * 2;
    const rad = 120 + Math.sqrt(modules.length) * 24;
    const root = isRootModule(m);
    return {
      id: m.id,
      x: root ? GRAPH_FORCE_CONFIG.rootX : Math.cos(ang) * rad,
      y: root ? GRAPH_FORCE_CONFIG.rootY : Math.sin(ang) * rad,
      fx: root ? GRAPH_FORCE_CONFIG.rootX : null,
      fy: root ? GRAPH_FORCE_CONFIG.rootY : null,
      isolated: !root && (degOf.get(`mod:${m.id}`) ?? 0) === 0,
      vx: 0,
      vy: 0,
      r: m.r,
    };
  });
  const idSet = new Set(simNodes.map((n) => n.id));
  const links = moduleEdges
    .filter((e) => idSet.has(e.a) && idSet.has(e.b))
    .map((e) => ({ source: e.a, target: e.b, weight: Math.min(4, e.total) }));
  const sim = d3
    .forceSimulation(simNodes as unknown as d3.SimulationNodeDatum[])
    .force(
      "link",
      d3
        .forceLink(links as unknown as d3.SimulationLinkDatum<d3.SimulationNodeDatum>[])
        .id((d: any) => d.id)
        .distance((e: any) => 96 + Math.min(36, (e.weight ?? 1) * 8))
        .strength(0.08),
    )
    .force("charge", d3.forceManyBody().strength(-260).distanceMax(640))
    .force("collide", d3.forceCollide().radius((d: any) => Math.max(d.r + 10, 46)).iterations(3))
    .force(
      "gx",
      d3
        .forceX(GRAPH_FORCE_CONFIG.rootX)
        .strength((d: any) => (d.fx != null ? 0 : d.isolated ? GRAPH_FORCE_CONFIG.isolatedModule : 0.11)),
    )
    .force(
      "gy",
      d3.forceY(GRAPH_FORCE_CONFIG.rootY)
      .strength((d: any) => (d.fy != null ? 0 : d.isolated ? GRAPH_FORCE_CONFIG.isolatedModule : 0.11)),
    );
  try {
    (sim as unknown as { randomSource: (r: () => number) => void }).randomSource(mulberry32(0x51a7c0de));
  } catch {
    /* ignore */
  }
  sim.stop();
  for (let i = 0; i < 260; i++) {
    sim.tick();
    for (const n of simNodes as any[]) {
      if (n.isolated) {
        n.vx += (GRAPH_FORCE_CONFIG.rootX - n.x) * GRAPH_FORCE_CONFIG.isolatedModuleExtra;
        n.vy += (GRAPH_FORCE_CONFIG.rootY - n.y) * GRAPH_FORCE_CONFIG.isolatedModuleExtra;
      }
    }
  }
  // 按内容铺开到与当前画布近似的宽高比（收敛为紧凑的多簇横向排布），让 fit 后左右留白极小；不靠拉伸视图填充
  const TARGET_ASPECT = Math.min(2.0, Math.max(1.15, targetAspect));
  let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
  for (const sn of simNodes) {
    x1 = Math.min(x1, sn.x);
    x2 = Math.max(x2, sn.x);
    y1 = Math.min(y1, sn.y);
    y2 = Math.max(y2, sn.y);
  }
  const bw0 = Math.max(1, x2 - x1);
  const bh0 = Math.max(1, y2 - y1);
  const aspect = bw0 / bh0;
  if (aspect < TARGET_ASPECT) {
    const sx = Math.min(3.4, TARGET_ASPECT / aspect);
    const cx0 = (x1 + x2) / 2;
    for (const sn of simNodes) {
      if (sn.fx != null) continue;
      sn.x = cx0 + (sn.x - cx0) * sx;
    }
  } else if (aspect > TARGET_ASPECT) {
    const sy = Math.max(0.35, TARGET_ASPECT / aspect);
    const cy0 = (y1 + y2) / 2;
    for (const sn of simNodes) {
      if (sn.fy != null || sn.fx != null) continue;
      sn.y = cy0 + (sn.y - cy0) * sy;
    }
  }
  // 形状矩形（圆点 + 下方标签）收尾：默认模块视图在任意静止时刻也受力平衡、无重叠
  const shaped: any[] = modules.map((m) => {
    const sn = simNodes.find((s) => s.id === m.id)!;
    return { id: `mod:${m.id}`, kind: "module", label: m.label, count: m.count, x: sn.x, y: sn.y, r: m.r };
  });
  const fixedShape = new Set<string>();
  for (const sn of simNodes) if (sn.fx != null) fixedShape.add(`mod:${sn.id}`);
  for (let round = 0; round < 6; round++) {
    if (resolveShapeOverlaps(shaped, SHAPE_MIN_GAP, fixedShape, 400) === 0) break;
  }
  for (const n of shaped) pos.set(n.id.slice(4), { x: n.x, y: n.y, r: n.r });
  return pos;
}

function computeBounds(nodes: VNode[], boxes: VBox[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const halfW = Math.max(n.r, n.kind === "module" ? 58 : 44);
    minX = Math.min(minX, n.x - halfW);
    maxX = Math.max(maxX, n.x + halfW);
    minY = Math.min(minY, n.y - n.r);
    maxY = Math.max(maxY, n.y + n.r + 30);
  }
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    maxX = Math.max(maxX, box.x + box.w);
    minY = Math.min(minY, box.y);
    maxY = Math.max(maxY, box.y + box.h);
  }
  if (!Number.isFinite(minX)) {
    minX = -200;
    maxX = 200;
    minY = -150;
    maxY = 150;
  }
  return { minX, maxX, minY, maxY };
}

/** 模块级默认视图：只画模块节点 + 模块间聚合边。 */
function buildModuleLayout(graph: GraphData, modules: ModuleAgg[], modulePositions: Map<string, { x: number; y: number; r: number }>): VLayout {
  const edgesMap = new Map<string, VEdge>();
  const moduleOf = new Map<string, string>();
  for (const m of modules) for (const f of m.fileIds) moduleOf.set(f, m.id);
  for (const e of graph.edges) {
    const ma = moduleOf.get(e.source);
    const mb = moduleOf.get(e.target);
    if (!ma || !mb || ma === mb) continue;
    addEdge(edgesMap, `mod:${ma}`, `mod:${mb}`, edgeKindOf(e.kind), e.origin ?? "static", e.reason ?? "");
  }
  const edges = [...edgesMap.values()];
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) ?? 0) + e.total);
    degree.set(e.b, (degree.get(e.b) ?? 0) + e.total);
  }
  const nodes: VNode[] = modules.map((m) => {
    const p = modulePositions.get(m.id) ?? { x: 0, y: 0, r: m.r };
    const isRoot = m.id === "root" || /根目录|^根$/.test(m.label || "");
    return {
      id: `mod:${m.id}`,
      kind: "module",
      moduleId: m.id,
      label: m.label,
      count: m.count,
      role: m.summary,
      x: isRoot ? GRAPH_FORCE_CONFIG.rootX : p.x,
      y: isRoot ? GRAPH_FORCE_CONFIG.rootY : p.y,
      r: p.r,
      degree: degree.get(`mod:${m.id}`) ?? 0,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return {
    nodes,
    byId,
    edges,
    edgeByKey: new Map(edges.map((e) => [e.key, e])),
    boxes: [],
    bounds: computeBounds(nodes, []),
    modulePositions,
  };
}

/** 多模块展开：全部走力导向布局（禁止网格），框紧贴各自模块节点，多框之间斥力分离。 */
function buildExpandedLayouts(
  graph: GraphData,
  modules: ModuleAgg[],
  expandedIds: string[],
  showAllIds: string[],
  modulePositions: Map<string, { x: number; y: number; r: number }>,
  seed: Map<string, { x: number; y: number }>,
  selectedId: string | null,
): VLayout {
  const expanded = expandedIds
    .map((id) => modules.find((m) => m.id === id))
    .filter((m): m is ModuleAgg => !!m);
  if (!expanded.length) return buildModuleLayout(graph, modules, modulePositions);
  const nodeByFile = new Map(graph.nodes.map((n) => [n.id, n]));
  const moduleOf = new Map<string, string>();
  for (const m of modules) for (const f of m.fileIds) moduleOf.set(f, m.id);
  const fileDegree = new Map<string, number>();
  for (const e of graph.edges) {
    fileDegree.set(e.source, (fileDegree.get(e.source) ?? 0) + 1);
    fileDegree.set(e.target, (fileDegree.get(e.target) ?? 0) + 1);
  }

  interface SimNode {
    id: string;
    kind: "module" | "file";
    moduleId: string;
    label: string;
    file?: { name?: string } | null;
    count?: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    labelW: number;
    labelH: number;
    fx?: number | null;
    fy?: number | null;
  }
  const simNodes: SimNode[] = [];
  const simById = new Map<string, SimNode>();
  const expandedIdSet = new Set(expandedIds);
  for (const m of modules) {
    const p = modulePositions.get(m.id) ?? { x: 0, y: 0, r: m.r };
    const sp = seed.get(`mod:${m.id}`);
    const x = sp?.x ?? p.x;
    const y = sp?.y ?? p.y;
    const mm = labelMetricsOf({ kind: "module", label: m.label, count: m.count });
    const sn: SimNode = { id: `mod:${m.id}`, kind: "module", moduleId: m.id, label: m.label, count: m.count, x, y, vx: 0, vy: 0, r: m.r, labelW: mm.w, labelH: mm.h };
    // 已展开模块的虚拟锚点固定在当前坐标，保证再次展开其它模块时位置不跳
    if (sp && expandedIdSet.has(m.id)) {
      sn.fx = x;
      sn.fy = y;
    }
    simNodes.push(sn);
    simById.set(sn.id, sn);
  }
  const shownSet = new Set<string>();
  const expandedMeta: { id: string; anchor: SimNode; files: { id: string; sim: SimNode; node: GraphNode }[]; hidden: number; count: number; label: string }[] = [];
  for (const m of expanded) {
    const anchor = simById.get(`mod:${m.id}`)!;
    const allFiles = m.fileIds.map((id) => nodeByFile.get(id)).filter((n): n is GraphNode => !!n);
    const cap = showAllIds.includes(m.id) ? allFiles.length : MAX_MODULE_FILES;
    const shownFiles = allFiles.slice(0, cap);
    const hidden = Math.max(0, allFiles.length - shownFiles.length);
    const files: { id: string; sim: SimNode; node: GraphNode }[] = [];
    // 成员紧凑打包：按形状（圆点 + 下方标签）尺寸排成近方形栅格，行距 = 标签高度/形状高度 + 8px，
    // 列距 = 形状宽度 + 8px，框尺寸严格=成员包围盒+8px 内边距；已全部有坐标（上次布局/拖动后）时保持原位
    const fmList = shownFiles.map((f) => labelMetricsOf({ kind: "file", label: f.name, file: f }));
    const rList = shownFiles.map((f) => 8 + Math.min(5, Math.sqrt(fileDegree.get(f.id) ?? 0) * 1.4));
    const shapeW = fmList.map((fm, i) => Math.max(rList[i] * 2, fm.w + 6));
    const shapeH = fmList.map((fm, i) => rList[i] * 2 + LABEL_GAP + fm.h + 2);
    const colPitch = (shapeW.length ? Math.max(...shapeW) : 40) + PACK_GAP;
    const rowPitch = (shapeH.length ? Math.max(...shapeH) : 40) + PACK_GAP;
    let cols = 1;
    let bestDiff = Infinity;
    for (let c = 1; c <= Math.max(1, shownFiles.length); c++) {
      const rr = Math.ceil(shownFiles.length / c);
      const diff = Math.abs(Math.log((c * colPitch) / Math.max(1, rr * rowPitch)));
      if (diff < bestDiff) {
        bestDiff = diff;
        cols = c;
      }
    }
    const rows = Math.max(1, Math.ceil(shownFiles.length / cols));
    const allSeeded = shownFiles.length > 0 && shownFiles.every((f) => seed.has(f.id));
    shownFiles.forEach((f, i) => {
      const sp = seed.get(f.id);
      const row = Math.floor(i / cols);
      const col = i % cols;
      const rowCount = row === rows - 1 ? shownFiles.length - row * cols : cols;
      const gx = anchor.x + (col - (rowCount - 1) / 2) * colPitch;
      const rowCenterY = anchor.y + (row - (rows - 1) / 2) * rowPitch;
      const gy = rowCenterY - (LABEL_GAP + fmList[i].h + 2) / 2;
      const x = allSeeded && sp ? sp.x : gx;
      const y = allSeeded && sp ? sp.y : gy;
      const fm = fmList[i];
      const sn: SimNode = {
        id: f.id,
        kind: "file",
        moduleId: m.id,
        label: f.name,
        file: f,
        x,
        y,
        vx: 0,
        vy: 0,
        r: rList[i],
        labelW: fm.w,
        labelH: fm.h,
      };
      simNodes.push(sn);
      simById.set(sn.id, sn);
      shownSet.add(f.id);
      files.push({ id: f.id, sim: sn, node: f });
    });
    expandedMeta.push({ id: m.id, anchor, files, hidden, count: m.count, label: m.label });
  }
  // 确定性紧凑布局：初始坐标即最终构型基线（节点锁定，d3 不再把簇内成员拉散）；
  // 框间分离/出框修复由后续松弛与确定性修复完成
  for (const sn of simNodes) {
    if (sn.fx == null) {
      sn.fx = sn.x;
      sn.fy = sn.y;
    }
  }

  // 选中节点锁定在当前坐标（fx/fy），取消选中后下一轮自动释放
  if (selectedId) {
    const sp = seed.get(selectedId);
    const sel = simById.get(selectedId);
    if (sp && sel) {
      sel.x = sp.x;
      sel.y = sp.y;
      sel.fx = sp.x;
      sel.fy = sp.y;
    }
  }

  // 边：展开内部文件边 / 文件与其它模块聚合边 / 其它模块聚合边
  // 展开模块的聚合点不再渲染（框即模块标识），连向它的边改连框内文件或不再悬空
  const edgesMap = new Map<string, VEdge>();
  const expandedSet = new Set(expandedIds);
  const unexpandedModules = modules.filter((m) => !expandedSet.has(m.id));
  const renderedCount = expandedMeta.reduce((a, m) => a + m.files.length, 0) + unexpandedModules.length;
  // 不再把未展开模块合并成「其他模块」聚合点：聚合点没有唯一模块 id，点击无法展开/折叠；
  // 逐个渲染模块节点，保证每个有子节点的模块点击立即展开/折叠（同一状态键 expandedModuleIds）
  const mergeOthers = false;
  void renderedCount;
  const otherAggId = "mod:__other";
  const unexpandedId = (mod: string) => (mergeOthers ? otherAggId : `mod:${mod}`);
  const endpoint = (fileId: string): string | null => {
    const mod = moduleOf.get(fileId);
    if (!mod) return null;
    if (shownSet.has(fileId)) return fileId;
    if (expandedSet.has(mod)) return null;
    return unexpandedId(mod);
  };
  for (const e of graph.edges) {
    const ma = moduleOf.get(e.source);
    const mb = moduleOf.get(e.target);
    if (!ma || !mb) continue;
    if (ma === mb) {
      if (shownSet.has(e.source) && shownSet.has(e.target)) {
        addEdge(edgesMap, e.source, e.target, edgeKindOf(e.kind), e.origin ?? "static", e.reason ?? "");
      }
      continue;
    }
    const na = endpoint(e.source);
    const nb = endpoint(e.target);
    if (!na || !nb || na === nb) continue;
    addEdge(edgesMap, na, nb, edgeKindOf(e.kind), e.origin ?? "static", e.reason ?? "");
  }
  const edges = [...edgesMap.values()];
  const aggDegree = new Map<string, number>();
  for (const e of edges) {
    aggDegree.set(e.a, (aggDegree.get(e.a) ?? 0) + e.total);
    aggDegree.set(e.b, (aggDegree.get(e.b) ?? 0) + e.total);
  }

  // 力导向参数：斥力 + 弹簧 + 碰撞（半径 + 12px）+ 轻微向心
  const links: { source: SimNode; target: SimNode; dist: number; strength: number }[] = [];
  for (const e of edges) {
    const a = simById.get(e.a);
    const b = simById.get(e.b);
    if (!a || !b) continue;
    const sameModFiles = a.kind === "file" && b.kind === "file" && a.moduleId === b.moduleId;
    links.push({
      source: a,
      target: b,
      dist: sameModFiles ? 50 : a.kind === "file" || b.kind === "file" ? 140 : 200,
      strength: sameModFiles ? 0.1 : a.kind === "file" && b.kind === "module" ? 0.015 : 0.06,
    });
  }
  const anchorByModule = new Map<string, SimNode>();
  for (const m of modules) anchorByModule.set(m.id, simById.get(`mod:${m.id}`)!);
  const sim = d3.forceSimulation(simNodes as unknown as d3.SimulationNodeDatum[]);
  try {
    (sim as unknown as { randomSource: (r: () => number) => void }).randomSource(mulberry32(0x9e3779b9));
  } catch {
    /* ignore */
  }
  sim
    .force(
      "link",
      d3
        .forceLink(links as unknown as d3.SimulationLinkDatum<d3.SimulationNodeDatum>[])
        .id((d: any) => d.id)
        .distance((l: any) => l.dist)
        .strength((l: any) => l.strength),
    )
    .force(
      "charge",
      d3
        .forceManyBody()
        .strength((d: any) => (d.kind === "file" ? -14 : -160))
        .distanceMax(420),
    )
    .force(
      "collide",
      d3
        .forceCollide()
        .radius((d: any) => Math.max(d.r + 14, (d.labelW || 40) / 2 + 6, d.r + (d.labelH || 22) / 2 + 4))
        .iterations(3),
    )
    .force(
      "cx",
      d3.forceX(0).strength((d: any) => (d.kind === "file" ? 0.04 : 0.08)),
    )
    .force(
      "cy",
      d3.forceY(0).strength((d: any) => (d.kind === "file" ? 0.04 : 0.08)),
    )
    .velocityDecay(0.5)
    .alphaDecay(0.05)
    .alphaMin(0.01);
  sim.stop();

  // 框矩形：框内节点实际包围盒（含固定下方标签）+ 固定内边距 12px + 标题区 30px。
  // 不预设宽高、不含未渲染的锚点、不按网格预留空间，节点一动画框就重算。
  const rectOf = (meta: (typeof expandedMeta)[number]): Rect => {
    if (!meta.files.length) {
      const headerW = estimateHeaderW(meta.label, meta.count);
      return {
        x1: meta.anchor.x - headerW / 2,
        y1: meta.anchor.y - BOX_HEADER,
        x2: meta.anchor.x + headerW / 2,
        y2: meta.anchor.y + 40,
      };
    }
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const f of meta.files) {
      const r = shapeRectOf(f.sim);
      x1 = Math.min(x1, r.x1);
      x2 = Math.max(x2, r.x2);
      y1 = Math.min(y1, r.y1);
      y2 = Math.max(y2, r.y2);
    }
    // 标题文字宽度构成最小内容宽度（居中扩展），避免标题溢出框外；不算额外空白
    const headerW = estimateHeaderW(meta.label, meta.count);
    const contentW = x2 - x1;
    if (contentW < headerW) {
      const cx = (x1 + x2) / 2;
      x1 = cx - headerW / 2;
      x2 = cx + headerW / 2;
    }
    return { x1: x1 - BOX_PAD, y1: y1 - BOX_PAD - BOX_HEADER, x2: x2 + BOX_PAD, y2: y2 + BOX_PAD };
  };

  // 仅选中节点所在的展开组保持锁定；其余框在相互挤压时整体平移让位
  const groupFixed = (meta: (typeof expandedMeta)[number]) => !!selectedId && meta.files.some((f) => f.id === selectedId);
  const shiftGroup = (meta: (typeof expandedMeta)[number], dx: number, dy: number, zeroVel = true) => {
    meta.anchor.x += dx;
    meta.anchor.y += dy;
    if (zeroVel) {
      meta.anchor.vx = 0;
      meta.anchor.vy = 0;
    }
    if (meta.anchor.fx != null) meta.anchor.fx = meta.anchor.x;
    if (meta.anchor.fy != null) meta.anchor.fy = meta.anchor.y;
    for (const f of meta.files) {
      f.sim.x += dx;
      f.sim.y += dy;
      if (zeroVel) {
        f.sim.vx = 0;
        f.sim.vy = 0;
      }
      if (f.sim.fx != null) f.sim.fx = f.sim.x;
      if (f.sim.fy != null) f.sim.fy = f.sim.y;
    }
  };

  // 自适应框间距：只需能区分彼此（12px 起，随同屏框数量轻微增加，最多 16px），不做固定大间距
  const adaptiveBoxGap = (() => {
    const boxCount = Math.max(1, expandedMeta.length);
    return Math.min(16, BOX_GAP + Math.min(4, boxCount - 1));
  })();
  const lockedIds = new Set<string>();
  if (selectedId) lockedIds.add(selectedId);
  const boxVel = new Map<string, { vx: number; vy: number }>();
  for (const meta of expandedMeta) boxVel.set(meta.id, { vx: 0, vy: 0 });
  // 记录模拟前初始坐标，用于统计「展开后最大位移」
  const initialPos = new Map<string, { x: number; y: number }>();
  for (const sn of simNodes) initialPos.set(sn.id, { x: sn.x, y: sn.y });

  // 框边界斥力面：不属于该框的聚合点/文件点不得落入框内；靠近框边时以弹簧阻尼弹开
  const boundaryForce = () => {
    const rects = expandedMeta.map((meta) => rectOf(meta));
    for (const m of modules) {
      if (expandedSet.has(m.id)) continue;
      const n = anchorByModule.get(m.id)!;
      const sr = shapeRectOf(n);
      for (const r of rects) {
        const push = boxPushVector(r, sr, 8);
        if (!push) continue;
        // push 为「框相对外部点」的推离向量 → 外部点应沿反方向受力
        n.vx -= push.dx * 0.06;
        n.vy -= push.dy * 0.06;
      }
    }
  };

  // 主模拟：节点力（d3）+ 弱向心力 + 形状矩形碰撞 + 框软弹簧/阻尼 + 框边界斥力在同一次迭代结算。
  // 框弹簧允许轻微过冲与回摆，靠阻尼收敛；同时记录收敛帧数。
  let settleFrames = 0;
  let stableCount = 0;
  const MAX_FRAMES = 160;
  const perfT0 = typeof performance !== "undefined" ? performance.now() : 0;
  const perf = { simMs: 0, collideMs: 0, boxMs: 0, warmFrames: WARM_START_FRAMES, totalFrames: 0, othersMs: 0, totalMs: 0 };
  for (let frame = 0; frame < MAX_FRAMES; frame++) {
    perf.totalFrames = frame + 1;
    const tA = typeof performance !== "undefined" ? performance.now() : 0;
    for (const meta of expandedMeta) {
      for (const f of meta.files) {
        const deg = fileDegree.get(f.id) ?? 0;
        // 所有节点向本模块锚点收缩成紧凑团；孤立节点在簇内额外加强向心（仍留在本模块锚点附近，不被拉到远处），
        // 同时叠加极弱的全局中心向心，避免整体离群
        const anchorPull = deg === 0 ? GRAPH_FORCE_CONFIG.fileAnchor + GRAPH_FORCE_CONFIG.isolatedFile : GRAPH_FORCE_CONFIG.fileAnchor;
        f.sim.vx += (meta.anchor.x - f.sim.x) * anchorPull;
        f.sim.vy += (meta.anchor.y - f.sim.y) * anchorPull;
        f.sim.vx += (GRAPH_FORCE_CONFIG.rootX - f.sim.x) * GRAPH_FORCE_CONFIG.fileCenter;
        f.sim.vy += (GRAPH_FORCE_CONFIG.rootY - f.sim.y) * GRAPH_FORCE_CONFIG.fileCenter;
      }
    }
    boundaryForce();
    for (const sn of simNodes) {
      (sn as any).__px = sn.x;
      (sn as any).__py = sn.y;
    }
    sim.tick();
    // 单帧位移上限：避免力叠加把节点甩出视野
    for (const sn of simNodes) {
      const pxx = (sn as any).__px ?? sn.x;
      const pyy = (sn as any).__py ?? sn.y;
      const dx0 = sn.x - pxx;
      const dy0 = sn.y - pyy;
      const dl0 = Math.hypot(dx0, dy0);
      if (dl0 > 10) {
        sn.x = pxx + (dx0 / dl0) * 10;
        sn.y = pyy + (dy0 / dl0) * 10;
      }
    }
    const tB = typeof performance !== "undefined" ? performance.now() : 0;
    perf.simMs += tB - tA;
    // 圆点+标签整体矩形碰撞（标签换行高度计入）；模拟阶段隔帧执行，残余冲突由收尾阶段消除
    if (frame % 2 === 0) resolveShapeOverlaps(simNodes, SHAPE_MIN_GAP, lockedIds, 1);
    const tC = typeof performance !== "undefined" ? performance.now() : 0;
    perf.collideMs += tC - tB;
    // 框级软弹簧排斥 + 阻尼
    const rects = expandedMeta.map((meta) => rectOf(meta));
    let anyPen = false;
    for (let i = 0; i < expandedMeta.length; i++) {
      for (let j = i + 1; j < expandedMeta.length; j++) {
        const a = expandedMeta[i];
        const b = expandedMeta[j];
        const push = boxPushVector(rects[i], rects[j], adaptiveBoxGap);
        if (!push) continue;
        anyPen = true;
        const pen = Math.abs(push.dx) + Math.abs(push.dy);
        const dirX = push.axis === "x" ? Math.sign(push.dx) : 0;
        const dirY = push.axis === "y" ? Math.sign(push.dy) : 0;
        const aFix = groupFixed(a);
        const bFix = groupFixed(b);
        if (aFix && bFix) continue;
        const va = boxVel.get(a.id)!;
        const vb = boxVel.get(b.id)!;
        const relV = (va.vx - vb.vx) * dirX + (va.vy - vb.vy) * dirY;
        // 随穿透量衰减的弹簧力 + 速度阻尼：允许轻微过冲再回稳
        const force = pen * 0.1 - relV * 0.3;
        if (!aFix) {
          va.vx += dirX * force * (bFix ? 1 : 0.5);
          va.vy += dirY * force * (bFix ? 1 : 0.5);
        }
        if (!bFix) {
          vb.vx -= dirX * force * (bFix ? 1 : 0.5);
          vb.vy -= dirY * force * (bFix ? 1 : 0.5);
        }
      }
    }
    let maxVel = 0;
    for (const meta of expandedMeta) {
      const v = boxVel.get(meta.id)!;
      v.vx *= 0.8;
      v.vy *= 0.8;
      maxVel = Math.max(maxVel, Math.abs(v.vx), Math.abs(v.vy));
      if (groupFixed(meta)) {
        v.vx = 0;
        v.vy = 0;
        continue;
      }
      const dx = Math.max(-10, Math.min(10, v.vx));
      const dy = Math.max(-10, Math.min(10, v.vy));
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) shiftGroup(meta, dx, dy, false);
    }
    if (typeof performance !== "undefined") perf.boxMs += performance.now() - tC;
    if (frame < 40) continue;
    const rectsNow = expandedMeta.map((meta) => rectOf(meta));
    let boxConf = 0;
    for (let i = 0; i < expandedMeta.length; i++) {
      for (let j = i + 1; j < expandedMeta.length; j++) {
        if (boxPushVector(rectsNow[i], rectsNow[j], adaptiveBoxGap)) boxConf++;
      }
    }
    let externalInside = 0;
    for (const m of modules) {
      if (expandedSet.has(m.id)) continue;
      const n = anchorByModule.get(m.id)!;
      const sr = shapeRectOf(n);
      for (const r of rectsNow) {
        if (boxPushVector(r, sr, 4)) {
          externalInside++;
          break;
        }
      }
    }
    const shapeConf = countShapeConflicts(simNodes, SHAPE_MIN_GAP);
    if (!anyPen && !boxConf && !externalInside && !shapeConf && maxVel < 0.08) stableCount++;
    else stableCount = 0;
    if (stableCount >= 8) {
      settleFrames = frame + 1;
      break;
    }
    if (frame === MAX_FRAMES - 1) settleFrames = MAX_FRAMES;
  }
  // 收尾：先纯平移消除框级重叠（整体跟随、多留 2px 缓冲），再消除节点/标签矩形冲突并复查框间隙
  const separateBoxes = (gapTarget: number): boolean => {
    let moved = false;
    const rects = expandedMeta.map((meta) => rectOf(meta));
    for (let i = 0; i < expandedMeta.length; i++) {
      for (let j = i + 1; j < expandedMeta.length; j++) {
        const a = expandedMeta[i];
        const b = expandedMeta[j];
        const push = boxPushVector(rects[i], rects[j], gapTarget);
        if (!push) continue;
        const aFix = groupFixed(a);
        const bFix = groupFixed(b);
        if (aFix && bFix) continue;
        const moveA = aFix ? 0 : bFix ? 1 : 0.5;
        if (push.dx * moveA || push.dy * moveA) shiftGroup(a, push.dx * moveA, push.dy * moveA, false);
        if (-push.dx * (1 - moveA) || -push.dy * (1 - moveA)) shiftGroup(b, -push.dx * (1 - moveA), -push.dy * (1 - moveA), false);
        rects[i] = rectOf(a);
        rects[j] = rectOf(b);
        moved = true;
      }
    }
    return moved;
  };
  for (let guard = 0; guard < 80; guard++) {
    if (!separateBoxes(adaptiveBoxGap + 2)) break;
  }
  for (let pass = 0; pass < 12; pass++) {
    const conf = resolveShapeOverlaps(simNodes, SHAPE_MIN_GAP, lockedIds, 10);
    const moved = separateBoxes(adaptiveBoxGap + 2);
    if (!moved && conf === 0) break;
  }
  resolveShapeOverlaps(simNodes, SHAPE_MIN_GAP, lockedIds, 60);
  if (!settleFrames) settleFrames = MAX_FRAMES;

  // 未展开模块节点：单独力导向排布在展开框外围（避开框），避免挤成一团。
  // 根模块作为中心锚点固定在 (0,0)；孤立模块（无任何边）加强向心拉回中心附近。
  const others = modules.filter((m) => !expandedSet.has(m.id));
  const tOthers = typeof performance !== "undefined" ? performance.now() : 0;
  if (others.length) {
    const boxRects = expandedMeta.map((m) => rectOf(m));
    const isRoot = (m: any) => m.id === "root" || /根目录|^根$/.test(m.label || "");
    const mNodes = others.map((m) => {
      const a = anchorByModule.get(m.id)!;
      const lm = labelMetricsOf({ kind: "module", label: m.label, count: m.count });
      const root = isRoot(m);
      const deg = aggDegree.get(`mod:${m.id}`) ?? aggDegree.get(m.id) ?? 0;
      return {
        id: m.id,
        kind: "module" as const,
        label: m.label,
        count: m.count,
        x: root ? GRAPH_FORCE_CONFIG.rootX : a.x,
        y: root ? GRAPH_FORCE_CONFIG.rootY : a.y,
        vx: 0,
        vy: 0,
        r: m.r,
        labelW: lm.w,
        labelH: lm.h,
        isolated: deg === 0 && !root,
        root,
        fx: root ? GRAPH_FORCE_CONFIG.rootX : null,
        fy: root ? GRAPH_FORCE_CONFIG.rootY : null,
      };
    });
    for (const n of mNodes) initialPos.set(`mod:${n.id}`, { x: n.x, y: n.y });
    const mById = new Map(mNodes.map((n) => [n.id, n]));
    const mLinks: { source: any; target: any }[] = [];
    const seenPair = new Set<string>();
    for (const e of edges) {
      const ma = e.a.startsWith("mod:") ? e.a.slice(4) : null;
      const mb = e.b.startsWith("mod:") ? e.b.slice(4) : null;
      if (!ma || !mb || !mById.has(ma) || !mById.has(mb) || ma === mb) continue;
      const key = ma < mb ? `${ma}~${mb}` : `${mb}~${ma}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      mLinks.push({ source: mById.get(ma)!, target: mById.get(mb)! });
    }
    const sim2 = d3.forceSimulation(mNodes as unknown as d3.SimulationNodeDatum[]);
    try {
      (sim2 as unknown as { randomSource: (r: () => number) => void }).randomSource(mulberry32(0x243f6a88));
    } catch {
      /* ignore */
    }
    sim2
      .force(
        "link",
        d3
          .forceLink(mLinks as unknown as d3.SimulationLinkDatum<d3.SimulationNodeDatum>[])
          .id((d: any) => d.id)
          .distance(210)
          .strength(0.05),
      )
      .force("charge", d3.forceManyBody().strength(-900).distanceMax(1000))
      .force(
        "collide",
        d3.forceCollide().radius((d: any) => Math.max(d.r + 24, (d.labelW || 84) / 2 + 8, d.r + (d.labelH || 40) / 2 + 6)).iterations(2),
      )
      .force(
        "cx",
        d3
          .forceX(GRAPH_FORCE_CONFIG.rootX)
          .strength((d: any) => (d.isolated ? GRAPH_FORCE_CONFIG.isolatedModule : 0.05)),
      )
      .force(
        "cy",
        d3
          .forceY(GRAPH_FORCE_CONFIG.rootY)
          .strength((d: any) => (d.isolated ? GRAPH_FORCE_CONFIG.isolatedModule : 0.05)),
      );
    sim2.stop();
    // 未展开模块保持原位置不动（只在下框边界推挤/相邻让位时才移动），不整屏重排
    for (let i = 0; i < 0; i++) {
      sim2.tick();
      // 孤立模块节点：额外加强向心，限制在主体附近
      for (const n of mNodes as any[]) {
        if (n.isolated) {
          n.vx += (GRAPH_FORCE_CONFIG.rootX - n.x) * GRAPH_FORCE_CONFIG.isolatedModuleExtra;
          n.vy += (GRAPH_FORCE_CONFIG.rootY - n.y) * GRAPH_FORCE_CONFIG.isolatedModuleExtra;
          const d = Math.hypot(n.x - GRAPH_FORCE_CONFIG.rootX, n.y - GRAPH_FORCE_CONFIG.rootY);
          if (d > 520) {
            const scale = 520 / d;
            n.x = GRAPH_FORCE_CONFIG.rootX + (n.x - GRAPH_FORCE_CONFIG.rootX) * scale;
            n.y = GRAPH_FORCE_CONFIG.rootY + (n.y - GRAPH_FORCE_CONFIG.rootY) * scale;
          }
        }
      }
      // 框边界斥力面：外部模块节点（含标签矩形）不得落入任何展开框内
      for (const n of mNodes) {
        for (const r of boxRects) {
          const push = boxPushVector(r, shapeRectOf(n as any), 12);
          if (!push) continue;
          const step = Math.min(3, Math.max(1, Math.abs(push.dx) + Math.abs(push.dy)) * 0.4);
          const mag = Math.max(0.001, Math.abs(push.dx) + Math.abs(push.dy));
          n.x -= (push.dx / mag) * step;
          n.y -= (push.dy / mag) * step;
          if (n.id) {
            // 减弱速度，避免来回弹撞
            n.vx *= 0.5;
            n.vy *= 0.5;
          }
        }
      }
      resolveShapeOverlaps(mNodes as any[], SHAPE_MIN_GAP, null, 1);
    }
    for (let g = 0; g < 16; g++) {
      let any = false;
      for (const n of mNodes) {
        for (const r of boxRects) {
          const push = boxPushVector(r, shapeRectOf(n as any), 12);
          if (!push) continue;
          n.x -= push.dx;
          n.y -= push.dy;
          any = true;
        }
      }
      resolveShapeOverlaps(mNodes as any[], SHAPE_MIN_GAP, null, 10);
      if (!any && countShapeConflicts(mNodes as any[], SHAPE_MIN_GAP) === 0) break;
    }
    for (const n of mNodes) {
      const a = anchorByModule.get(n.id)!;
      a.x = n.x;
      a.y = n.y;
    }
  }
  if (typeof performance !== "undefined") perf.othersMs = Math.round((performance.now() - tOthers) * 100) / 100;

  const nodes: VNode[] = [];
  // 展开模块的聚合格点淡出/不渲染：框本身承担模块标识
  if (mergeOthers) {
    const ids = unexpandedModules.map((m) => m.id);
    const aggX = ids.reduce((a, id) => a + (anchorByModule.get(id)?.x ?? 0), 0) / Math.max(1, ids.length);
    const aggY = ids.reduce((a, id) => a + (anchorByModule.get(id)?.y ?? 0), 0) / Math.max(1, ids.length);
    const totalFiles = unexpandedModules.reduce((a, m) => a + m.count, 0);
    nodes.push({
      id: otherAggId,
      kind: "module",
      moduleId: "__other",
      label: `其他模块 · ${unexpandedModules.length}`,
      count: totalFiles,
      role: "未展开的其他模块聚合",
      x: aggX,
      y: aggY,
      r: 18,
      degree: aggDegree.get(otherAggId) ?? 0,
    });
  } else {
    for (const m of unexpandedModules) {
      const sn = anchorByModule.get(m.id)!;
      nodes.push({
        id: sn.id,
        kind: "module",
        moduleId: m.id,
        label: m.label,
        count: m.count,
        role: m.summary,
        x: sn.x,
        y: sn.y,
        r: sn.r,
        degree: aggDegree.get(sn.id) ?? 0,
      });
    }
  }
  for (const meta of expandedMeta) {
    for (const f of meta.files) {
      nodes.push({
        id: f.id,
        kind: "file",
        moduleId: meta.id,
        label: f.node.name,
        count: 1,
        role: (f.node.summary ?? "").trim(),
        x: f.sim.x,
        y: f.sim.y,
        r: f.sim.r,
        degree: fileDegree.get(f.id) ?? 0,
        file: f.node,
      });
    }
  }
  // 最终全局标签/节点矩形收尾（含未展开模块）：迭代到形状冲突为 0，保证任何可见状态下斥力平衡
  const nodeById = new Map<string, any>();
  for (const n of nodes as any[]) nodeById.set(n.id, n);
  const syncSimFromNodes = () => {
    for (const n of nodes as any[]) {
      if (n.kind === "file") {
        const s = simById.get(n.id);
        if (s) {
          s.x = n.x;
          s.y = n.y;
        }
      } else {
        const a = anchorByModule.get(n.moduleId);
        if (a) {
          a.x = n.x;
          a.y = n.y;
        }
      }
    }
  };
  const syncNodesFromGroups = () => {
    for (const meta of expandedMeta) {
      for (const f of meta.files) {
        const s = nodeById.get(f.id);
        if (s) {
          s.x = f.sim.x;
          s.y = f.sim.y;
        }
      }
    }
  };
  const memberBoxOf = new Map<string, string>();
  for (const meta of expandedMeta) for (const f of meta.files) memberBoxOf.set(f.id, meta.id);
  const EXPORT_PAD = 10;
  const countExternalInside = (): number => {
    let c = 0;
    for (const n of nodes as any[]) {
      const owner = memberBoxOf.get(n.id) ?? null;
      const sr = shapeRectOf(n);
      for (const meta of expandedMeta) {
        if (meta.id === owner) continue;
        const br = rectOf(meta);
        const eps = 0.05;
        if (sr.x1 < br.x2 - eps && sr.x2 > br.x1 + eps && sr.y1 < br.y2 - eps && sr.y2 > br.y1 + eps) {
          c++;
          break;
        }
      }
    }
    return c;
  };
  if (nodes.length) {
    for (let round = 0; round < 4; round++) {
      const left = resolveShapeOverlaps(nodes, SHAPE_MIN_GAP, lockedIds, 400);
      if (left === 0) break;
    }
    syncSimFromNodes();
    let gapExtra = 0;
    const MAX_REPAIR_ROUNDS = 36;
    for (let round = 0; round < MAX_REPAIR_ROUNDS; round++) {
      const targetGap = adaptiveBoxGap + gapExtra + 2;
      for (let g = 0; g < 12; g++) if (!separateBoxes(targetGap)) break;
      syncNodesFromGroups();
      resolveShapeOverlaps(nodes, SHAPE_MIN_GAP, lockedIds, 60);
      syncSimFromNodes();
      // 确定性出框修复：非成员节点与框相交时沿最近边界推出（含内边距），并把该框反向轻推一点避免连锁
      const runRepairSweep = (): number => {
        const boxSnaps = expandedMeta.map((meta) => {
          const r = rectOf(meta);
          return { id: meta.id, x: r.x1, y: r.y1, w: r.x2 - r.x1, h: r.y2 - r.y1 };
        });
        const shiftBox = (boxId: string, dx: number, dy: number) => {
          const meta = expandedMeta.find((mm) => mm.id === boxId);
          const snap = boxSnaps.find((b) => b.id === boxId);
          if (!meta || !snap || groupFixed(meta)) return;
          shiftGroup(meta, dx, dy, false);
          for (const f of meta.files) {
            const s = nodeById.get(f.id);
            if (s) {
              s.x = f.sim.x;
              s.y = f.sim.y;
            }
          }
          const r = rectOf(meta);
          snap.x = r.x1;
          snap.y = r.y1;
          snap.w = r.x2 - r.x1;
          snap.h = r.y2 - r.y1;
        };
        return repairNodesOutOfBoxes(
          nodes,
          boxSnaps,
          (n) => memberBoxOf.get(n.id) ?? null,
          lockedIds,
          EXPORT_PAD,
          shiftBox,
        );
      };
      for (let k = 0; k < 6; k++) {
        const fx = runRepairSweep();
        if (!fx) break;
        // 修复后再跑少量松弛迭代消除新的挤碰
        resolveShapeOverlaps(nodes, SHAPE_MIN_GAP, lockedIds, 16);
        syncSimFromNodes();
        syncNodesFromGroups();
      }
      // 终态交替收敛：少量松弛 ↔ 出框修复，直到「入框 0 且形状冲突 0」（修复造成的新挤碰由下一轮松弛消除）
      resolveShapeOverlaps(nodes, SHAPE_MIN_GAP, lockedIds, 60);
      syncSimFromNodes();
      syncNodesFromGroups();
      for (let t = 0; t < 10; t++) {
        const fx = runRepairSweep();
        syncSimFromNodes();
        syncNodesFromGroups();
        resolveShapeOverlaps(nodes, SHAPE_MIN_GAP, lockedIds, 60);
        syncSimFromNodes();
        syncNodesFromGroups();
        if (countExternalInside() === 0 && countShapeConflicts(nodes as any[], SHAPE_MIN_GAP) === 0) break;
      }
      const insideNow = countExternalInside();
      const shapeNow = countShapeConflicts(nodes as any[], SHAPE_MIN_GAP);
      let gapOk = true;
      for (let i = 0; i < expandedMeta.length && gapOk; i++) {
        for (let j = i + 1; j < expandedMeta.length; j++) {
          if (boxPushVector(rectOf(expandedMeta[i]), rectOf(expandedMeta[j]), adaptiveBoxGap + gapExtra)) {
            gapOk = false;
            break;
          }
        }
      }
      if (insideNow === 0 && shapeNow === 0 && gapOk) break;
      // 迭代上限内没清干净：继续拉大框间距（不接受残留）
      if (round >= 3) gapExtra = Math.min(260, gapExtra + 8);
    }
    syncSimFromNodes();
  }
  // 框 = 框内节点包围盒 + 16px 内边距（标题贴框顶内侧）；锚点为不可见虚拟位置
  const boxes: VBox[] = expandedMeta.map((meta) => {
    const r = rectOf(meta);
    return {
      id: meta.id,
      label: meta.label,
      count: meta.count,
      hidden: meta.hidden,
      x: r.x1,
      y: r.y1,
      w: r.x2 - r.x1,
      h: r.y2 - r.y1,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nextModulePositions = new Map<string, { x: number; y: number; r: number }>();
  for (const m of modules) {
    const a = anchorByModule.get(m.id);
    const p = modulePositions.get(m.id);
    nextModulePositions.set(m.id, {
      x: a ? a.x : p?.x ?? 0,
      y: a ? a.y : p?.y ?? 0,
      r: p?.r ?? m.r,
    });
  }
  return {
    nodes,
    byId,
    edges,
    edgeByKey: new Map(edges.map((e) => [e.key, e])),
    boxes,
    bounds: computeBounds(nodes, boxes),
    modulePositions: nextModulePositions,
  };
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function clampTransform(
  t: { k: number; x: number; y: number },
  layout: VLayout,
  w: number,
  h: number,
): { k: number; x: number; y: number } {
  if (w <= 0 || h <= 0) return t;
  const margin = 40;
  const keep = 96; // 平移时至少保留的可视内容
  let { x, y } = t;
  const { minX, maxX, minY, maxY } = layout.bounds;
  const cw = (maxX - minX) * t.k;
  const ch = (maxY - minY) * t.k;
  // 内容比视口窄时只在「完全移出视口」前拦截，不把内容钉在左右/上下边缘；更宽时才限制边缘留白
  if (cw <= w - margin * 2) {
    x = Math.min(w - keep - minX * t.k, Math.max(keep - maxX * t.k, x));
  } else {
    x = Math.min(margin - minX * t.k, Math.max(w - margin - maxX * t.k, x));
  }
  if (ch <= h - margin * 2) {
    y = Math.min(h - keep - minY * t.k, Math.max(keep - maxY * t.k, y));
  } else {
    y = Math.min(margin - minY * t.k, Math.max(h - margin - maxY * t.k, y));
  }
  return { k: t.k, x, y };
}

export function GraphView({ graph, selectedId, theme, active, onSelectFile }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [zoomPct, setZoomPct] = useState(100);
  const [filter, setFilter] = useState<Filter>("import");
  const [query, setQuery] = useState("");
  const [expandedModuleIds, setExpandedModuleIds] = useState<string[]>([]);
  const [showAllModules, setShowAllModules] = useState<string[]>([]);
  const [focusedModuleId, setFocusedModuleId] = useState<string | null>(null);
  // 全部展开：分帧逐个模块展开并给出进度反馈，避免一次性同步构建大布局卡死
  const [expandAllProgress, setExpandAllProgress] = useState<{ done: number; total: number } | null>(null);
  const expandAllRafRef = useRef<number | null>(null);
  const expandAllCancelRef = useRef(false);
  const expandAllRunningRef = useRef(false);
  const expandAllTimerRef = useRef<number | null>(null);
  const [offscreenBoxId, setOffscreenBoxId] = useState<string | null>(null);
  const focusPrevTRef = useRef<{ k: number; x: number; y: number } | null>(null);
  const [hoverNodeId, setHoverNodeId] = useState<string | null>(null);
  const [hoverEdgeKey, setHoverEdgeKey] = useState<string | null>(null);
  const roleWidthCacheRef = useRef<Map<string, number>>(new Map());
  // 防止双击/快速重复抬起在相机动画或布局重排后连续触发模块展开：一次点击只展开一个模块
  const lastModuleToggleRef = useRef(0);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [viewTick, setViewTick] = useState(0);
  const transformRef = useRef({ k: 1, x: 0, y: 0 });
  const layoutRef = useRef<VLayout | null>(null);
  const animRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const stateRef = useRef({ selectedId, filter, query, expandedModuleIds, showAllModules, hoverNodeId, hoverEdgeKey, theme, active, focusedModuleId });
  stateRef.current = { selectedId, filter, query, expandedModuleIds, showAllModules, hoverNodeId, hoverEdgeKey, theme, active, focusedModuleId };
  const nodeTipRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<any>(null);
  /** 悬停动效：节点轻微放大 + 邻接节点轻推开的欠阻尼弹簧（静止时精确归零并停止 rAF） */
  const hoverAnimRef = useRef<{
    raf: number | null;
    scale: Map<string, { v: number; target: number; vel: number }>;
    offsets: Map<string, { dx: number; dy: number; tx: number; ty: number; vx: number; vy: number }>;
  }>({ raf: null, scale: new Map(), offsets: new Map() });
  /** 布局变更（展开/折叠）后的收尾弹簧：预热已在离屏完成，首帧绘制预热结束状态，随后小振幅欠阻尼回摆 */
  const settleAnimRef = useRef<{ raf: number | null; items: any[] }>({ raf: null, items: [] });
  const prevLayoutPosRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; tx: number; ty: number; moved: boolean; nodeId: string | null }>({
    active: false,
    sx: 0,
    sy: 0,
    tx: 0,
    ty: 0,
    moved: false,
    nodeId: null,
  });
  const pal = paletteFor(theme);
  const palRef = useRef(pal);
  palRef.current = pal;

  // 1) 模块清单与稳定坐标（不随筛选变化）
  const modules = useMemo(() => buildModules(graph), [graph]);
  const targetAspect = size.w > 0 && size.h > 0 ? Math.min(2.0, Math.max(1.15, size.w / size.h)) : 1.5;
  const moduleLayoutPositions = useMemo(() => {
    const moduleOf = new Map<string, string>();
    for (const m of modules) for (const f of m.fileIds) moduleOf.set(f, m.id);
    const map = new Map<string, VEdge>();
    for (const e of graph.edges) {
      const ma = moduleOf.get(e.source);
      const mb = moduleOf.get(e.target);
      if (!ma || !mb || ma === mb) continue;
      addEdge(map, `mod:${ma}`, `mod:${mb}`, edgeKindOf(e.kind), e.origin ?? "static", e.reason ?? "");
    }
    return layoutModulePositions(modules, [...map.values()], targetAspect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, modules, targetAspect]);

  // 2) 当前视图布局：默认模块级；点击模块加入展开集合（可同时展开多个）
  // 已有节点沿用上次坐标作为种子；已展开组与选中节点在模拟中锁定（fx/fy）
  const layout = useMemo<VLayout>(() => {
    const seed = new Map<string, { x: number; y: number }>();
    const prev = layoutRef.current;
    if (prev) for (const n of prev.nodes) seed.set(n.id, { x: n.x, y: n.y });
    // 模块聚合点沿用上一次布局的位置：展开/折叠以当前聚合点为锚就地铺开或收回，画面不位移
    const mergedPositions = new Map(moduleLayoutPositions);
    // 回到模块级总览时使用规范化的紧凑布局（不受之前展开态中让位位移影响，保证多簇紧凑、无重叠）
    if (prev && expandedModuleIds.length > 0) {
      for (const [id, p] of prev.modulePositions) {
        const base = moduleLayoutPositions.get(id);
        if (base) mergedPositions.set(id, { x: p.x, y: p.y, r: base.r });
      }
    }
    return buildExpandedLayouts(graph, modules, expandedModuleIds, showAllModules, mergedPositions, seed, selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, modules, expandedModuleIds, showAllModules, moduleLayoutPositions]);
  layoutRef.current = layout;
  const hasFittedRef = useRef(false);

  const visibleEdgeCount = useMemo(() => visibleCount(layout.edges, filter), [layout, filter]);

  const fitFor = useCallback(
    (lay: VLayout): { k: number; x: number; y: number } | null => {
      const { w, h } = size;
      if (w <= 0 || h <= 0) return null;
      if (lay.boxes.length) {
        // 展开态：按全部内容包围盒等比缩放并居中（不拉伸、不按画布留白），最小缩放 0.25
        const b = lay.bounds;
        const bw = Math.max(1, b.maxX - b.minX);
        const bh = Math.max(1, b.maxY - b.minY);
        const k = Math.min(1.5, Math.max(0.25, Math.min((w - 48) / bw, (h - 48) / bh)));
        const cx = (b.minX + b.maxX) / 2;
        const cy = (b.minY + b.maxY) / 2;
        return { k, x: w / 2 - cx * k, y: h / 2 - cy * k };
      }
      const bw = Math.max(1, lay.bounds.maxX - lay.bounds.minX);
      const bh = Math.max(1, lay.bounds.maxY - lay.bounds.minY);
      const k = Math.min(Math.max(0.3, Math.min((w - 48) / bw, (h - 48) / bh)), 1.3);
      const cx = (lay.bounds.minX + lay.bounds.maxX) / 2;
      const cy = (lay.bounds.minY + lay.bounds.maxY) / 2;
      return { k, x: w / 2 - cx * k, y: h / 2 - cy * k };
    },
    [size],
  );

  const syncZoom = useCallback(() => {
    setZoomPct(Math.round(transformRef.current.k * 100));
    setViewTick((t) => t + 1);
  }, []);

  const setTransformClamped = useCallback(
    (t: { k: number; x: number; y: number }) => {
      const lay = layoutRef.current;
      if (!lay) return;
      transformRef.current = clampTransform(t, lay, size.w, size.h);
    },
    [size.w, size.h],
  );

  /** 悬停弹簧积分：每帧 rAF 推进，位移/缩放收敛到阈值后精确归零并停止（静止位移恒为 0） */
  const runHoverSpring = useCallback(() => {
    const H = hoverAnimRef.current;
    if (H.raf != null) return;
    const step = () => {
      const K = 0.22;
      const DAMP = 0.78;
      let activeAny = false;
      for (const s of H.scale.values()) {
        s.vel += (s.target - s.v) * K;
        s.vel *= DAMP;
        s.v += s.vel;
        if (Math.abs(s.v - s.target) < 0.002 && Math.abs(s.vel) < 0.002) {
          s.v = s.target;
          s.vel = 0;
        } else activeAny = true;
      }
      for (const o of H.offsets.values()) {
        o.vx += (o.tx - o.dx) * K;
        o.vx *= DAMP;
        o.dx += o.vx;
        o.vy += (o.ty - o.dy) * K;
        o.vy *= DAMP;
        o.dy += o.vy;
        if (
          Math.abs(o.dx - o.tx) < 0.01 &&
          Math.abs(o.dy - o.ty) < 0.01 &&
          Math.abs(o.vx) < 0.01 &&
          Math.abs(o.vy) < 0.01
        ) {
          o.dx = o.tx;
          o.dy = o.ty;
          o.vx = 0;
          o.vy = 0;
        } else activeAny = true;
      }
      drawRef.current();
      if (activeAny) {
        H.raf = requestAnimationFrame(step);
      } else {
        H.raf = null;
      }
    };
    H.raf = requestAnimationFrame(step);
  }, []);

  useEffect(() => {
    const H = hoverAnimRef.current;
    const lay = layoutRef.current;
    if (!lay) return;
    for (const s of H.scale.values()) s.target = 1;
    for (const o of H.offsets.values()) {
      o.tx = 0;
      o.ty = 0;
    }
    if (hoverNodeId) {
      const hn = lay.byId.get(hoverNodeId);
      if (hn) {
        let s = H.scale.get(hoverNodeId);
        if (!s) {
          s = { v: 1, target: 1, vel: 0 };
          H.scale.set(hoverNodeId, s);
        }
        s.target = 1.16;
        // 邻接节点被轻推开约 8px；移开后回弹
        for (const e of lay.edges) {
          const otherId = e.a === hoverNodeId ? e.b : e.b === hoverNodeId ? e.a : null;
          if (!otherId) continue;
          const on = lay.byId.get(otherId);
          if (!on) continue;
          let o = H.offsets.get(otherId);
          if (!o) {
            o = { dx: 0, dy: 0, tx: 0, ty: 0, vx: 0, vy: 0 };
            H.offsets.set(otherId, o);
          }
          const dx = on.x - hn.x;
          const dy = on.y - hn.y;
          const d = Math.hypot(dx, dy) || 1;
          o.tx = (dx / d) * 8;
          o.ty = (dy / d) * 8;
        }
      }
      const own = H.offsets.get(hoverNodeId);
      if (own) {
        own.tx = 0;
        own.ty = 0;
      }
    }
    runHoverSpring();
  }, [hoverNodeId, layout, runHoverSpring]);

  // 布局变更（展开/折叠）：离屏预热已收敛到最终态，首帧直接绘制该状态；
  // 随后用欠阻尼弹簧做小振幅收尾回摆（约 2–3 次过冲，600–900ms 收敛），
  // 单帧位移设上限，避免任何一帧突然大位移。
  useEffect(() => {
    const lay = layout;
    const prev = prevLayoutPosRef.current;
    const next = new Map<string, { x: number; y: number }>();
    for (const n of lay.nodes) next.set(n.id, { x: n.x, y: n.y });
    const hasPrev = prev.size > 0;
    prevLayoutPosRef.current = next;

    // 取消旧收尾弹簧并恢复其最终位置，避免两轮动画叠加
    if (settleAnimRef.current.raf != null) cancelAnimationFrame(settleAnimRef.current.raf);
    for (const it of settleAnimRef.current.items) {
      it.n.x = it.fx;
      it.n.y = it.fy;
    }
    settleAnimRef.current = { raf: null, items: [] };
    if (!hasPrev || !stateRef.current.active) return;

    const omega = 19.6; // rad/s，周期约 320ms
    const zeta = 0.2;
    const c = 2 * zeta * omega;
    const cx = (lay.bounds.minX + lay.bounds.maxX) / 2;
    const cy = (lay.bounds.minY + lay.bounds.maxY) / 2;
    const items: any[] = [];
    for (const n of lay.nodes as any[]) {
      const p = prev.get(n.id);
      let dx = n.x - cx;
      let dy = n.y - cy;
      if (p) {
        dx = n.x - p.x;
        dy = n.y - p.y;
        if (Math.hypot(dx, dy) < 0.8) continue; // 未移动节点严格保持静止
      }
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-3) {
        dx = 1;
        dy = 0;
      } else {
        dx /= dl;
        dy /= dl;
      }
      // 振幅随节点尺寸轻微缩放，控制在约 2–3px，保证首帧后 200ms 总位移小于节点直径
      const amp = Math.min(3.0, Math.max(1.7, n.r * 0.32));
      items.push({
        n,
        fx: n.x,
        fy: n.y,
        ox: 0,
        oy: 0,
        vx: dx * amp * omega,
        vy: dy * amp * omega,
      });
    }
    if (!items.length) return;
    let last = performance.now();
    let accum = 0;
    const MAX_STEP = 1.6;
    const step = () => {
      const now = performance.now();
      accum += Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
      last = now;
      // 固定 60fps 步长：高刷新率屏幕不加密物理步，保证每帧最大位移平滑衰减
      const FIXED_DT = 1 / 60;
      if (accum < FIXED_DT * 0.9) {
        settleAnimRef.current.raf = requestAnimationFrame(step);
        return;
      }
      const dt = Math.min(0.05, accum);
      accum = 0;
      let activeAny = false;
      for (const it of items) {
        it.vx += (-omega * omega * it.ox - c * it.vx) * dt;
        it.vy += (-omega * omega * it.oy - c * it.vy) * dt;
        let dx = it.vx * dt;
        let dy = it.vy * dt;
        const dl = Math.hypot(dx, dy);
        if (dl > MAX_STEP) {
          dx = (dx / dl) * MAX_STEP;
          dy = (dy / dl) * MAX_STEP;
        }
        it.ox += dx;
        it.oy += dy;
        it.n.x = it.fx + it.ox;
        it.n.y = it.fy + it.oy;
        const e = Math.hypot(it.ox, it.oy);
        const v = Math.hypot(it.vx, it.vy);
        if (e > 0.13 || v > 2.5) activeAny = true;
      }
      drawRef.current();
      if (activeAny) {
        settleAnimRef.current.raf = requestAnimationFrame(step);
      } else {
        for (const it of items) {
          it.n.x = it.fx;
          it.n.y = it.fy;
        }
        drawRef.current();
        settleAnimRef.current = { raf: null, items };
      }
    };
    settleAnimRef.current = { raf: requestAnimationFrame(step), items };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  // 尺寸监测
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = { w: Math.max(0, Math.round(rect.width)), h: Math.max(0, Math.round(rect.height)) };
      // 切换标签页隐藏时保持上次尺寸，切回后视角与聚焦不跳变
      if (next.w === 0 || next.h === 0) return;
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const animateTransform = useCallback((to: { k: number; x: number; y: number } | null, duration = 160, elastic = false) => {
    if (!to) return;
    if (animRef.current) cancelAnimationFrame(animRef.current);
    const from = { ...transformRef.current };
    if (duration <= 0) {
      transformRef.current = to;
      setZoomPct(Math.round(to.k * 100));
      setViewTick((v) => v + 1);
      drawRef.current();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      // 弹性聚焦：欠阻尼弹簧归一化响应（约 2 次回摆后收敛，过冲约 6%）
      const e = elastic ? 1 - Math.exp(-7 * p) * Math.cos(3 * Math.PI * p) : easeOutCubic(p);
      transformRef.current = {
        k: from.k + (to.k - from.k) * e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      };
      setZoomPct(Math.round(transformRef.current.k * 100));
      setViewTick((v) => v + 1);
      drawRef.current();
      if (p < 1) {
        animRef.current = requestAnimationFrame(step);
      } else {
        animRef.current = null;
        transformRef.current = to;
        setZoomPct(Math.round(to.k * 100));
        drawRef.current();
      }
    };
    animRef.current = requestAnimationFrame(step);
  }, []);

  // 点击模块框聚焦：相机平滑缩放到该框并居中；退出恢复进入前视角，只解除聚焦保留展开
  const focusBox = useCallback(
    (boxId: string) => {
      const lay = layoutRef.current;
      const box = lay?.boxes.find((b) => b.id === boxId);
      if (!lay || !box) return;
      if (!stateRef.current.focusedModuleId) focusPrevTRef.current = { ...transformRef.current };
      setFocusedModuleId(boxId);
      const pad = 42;
      const k = Math.min(
        1.9,
        Math.max(0.5, Math.min((size.w - pad * 2) / Math.max(1, box.w), (size.h - pad * 2) / Math.max(1, box.h))),
      );
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const target = clampTransform({ k, x: size.w / 2 - cx * k, y: size.h / 2 - cy * k }, lay, size.w, size.h);
      animateTransform(target, 680, true);
    },
    [size.w, size.h, animateTransform],
  );

  const exitFocus = useCallback((): boolean => {
    if (!stateRef.current.focusedModuleId) return false;
    setFocusedModuleId(null);
    const prev = focusPrevTRef.current;
    focusPrevTRef.current = null;
    const lay = layoutRef.current;
    if (prev && lay) animateTransform(clampTransform(prev, lay, size.w, size.h), 680, true);
    return true;
  }, [size.w, size.h, animateTransform]);

  // ------- 拖拽 + 动态力模拟：拖动节点 fx/fy 锁定到指针，其余节点实时让位；框每帧按实际范围重算；松手后弹簧收敛 -------
  const shiftLiveGroup = (lay: VLayout, moduleId: string, dx: number, dy: number, skipId: string | null) => {
    for (const n of lay.nodes as any[]) {
      if (n.kind !== "file" || n.moduleId !== moduleId || n.id === skipId) continue;
      n.x += dx;
      n.y += dy;
      n.vx = 0;
      n.vy = 0;
      if (n.fx != null) n.fx = n.x;
      if (n.fy != null) n.fy = n.y;
    }
  };
  // 实时框矩形：每帧按框内节点实际包围盒 + 固定内边距/标题区重算，节点动框就动，无预设宽高与多余空白
  const liveBoxRect = (lay: VLayout, box: VBox): Rect => {
    const files = lay.nodes.filter((n) => n.kind === "file" && n.moduleId === box.id);
    const headerW = estimateHeaderW(box.label, box.count);
    if (!files.length) {
      const cx = box.x + box.w / 2;
      return { x1: cx - headerW / 2, y1: box.y, x2: cx + headerW / 2, y2: box.y + BOX_HEADER + 40 };
    }
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const f of files) {
      const r = shapeRectOf(f);
      x1 = Math.min(x1, r.x1);
      x2 = Math.max(x2, r.x2);
      y1 = Math.min(y1, r.y1);
      y2 = Math.max(y2, r.y2);
    }
    if (x2 - x1 < headerW) {
      const cx = (x1 + x2) / 2;
      x1 = cx - headerW / 2;
      x2 = cx + headerW / 2;
    }
    return { x1: x1 - BOX_PAD, y1: y1 - BOX_PAD - BOX_HEADER, x2: x2 + BOX_PAD, y2: y2 + BOX_PAD };
  };
  const liveAdaptiveGap = (lay: VLayout) => {
    const boxCount = Math.max(1, lay.boxes.length);
    return Math.min(16, BOX_GAP + Math.min(4, boxCount - 1));
  };
  const layoutLiveTick = (L: any) => {
    const lay: VLayout = L.lay;
    // 模块 → 框内文件列表缓存（节点集合在拖动期间不变），包围盒每帧按实际范围重算但不重复扫描全表
    if (!L.boxFiles) {
      const m = new Map<string, any[]>();
      for (const b of lay.boxes) m.set(b.id, []);
      for (const n of lay.nodes as any[]) {
        if (n.kind === "file" && m.has(n.moduleId)) m.get(n.moduleId)!.push(n);
      }
      L.boxFiles = m;
    }
    const boxFilesNow = (id: string): any[] => L.boxFiles.get(id) ?? [];
    const refreshBox = (b: VBox) => {
      const files = boxFilesNow(b.id);
      const headerW = estimateHeaderW(b.label, b.count);
      if (!files.length) {
        const cx = b.x + b.w / 2;
        b.x = cx - headerW / 2;
        b.w = headerW;
        return;
      }
      let x1 = Infinity;
      let y1 = Infinity;
      let x2 = -Infinity;
      let y2 = -Infinity;
      for (const f of files) {
        const r = shapeRectOf(f);
        x1 = Math.min(x1, r.x1);
        x2 = Math.max(x2, r.x2);
        y1 = Math.min(y1, r.y1);
        y2 = Math.max(y2, r.y2);
      }
      if (x2 - x1 < headerW) {
        const cx = (x1 + x2) / 2;
        x1 = cx - headerW / 2;
        x2 = cx + headerW / 2;
      }
      b.x = x1 - BOX_PAD;
      b.y = y1 - BOX_PAD - BOX_HEADER;
      b.w = Math.max(1, x2 - x1 + BOX_PAD * 2);
      b.h = Math.max(1, y2 - y1 + BOX_PAD * 2 + BOX_HEADER);
    };
    for (const b of lay.boxes) refreshBox(b);
    if (!L.boxVel) {
      L.boxVel = new Map<string, { vx: number; vy: number }>();
      for (const b of lay.boxes) L.boxVel.set(b.id, { vx: 0, vy: 0 });
    }
    if (!L.boxGap) L.boxGap = liveAdaptiveGap(lay);
    const gap: number = L.boxGap;
    // 框级软弹簧排斥：随穿透量衰减的力 + 阻尼，允许轻微过冲再回稳；
    // 推开时框内节点整体跟随（框与节点不错位），拖动节点所在框保持不动
    for (let i = 0; i < lay.boxes.length; i++) {
      for (let j = i + 1; j < lay.boxes.length; j++) {
        const a = lay.boxes[i];
        const b = lay.boxes[j];
        const ra = { x1: a.x, y1: a.y, x2: a.x + a.w, y2: a.y + a.h };
        const rb = { x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y + b.h };
        const push = boxPushVector(ra, rb, gap);
        if (!push) continue;
        const pen = Math.abs(push.dx) + Math.abs(push.dy);
        const dirX = push.axis === "x" ? Math.sign(push.dx) : 0;
        const dirY = push.axis === "y" ? Math.sign(push.dy) : 0;
        const aPri = a.id === L.draggedModuleId;
        const bPri = b.id === L.draggedModuleId;
        const va = L.boxVel.get(a.id) ?? { vx: 0, vy: 0 };
        const vb = L.boxVel.get(b.id) ?? { vx: 0, vy: 0 };
        L.boxVel.set(a.id, va);
        L.boxVel.set(b.id, vb);
        const relV = (va.vx - vb.vx) * dirX + (va.vy - vb.vy) * dirY;
        // 软弹簧 + 阻尼（轻微阻尼保留弹性回摆），允许轻微过冲后收敛
        const force = pen * 0.045 - relV * 0.24;
        const moveA = aPri ? 0 : bPri ? 1 : 0.5;
        if (moveA > 0) {
          va.vx += dirX * force * moveA;
          va.vy += dirY * force * moveA;
        }
        if (1 - moveA > 0) {
          vb.vx -= dirX * force * (1 - moveA);
          vb.vy -= dirY * force * (1 - moveA);
        }
      }
    }
    for (const b of lay.boxes) {
      const v = L.boxVel.get(b.id) ?? { vx: 0, vy: 0 };
      v.vx *= 0.8;
      v.vy *= 0.8;
      const dx = Math.max(-3.5, Math.min(3.5, v.vx));
      const dy = Math.max(-3.5, Math.min(3.5, v.vy));
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
        shiftLiveGroup(lay, b.id, dx, dy, L.draggedId);
        refreshBox(b);
      }
    }
    // 框边界：不属于该框的模块节点不得被吞进框内——沿最近边界方向逐帧平滑滑出（插值，不瞬移）
    const boxIds = new Set(lay.boxes.map((b) => b.id));
    for (const n of lay.nodes as any[]) {
      if (n.kind !== "module" || boxIds.has(n.moduleId)) continue;
      for (const b of lay.boxes) {
        const sr = shapeRectOf(n);
        const pad = 10;
        const bx1 = b.x - pad;
        const by1 = b.y - pad;
        const bx2 = b.x + b.w + pad;
        const by2 = b.y + b.h + pad;
        const eps = 0.05;
        if (!(sr.x1 < bx2 - eps && sr.x2 > bx1 + eps && sr.y1 < by2 - eps && sr.y2 > by1 + eps)) continue;
        const dL = sr.x2 - bx1;
        const dR = bx2 - sr.x1;
        const dT = sr.y2 - by1;
        const dB = by2 - sr.y1;
        const m = Math.min(dL, dR, dT, dB);
        let ex = 0;
        let ey = 0;
        if (m === dL) ex = -1;
        else if (m === dR) ex = 1;
        else if (m === dT) ey = -1;
        else ey = 1;
        const step = Math.min(m, 2.5); // 单帧位移上限，平滑插值而非瞬移
        n.x += ex * step;
        n.y += ey * step;
        if (n.vx != null) n.vx *= 0.5;
        if (n.vy != null) n.vy *= 0.5;
      }
    }
    lay.bounds = computeBounds(lay.nodes, lay.boxes);
  };

  const finishLive = (redraw: boolean, fullSettle = true) => {
    const L = liveRef.current;
    if (!L) return;
    liveRef.current = null;
    if (L.raf) cancelAnimationFrame(L.raf);
    try {
      L.sim.stop();
    } catch {
      /* ignore */
    }
    const lay: VLayout = L.lay;
    const dd: any = lay.byId.get(L.draggedId);
    if (dd) {
      dd.fx = null;
      dd.fy = null;
      if (stateRef.current.selectedId === dd.id) {
        dd.fx = dd.x;
        dd.fy = dd.y;
      }
    }
    // 松手后最终稳定态结算：框不重叠、点不被吞、标签不相交（只做残余修正，不破坏既有布局）
    L.draggedModuleId = null;
    // 根模块作为中心锚点始终固定在中心区域
    for (const n of lay.nodes as any[]) {
      if (L.rootIds && L.rootIds.has(n.id) && n.id !== L.draggedId) {
        n.x = GRAPH_FORCE_CONFIG.rootX;
        n.y = GRAPH_FORCE_CONFIG.rootY;
        n.vx = 0;
        n.vy = 0;
        n.fx = GRAPH_FORCE_CONFIG.rootX;
        n.fy = GRAPH_FORCE_CONFIG.rootY;
      }
    }
    const settleStartFrames = L.frames.length;
    const settleStartAt = performance.now();
    if (fullSettle) {
      for (let k = 0; k < 90; k++) {
        resolveShapeOverlaps(lay.nodes as any[], SHAPE_MIN_GAP, null, 6);
        layoutLiveTick(L);
        const maxBoxConf = (() => {
          let c = 0;
          for (let i = 0; i < lay.boxes.length; i++) {
            for (let j = i + 1; j < lay.boxes.length; j++) {
              const a = lay.boxes[i];
              const b = lay.boxes[j];
              if (boxPushVector({ x1: a.x, y1: a.y, x2: a.x + a.w, y2: a.y + a.h }, { x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y + b.h }, L.boxGap || BOX_GAP)) c++;
            }
          }
          return c;
        })();
        let maxV = 0;
        if (L.boxVel) for (const v of L.boxVel.values()) maxV = Math.max(maxV, Math.abs(v.vx), Math.abs(v.vy));
        if (k > 12 && maxBoxConf === 0 && maxV < 0.08 && countShapeConflicts(lay.nodes as any[], SHAPE_MIN_GAP) === 0) break;
      }
    } else {
      // 自定义松手弹簧的目标构型已在离屏去重叠，收敛后直接落位，无末端跳变
    }
    void settleStartAt;
    void settleStartFrames;
    layoutLiveTick(L);
    for (const [mid, p] of lay.modulePositions) {
      const n = lay.byId.get(`mod:${mid}`);
      if (n) {
        p.x = n.x;
        p.y = n.y;
      }
    }
    if (redraw) drawRef.current();
    setViewTick((v) => v + 1);
  };

  const startLiveSim = (nodeId: string, clientX: number, clientY: number) => {
    const lay = layoutRef.current;
    if (!lay) return;
    if (liveRef.current) finishLive(false);
    if (animRef.current) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    if (settleAnimRef.current.raf != null) {
      cancelAnimationFrame(settleAnimRef.current.raf);
      for (const it of settleAnimRef.current.items) {
        it.n.x = it.fx;
        it.n.y = it.fy;
      }
      settleAnimRef.current = { raf: null, items: [] };
    }
    const dn: any = lay.byId.get(nodeId);
    if (!dn) return;
    const { wx, wy } = toWorld(clientX, clientY);
    const grabDX = wx - dn.x;
    const grabDY = wy - dn.y;
    const nodes = lay.nodes as any[];
    const ids = new Set(nodes.map((n) => n.id));
    const links: any[] = [];
    const degree = new Map<string, number>();
    for (const e of lay.edges) {
      if (!ids.has(e.a) || !ids.has(e.b)) continue;
      degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
      degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
      const a = lay.byId.get(e.a)!;
      const b = lay.byId.get(e.b)!;
      links.push({ source: e.a, target: e.b, same: a.kind === "file" && b.kind === "file" && a.moduleId === b.moduleId });
    }
    // 根模块作为中心锚点固定；孤立节点（无任何边）记录数量并在每帧加强向心
    const rootIds = new Set<string>();
    let isolatedCount = 0;
    for (const n of nodes) {
      n.vx = 0;
      n.vy = 0;
      n.__prevX = n.x;
      n.__prevY = n.y;
      const isRootMod = n.kind === "module" && (n.id === "mod:root" || /根目录|^根$/.test(n.label || ""));
      if (isRootMod) rootIds.add(n.id);
      if (n.id === nodeId) {
        n.fx = n.x;
        n.fy = n.y;
      } else if (isRootMod) {
        n.x = GRAPH_FORCE_CONFIG.rootX;
        n.y = GRAPH_FORCE_CONFIG.rootY;
        n.fx = GRAPH_FORCE_CONFIG.rootX;
        n.fy = GRAPH_FORCE_CONFIG.rootY;
      } else {
        n.fx = null;
        n.fy = null;
        if ((degree.get(n.id) ?? 0) === 0) isolatedCount++;
      }
    }
    dn.fx = dn.x;
    dn.fy = dn.y;
    const cx = (lay.bounds.minX + lay.bounds.maxX) / 2;
    const cy = (lay.bounds.minY + lay.bounds.maxY) / 2;
    const many = nodes.length > 80;
    const sim = d3.forceSimulation(nodes);
    try {
      (sim as unknown as { randomSource: (r: () => number) => void }).randomSource(mulberry32(0x1234abcd));
    } catch {
      /* ignore */
    }
    sim
      .force(
        "link",
        d3
          .forceLink(links as unknown as d3.SimulationLinkDatum<d3.SimulationNodeDatum>[])
          .id((d: any) => d.id)
          .distance((l: any) => (l.same ? 46 : 145))
          .strength((l: any) => (l.same ? 0.05 : 0.022)),
      )
      .force(
        "charge",
        d3
          .forceManyBody()
          .strength((d: any) => (d.kind === "file" ? -8 : -120))
          .distanceMax(many ? 380 : 480),
      )
      .force(
        "collide",
        d3
          .forceCollide()
          .radius((d: any) => Math.max(d.r + 14, (d.labelW || 40) / 2 + 6, d.r + (d.labelH || 22) / 2 + 4))
          .iterations(many ? 1 : 2),
      )
      .force("cx", d3.forceX(cx).strength(0.002))
      .force("cy", d3.forceY(cy).strength(0.002))
      // 真实弹簧积分（d3 velocity Verlet）：每帧摩擦小（高刷新率下仍保持约 2–3 次可见回摆），
      // alpha 缓慢衰减；约 600–900ms 内自然收敛，静止判定要求连续多帧真静止而非瞬时掐断
      .velocityDecay(0.035)
      .alphaDecay(0.012)
      .alphaMin(0.0005);
    sim.stop();
    // 拖动重新加热：保持足够 alpha 使弹簧力生效，不因 alpha=0 被瞬间掐断
    sim.alpha(0.32);
    const L: any = {
      lay,
      sim,
      draggedId: nodeId,
      draggedModuleId: dn.moduleId,
      dragging: true,
      holdUntil: 0,
      startTime: performance.now(),
      releaseStart: 0,
      lowFrames: 0,
      px: dn.x,
      py: dn.y,
      grabDX,
      grabDY,
      raf: 0,
      frames: [] as number[],
      frameTimes: [] as number[],
      intervals: [] as number[],
      simTimes: [] as number[],
      collideTimes: [] as number[],
      boxTimes: [] as number[],
      drawTimes: [] as number[],
      labelTimes: [] as number[],
      edgeTimes: [] as number[],
      drawBoxTimes: [] as number[],
      tipTimes: [] as number[],
      lastTs: 0,
      frameNo: 0,
      lastEnergy: 0,
      rootIds,
      isolatedCount,
      degree,
      reactRendersDuringDrag: 0,
      releaseSettleMs: 0,
      initialPos: new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }])),
      maxOtherDisplacement: 0,
      maxOtherDisplacementDrag: 0,
      maxOtherDisplacementRelease: 0,
      stillFrames: 0,
      dragStillFrames: 0,
      draggingIdle: false,
      lastPx: dn.x,
      lastPy: dn.y,
      lastMaxDisp: 0,
    };
    const MAX_SPEED = 4;
    const MAX_DISP = 4;
    const step = () => {
      const cur = liveRef.current;
      if (!cur || cur !== L) return;
      const frameStart = performance.now();
      if (L.lastTs) L.intervals.push(frameStart - L.lastTs);
      L.lastTs = frameStart;
      L.frameNo++;
      const dd: any = L.lay.byId.get(L.draggedId);
      // 拖动期间即使指针停住也持续迭代受力（不再暂停 tick）：邻居会继续被斥开并最终平衡
      if (L.dragging) {
        if (dd) {
          dd.fx = L.px;
          dd.fy = L.py;
        }
        if (L.sim.alpha() < 0.08) L.sim.alpha(0.12);
      } else if (L.holdUntil && frameStart >= L.holdUntil) {
        L.holdUntil = 0;
        L.releaseStart = frameStart;
        if (dd) {
          dd.fx = null;
          dd.fy = null;
        }
        // 松手：记录当前构型为静止目标；拖拽节点施加一个小幅反向偏移作为弹簧初始条件，
        // 其余节点通过连杆耦合得到涟漪式回弹（全部由真实阻尼弹簧积分驱动，保持落点不飞回）
        const rest = new Map<string, { x: number; y: number }>();
        const U = new Map<string, { x: number; y: number }>();
        const V = new Map<string, { x: number; y: number }>();
        // 目标构型先做一次离屏形状去重叠（拖动节点固定在落点）：避免收尾时突变，冲突在弹簧过程中平滑消化
        const restNodes = (L.lay.nodes as any[]).map((n) => ({ ...n }));
        resolveShapeOverlaps(restNodes, SHAPE_MIN_GAP, new Set<string>([L.draggedId]), 90);
        // 离屏目标同样要满足「非成员不进框」：确定性出框修复（框随成员整体移动），随后由松手弹簧平滑插值到位
        const buildRestBox = (b: any) => {
          const members = restNodes.filter((n: any) => n.kind === "file" && n.moduleId === b.id);
          const headerW = estimateHeaderW(b.label, b.count);
          if (!members.length) {
            const cx = b.x + b.w / 2;
            return { id: b.id, x: cx - headerW / 2, y: b.y, w: headerW, h: b.h, label: b.label, count: b.count };
          }
          let x1 = Infinity,
            y1 = Infinity,
            x2 = -Infinity,
            y2 = -Infinity;
          for (const m of members) {
            const r = shapeRectOf(m);
            x1 = Math.min(x1, r.x1);
            x2 = Math.max(x2, r.x2);
            y1 = Math.min(y1, r.y1);
            y2 = Math.max(y2, r.y2);
          }
          if (x2 - x1 < headerW) {
            const cx = (x1 + x2) / 2;
            x1 = cx - headerW / 2;
            x2 = cx + headerW / 2;
          }
          return {
            id: b.id,
            x: x1 - BOX_PAD,
            y: y1 - BOX_PAD - BOX_HEADER,
            w: Math.max(1, x2 - x1 + BOX_PAD * 2),
            h: Math.max(1, y2 - y1 + BOX_PAD * 2 + BOX_HEADER),
            label: b.label,
            count: b.count,
          };
        };
        const restBoxes = (L.lay.boxes as any[]).map((b) => buildRestBox(b));
        const restOwner = (n: any) => (n.kind === "file" ? n.moduleId : null);
        const lockedRest = new Set<string>([L.draggedId]);
        const refreshRestBoxes = () => {
          for (let i = 0; i < restBoxes.length; i++) restBoxes[i] = buildRestBox(restBoxes[i]);
        };
        const countRestInside = () => {
          let c = 0;
          for (const n of restNodes as any[]) {
            const owner = restOwner(n);
            const sr = shapeRectOf(n);
            for (const b of restBoxes as any[]) {
              if (b.id === owner) continue;
              if (sr.x1 < b.x + b.w - 0.05 && sr.x2 > b.x + 0.05 && sr.y1 < b.y + b.h - 0.05 && sr.y2 > b.y + 0.05) {
                c++;
                break;
              }
            }
          }
          return c;
        };
        // 离屏目标交替收敛：出框修复 ↔ 形状松弛，保证「非成员入框 0 且形状冲突 0」；拖拽节点 rest 保持释放点不随框移动
        for (let k = 0; k < 12; k++) {
          repairNodesOutOfBoxes(
            restNodes,
            restBoxes,
            restOwner,
            lockedRest,
            10,
            (boxId, dx, dy) => {
              for (const rn of restNodes) {
                if (rn.kind === "file" && rn.moduleId === boxId && rn.id !== L.draggedId) {
                  rn.x += dx;
                  rn.y += dy;
                }
              }
              const box = restBoxes.find((b: any) => b.id === boxId);
              if (box) {
                const idx = restBoxes.indexOf(box);
                restBoxes[idx] = buildRestBox(box);
              }
            },
          );
          resolveShapeOverlaps(restNodes, SHAPE_MIN_GAP, lockedRest, 60);
          refreshRestBoxes();
          if (countRestInside() === 0 && countShapeConflicts(restNodes, SHAPE_MIN_GAP) === 0) break;
        }
        const restById = new Map(restNodes.map((n: any) => [n.id, n]));
        for (const n of L.lay.nodes as any[]) {
          const rn: any = restById.get(n.id) ?? n;
          rest.set(n.id, { x: rn.x, y: rn.y });
          U.set(n.id, { x: n.x - rn.x, y: n.y - rn.y });
          V.set(n.id, { x: 0, y: 0 });
        }
        const p0 = L.initialPos.get(L.draggedId);
        if (dd && p0) {
          const ddx = dd.x - p0.x;
          const ddy = dd.y - p0.y;
          const dl = Math.hypot(ddx, ddy);
          if (dl > 1) {
            // 松手瞬间给一个反向初速度（位移为 0，避免首帧瞬移），欠阻尼弹簧由此产生过冲与回摆
            const amp = Math.min(20, Math.max(6, dl * 0.12));
            const v = V.get(L.draggedId);
            if (v) {
              v.x = -(ddx / dl) * amp * 17;
              v.y = -(ddy / dl) * amp * 17;
            }
          }
        }
        L.releaseState = { rest, U, V };
        L.springLast = frameStart;
      }
      if (!L.dragging && L.holdUntil === 0 && L.releaseState) {
        // 松手后的显式欠阻尼弹簧积分：约 300ms 周期、2–3 次可见回摆、600–900ms 收敛；
        // 每帧位移设上限，不依赖 CSS transition，也不会因 alpha 衰减被瞬间掐断。
        const dt = Math.min(0.03, Math.max(0.001, (frameStart - (L.springLast || frameStart)) / 1000));
        L.springLast = frameStart;
        const omega = 17;
        const zeta = 0.22;
        const damp = 2 * zeta * omega;
        const { rest, U, V } = L.releaseState as {
          rest: Map<string, { x: number; y: number }>;
          U: Map<string, { x: number; y: number }>;
          V: Map<string, { x: number; y: number }>;
        };
        const F = new Map<string, { x: number; y: number }>();
        for (const n of L.lay.nodes as any[]) {
          const u = U.get(n.id)!;
          const v = V.get(n.id)!;
          F.set(n.id, { x: -omega * omega * u.x - damp * v.x, y: -omega * omega * u.y - damp * v.y });
        }
        // 连杆耦合：仅传递位移差，静止构型本身保持平衡
        const linkForce: any = L.sim.force ? L.sim.force("link") : null;
        const linkList: any[] = L.links ?? (linkForce && typeof linkForce.links === "function" ? linkForce.links() : []);
        for (const l of linkList) {
          const sid = typeof l.source === "object" ? l.source.id : l.source;
          const tid = typeof l.target === "object" ? l.target.id : l.target;
          const ua = U.get(sid);
          const ub = U.get(tid);
          const fa = F.get(sid);
          const fb = F.get(tid);
          if (!ua || !ub || !fa || !fb) continue;
          const k = l.same ? 14 : 5;
          const fx = k * (ub.x - ua.x);
          const fy = k * (ub.y - ua.y);
          fa.x += fx;
          fa.y += fy;
          fb.x -= fx;
          fb.y -= fy;
        }
        let maxU = 0;
        let maxV = 0;
        for (const n of L.lay.nodes as any[]) {
          n.__prevX = n.x;
          n.__prevY = n.y;
        }
        for (const n of L.lay.nodes as any[]) {
          const u = U.get(n.id)!;
          const v = V.get(n.id)!;
          const f = F.get(n.id)!;
          v.x += f.x * dt;
          v.y += f.y * dt;
          let dx = v.x * dt;
          let dy = v.y * dt;
          const dl = Math.hypot(dx, dy);
          if (dl > MAX_DISP) {
            dx = (dx / dl) * MAX_DISP;
            dy = (dy / dl) * MAX_DISP;
            v.x = dx / dt;
            v.y = dy / dt;
          }
          u.x += dx;
          u.y += dy;
          const r = rest.get(n.id)!;
          n.x = r.x + u.x;
          n.y = r.y + u.y;
          maxU = Math.max(maxU, Math.hypot(u.x, u.y));
          maxV = Math.max(maxV, Math.hypot(v.x, v.y));
        }
        const tb0 = performance.now();
        layoutLiveTick(L);
        L.boxTimes.push(performance.now() - tb0);
        let maxStepDisp = 0;
        for (const n of L.lay.nodes as any[]) {
          if (n.id === L.draggedId) continue;
          maxStepDisp = Math.max(maxStepDisp, Math.hypot(n.x - n.__prevX, n.y - n.__prevY));
        }
        L.lastMaxDisp = maxStepDisp;
        const releaseElapsed = frameStart - (L.releaseStart || frameStart);
        if ((maxU < 0.5 && maxV < 10) || releaseElapsed > 880) {
          for (const n of L.lay.nodes as any[]) {
            const r = rest.get(n.id)!;
            n.x = r.x;
            n.y = r.y;
            n.vx = 0;
            n.vy = 0;
          }
          L.settleMs = releaseElapsed;
          L.releaseSettleMs = releaseElapsed;
          finishLive(true, false);
          return;
        }
        const td0 = performance.now();
        drawRef.current();
        L.drawTimes.push(performance.now() - td0);
        const frameMs = performance.now() - frameStart;
        L.frameTimes.push(frameMs);
        L.frames.push(frameMs);
        L.raf = requestAnimationFrame(step);
        return;
      }
      for (const n of L.lay.nodes as any[]) {
        n.__prevX = n.x;
        n.__prevY = n.y;
      }
      const ts0 = performance.now();
      L.sim.tick();
      // 向心力：框内节点弱向心到本模块质心；孤立节点/模块加强向心回到中心；根模块固定在中心
      const cent = new Map<string, { x: number; y: number; n: number }>();
      for (const n of L.lay.nodes as any[]) {
        if (n.kind !== "file") continue;
        const cur2 = cent.get(n.moduleId) ?? { x: 0, y: 0, n: 0 };
        cur2.x += n.x;
        cur2.y += n.y;
        cur2.n += 1;
        cent.set(n.moduleId, cur2);
      }
      for (const n of L.lay.nodes as any[]) {
        if (L.rootIds.has(n.id) && n.id !== L.draggedId) {
          n.x = GRAPH_FORCE_CONFIG.rootX;
          n.y = GRAPH_FORCE_CONFIG.rootY;
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        const deg = L.degree.get(n.id) ?? 0;
        if (deg === 0) {
          n.vx += (GRAPH_FORCE_CONFIG.rootX - n.x) * GRAPH_FORCE_CONFIG.liveIsolated;
          n.vy += (GRAPH_FORCE_CONFIG.rootY - n.y) * GRAPH_FORCE_CONFIG.liveIsolated;
        }
        if (n.kind === "file" && n.id !== L.draggedId) {
          const c = cent.get(n.moduleId);
          if (c && c.n > 1) {
            n.vx += (c.x / c.n - n.x) * GRAPH_FORCE_CONFIG.liveCentroid;
            n.vy += (c.y / c.n - n.y) * GRAPH_FORCE_CONFIG.liveCentroid;
          }
        }
        if (n.id === L.draggedId) continue;
        // 速度与单帧位移上限：整体力下调、轻微摩擦，避免猛甩但保留弹性
        const sp = Math.hypot(n.vx || 0, n.vy || 0);
        if (sp > MAX_SPEED) {
          n.vx = ((n.vx || 0) / sp) * MAX_SPEED;
          n.vy = ((n.vy || 0) / sp) * MAX_SPEED;
        }
        const dx = n.x - (n.__prevX ?? n.x);
        const dy = n.y - (n.__prevY ?? n.y);
        const dl = Math.hypot(dx, dy);
        if (dl > MAX_DISP) {
          n.x = (n.__prevX ?? n.x) + (dx / dl) * MAX_DISP;
          n.y = (n.__prevY ?? n.y) + (dy / dl) * MAX_DISP;
        }
      }
      // 形状斥力：按「圆点 + 标签」整体矩形直接做位置投影分离（拖动节点固定，其余让开），
      // 拖动中与可见时始终生效，避免速度脉冲造成的持续抖动，同时保证明显重叠数为 0
      const tc0 = performance.now();
      if (L.dragging) {
        resolveShapeOverlaps(L.lay.nodes, SHAPE_MIN_GAP, new Set<string>([L.draggedId]), 3);
      } else if (L.releaseStart && frameStart - L.releaseStart < 120) {
        resolveShapeOverlaps(L.lay.nodes, SHAPE_MIN_GAP, new Set<string>([L.draggedId]), 1);
      }
      L.collideTimes.push(performance.now() - tc0);
      L.simTimes.push(performance.now() - ts0);
      const tb0 = performance.now();
      layoutLiveTick(L);
      L.boxTimes.push(performance.now() - tb0);
      // 每帧最大位移（排除被拖拽节点）：连续若干帧 < 0.1px 视为真正静止
      let maxStepDisp = 0;
      for (const n of L.lay.nodes as any[]) {
        if (n.id === L.draggedId) continue;
        const sdx = n.x - (n.__prevX ?? n.x);
        const sdy = n.y - (n.__prevY ?? n.y);
        maxStepDisp = Math.max(maxStepDisp, Math.hypot(sdx, sdy));
      }
      L.lastMaxDisp = maxStepDisp;
      // 自检：拖动/松手过程中其他节点的最大位移（判断是否出现「被甩飞」）
      for (const n of L.lay.nodes as any[]) {
        if (n.id === L.draggedId) continue;
        const p0 = L.initialPos.get(n.id);
        if (!p0) continue;
        const d0 = Math.hypot(n.x - p0.x, n.y - p0.y);
        if (d0 > L.maxOtherDisplacement) L.maxOtherDisplacement = d0;
        if (L.dragging) {
          if (d0 > L.maxOtherDisplacementDrag) L.maxOtherDisplacementDrag = d0;
        } else if (d0 > L.maxOtherDisplacementRelease) {
          L.maxOtherDisplacementRelease = d0;
        }
      }
      let e = 0;
      let cnt = 0;
      for (const n of L.lay.nodes as any[]) {
        e += (n.vx || 0) * (n.vx || 0) + (n.vy || 0) * (n.vy || 0);
        cnt++;
      }
      const energy = e / Math.max(1, cnt);
      L.lastEnergy = energy;
      if (!L.dragging && L.holdUntil === 0) {
        // 松手后：连续 16 帧位移 < 0.1px 视为静止并结束模拟（有限时间兜底 3.2s）
        if (maxStepDisp < 0.1) L.lowFrames++;
        else L.lowFrames = 0;
        L.stillFrames = L.lowFrames;
        const releaseElapsed = L.releaseStart ? frameStart - L.releaseStart : 0;
        if (L.lowFrames >= 12 || releaseElapsed > 900) {
          L.releaseSettleMs = releaseElapsed;
          finishLive(true);
          return;
        }
      }
      const td0 = performance.now();
      drawRef.current();
      L.drawTimes.push(performance.now() - td0);
      L.labelTimes.push(lastDrawProfile.nodesMs);
      L.edgeTimes.push(lastDrawProfile.edgesMs);
      L.drawBoxTimes.push(lastDrawProfile.boxesMs);
      L.tipTimes.push(lastDrawProfile.tipMs);
      const frameMs = performance.now() - frameStart;
      L.frameTimes.push(frameMs);
      L.frames.push(frameMs);
      L.raf = requestAnimationFrame(step);
    };
    liveRef.current = L;
    L.raf = requestAnimationFrame(step);
  };

  const releaseLiveDrag = () => {
    const L = liveRef.current;
    if (!L) return;
    L.dragging = false;
    // 仅保留 1 帧过渡即释放 fx/fy，避免松手延迟导致弹簧响应被推迟
    L.holdUntil = performance.now() + 16;
    L.startTime = performance.now();
    L.releaseStart = 0;
    L.lowFrames = 0;
    try {
      L.sim.alpha(Math.max(L.sim.alpha(), 0.35));
    } catch {
      /* ignore */
    }
  };

  // 首次渲染（或切换项目后）自动 fit 到内容边界；展开/折叠/全部展开不再移动相机：
  // 新节点以原聚合点为圆心就地铺开，用户当前看到的位置保持不变。
  useEffect(() => {
    if (!active) return;
    if (size.w <= 0 || size.h <= 0) return;
    if (!hasFittedRef.current) {
      const fit = fitFor(layout);
      if (fit) {
        transformRef.current = fit;
        syncZoom();
        hasFittedRef.current = true;
      }
    } else if (!expandAllRunningRef.current && layout.boxes.length) {
      // 相机不自动移动；若新展开的框超出当前视野，只给出可点击提示由用户决定是否跳转
      const t = transformRef.current;
      const out = layout.boxes.find((b) => {
        const x1 = b.x * t.k + t.x;
        const y1 = b.y * t.k + t.y;
        const x2 = (b.x + b.w) * t.k + t.x;
        const y2 = (b.y + b.h) * t.k + t.y;
        return x2 < 0 || y2 < 0 || x1 > size.w || y1 > size.h;
      });
      setOffscreenBoxId(out ? out.id : null);
    }
    setHoverEdgeKey(null);
    setHoverNodeId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  // 重新激活（切回图谱标签）时保持聚焦与视角，不重新 fit；仅在从未适配过时首次 fit
  useEffect(() => {
    if (!active) return;
    if (!hasFittedRef.current) {
      const fit = fitFor(layoutRef.current ?? layout);
      if (fit) {
        transformRef.current = fit;
        syncZoom();
        drawRef.current();
        hasFittedRef.current = true;
      }
      return;
    }
    syncZoom();
    drawRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, size]);

  useEffect(() => {
    setExpandedModuleIds([]);
    setShowAllModules([]);
    setFocusedModuleId(null);
    focusPrevTRef.current = null;
    hasFittedRef.current = false;
  }, [graph]);

  useEffect(() => {
    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
      if (expandAllRafRef.current != null) cancelAnimationFrame(expandAllRafRef.current);
      if (expandAllTimerRef.current != null) clearTimeout(expandAllTimerRef.current);
      if (liveRef.current) {
        if (liveRef.current.raf) cancelAnimationFrame(liveRef.current.raf);
        try {
          liveRef.current.sim.stop();
        } catch {
          /* ignore */
        }
        liveRef.current = null;
      }
      if (hoverAnimRef.current.raf != null) cancelAnimationFrame(hoverAnimRef.current.raf);
      if (settleAnimRef.current.raf != null) cancelAnimationFrame(settleAnimRef.current.raf);
    };
  }, []);

  // ---- 命中测试 ----
  const toWorld = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { wx: 0, wy: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const t = transformRef.current;
    return { wx: (sx - t.x) / t.k, wy: (sy - t.y) / t.k, sx, sy };
  }, []);

  const hitTestNode = useCallback((clientX: number, clientY: number): VNode | null => {
    const lay = layoutRef.current;
    if (!lay) return null;
    const { wx, wy } = toWorld(clientX, clientY);
    const t = transformRef.current;
    let best: VNode | null = null;
    let bestD = Infinity;
    for (const n of lay.nodes) {
      const d = Math.hypot(wx - n.x, wy - n.y);
      const hitR = n.r + Math.max(5, 7 / t.k);
      if (d <= hitR && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }, [toWorld]);

  const edgeGeometry = useCallback(
    (a: VNode, b: VNode, key: string, k: number) => {
      const w = size.w;
      const h = size.h;
      // 悬停邻接推开的弹簧偏移同样作用于连线端点，保证视觉与命中一致
      const H = hoverAnimRef.current;
      const oa = H.offsets.get(a.id);
      const ob = H.offsets.get(b.id);
      const ax = a.x + (oa?.dx ?? 0);
      const ay = a.y + (oa?.dy ?? 0);
      const bx = b.x + (ob?.dx ?? 0);
      const by = b.y + (ob?.dy ?? 0);
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const ar = a.r * (H.scale.get(a.id)?.v ?? 1);
      const br = b.r * (H.scale.get(b.id)?.v ?? 1);
      const sx = ax + ux * (ar + 2);
      const sy = ay + uy * (ar + 2);
      const ex = bx - ux * (br + 2);
      const ey = by - uy * (br + 2);
      const screenDist = len * k;
      const diag = Math.hypot(w, h) || 1;
      const ratio = screenDist / diag;
      const long = ratio > 0.4 || len > 300;
      let mx = (sx + ex) / 2;
      let my = (sy + ey) / 2;
      if (long) {
        const sign = hashStr(key) % 2 === 0 ? 1 : -1;
        const bend = Math.min(48, len * 0.08) * sign;
        // 长边控制点向画布中心（世界原点）偏移，形成向心弧线
        mx = ((sx + ex) / 2) * 0.86 - uy * bend;
        my = ((sy + ey) / 2) * 0.86 + ux * bend;
      }
      return { sx, sy, ex, ey, mx, my, long, ratio, len };
    },
    [size.w, size.h],
  );

  const hitTestEdge = useCallback(
    (clientX: number, clientY: number): VEdge | null => {
      const lay = layoutRef.current;
      if (!lay) return null;
      const { wx, wy } = toWorld(clientX, clientY);
      const t = transformRef.current;
      const st = stateRef.current;
      const edges = edgesForFilter(lay.edges, st.filter);
      // 存在锁定节点（selectedId）时：只有与锁定节点相连的边参与悬停命中，其余边完全忽略；
      // 相连边使用更粗的透明击中带，命中判定始终按距离最近者优先。
      const lockedId = st.selectedId && lay.byId.has(st.selectedId) ? st.selectedId : null;
      const baseThreshold = Math.max(5, 8 / t.k);
      const lockedThreshold = Math.max(11, 20 / t.k);
      let best: VEdge | null = null;
      let bestD = Infinity;
      for (const e of edges) {
        if (lockedId && e.a !== lockedId && e.b !== lockedId) continue;
        const a = lay.byId.get(e.a);
        const b = lay.byId.get(e.b);
        if (!a || !b) continue;
        const g = edgeGeometry(a, b, e.key, t.k);
        let d: number;
        if (g.long) {
          // 采样二次贝塞尔近似
          d = Infinity;
          let px = g.sx;
          let py = g.sy;
          for (let i = 1; i <= 10; i++) {
            const u = i / 10;
            const nx = (1 - u) * (1 - u) * g.sx + 2 * (1 - u) * u * g.mx + u * u * g.ex;
            const ny = (1 - u) * (1 - u) * g.sy + 2 * (1 - u) * u * g.my + u * u * g.ey;
            d = Math.min(d, distToSegment(wx, wy, px, py, nx, ny));
            px = nx;
            py = ny;
          }
        } else {
          d = distToSegment(wx, wy, g.sx, g.sy, g.ex, g.ey);
        }
        const threshold = lockedId ? lockedThreshold : baseThreshold;
        if (d < threshold && d < bestD) {
          best = e;
          bestD = d;
        }
      }
      return best;
    },
    [toWorld, edgeGeometry],
  );

  // ---- 绘制 ----
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const lay = layoutRef.current;
    if (!canvas || !lay) return;
    const { w, h } = size;
    if (w <= 0 || h <= 0) return;
    const drawT0 = typeof performance !== "undefined" ? performance.now() : 0;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const st = stateRef.current;
    const p = palRef.current;
    const t = transformRef.current;
    const expandedSet = new Set(st.expandedModuleIds);
    const q = st.query.trim().toLowerCase();
    const selectedNode = st.selectedId && lay.byId.has(st.selectedId) ? lay.byId.get(st.selectedId)! : null;
    const hoverEdgeRaw = st.hoverEdgeKey ? lay.edgeByKey.get(st.hoverEdgeKey) ?? null : null;
    // 锁定节点时只允许与锁定节点相连的边参与悬停响应
    const hoverEdge =
      hoverEdgeRaw && (!selectedNode || hoverEdgeRaw.a === selectedNode.id || hoverEdgeRaw.b === selectedNode.id)
        ? hoverEdgeRaw
        : null;
    const hoverEdgeAllowedKey = hoverEdge ? st.hoverEdgeKey : null;
    const hoverNode = st.hoverNodeId ? lay.byId.get(st.hoverNodeId) ?? null : null;
    const edgesShown = edgesForFilter(lay.edges, st.filter);

    // 统一状态推导：悬停边端点 / 选中节点与对端 / 悬停节点 / 搜索命中
    const edgeEndpoints = new Set<string>();
    if (hoverEdge) {
      edgeEndpoints.add(hoverEdge.a);
      edgeEndpoints.add(hoverEdge.b);
    }
    const selectedNeighbors = new Set<string>();
    const incidentEdges = new Set<string>();
    if (selectedNode) {
      for (const e of edgesShown) {
        if (e.a === selectedNode.id || e.b === selectedNode.id) {
          incidentEdges.add(e.key);
          selectedNeighbors.add(e.a === selectedNode.id ? e.b : e.a);
        }
      }
    }
    const searchMatched = new Set<string>();
    if (q) {
      for (const n of lay.nodes) {
        const hay = `${n.label} ${n.role} ${n.file?.rel_path ?? ""} ${n.moduleId}`.toLowerCase();
        if (hay.includes(q)) searchMatched.add(n.id);
      }
    }
    const blackIds = new Set<string>();
    for (const id of edgeEndpoints) blackIds.add(id);
    if (selectedNode) {
      blackIds.add(selectedNode.id);
      for (const id of selectedNeighbors) blackIds.add(id);
    }
    if (hoverNode) blackIds.add(hoverNode.id);
    for (const id of searchMatched) blackIds.add(id);
    const dimOthers = !!hoverEdge || !!selectedNode || searchMatched.size > 0;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.scale(t.k, t.k);

    // ------- 模块框（可同时展开多个，各自独立虚线框）-------
    const tBoxes0 = typeof performance !== "undefined" ? performance.now() : 0;
    for (const b of lay.boxes) {
      const focusedBox = st.focusedModuleId === b.id;
      const anchor = lay.byId.get(`mod:${b.id}`);
      // 归属连线：从模块节点指向自己的框（取框边最近点）
      if (anchor) {
        const px = Math.max(b.x, Math.min(anchor.x, b.x + b.w));
        const py = Math.max(b.y, Math.min(anchor.y, b.y + b.h));
        ctx.save();
        ctx.setLineDash([3 / t.k, 4 / t.k]);
        ctx.lineWidth = 1 / t.k;
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = p.boxStroke;
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.restore();
      }
      const rr = 12;
      ctx.beginPath();
      ctx.moveTo(b.x + rr, b.y);
      ctx.lineTo(b.x + b.w - rr, b.y);
      ctx.quadraticCurveTo(b.x + b.w, b.y, b.x + b.w, b.y + rr);
      ctx.lineTo(b.x + b.w, b.y + b.h - rr);
      ctx.quadraticCurveTo(b.x + b.w, b.y + b.h, b.x + b.w - rr, b.y + b.h);
      ctx.lineTo(b.x + rr, b.y + b.h);
      ctx.quadraticCurveTo(b.x, b.y + b.h, b.x, b.y + b.h - rr);
      ctx.lineTo(b.x, b.y + rr);
      ctx.quadraticCurveTo(b.x, b.y, b.x + rr, b.y);
      ctx.closePath();
      ctx.fillStyle = p.boxFill;
      ctx.fill();
      ctx.setLineDash(focusedBox ? [] : [5 / t.k, 4 / t.k]);
      ctx.lineWidth = (focusedBox ? 2.2 : 1) / t.k;
      ctx.strokeStyle = focusedBox ? p.labelFocused : p.boxStrokeActive;
      ctx.stroke();
      ctx.setLineDash([]);
      // 框标题贴在框顶内侧：「模块名 · N 个文件」
      ctx.font = `600 12px ${cssFont("--font-ui")}`;
      ctx.fillStyle = p.boxLabel;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const titleY = b.y + 10;
      const titleText = `${b.label} · ${b.count} 个文件`;
      ctx.fillText(titleText, b.x + 10, titleY);
      if (b.hidden > 0) {
        ctx.font = `10px ${cssFont("--font-ui")}`;
        ctx.fillStyle = p.boxSub;
        ctx.textAlign = "right";
        ctx.fillText(`+${b.hidden} 个文件（点击继续展开）`, b.x + b.w - 10, titleY);
        ctx.textAlign = "left";
      }
    }

    const boxesMsDraw = typeof performance !== "undefined" ? performance.now() - tBoxes0 : 0;
    // ------- 边 -------
    const tEdges0 = typeof performance !== "undefined" ? performance.now() : 0;
    ctx.lineCap = "round";
    for (const e of edgesShown) {
      const a = lay.byId.get(e.a);
      const b = lay.byId.get(e.b);
      if (!a || !b) continue;
      const g = edgeGeometry(a, b, e.key, t.k);
      const kind: EdgeKind = e.kind;
      // 三类边常态统一中灰、清晰可辨；仅用线型/箭头区分：实线（import）/ 带箭头（flow）/ 虚线（logic）
      const kindAlpha = 0.9;
      let alpha = kindAlpha;
      let color = kind === "import" ? p.edgeImport : kind === "flow" ? p.edgeFlow : p.edgeLogic;
      let width = 1 / t.k;
      const hovered = hoverEdgeAllowedKey === e.key;
      const selectedIncident = !!selectedNode && incidentEdges.has(e.key);
      if (selectedNode) {
        if (selectedIncident) {
          alpha = 1;
          color = p.edgeIncident;
          width = 1.35 / t.k;
        } else {
          alpha = 0.12;
          color = p.edgeMuted;
          width = 1 / t.k;
        }
      }
      if (hovered) {
        alpha = 1;
        color = p.edgeSelected;
        width = 1.6 / t.k;
      }
      // 长距离边：略降透明度但仍保持浅灰可辨（不低到看不见）
      if (g.long && !hovered && !selectedIncident) {
        alpha = Math.min(alpha, 0.7);
      }
      ctx.globalAlpha = Math.max(0.4, alpha);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (kind === "logic") ctx.setLineDash([4 / t.k, 3 / t.k]);
      else ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(g.sx, g.sy);
      if (g.long) ctx.quadraticCurveTo(g.mx, g.my, g.ex, g.ey);
      else ctx.lineTo(g.ex, g.ey);
      ctx.stroke();
      ctx.setLineDash([]);
      // flow 边：末端箭头（与实线/虚线区分）
      if (kind === "flow") {
        const px = g.long ? g.mx : g.sx;
        const py = g.long ? g.my : g.sy;
        const ang = Math.atan2(g.ey - py, g.ex - px);
        const ah = 6 / Math.max(0.4, t.k);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(g.ex, g.ey);
        ctx.lineTo(g.ex - ah * Math.cos(ang - Math.PI / 7), g.ey - ah * Math.sin(ang - Math.PI / 7));
        ctx.lineTo(g.ex - ah * Math.cos(ang + Math.PI / 7), g.ey - ah * Math.sin(ang + Math.PI / 7));
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    const edgesMsDraw = typeof performance !== "undefined" ? performance.now() - tEdges0 : 0;

    // ------- 标签：固定在节点下方、水平居中、固定间距，随节点一起平移缩放；不做独立挪位 -------
    const tNodes0 = typeof performance !== "undefined" ? performance.now() : 0;
    const labelBoxes = new Map<string, { x1: number; y1: number; x2: number; y2: number; cx: number; top: number; w: number; h: number }>();
    const hoverIdNow = st.hoverNodeId;
    const hitsBeforeDraw = labelMetricHits;
    const missesBeforeDraw = labelMetricMisses;
    let measureCallsDraw = 0;
    for (const n of lay.nodes) {
      const isHover = hoverIdNow === n.id;
      const isSel = !!selectedNode && selectedNode.id === n.id;
      const isMatch = searchMatched.has(n.id);
      const isModule = n.kind === "module";
      const lm = labelMetricsOf(n);
      const nameLines = lm.lines;
      const fontName = isModule
        ? `600 ${MOD_PX}px ${cssFont("--font-ui")}`
        : `500 ${NAME_PX}px ${cssFont("--font-mono")}`;
      const second = isModule ? `${n.count} 个文件` : "";
      // 作用文本只放在悬停信息框里；画布标签固定为「文件名 / 模块名+文件数」，与碰撞矩形几何一致，避免选中/悬停时压到相邻标签
      const roleLines: string[] = [];
      // 标签宽度与文本度量来自缓存，正常绘制路径不再每帧 ctx.measureText
      let roleW = 0;
      if (roleLines.length) {
        for (const r of roleLines) {
          let rw = roleWidthCacheRef.current.get(r);
          if (rw == null) {
            ctx.font = `12px ${cssFont("--font-ui")}`;
            rw = ctx.measureText(r).width;
            measureCallsDraw++;
            roleWidthCacheRef.current.set(r, rw);
          }
          roleW = Math.max(roleW, rw);
        }
      }
      const w = Math.max(lm.w - 6, roleW);
      const h = nameLines.length * LABEL_LINE_H + (second ? LABEL_LINE_H : 0) + roleLines.length * LABEL_LINE_H;
      const noff = hoverAnimRef.current.offsets.get(n.id);
      const nx = n.x + (noff?.dx ?? 0);
      const ny = n.y + (noff?.dy ?? 0);
      const nsc = hoverAnimRef.current.scale.get(n.id)?.v ?? 1;
      const cx = nx;
      const top = ny + n.r * nsc + LABEL_GAP;
      const x1 = cx - w / 2 - 3;
      const x2 = cx + w / 2 + 3;
      const y1 = top - 1;
      const y2 = top + h + 2;
      labelBoxes.set(n.id, { x1, y1, x2, y2, cx, top, w, h });
      const colName = blackIds.has(n.id)
        ? p.labelFocused
        : dimOthers
          ? p.labelMuted
          : isModule
            ? p.boxLabel
            : p.labelDefault;
      const haloW = Math.max(1.5, Math.min(6, 3 / Math.max(0.35, t.k)));
      const drawLine = (text: string, y: number, font: string, color: string) => {
        ctx.font = font;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.lineWidth = haloW;
        ctx.strokeStyle = p.halo;
        ctx.strokeText(text, cx, y);
        ctx.fillStyle = color;
        ctx.fillText(text, cx, y);
      };
      let yy = top;
      for (const ln of nameLines) {
        drawLine(ln, yy, fontName, colName);
        yy += LABEL_LINE_H;
      }
      if (second) {
        drawLine(
          second,
          yy,
          `12px ${cssFont("--font-ui")}`,
          blackIds.has(n.id) ? p.labelFocused : p.labelSub,
        );
        yy += LABEL_LINE_H;
      }
      for (const r of roleLines) {
        drawLine(r, yy, `12px ${cssFont("--font-ui")}`, blackIds.has(n.id) ? p.labelFocused : p.labelSub);
        yy += LABEL_LINE_H;
      }
    }
    // ------- 节点圆点：在标签之后绘制（圆点始终是最上层实心连续填色，标签白描边/相邻文字不得切出缺口）-------
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    for (const n of lay.nodes) {
      const isBlack = blackIds.has(n.id);
      const isSel = !!selectedNode && selectedNode.id === n.id;
      const fill = isBlack ? p.nodeFocused : dimOthers ? p.nodeMuted : p.nodeDefault;
      const noff = hoverAnimRef.current.offsets.get(n.id);
      const nx = n.x + (noff?.dx ?? 0);
      const ny = n.y + (noff?.dy ?? 0);
      const rr = n.r * (hoverAnimRef.current.scale.get(n.id)?.v ?? 1);
      if (isSel) {
        ctx.beginPath();
        ctx.arc(nx, ny, rr + 6, 0, Math.PI * 2);
        ctx.fillStyle = p.ring;
        ctx.globalAlpha = 0.22;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // 同色系实心分层：外圈浅淡同色晕（大圆）+ 内部实心圆点，实心连续无白描边/镂空
      ctx.beginPath();
      ctx.arc(nx, ny, rr, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      if (isSel) {
        // 选中节点锁定提示：圆点外一圈 1px 深色描边
        ctx.beginPath();
        ctx.arc(nx, ny, rr + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = p.labelFocused;
        ctx.lineWidth = 1 / t.k;
        ctx.stroke();
      }
      if (n.kind === "module" && expandedSet.has(n.moduleId)) {
        ctx.beginPath();
        ctx.arc(nx, ny, rr + 3, 0, Math.PI * 2);
        ctx.strokeStyle = p.ring;
        ctx.lineWidth = 1.5 / t.k;
        ctx.stroke();
      }
    }
    ctx.restore();
    const nodesMsDraw = typeof performance !== "undefined" ? performance.now() - tNodes0 : 0;
    const tTip0 = typeof performance !== "undefined" ? performance.now() : 0;
    // 悬停信息框：与节点保持固定间距（优先上方 → 右侧 → 左侧 → 下方避开自己的标签），
    // 与标签在同一次绘制布局中计算；不跟随鼠标坐标；靠近四边自动翻转并夹进可视区。
    const tipEl = nodeTipRef.current;
    if (tipEl && hoverIdNow && active) {
      const hn = lay.byId.get(hoverIdNow);
      if (hn) {
        const tw = tipEl.offsetWidth || 180;
        const th = tipEl.offsetHeight || 42;
        const sx = hn.x * t.k + t.x;
        const sy = hn.y * t.k + t.y;
        const rs = Math.max(3, hn.r * t.k);
        const ownLabel = labelBoxes.get(hn.id);
        const ownLabelRect = ownLabel
          ? {
              x1: ownLabel.x1 * t.k + t.x,
              y1: ownLabel.y1 * t.k + t.y,
              x2: ownLabel.x2 * t.k + t.x,
              y2: ownLabel.y2 * t.k + t.y,
            }
          : null;
        const otherRects: { x1: number; y1: number; x2: number; y2: number }[] = [];
        for (const [id, b] of labelBoxes) {
          if (id !== hn.id) {
            otherRects.push({
              x1: b.x1 * t.k + t.x,
              y1: b.y1 * t.k + t.y,
              x2: b.x2 * t.k + t.x,
              y2: b.y2 * t.k + t.y,
            });
          }
        }
        const nodeRects: { x1: number; y1: number; x2: number; y2: number }[] = [];
        for (const n of lay.nodes) {
          if (n.id === hn.id) continue;
          nodeRects.push({
            x1: (n.x - n.r) * t.k + t.x,
            y1: (n.y - n.r) * t.k + t.y,
            x2: (n.x + n.r) * t.k + t.x,
            y2: (n.y + n.r) * t.k + t.y,
          });
        }
        const overlaps = (
          a: { x1: number; y1: number; x2: number; y2: number },
          b: { x1: number; y1: number; x2: number; y2: number },
        ) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
        const inView = (x: number, y: number) => x >= 8 && y >= 8 && x + tw <= size.w - 8 && y + th <= size.h - 8;
        const rectAt = (x: number, y: number) => ({ x1: x, y1: y, x2: x + tw, y2: y + th });
        const labelH = ownLabelRect ? Math.max(0, ownLabelRect.y2 - (sy + rs)) + 6 : 0;
        const cands: [number, number][] = [
          [sx - tw / 2, sy - rs - 8 - th],
          [sx + rs + 10, sy - th / 2],
          [sx - rs - 10 - tw, sy - th / 2],
          [sx - tw / 2, sy + rs + labelH],
        ];
        let chosen: [number, number] | null = null;
        for (const [x, y] of cands) {
          if (!inView(x, y)) continue;
          const r = rectAt(x, y);
          if (ownLabelRect && overlaps(r, ownLabelRect)) continue;
          if (otherRects.some((o) => overlaps(r, o))) continue;
          if (nodeRects.some((o) => overlaps(r, o))) continue;
          chosen = [x, y];
          break;
        }
        if (!chosen) {
          let best: [number, number] = [cands[0][0], cands[0][1]];
          let bestScore = Infinity;
          for (const [x0, y0] of cands) {
            const x = Math.max(8, Math.min(x0, size.w - 8 - tw));
            const y = Math.max(8, Math.min(y0, size.h - 8 - th));
            const r = rectAt(x, y);
            let score = 0;
            if (ownLabelRect && overlaps(r, ownLabelRect)) score += 1000;
            for (const o of otherRects) if (overlaps(r, o)) score += 10;
            for (const o of nodeRects) if (overlaps(r, o)) score += 20;
            if (score < bestScore) {
              bestScore = score;
              best = [x, y];
            }
            if (score === 0) break;
          }
          chosen = [Math.max(8, Math.min(best[0], size.w - 8 - tw)), Math.max(8, Math.min(best[1], size.h - 8 - th))];
        }
        tipEl.style.left = `${chosen[0]}px`;
        tipEl.style.top = `${chosen[1]}px`;
        tipEl.style.visibility = "visible";
        tipEl.style.opacity = "1";
      }
    }
    if (typeof performance !== "undefined") {
      lastDrawProfile = {
        boxesMs: Math.round(boxesMsDraw * 100) / 100,
        edgesMs: Math.round(edgesMsDraw * 100) / 100,
        nodesMs: Math.round(nodesMsDraw * 100) / 100,
        tipMs: Math.round((performance.now() - tTip0) * 100) / 100,
        totalMs: Math.round((performance.now() - drawT0) * 100) / 100,
        measureTextCalls: measureCallsDraw,
        labelCacheHits: labelMetricHits - hitsBeforeDraw,
        labelCacheMisses: labelMetricMisses - missesBeforeDraw,
      };
    }
    ctx.restore();
    ctx.restore();
    ctx.restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, edgeGeometry]);
  drawRef.current = draw;

  useLayoutEffect(() => {
    draw();
  }, [draw, layout, filter, selectedId, hoverNodeId, hoverEdgeKey, query, theme, expandedModuleIds, showAllModules, focusedModuleId, viewTick]);

  // 选中/锁定状态变化时清除旧悬停边，避免无关边残留高亮或信息框
  useEffect(() => {
    setHoverEdgeKey(null);
  }, [selectedId]);


  // ------- 方向键：平移 / 相邻节点切换 -------
  const focusOnNode = useCallback(
    (n: VNode) => {
      const t = transformRef.current;
      const k = t.k;
      const raw = { k, x: size.w / 2 - n.x * k, y: size.h / 2 - n.y * k };
      const lay = layoutRef.current;
      const target = lay ? clampTransform(raw, lay, size.w, size.h) : raw;
      animateTransform(target, 140);
    },
    [size.w, size.h, animateTransform],
  );

  const navigateSelection = useCallback(
    (dir: "left" | "right" | "up" | "down") => {
      const lay = layoutRef.current;
      if (!lay) return false;
      const st = stateRef.current;
      const angleMap: Record<string, number> = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };
      const want = angleMap[dir];
      const edgesShown = edgesForFilter(lay.edges, st.filter);
      const currentFile = st.selectedId && lay.byId.has(st.selectedId) ? lay.byId.get(st.selectedId)! : null;
      if (currentFile) {
        const neighborIds = new Set<string>();
        for (const e of edgesShown) {
          if (e.a === currentFile.id) neighborIds.add(e.b);
          else if (e.b === currentFile.id) neighborIds.add(e.a);
        }
        let best: VNode | null = null;
        let bestScore = Infinity;
        for (const id of neighborIds) {
          const cand = lay.byId.get(id);
          if (!cand) continue;
          const dx = cand.x - currentFile.x;
          const dy = cand.y - currentFile.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 1) continue;
          let diff = Math.abs(Math.atan2(dy, dx) - want);
          if (diff > Math.PI) diff = Math.PI * 2 - diff;
          if (diff <= Math.PI / 4 && dist < bestScore) {
            bestScore = dist;
            best = cand;
          }
        }
        if (best) {
          onSelectFile(best.id);
          focusOnNode(best);
          return true;
        }
        return false;
      }
      // 未选文件：恰好展开一个模块时，在模块聚合坐标里按方向切换到相邻模块
      if (st.expandedModuleIds.length === 1) {
        const curId = st.expandedModuleIds[0];
        const activePos = lay.modulePositions.get(curId);
        if (activePos) {
          const neighbors = new Set<string>();
          const idSet = new Set(modules.map((m) => m.id));
          const moduleOf = new Map<string, string>();
          for (const m of modules) for (const f of m.fileIds) moduleOf.set(f, m.id);
          const agg = new Map<string, VEdge>();
          for (const e of graph.edges) {
            const ma = moduleOf.get(e.source);
            const mb = moduleOf.get(e.target);
            if (!ma || !mb || ma === mb) continue;
            addEdge(agg, `mod:${ma}`, `mod:${mb}`, edgeKindOf(e.kind), e.origin ?? "static", e.reason ?? "");
          }
          const modEdges = edgesForFilter([...agg.values()], st.filter);
          for (const e of modEdges) {
            if (e.a === `mod:${curId}` && idSet.has(e.b.replace(/^mod:/, ""))) neighbors.add(e.b.replace(/^mod:/, ""));
            if (e.b === `mod:${curId}` && idSet.has(e.a.replace(/^mod:/, ""))) neighbors.add(e.a.replace(/^mod:/, ""));
          }
          let bestMod: string | null = null;
          let bestScore = Infinity;
          for (const id of neighbors) {
            const p = lay.modulePositions.get(id);
            if (!p) continue;
            const dx = p.x - activePos.x;
            const dy = p.y - activePos.y;
            const dist = Math.hypot(dx, dy);
            if (dist < 1) continue;
            let diff = Math.abs(Math.atan2(dy, dx) - want);
            if (diff > Math.PI) diff = Math.PI * 2 - diff;
            if (diff <= Math.PI / 4 && dist < bestScore) {
              bestScore = dist;
              bestMod = id;
            }
          }
          if (bestMod) {
            setExpandedModuleIds([bestMod]);
            return true;
          }
        }
        return false;
      }
      return false;
    },
    [graph, modules, onSelectFile, focusOnNode],
  );

  const panBy = useCallback(
    (dir: "left" | "right" | "up" | "down", step: number) => {
      const t = transformRef.current;
      const dx = dir === "left" ? step : dir === "right" ? -step : 0;
      const dy = dir === "up" ? step : dir === "down" ? -step : 0;
      const lay = layoutRef.current;
      const raw = { k: t.k, x: t.x + dx, y: t.y + dy };
      const target = lay ? clampTransform(raw, lay, size.w, size.h) : raw;
      animateTransform(target, 120);
    },
    [size.w, size.h, animateTransform],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      const inInput =
        !!tgt &&
        (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable);
      if (e.key === "Escape") {
        if (inInput) {
          searchRef.current?.blur();
          return;
        }
        if (!stateRef.current.active) return;
        const st = stateRef.current;
        if (st.focusedModuleId) {
          e.preventDefault();
          exitFocus();
          return;
        }
        if (st.selectedId) {
          e.preventDefault();
          onSelectFile(null);
          return;
        }
        if (st.expandedModuleIds.length > 0) {
          e.preventDefault();
          setExpandedModuleIds([]);
          setShowAllModules([]);
          return;
        }
        return;
      }
      if (inInput) return;
      if (!stateRef.current.active) return;
      if (e.key === "/" && !(tgt instanceof HTMLInputElement) && !(tgt instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      const dirs: Record<string, "left" | "right" | "up" | "down"> = {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "up",
        ArrowDown: "down",
      };
      const dir = dirs[e.key];
      if (!dir) return;
      e.preventDefault();
      if (stateRef.current.selectedId) {
        navigateSelection(dir);
        return;
      }
      if (stateRef.current.expandedModuleIds.length === 1) {
        navigateSelection(dir);
        return;
      }
      panBy(dir, e.shiftKey ? 240 : 80);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigateSelection, panBy, onSelectFile, exitFocus]);

  // ------- 滚轮缩放 -------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const t = transformRef.current;
      const factor = Math.exp(-e.deltaY * 0.0012);
      const nk = Math.min(3.4, Math.max(0.25, t.k * factor));
      const wx = (sx - t.x) / t.k;
      const wy = (sy - t.y) / t.k;
      const next = { k: nk, x: sx - wx * nk, y: sy - wy * nk };
      const lay = layoutRef.current;
      transformRef.current = lay ? clampTransform(next, lay, size.w, size.h) : next;
      syncZoom();
      drawRef.current();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [syncZoom, size.w, size.h]);

  const zoomBy = (factor: number) => {
    const t = transformRef.current;
    const cx = size.w / 2;
    const cy = size.h / 2;
    const nk = Math.min(3.4, Math.max(0.25, t.k * factor));
    const wx = (cx - t.x) / t.k;
    const wy = (cy - t.y) / t.k;
    const lay = layoutRef.current;
    const next = { k: nk, x: cx - wx * nk, y: cy - wy * nk };
    setTransformClamped(next);
    syncZoom();
    drawRef.current();
  };

  const fitCurrent = () => {
    const fit = fitFor(layoutRef.current ?? layout);
    animateTransform(fit, 160);
  };

  const cancelExpandAll = () => {
    expandAllCancelRef.current = true;
    expandAllRunningRef.current = false;
    if (expandAllRafRef.current != null) {
      cancelAnimationFrame(expandAllRafRef.current);
      expandAllRafRef.current = null;
    }
    if (expandAllTimerRef.current != null) {
      clearTimeout(expandAllTimerRef.current);
      expandAllTimerRef.current = null;
    }
    setExpandAllProgress(null);
  };

  const expandAllModules = () => {
    const allIds = modules.map((m) => m.id);
    if (!allIds.length) return;
    if (expandAllRafRef.current != null || (expandedModuleIds.length >= allIds.length && !expandAllProgress)) return;
    if (expandAllRafRef.current != null) cancelExpandAll();
    expandAllCancelRef.current = false;
    expandAllRunningRef.current = true;
    setFocusedModuleId(null);
    focusPrevTRef.current = null;
    setShowAllModules([]);
    setExpandedModuleIds([]);
    setHoverEdgeKey(null);
    setExpandAllProgress({ done: 0, total: allIds.length });
    const acc: string[] = [];
    let idx = 0;
    // 分帧逐个模块展开：每帧只追加一个模块，渲染进度并让出主线程，避免一次性同步构建大布局卡死
    const step = () => {
      if (expandAllCancelRef.current) return;
      const id = allIds[idx];
      acc.push(id);
      idx++;
      const last = idx >= allIds.length;
      expandAllRunningRef.current = !last;
      setExpandedModuleIds(acc.slice());
      setExpandAllProgress({ done: idx, total: allIds.length });
      if (!last) {
        expandAllRafRef.current = requestAnimationFrame(step);
      } else {
        expandAllRafRef.current = null;
        expandAllTimerRef.current = window.setTimeout(() => {
          setExpandAllProgress(null);
          expandAllTimerRef.current = null;
        }, 1200);
      }
    };
    expandAllRafRef.current = requestAnimationFrame(step);
  };

  const goOverview = () => {
    cancelExpandAll();
    setExpandedModuleIds([]);
    setShowAllModules([]);
    setFocusedModuleId(null);
    focusPrevTRef.current = null;
    setHoverEdgeKey(null);
    setHoverNodeId(null);
    if (selectedId) onSelectFile(null);
  };

  // 当前 hover 浮层
  const hoverNodeObj = hoverNodeId ? layout.byId.get(hoverNodeId) ?? null : null;
  const hoverEdgeRawObj = hoverEdgeKey ? layout.edgeByKey.get(hoverEdgeKey) ?? null : null;
  // 锁定节点时无关边不弹信息：只保留与选中节点相连的边
  const hoverEdgeObj =
    hoverEdgeRawObj && (!selectedId || hoverEdgeRawObj.a === selectedId || hoverEdgeRawObj.b === selectedId)
      ? hoverEdgeRawObj
      : null;
  const hoverEdgeVisible = hoverEdgeObj ? edgesForFilter([hoverEdgeObj], filter).length > 0 : false;
  const wrapRect = wrapRef.current?.getBoundingClientRect();
  let edgeTip = "";
  if (hoverEdgeObj && hoverEdgeVisible) {
    const a = layout.byId.get(hoverEdgeObj.a);
    const b = layout.byId.get(hoverEdgeObj.b);
    const kind = filter === "all" ? hoverEdgeObj.kind : filter;
    const countTxt = filter === "all" ? `${hoverEdgeObj.total} 条` : `${hoverEdgeObj.counts[filter]} 条`;
    const reason = hoverEdgeObj.reasons[0] || "";
    edgeTip = `${a?.label ?? hoverEdgeObj.a} → ${b?.label ?? hoverEdgeObj.b} · ${kindLabel(kind)} · ${countTxt}${reason ? ` · ${reason}` : ""}`;
  }
  const nodeTipText = hoverNodeObj
    ? hoverNodeObj.kind === "module"
      ? `${hoverNodeObj.label} · ${hoverNodeObj.count} 个文件${hoverNodeObj.role ? ` · ${hoverNodeObj.role}` : ""}`
      : `${hoverNodeObj.file?.name || hoverNodeObj.label}\n${hoverNodeObj.file?.rel_path || ""}${hoverNodeObj.role ? `\n${hoverNodeObj.role}` : ""}`
    : "";

  // 选中节点在当前筛选下是否无可见连接
  const selectedNodeObj = selectedId ? layout.byId.get(selectedId) ?? null : null;
  let selectedNoConn = false;
  if (selectedNodeObj) {
    selectedNoConn = !edgesForFilter(layout.edges, filter).some((e) => e.a === selectedNodeObj.id || e.b === selectedNodeObj.id);
  }

  const filterCountText = (() => {
    if (filter === "all") {
      const imp = layout.edges.reduce((a, e) => a + e.counts.import, 0);
      const flow = layout.edges.reduce((a, e) => a + e.counts.flow, 0);
      const logic = layout.edges.reduce((a, e) => a + e.counts.logic, 0);
      return `当前显示 ${visibleEdgeCount} 条边（引入 ${imp} · 调用 ${flow} · 逻辑 ${logic}）`;
    }
    return `当前显示 ${visibleEdgeCount} 条${kindLabel(filter)}边`;
  })();

  const expandedModules = expandedModuleIds
    .map((id) => modules.find((m) => m.id === id))
    .filter((m): m is ModuleAgg => !!m);
  const nodeCountShown = layout.nodes.length;
  const tooManyNote = nodeCountShown > MAX_NODES_SCREEN ? `当前同屏节点 ${nodeCountShown} 个，已按模块聚合` : "";

  void viewTick;
  void wrapRect;
  void setTransformClamped;

  return (
    <div className="graph-page">
      <div className="view-head graph-head">
        <div className="graph-filters" role="tablist" aria-label="边类型筛选">
          {(["import", "flow", "logic", "all"] as Filter[]).map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              className={`fitem ${filter === f ? "on" : ""}`}
              onClick={() => setFilter(f)}
            >
              {f === "all" ? "全部" : kindLabel(f)}
            </button>
          ))}
        </div>
        <span className="graph-edge-count">{filterCountText}</span>
        <span className="grow" />
        <div className="graph-tools">
          <div className="graph-searchbox">
            <Icon name="search" className="xs" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索节点"
              spellCheck={false}
            />
            <span className="kbd">/</span>
          </div>
          <button
            className="gz-btn gz-text"
            onClick={expandAllModules}
            disabled={!!expandAllProgress}
            title="分帧展开全部模块并显示进度"
          >
            {expandAllProgress ? `全部展开 ${expandAllProgress.done}/${expandAllProgress.total}` : "全部展开"}
          </button>
          <div className="graph-zoom">
            <button className="gz-btn" onClick={() => zoomBy(0.85)} title="缩小" aria-label="缩小">
              <Icon name="minus" className="xs" />
            </button>
            <span className="gz-val mono">{zoomPct}%</span>
            <button className="gz-btn" onClick={() => zoomBy(1.18)} title="放大" aria-label="放大">
              <Icon name="plus" className="xs" />
            </button>
            <button className="gz-btn" onClick={fitCurrent} title="适应画布" aria-label="适应画布">
              <Icon name="fit" className="xs" />
            </button>
          </div>
        </div>
      </div>
      <div
        className="graph-wrap"
        ref={wrapRef}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setHoverNodeId(null);
            setHoverEdgeKey(null);
          }
        }}
      >
        <div className="graph-crumb">
          <button className="graph-crumb-item" onClick={goOverview}>
            总览
          </button>
          {expandedModules.length > 0 ? (
            <>
              <span className="graph-crumb-sep">›</span>
              <span className="graph-crumb-item on">
                已展开 {expandedModules.length} 个模块
                {expandedModules.length <= 2 ? `：${expandedModules.map((m) => m.label).join("、")}` : ""}
              </span>
            </>
          ) : (
            <span className="graph-crumb-hint">点击模块查看其文件</span>
          )}
        </div>
        <canvas
          ref={canvasRef}
          style={{ width: size.w, height: size.h }}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            if (expandAllRafRef.current != null || expandAllProgress) cancelExpandAll();
            if (liveRef.current) finishLive(true);
            const node = hitTestNode(e.clientX, e.clientY);
            if (node) {
              dragRef.current = { active: false, sx: e.clientX, sy: e.clientY, tx: 0, ty: 0, moved: false, nodeId: node.id };
            } else {
              // 边不参与点击/选中，只支持悬停；空白处开始平移画布
              const t = transformRef.current;
              dragRef.current = { active: true, sx: e.clientX, sy: e.clientY, tx: t.x, ty: t.y, moved: false, nodeId: null };
              if (canvasRef.current) canvasRef.current.style.cursor = "grabbing";
            }
          }}
          onMouseMove={(e) => {
            const d = dragRef.current;
            if (d.nodeId) {
              const dx = e.clientX - d.sx;
              const dy = e.clientY - d.sy;
              if (!d.moved && Math.hypot(dx, dy) > 8) {
                d.moved = true;
                setHoverNodeId(null);
                setHoverEdgeKey(null);
                startLiveSim(d.nodeId, e.clientX, e.clientY);
                if (canvasRef.current) canvasRef.current.style.cursor = "grabbing";
              }
              if (d.moved && liveRef.current) {
                const { wx, wy } = toWorld(e.clientX, e.clientY);
                liveRef.current.px = wx - liveRef.current.grabDX;
                liveRef.current.py = wy - liveRef.current.grabDY;
              }
              return;
            }
            if (d.active) {
              const dx = e.clientX - d.sx;
              const dy = e.clientY - d.sy;
              if (Math.hypot(dx, dy) > 3) d.moved = true;
              const raw = { ...transformRef.current, x: d.tx + dx, y: d.ty + dy };
              setTransformClamped(raw);
              setZoomPct(Math.round(transformRef.current.k * 100));
              setViewTick((v) => v + 1);
              drawRef.current();
              return;
            }
            const node = hitTestNode(e.clientX, e.clientY);
            const nodeId = node ? node.id : null;
            if (nodeId !== hoverNodeId) setHoverNodeId(nodeId);
            let edgeKey: string | null = null;
            if (!node) {
              const edge = hitTestEdge(e.clientX, e.clientY);
              if (edge) edgeKey = edge.key;
            }
            if (edgeKey !== hoverEdgeKey) setHoverEdgeKey(edgeKey);
            if (node || edgeKey) setMousePos({ x: e.clientX, y: e.clientY });
            if (canvasRef.current && !d.active) {
              canvasRef.current.style.cursor = node ? "pointer" : edgeKey ? "pointer" : "grab";
            }
          }}
          onMouseUp={(e) => {
            const d = dragRef.current;
            if (d.nodeId) {
              if (d.moved) {
                // 拖动结束进入弹簧收敛：不触发选中/聚焦/展开，相机不自动缩放
                releaseLiveDrag();
                dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                if (canvasRef.current) canvasRef.current.style.cursor = "grab";
                return;
              }
              const dx = e.clientX - d.sx;
              const dy = e.clientY - d.sy;
              if (Math.hypot(dx, dy) <= 8) {
                const node = layoutRef.current?.byId.get(d.nodeId) ?? null;
                if (node) {
                  if (node.kind === "module") {
                    // 只响应主键单击：双击的第二下或 320ms 内的重复抬起一律忽略，
                    // 避免首次展开触发相机/布局重排后第二次抬起命中别的模块节点造成「点一次展开多个」
                    const now = performance.now();
                    if (e.button !== 0 || e.detail > 1 || now - lastModuleToggleRef.current < 320) {
                      dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                      return;
                    }
                    lastModuleToggleRef.current = now;
                    // 聚合节点（如「其他模块」）没有对应可展开模块：不触发任何布局重算，避免画面跳动
                    if (!modules.some((m) => m.id === node.moduleId)) {
                      dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                      return;
                    }
                    setFocusedModuleId(null);
                    focusPrevTRef.current = null;
                    // 点击模块：加入/移出展开集合（可同时展开多个）；相机保持不动
                    setExpandedModuleIds((prev) =>
                      prev.includes(node.moduleId) ? prev.filter((x) => x !== node.moduleId) : [...prev, node.moduleId],
                    );
                    setShowAllModules((prev) => prev.filter((x) => x !== node.moduleId));
                    setHoverEdgeKey(null);
                  } else {
                    onSelectFile(selectedId === node.id ? null : node.id);
                  }
                }
              }
            } else if (d.active && !d.moved) {
              const { wx, wy } = toWorld(e.clientX, e.clientY);
              const lay = layoutRef.current;
              // 点击框顶右侧「+N 个文件」：继续展开该模块的剩余文件
              const hintBox = lay?.boxes.find(
                (b) => b.hidden > 0 && wx >= b.x + b.w - 190 && wx <= b.x + b.w && wy >= b.y && wy <= b.y + BOX_HEADER,
              );
              if (hintBox) {
                setFocusedModuleId(null);
                focusPrevTRef.current = null;
                setShowAllModules((prev) => (prev.includes(hintBox.id) ? prev : [...prev, hintBox.id]));
                dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                return;
              }
              // 点击模块框：框头 = 折叠该模块（与点击模块节点展开同一个状态键 expandedModuleIds）；
              // 框内非节点区域 = 聚焦该框（不改变展开状态）
              const inBox = lay?.boxes.find((b) => wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h);
              if (inBox) {
                if (wy <= inBox.y + BOX_HEADER) {
                  setFocusedModuleId(null);
                  focusPrevTRef.current = null;
                  setExpandedModuleIds((prev) => prev.filter((id) => id !== inBox.id));
                  setShowAllModules((prev) => prev.filter((id) => id !== inBox.id));
                  setHoverEdgeKey(null);
                } else {
                  focusBox(inBox.id);
                }
                dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                return;
              }
              // 聚焦状态点击空白：只解除聚焦、回到进入前视角，保留展开
              if (stateRef.current.focusedModuleId) {
                exitFocus();
                dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
                return;
              }
              // 点击画布空白：取消选中并全部收起，回到模块级视图
              if (selectedId) onSelectFile(null);
              setExpandedModuleIds([]);
              setShowAllModules([]);
              setHoverEdgeKey(null);
              setHoverNodeId(null);
            }
            dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
            if (canvasRef.current) canvasRef.current.style.cursor = "grab";
          }}
          onMouseLeave={() => {
            if (dragRef.current.nodeId && dragRef.current.moved && liveRef.current) releaseLiveDrag();
            dragRef.current = { active: false, sx: 0, sy: 0, tx: 0, ty: 0, moved: false, nodeId: null };
            setHoverNodeId(null);
            setHoverEdgeKey(null);
          }}
          onDoubleClick={(e) => {
            const node = hitTestNode(e.clientX, e.clientY);
            if (node && node.kind === "file") onSelectFile(node.id, true);
          }}
        />
        {offscreenBoxId && active ? (
          <button
            className="graph-offscreen-hint"
            onClick={() => {
              focusBox(offscreenBoxId);
              setOffscreenBoxId(null);
            }}
            title="点击将视角移到已展开的模块"
          >
            已展开的模块在视野外，点击定位
          </button>
        ) : null}
        {hoverNodeObj && active ? (
          <div ref={nodeTipRef} className="graph-tip" style={{ left: 0, top: 0, visibility: "hidden" }}>
            {nodeTipText}
          </div>
        ) : null}
        {hoverEdgeObj && hoverEdgeVisible && wrapRect ? (
          <div
            className="graph-edge-tip"
            style={{
              left: Math.max(8, Math.min(mousePos.x - wrapRect.left + 12, Math.max(8, size.w - 300))),
              top: Math.max(8, Math.min(mousePos.y - wrapRect.top + 14, Math.max(8, size.h - 36))),
            }}
          >
            {edgeTip}
          </div>
        ) : null}
        {selectedNoConn ? <div className="graph-edge-note">该节点在当前筛选下无连接</div> : null}
        {expandedModules.length > 0 ? (
          <button className="graph-back" onClick={goOverview}>
            全部收起
          </button>
        ) : null}
        {tooManyNote ? <div className="graph-node-note">{tooManyNote}</div> : null}
        <div className="graph-key">
          <span>
            <i className="ln" />
            引入
          </span>
          <span>
            <i className="ln flow" />
            调用
          </span>
          <span>
            <i className="ln dash" />
            逻辑
          </span>
        </div>
      </div>
    </div>
  );
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}
