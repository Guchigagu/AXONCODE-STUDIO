import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import { tokenizeLines, type TokenSpan } from "../monaco";
import { buildRangeHierarchy, tidyTitle } from "../utils";
import type { ContextAttachment, FileContent, PseudoNode, PseudocodeFile } from "../types";

interface Props {
  pseudo: PseudocodeFile;
  content: FileContent;
  selectedNodeId: string | null;
  collapsed: Set<string>;
  scrollTo: { nodeId: string | null; token: number } | null;
  initialScrollTop: number;
  onSelectNode: (id: string | null, scroll?: boolean) => void;
  onToggleCollapse: (id: string) => void;
  onScrollSave: (top: number) => void;
  onAddContext?: (att: ContextAttachment) => void;
  /** 导览步骤锚定的行范围：命中行/方框加高亮，与右侧说明卡对应 */
  guideRange?: { start: number; end: number } | null;
}

type BoxRow = {
  type: "box";
  node: PseudoNode;
  depth: number;
  parentId: string | null;
  gapBefore: number;
  prevWasBox?: boolean;
  collapsedFlag: boolean;
  desc: string;
};

type CodeRow = {
  type: "code";
  line: number;
  tokens: TokenSpan[];
  depth: number;
  blockId: string;
  blockLeft: number;
  gapBefore: number;
  prevWasBox?: boolean;
};

type Row = BoxRow | CodeRow;

/**
 * 阅读器几何常量（单一定义，DOM 与断言共用同一套横坐标关系）：
 * 设块方框左边框 x = boxLeft（相对 .pc-read 边框原点，含左侧 16px 内边距）：
 *   树线 x            = 子块 boxLeft − TREE_OFFSET（父轨道在 boxLeft − 16 / 子轨道在 boxLeft + 16）
 *   块方框左边框 x    = boxLeft
 *   行号列左边界 x    = boxLeft + LN_LEFT_OFFSET              （固定 +24px，避开 boxLeft+16 的子级树线）
 *   行号列右边界 x    = boxLeft + LN_LEFT_OFFSET + LN_COL_W   （固定列宽，内容右对齐，所有行同 x）
 *   代码文本起始 x    = 行号列右边界 + CODE_GAP               （固定 +8px；缩进只作用在代码列内部）
 * 关系：treeX < boxLeft < lnLeft < lnRight < codeStart，且相邻两者间距为固定常量。
 */
export const READER_GEO = {
  PAD_X: 16,
  LEVEL_INDENT: 32,
  MAX_INDENT_DEPTH: 4,
  TREE_OFFSET: 16,
  LN_LEFT_OFFSET: 24,
  LN_COL_W: 40,
  CODE_GAP: 8,
} as const;
const LEVEL_INDENT = READER_GEO.LEVEL_INDENT;
const MAX_INDENT_DEPTH = READER_GEO.MAX_INDENT_DEPTH;

function mergeIntervals(intervals: [number, number][]): [number, number][] {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = out[out.length - 1];
    if (cur[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      out.push([cur[0], cur[1]]);
    }
  }
  return out;
}

function leadingCols(s: string): number {
  let cols = 0;
  for (const ch of s) {
    if (ch === " ") cols++;
    else if (ch === "\t") cols += 4;
    else break;
  }
  return cols;
}

function stripPrefixTokens(tokens: TokenSpan[], cols: number): TokenSpan[] {
  let remaining = cols;
  const out: TokenSpan[] = [];
  for (const t of tokens) {
    if (remaining <= 0) {
      if (t.text) out.push(t);
      continue;
    }
    let idx = 0;
    let consumed = 0;
    while (idx < t.text.length && consumed < remaining) {
      const ch = t.text[idx];
      if (ch === " ") {
        consumed += 1;
        idx += 1;
      } else if (ch === "\t") {
        consumed += 4;
        idx += 1;
      } else {
        break;
      }
    }
    remaining = cols - consumed;
    const rest = t.text.slice(idx);
    if (rest) out.push({ text: rest, cls: t.cls });
  }
  return out;
}

/** 在驼峰 / 下划线 / 点 / 斜杠 处插入 <wbr>，让长标识符优先在语义边界折行。 */
function withBreaks(text: string): React.ReactNode[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : "";
    const boundary =
      prev !== "" &&
      (ch === "_" || ch === "." || ch === "/" || ch === "-" || (/[a-z0-9]/.test(prev) && /[A-Z]/.test(ch)));
    cur += ch;
    if (boundary) {
      parts.push(cur);
      cur = "";
    }
  }
  if (cur) parts.push(cur);
  return parts.flatMap((p, idx) =>
    idx < parts.length - 1 ? [p, <wbr key={`w-${idx}`} />] : [p],
  );
}

function normalizeText(s: string): string {
  return s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
}

function textSimilarity(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const maxLen = Math.max(x.length, y.length);
  if (maxLen === 0) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  let cur = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[y.length] / maxLen;
}

/** 方框只放中文摘要：与标题重复、复述代码或代码片段一律丢弃。 */
function cleanSummary(summary: string, title: string): string {
  const s = summary.trim();
  if (!s) return "";
  const t = title.trim();
  if (s === t) return "";
  const ns = normalizeText(s);
  const nt = normalizeText(t);
  if (!ns || ns === nt) return "";
  if (textSimilarity(ns, nt) >= 0.6) return "";
  // 摘要只是标题的复述（互相包含且长度接近）时不渲染第二行
  const minLen = Math.min(ns.length, nt.length);
  const maxLen = Math.max(ns.length, nt.length);
  if (minLen > 0 && (ns.includes(nt) || nt.includes(ns)) && minLen / maxLen >= 0.5) return "";
  if (/^L\d+\s*[–\-~]\s*\d+/.test(s)) return "";
  if (/[-=_*]{3,}/.test(s)) return "";
  if (/\/\*|\*\/|\/\/|<!--|-->/.test(s)) return "";
  const cjk = (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk < 2) return "";
  if (/[{}]|=>|&&|\|\||;/.test(s)) return "";
  if (/^(function|const|let|var|export|import|class|return|if\s*\(|for\s*\(|while\s*\(|switch\s*\()/.test(s)) return "";
  return s;
}

export function AnnotatedReader({
  pseudo,
  content,
  selectedNodeId,
  collapsed,
  scrollTo,
  initialScrollTop,
  onSelectNode,
  onToggleCollapse,
  onScrollSave,
  onAddContext,
  guideRange,
}: Props) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const savedRef = useRef(initialScrollTop);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; att: ContextAttachment } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
      if (e.key === "Enter") {
        const btn = ctxMenuRef.current?.querySelector<HTMLButtonElement>(".ctx-item");
        btn?.click();
        e.preventDefault();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const sourceLines = useMemo(() => content.content.split("\n"), [content.content]);

  const tokenLines = useMemo(() => {
    // 超大文件 / 单行超长文件跳过词法着色，直接纯文本，避免首屏卡顿
    if (content.large || sourceLines.length > 8000 || content.content.length > 800_000) {
      return sourceLines.map((line) => [{ text: line, cls: "tk-v" }]);
    }
    return tokenizeLines(content.content, content.monaco_language);
  }, [content.content, content.large, content.monaco_language, sourceLines]);


  const model = useMemo(() => {
    const byId = new Map<string, PseudoNode>();
    for (const n of pseudo.nodes) byId.set(n.id, n);
    const totalLines = Math.max(1, sourceLines.length);
    const rootFile = pseudo.nodes.find((n) => n.kind === "file") ?? null;
    const contentNodes = pseudo.nodes.filter((n) => n.kind !== "file" && n.annotated);
    // 根块始终作为可见方框渲染（标题由后端改写为有意义名称），所有顶层分组都在根块内；
    // 找不到父块的行一律归属文件根块，行号列按根块方框左边界计算，不会退回面板最左。
    const viewNodes = (rootFile ? [rootFile] : [])
      .concat(contentNodes)
      .sort((a, b) => a.order_index - b.order_index);
    const viewById = new Map(viewNodes.map((n) => [n.id, n]));
    const useChar = contentNodes.some((n) => n.char_start != null && n.char_end != null);
    // 渲染前按区间包含关系重建层级并做结构断言（交叉/越界/悬空自动修复，不照原样绘制非法层级）
    const hier = buildRangeHierarchy(viewNodes, sourceLines.length > 0 ? sourceLines.length : totalLines, useChar);
    const boxParent = new Map<string, string | null>();
    const children = new Map<string, string[]>();
    for (const n of viewNodes) {
      if (rootFile && n.id === rootFile.id) {
        boxParent.set(n.id, null);
        continue;
      }
      let pid = hier.parentById.get(n.id) ?? null;
      if (pid === null || pid === n.id || !viewById.has(pid)) pid = rootFile?.id ?? null;
      boxParent.set(n.id, pid);
      if (pid) {
        const arr = children.get(pid) ?? [];
        if (!arr.includes(n.id)) arr.push(n.id);
        children.set(pid, arr);
      }
    }
    for (const arr of children.values()) {
      arr.sort((a, b) => {
        const na = viewById.get(a)!;
        const nb = viewById.get(b)!;
        return (
          na.start_line - nb.start_line ||
          (na.char_start ?? 0) - (nb.char_start ?? 0) ||
          na.order_index - nb.order_index
        );
      });
    }
    const depthOf = (n: PseudoNode): number => {
      let d = 0;
      let p = boxParent.get(n.id) ?? null;
      let guard = 0;
      while (p && guard++ < 100) {
        d++;
        p = boxParent.get(p) ?? null;
      }
      return d;
    };
    const depth = new Map<string, number>();
    for (const n of viewNodes) depth.set(n.id, depthOf(n));
    const lastChildStart = new Map<string, number>();
    for (const [pid, kids] of children) {
      let mx = 0;
      for (const k of kids) mx = Math.max(mx, viewById.get(k)?.start_line ?? 0);
      lastChildStart.set(pid, mx);
    }
    return { byId, viewNodes, viewById, boxParent, depth, children, lastChildStart, totalLines, rootFile, assert: hier.assert };
  }, [pseudo.nodes, sourceLines]);

  const isStructural = useMemo(
    () => pseudo.nodes.some((n) => n.char_start != null && n.char_end != null),
    [pseudo.nodes],
  );

  type StructItem = {
    node: PseudoNode;
    depth: number;
    collapsedFlag: boolean;
    hasKids: boolean;
    desc: string;
    descCount: number;
  };
  // 第三层起默认折叠（结构性视图）：按节点唯一 id 记录用户手动展开的层级；
  // 默认只展开到第二层，避免单行 JSON 等大文件一次性铺开成几十条
  const docKey = `${pseudo.rel_path}|${pseudo.nodes.length}`;
  const [autoExpanded, setAutoExpanded] = useState<Set<string>>(new Set());
  useEffect(() => {
    setAutoExpanded(new Set());
  }, [docKey]);
  const collapsedForTree = useMemo(() => {
    const s = new Set<string>(collapsed);
    if (!isStructural) return s;
    for (const n of model.viewNodes) {
      const kids = (model.children.get(n.id) ?? []).filter((id) => id !== model.rootFile?.id);
      if (!kids.length) continue;
      const d = model.depth.get(n.id) ?? 0;
      if (d >= 2 && !autoExpanded.has(n.id)) s.add(n.id);
    }
    return s;
  }, [collapsed, isStructural, model, autoExpanded]);
  const structuralItems = useMemo<StructItem[]>(() => {
    if (!isStructural) return [];
    const items: StructItem[] = [];
    const countDesc = (id: string): number => {
      const kids = (model.children.get(id) ?? []).filter((k) => k !== model.rootFile?.id);
      let total = kids.length;
      for (const k of kids) total += countDesc(k);
      return total;
    };
    const walk = (n: PseudoNode, depth: number) => {
      const kids = (model.children.get(n.id) ?? []).filter((id) => id !== model.rootFile?.id);
      const hasKids = kids.length > 0;
      const collapsedFlag = hasKids && (collapsed.has(n.id) || (depth >= 2 && !autoExpanded.has(n.id)));
      const desc =
        n.kind === "file"
          ? n.summary.trim()
          : n.char_start != null && n.source.includes("model")
            ? cleanSummary(n.summary, n.title)
            : "";
      items.push({ node: n, depth, collapsedFlag, hasKids, desc, descCount: hasKids ? countDesc(n.id) : 0 });
      if (collapsedFlag) return;
      const sorted = kids
        .map((id) => model.viewById.get(id))
        .filter((x): x is PseudoNode => !!x)
        .sort((a, b) => (a.char_start ?? 0) - (b.char_start ?? 0) || a.order_index - b.order_index);
      for (const k of sorted) walk(k, depth + 1);
    };
    const roots = model.rootFile
      ? [model.rootFile]
      : model.viewNodes.filter((n) => !model.boxParent.get(n.id));
    for (const r of roots) walk(r, 0);
    return items;
  }, [isStructural, model, collapsed, autoExpanded]);

  const buildAttachment = (blockId: string, start: number, end: number): ContextAttachment | null => {
    const node = model.byId.get(blockId);
    if (!node) return null;
    const block = model.viewById.get(blockId) ?? node;
    const chain: string[] = [];
    let p = model.boxParent.get(blockId) ?? null;
    let guard = 0;
    while (p && guard++ < 100) {
      const pn = model.viewById.get(p);
      if (pn && pn.kind !== "file") chain.unshift(pn.title);
      p = model.boxParent.get(p) ?? null;
    }
    const breadcrumb = [...chain, block.title].filter(Boolean).join(" › ");
    if (block.char_start != null && block.char_end != null) {
      const slice = content.content.slice(block.char_start, block.char_end);
      const path = block.symbol ? `（${block.symbol}，字符 ${block.char_start}–${block.char_end}）` : `（字符 ${block.char_start}–${block.char_end}）`;
      return {
        rel_path: pseudo.rel_path,
        start_line: block.start_line,
        end_line: block.end_line,
        title: block.title,
        breadcrumb,
        mode: "pseudo",
        code: `# ${block.title}${path}\n${slice}`,
      };
    }
    const lines = sourceLines.slice(Math.max(0, start - 1), Math.min(sourceLines.length, end));
    const snippet = `# ${block.title}\n${lines.join("\n")}`;
    return {
      rel_path: pseudo.rel_path,
      start_line: start,
      end_line: end,
      title: block.title,
      breadcrumb,
      mode: "pseudo",
      code: snippet,
    };
  };

  const openCtxMenu = (e: React.MouseEvent, att: ContextAttachment | null) => {
    if (!att || !onAddContext) return;
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 220),
      y: Math.min(e.clientY, window.innerHeight - 60),
      att,
    });
  };

  const rows: Row[] = useMemo(() => {
    if (isStructural) return [];
    const { viewNodes, boxParent, depth, children, lastChildStart, totalLines } = model;
    // 只有「有子块」的块才可折叠：叶子块忽略残留的折叠状态，代码行始终可见（修复叶子块被折叠后无法恢复）
    const isCollapsible = (id: string): boolean => (children.get(id)?.length ?? 0) > 0;
    const isCollapsedNode = (id: string): boolean => collapsed.has(id) && isCollapsible(id);
    const hiddenByAncestor = (n: PseudoNode): boolean => {
      let p = boxParent.get(n.id) ?? null;
      let guard = 0;
      while (p && guard++ < 100) {
        if (isCollapsedNode(p)) return true;
        p = boxParent.get(p) ?? null;
      }
      return false;
    };
    const intervals: [number, number][] = [];
    for (const n of pseudo.nodes) {
      if (isCollapsedNode(n.id)) {
        intervals.push([
          Math.max(1, n.start_line),
          Math.min(totalLines, Math.max(n.start_line, n.end_line)),
        ]);
      }
    }
    const merged = mergeIntervals(intervals);
    const hiddenAt = (line: number) => {
      let lo = 0;
      let hi = merged.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [s, e] = merged[mid];
        if (line < s) hi = mid - 1;
        else if (line > e) lo = mid + 1;
        else return true;
      }
      return false;
    };

    const visibleBoxes = viewNodes.filter((n) => !hiddenByAncestor(n));
    const boxesAtLine = new Map<number, PseudoNode[]>();
    for (const n of visibleBoxes) {
      const line = Math.max(1, Math.min(totalLines, n.start_line));
      const arr = boxesAtLine.get(line) ?? [];
      arr.push(n);
      boxesAtLine.set(line, arr);
    }
    for (const arr of boxesAtLine.values()) {
      arr.sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0) || a.order_index - b.order_index);
    }

    const deepestBlockAt = (line: number): PseudoNode | null => {
      let best: PseudoNode | null = null;
      let bestDepth = -1;
      for (const n of visibleBoxes) {
        if (n.start_line <= line && line <= n.end_line) {
          const d = depth.get(n.id) ?? 0;
          if (
            !best ||
            d > bestDepth ||
            (d === bestDepth && n.end_line - n.start_line < best!.end_line - best!.start_line)
          ) {
            best = n;
            bestDepth = d;
          }
        }
      }
      return best;
    };

    // 每个可见方框的左边界由父块方框左边界推导（相对面板内容区，8px 栅格 24px 缩进，超过四层固定截断）
    const boxLeft = new Map<string, number>();
    for (const n of viewNodes) {
      const d = Math.min(depth.get(n.id) ?? 0, MAX_INDENT_DEPTH);
      boxLeft.set(n.id, d * LEVEL_INDENT);
    }
    const rootBox = model.rootFile ?? visibleBoxes[0] ?? null;
    const rootLeft = rootBox ? boxLeft.get(rootBox.id) ?? 0 : 0;
    // 行号列唯一规则：行号右边界 = 所属块方框左边界 − 8px；找不到时归属文件根块
    const leftOfBlock = (b: PseudoNode): number => boxLeft.get(b.id) ?? rootLeft;
    const assigned = new Map<number, PseudoNode>();
    const baseIndent = new Map<string, number>();
    // 首个内容块（非文件根块）：文件开头的空行归第一个块
    const firstContentBox =
      visibleBoxes
        .filter((n) => n.kind !== "file")
        .sort((a, b) => a.start_line - b.start_line || a.order_index - b.order_index)[0] ?? rootBox;
    // 孤儿行（如文件末尾换行产生的空行）归入上一行所属块；块间空行由后端并入上方块范围
    let prevOwner: PseudoNode | null = null;
    for (let line = 1; line <= totalLines; line++) {
      if (hiddenAt(line)) continue;
      const b: PseudoNode | null = deepestBlockAt(line) ?? prevOwner ?? firstContentBox ?? rootBox;
      if (b) {
        prevOwner = b;
        assigned.set(line, b);
        const raw = sourceLines[line - 1] ?? "";
        if (raw.trim()) {
          const cols = leadingCols(raw);
          const prev = baseIndent.get(b.id);
          if (prev === undefined || cols < prev) baseIndent.set(b.id, cols);
        }
      }
    }
    for (const n of visibleBoxes) {
      if (!baseIndent.has(n.id)) baseIndent.set(n.id, leadingCols(sourceLines[n.start_line - 1] ?? ""));
    }
    const maxDigits = new Map<string, number>();
    for (const [line, b] of assigned) {
      const d = String(line).length;
      maxDigits.set(b.id, Math.max(maxDigits.get(b.id) ?? 1, d));
    }

    const rawRows: Row[] = [];
    const emitted = new Set<string>();
    for (let line = 1; line <= totalLines; line++) {
      const boxes = boxesAtLine.get(line);
      if (boxes) {
        for (const n of boxes) {
          if (emitted.has(n.id)) continue;
          emitted.add(n.id);
          rawRows.push({
            type: "box",
            node: n,
            depth: depth.get(n.id) ?? 0,
            parentId: boxParent.get(n.id) ?? null,
            gapBefore: 0,
            collapsedFlag: isCollapsedNode(n.id),
            // 仅模型生成的解释性中文才作为补充行；静态解析附带的注释原文（含装饰线/英文）一律不渲染
            desc: n.kind === "file" || n.source.includes("model") ? cleanSummary(n.summary, n.title) : "",
          });
        }
      }
      if (!hiddenAt(line)) {
        const b = assigned.get(line);
        if (!b) continue;
        const tokens = tokenLines[line - 1] ?? [{ text: "", cls: "tk-v" }];
        const base = baseIndent.get(b.id) ?? 0;
        const d = depth.get(b.id) ?? 0;
        const blockLeft = leftOfBlock(b);
        rawRows.push({
          type: "code",
          line,
          tokens: stripPrefixTokens(tokens, base),
          depth: d,
          blockId: b.id,
          // 行号列左边界 = 所属块方框左边界 + 8px；行号列固定宽度、右对齐，缩进只在代码列内部
          blockLeft,
          gapBefore: 0,
        });
      }
    }

    // 垂直间距：块与块 8px，代码段到下一个方框 12px，方框到其下代码 8px
    for (let i = 0; i < rawRows.length; i++) {
      if (i === 0) continue;
      const cur = rawRows[i];
      const prev = rawRows[i - 1];
      if (cur.type === "box") cur.gapBefore = prev.type === "code" ? 12 : 8;
      else cur.gapBefore = prev.type === "box" ? 8 : 0;
      cur.prevWasBox = prev.type === "box";
    }

    return rawRows;
  }, [isStructural, model, collapsed, pseudo.nodes, sourceLines, tokenLines]);

  useLayoutEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = initialScrollTop || 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!scrollTo) return;
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      if (scrollTo.nodeId === null || scrollTo.nodeId === "__top__") {
        el.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      const target = el.querySelector<HTMLElement>(`[data-ann-id="${CSS.escape(scrollTo.nodeId)}"]`);
      if (target) {
        const top =
          target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
        el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollTo]);

  useEffect(() => {
    return () => {
      onScrollSave(savedRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 导览步骤切换：把步骤起始位置滚到视野 1/3 处（高亮整段由 guideRange class 负责）
  const guideStart = guideRange ? Math.min(guideRange.start, guideRange.end) : null;
  const guideEnd = guideRange ? Math.max(guideRange.start, guideRange.end) : null;
  useEffect(() => {
    if (guideStart == null) return;
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      let target = el.querySelector<HTMLElement>(`.arow-code[data-line="${guideStart}"]`);
      if (!target) {
        const boxes = Array.from(el.querySelectorAll<HTMLElement>(".blk-box[data-start-line]"));
        const containing = boxes
          .filter(
            (b) =>
              Number(b.dataset.startLine) <= guideStart && guideStart <= Number(b.dataset.endLine),
          )
          .sort(
            (a, b) =>
              Number(a.dataset.endLine) - Number(a.dataset.startLine) -
              (Number(b.dataset.endLine) - Number(b.dataset.startLine)),
          );
        target =
          containing[0] ??
          boxes.find((b) => Number(b.dataset.startLine) >= guideStart) ??
          boxes[0] ??
          null;
      }
      if (!target) return;
      const top =
        target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - el.clientHeight / 3;
      el.scrollTo({ top: Math.max(0, top), behavior: "auto" });
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guideStart, guideEnd, rows, structuralItems]);

  const selected = selectedNodeId ? model.byId.get(selectedNodeId) ?? null : null;

  // 树线独立背景层（z-index 最底）：每层竖线由「父节点的子节点容器」统一画一条连续线，
  // 横钩从竖线连到子块左边框；竖线 x = 子块方框左边框 − TREE_OFFSET，严格在块框左侧 16px，
  // 绝对不进入行号列/代码列的横向范围。
  const pcReadRef = useRef<HTMLDivElement | null>(null);
  const [treeLayer, setTreeLayer] = useState<{
    branches: { key: string; left: number; top: number; height: number }[];
    hooks: { key: string; left: number; top: number; width: number }[];
  }>({ branches: [], hooks: [] });
  useLayoutEffect(() => {
    const recompute = () => {
      const root = pcReadRef.current;
      if (!root) return;
      const rootRect = root.getBoundingClientRect();
      const boxes = new Map<string, HTMLElement>();
      root.querySelectorAll<HTMLElement>(".blk-box[data-ann-id]").forEach((el) => {
        const id = el.getAttribute("data-ann-id");
        if (id) boxes.set(id, el);
      });
      const branches: { key: string; left: number; top: number; height: number }[] = [];
      const hooks: { key: string; left: number; top: number; width: number }[] = [];
      const effCollapsed = isStructural ? collapsedForTree : collapsed;
      // 子块横钩：从树线 x 连到子块方框左边框（固定 TREE_OFFSET 宽度），y 对齐块标题行中线
      for (const [id, el] of boxes) {
        const pid = model.boxParent.get(id) ?? null;
        if (!pid || effCollapsed.has(pid)) continue;
        if (!boxes.has(pid)) continue;
        const r = el.getBoundingClientRect();
        const left = r.left - rootRect.left - READER_GEO.TREE_OFFSET;
        const top = r.top - rootRect.top + 16;
        if (left < 0) continue;
        hooks.push({ key: `h-${id}`, left, top, width: READER_GEO.TREE_OFFSET });
      }
      for (const [pid, kids] of model.children) {
        // 折叠的父块不画竖线；没有子节点的块不会进入 model.children
        if (effCollapsed.has(pid)) continue;
        const parentBox = boxes.get(pid);
        if (!parentBox) continue;
        const parentRect = parentBox.getBoundingClientRect();
        const childEls: HTMLElement[] = [];
        for (const kidId of kids) {
          const el = boxes.get(kidId);
          if (!el) continue; // 子块未渲染（被折叠或隐藏）或中间层被跳过时跳过
          const r = el.getBoundingClientRect();
          if (r.top < parentRect.bottom - 2) continue; // 子块必须在父块下方才是真正的树线
          childEls.push(el);
        }
        if (!childEls.length) continue;
        childEls.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        const first = childEls[0];
        const last = childEls[childEls.length - 1];
        const x = first.getBoundingClientRect().left - rootRect.left - READER_GEO.TREE_OFFSET;
        const top = parentRect.bottom - rootRect.top;
        // 竖线止于最后一个子块标题行中部，不向下拖出多余尾巴
        const lastRect = last.getBoundingClientRect();
        const bottom = lastRect.top - rootRect.top + Math.min(16, lastRect.height / 2);
        if (bottom - top < 2 || x < 0) continue;
        branches.push({ key: pid, left: x, top, height: bottom - top });
      }
      branches.sort((a, b) => a.left - b.left);
      const same =
        treeLayer.branches.length === branches.length &&
        treeLayer.hooks.length === hooks.length &&
        treeLayer.branches.every(
          (p, i) =>
            p.key === branches[i].key &&
            Math.abs(p.left - branches[i].left) < 0.5 &&
            Math.abs(p.top - branches[i].top) < 0.5 &&
            Math.abs(p.height - branches[i].height) < 0.5,
        ) &&
        treeLayer.hooks.every(
          (p, i) =>
            p.key === hooks[i].key &&
            Math.abs(p.left - hooks[i].left) < 0.5 &&
            Math.abs(p.top - hooks[i].top) < 0.5,
        );
      if (!same) setTreeLayer({ branches, hooks });
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    if (pcReadRef.current) ro.observe(pcReadRef.current);
    window.addEventListener("resize", recompute);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", recompute);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, structuralItems, isStructural, collapsed, collapsedForTree, model]);

  // 大文件（源码行数很多 / 单行结构化大 JSON）开启渲染隔离，首屏与滚动只处理视口附近的行
  const isLargeDoc = sourceLines.length > 800 || (isStructural && content.content.length > 20000);

  return (
    <div
      className="code read annotated-scroll"
      ref={scrollRef}
      onScroll={(e) => {
        savedRef.current = e.currentTarget.scrollTop;
        onScrollSave(savedRef.current);
      }}
    >
      <div
        className={`pc-read ${isLargeDoc ? "large" : ""}`}
        ref={pcReadRef}
        style={
          {
            "--reader-ln-left": `${READER_GEO.LN_LEFT_OFFSET}px`,
            "--reader-ln-w": `${READER_GEO.LN_COL_W}px`,
            "--reader-code-gap": `${READER_GEO.CODE_GAP}px`,
            "--reader-tree-offset": `${READER_GEO.TREE_OFFSET}px`,
            "--reader-pad-x": `${READER_GEO.PAD_X}px`,
          } as React.CSSProperties
        }
        data-assert-crossing={model.assert.crossing}
        data-assert-outofrange={model.assert.outOfRange}
        data-assert-dangling={model.assert.dangling}
        data-assert-uncovered={model.assert.uncovered}
      >
        <div className="tree-lines" aria-hidden="true">
          {treeLayer.branches.map((b) => (
            <span
              key={b.key}
              className="tree-branch"
              style={{ left: b.left, top: b.top, height: b.height }}
            />
          ))}
          {treeLayer.hooks.map((h) => (
            <span
              key={h.key}
              className="blk-hook"
              style={{ left: h.left, top: h.top, width: h.width }}
            />
          ))}
        </div>
        {isStructural
          ? structuralItems.map((it) => {
              const n = it.node;
              const isSel = selected?.id === n.id;
              const left = Math.min(it.depth, MAX_INDENT_DEPTH) * LEVEL_INDENT;
              const title = tidyTitle(n.title);
              const isRoot = n.kind === "file";
              const hasRange = n.char_start != null && n.char_end != null;
              const rangeLabel = hasRange ? `字符 ${n.char_start}–${n.char_end}` : "";
              const path = hasRange && n.symbol ? n.symbol : "";
              const slice = hasRange ? content.content.slice(n.char_start!, n.char_end!) : "";
              const chunks: string[] = [];
              const structBoxHl =
                !isRoot &&
                !!guideRange &&
                n.start_line <= Math.max(guideRange.start, guideRange.end) &&
                n.end_line >= Math.min(guideRange.start, guideRange.end);
              // 叶子块的原始片段只在选中时按需展示，默认不把整份单行 JSON 铺满页面
              if (!isRoot && !it.hasKids && isSel && slice) {
                for (let i = 0; i < slice.length; i += 240) chunks.push(slice.slice(i, i + 240));
              }
              // 整行（含标题文字与空白区域）都是点击命中区：有子块切换展开/折叠，无子块只选中高亮，不触发展开动作
              const handleRowClick = () => {
                onSelectNode(n.id, false);
                if (!it.hasKids) return;
                if (collapsed.has(n.id)) {
                  onToggleCollapse(n.id);
                  setAutoExpanded((prev) => new Set(prev).add(n.id));
                } else if (it.depth >= 2 && !autoExpanded.has(n.id)) {
                  setAutoExpanded((prev) => new Set(prev).add(n.id));
                } else {
                  onToggleCollapse(n.id);
                }
              };
              return (
                <React.Fragment key={`sb-${n.id}`}>
                  <div
                    className={`arow arow-box structural-box ${isRoot ? "arow-root" : ""} ${structBoxHl ? "guide-hl" : ""} ${it.hasKids ? "expandable" : "leaf"}`}
                    style={{ marginTop: isRoot ? 0 : it.depth === 1 ? 8 : 6 }}
                    onClick={handleRowClick}
                    onContextMenu={(e) => openCtxMenu(e, buildAttachment(n.id, n.start_line, n.end_line))}
                  >
                    <div className="blk-box-wrap" style={{ marginLeft: left, maxWidth: `calc(100% - ${left}px)` }}>
                      <div
                        data-ann-id={n.id}
                        data-depth={it.depth}
                        data-start-line={n.start_line}
                        data-end-line={n.end_line}
                        className={`blk-box ${isSel ? "on" : ""} ${it.collapsedFlag ? "collapsed" : ""} ${it.hasKids ? "" : "leaf"}`}
                      >
                        <div className="blk-head">
                          {it.hasKids ? (
                            <span className={`blk-chev ${it.collapsedFlag ? "" : "open"}`}>
                              <Icon name="chevron" className="xs" />
                            </span>
                          ) : null}
                          <span className="blk-title" title={title}>{withBreaks(title)}</span>
                          <span className="blk-range">
                            {rangeLabel}
                            {path ? ` · ${path}` : ""}
                          </span>
                        </div>
                        {!it.collapsedFlag && it.desc ? <div className="blk-desc">{it.desc}</div> : null}
                      </div>
                    </div>
                  </div>
                  {chunks.map((chunk, ci) => (
                    <div
                      key={`sc-${n.id}-${ci}`}
                      className="arow arow-code structural-row"
                      data-block-id={n.id}
                      data-char-start={n.char_start}
                      onClick={() => onSelectNode(n.id, false)}
                    >
                      <span className="src">{chunk}</span>
                    </div>
                  ))}
                </React.Fragment>
              );
            })
          : rows.map((row, idx) => {
          if (row.type === "box") {
            const n = row.node;
            const isSel = selected?.id === n.id;
            const left = Math.min(row.depth, MAX_INDENT_DEPTH) * LEVEL_INDENT;
            const title = tidyTitle(n.title);
            const boxHl =
              n.kind !== "file" &&
              !!guideRange &&
              n.start_line <= Math.max(guideRange.start, guideRange.end) &&
              n.end_line >= Math.min(guideRange.start, guideRange.end);
            const rowKids = (model.children.get(n.id) ?? []).filter((id) => id !== model.rootFile?.id);
            const rowHasKids = rowKids.length > 0;
            return (
              <div
                key={`b-${n.id}-${idx}`}
                className={`arow arow-box ${n.kind === "file" ? "arow-root" : ""} ${boxHl ? "guide-hl" : ""} ${rowHasKids ? "expandable" : "leaf"}`}
                style={{ marginTop: row.gapBefore }}
                onClick={() => {
                  onSelectNode(n.id, false);
                  if (rowHasKids) onToggleCollapse(n.id);
                }}
                onContextMenu={(e) => openCtxMenu(e, buildAttachment(n.id, n.start_line, n.end_line))}
              >
                <div className="blk-box-wrap" style={{ marginLeft: left, maxWidth: `calc(100% - ${left}px)` }}>
                  <div
                    data-ann-id={n.id}
                    data-depth={row.depth}
                    data-start-line={n.start_line}
                    data-end-line={n.end_line}
                    className={`blk-box ${isSel ? "on" : ""} ${row.collapsedFlag ? "collapsed" : ""} ${rowHasKids ? "" : "leaf"}`}
                  >
                    <div className="blk-head">
                      {rowHasKids ? (
                        <span className={`blk-chev ${row.collapsedFlag ? "" : "open"}`}>
                          <Icon name="chevron" className="xs" />
                        </span>
                      ) : null}
                      <span className="blk-title" title={title}>{withBreaks(title)}</span>
                      <span className="blk-range">
                        {n.start_line === n.end_line ? `L${n.start_line}` : `${n.start_line}–${n.end_line}`}
                        {n.kind === "group" ? ` · ${rowKids.length} 块` : ""}
                      </span>
                    </div>
                    {!row.collapsedFlag && row.desc ? (
                      <div className="blk-desc">{row.desc}</div>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          }
          const line = row.line;
          const lineHl =
            !!guideRange &&
            line >= Math.min(guideRange.start, guideRange.end) &&
            line <= Math.max(guideRange.start, guideRange.end);
          return (
            <React.Fragment key={`c-${line}`}>
            <div
              className={`arow arow-code code-grid ${lineHl ? "guide-hl" : ""}`}
              data-block-id={row.blockId}
              data-line={line}
              data-depth={row.depth}
              data-block-left={row.blockLeft}
              style={
                { marginTop: row.gapBefore, "--blk-left": `${row.blockLeft}px` } as React.CSSProperties
              }

              onContextMenu={(e) => {
                if (!onAddContext) return;
                let s = line;
                let e2 = line;
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
                  const range = sel.getRangeAt(0);
                  if (range.intersectsNode(e.currentTarget as Node)) {
                    const picked = Array.from(document.querySelectorAll<HTMLElement>(".code.read .arow-code"))
                      .filter((el) => {
                        try {
                          return range.intersectsNode(el);
                        } catch {
                          return false;
                        }
                      })
                      .map((el) => Number(el.dataset.line ?? 0))
                      .filter((n) => n > 0);
                    if (picked.length) {
                      s = Math.min(...picked);
                      e2 = Math.max(...picked);
                    }
                  }
                }
                const att = buildAttachment(row.blockId, s, e2);
                if (att) openCtxMenu(e, att);
              }}
            >
              <span className="ln">{line}</span>
              <span
                className="src"
                onClick={() => onSelectNode(row.blockId, false)}
              >
                {row.tokens.map((t, i) => (
                  <span key={i} className={t.cls}>
                    {t.text}
                  </span>
                ))}
              </span>
            </div>
            </React.Fragment>
          );
        })}
      </div>
      {ctxMenu ? (
        <div
          ref={ctxMenuRef}
          className="ctx-menu"
          style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, zIndex: 90 }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            className="ctx-item primary active"
            onClick={() => {
              onAddContext?.(ctxMenu.att);
              setCtxMenu(null);
            }}
          >
            <Icon name="chat" className="sm" />
            <span className="ctx-label">加入对话</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
