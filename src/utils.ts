import type { FileEntry, PseudoNode } from "./types";

export interface RangeHierarchyResult {
  parentById: Map<string, string | null>;
  childrenByParent: Map<string, string[]>;
  /** 按父子顺序展开的节点 id 列表（先序） */
  sortedIds: string[];
  assert: {
    crossing: number;
    outOfRange: number;
    dangling: number;
    uncovered: number;
    totalLines: number;
  };
}

/**
 * 用区间包含关系重建伪代码层级（不采信模型给的 level / parent_id）：
 * - 只有行范围（或单行 JSON 的字符范围）完全包含另一块时，后者才是前者的子块；
 * - 兄弟块按起始位置严格递增、范围互不重叠（交叉时裁剪当前块起始位置）；
 * - 越界裁剪回合法区间，非法块丢弃并计数；
 * - 输出结构断言（交叉数、越界数、悬空数、未覆盖行数），供校验拦截与自检。
 */
export function buildRangeHierarchy(
  nodes: PseudoNode[],
  totalLines: number,
  useChar = false,
): RangeHierarchyResult {
  const root = nodes.find((n) => n.kind === "file") ?? null;
  const items = nodes
    .filter((n) => n !== root && n.annotated)
    .map((n) => ({
      n,
      s: useChar ? n.char_start ?? 0 : n.start_line,
      e: useChar ? n.char_end ?? 0 : n.end_line,
    }));
  let crossing = 0;
  let outOfRange = 0;
  let dangling = 0;
  const maxRange = useChar
    ? Math.max(1, ...nodes.map((n) => n.char_end ?? 0))
    : Math.max(1, totalLines, ...nodes.map((n) => n.end_line));
  const base = useChar ? 0 : 1;
  const valid: { n: PseudoNode; s: number; e: number }[] = [];
  for (const it of items) {
    if (!Number.isFinite(it.s) || !Number.isFinite(it.e) || it.e < Math.max(base, it.s) || (useChar && it.e <= it.s)) {
      dangling++;
      continue;
    }
    if (it.s < base || it.e > maxRange) outOfRange++;
    it.s = Math.max(base, Math.min(maxRange, it.s));
    it.e = Math.max(it.s, Math.min(maxRange, it.e));
    valid.push(it);
  }
  valid.sort((a, b) => a.s - b.s || b.e - a.e || a.n.order_index - b.n.order_index);
  const childrenByParent = new Map<string, string[]>();
  const parentById = new Map<string, string | null>();
  const addChild = (pid: string, id: string) => {
    const arr = childrenByParent.get(pid) ?? [];
    arr.push(id);
    childrenByParent.set(pid, arr);
  };
  const rootId = root ? root.id : "__root__";
  if (root) parentById.set(root.id, null);
  const stack: { id: string; s: number; e: number }[] = [{ id: rootId, s: base, e: maxRange }];
  const lastSiblingEnd = new Map<string, number>();
  for (const it of valid) {
    // 只保留完全包含当前块的栈顶；不满足则出栈（若与栈顶相交但未被包含，记为交叉）
    while (stack.length > 1 && !(stack[stack.length - 1].s <= it.s && it.e <= stack[stack.length - 1].e)) {
      const top = stack[stack.length - 1];
      if (it.s <= top.e) crossing++;
      stack.pop();
    }
    const top = stack[stack.length - 1];
    const prevEnd = lastSiblingEnd.get(top.id);
    if (prevEnd !== undefined && it.s <= prevEnd) {
      crossing++;
      it.s = prevEnd + 1;
      if (it.s > it.e) {
        dangling++;
        continue;
      }
    }
    if (it.e > top.e) {
      outOfRange++;
      it.e = top.e;
      if (it.s > it.e) {
        dangling++;
        continue;
      }
    }
    if (useChar) {
      it.n.char_start = it.s;
      it.n.char_end = it.e;
    } else {
      it.n.start_line = it.s;
      it.n.end_line = it.e;
    }
    parentById.set(it.n.id, top.id === "__root__" ? null : top.id);
    addChild(top.id, it.n.id);
    lastSiblingEnd.set(top.id, it.e);
    stack.push({ id: it.n.id, s: it.s, e: it.e });
  }
  // 覆盖完整度：所有可见块区间的并集
  let uncovered = 0;
  if (!useChar) {
    const intervals = valid.map((v) => [v.s, v.e] as [number, number]).sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let curS = -1;
    let curE = -1;
    for (const [s, e] of intervals) {
      if (curE < curS) {
        curS = s;
        curE = e;
      } else if (s > curE + 1) {
        covered += curE - curS + 1;
        curS = s;
        curE = e;
      } else if (e > curE) curE = e;
    }
    if (curE >= curS) covered += curE - curS + 1;
    uncovered = Math.max(0, Math.max(0, totalLines) - covered);
  }
  const sortedIds: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    sortedIds.push(id);
    for (const c of childrenByParent.get(id) ?? []) visit(c);
  };
  visit(rootId);
  for (const it of valid) if (!seen.has(it.n.id)) visit(it.n.id);
  return {
    parentById,
    childrenByParent,
    sortedIds,
    assert: { crossing, outOfRange, dangling, uncovered, totalLines },
  };
}

export function kindZh(kind: string): string {
  switch (kind) {
    case "function":
      return "函数";
    case "class":
      return "类";
    case "method":
      return "方法";
    case "interface":
      return "接口";
    case "type":
      return "类型";
    case "enum":
      return "枚举";
    case "constant":
      return "常量";
    case "variable":
      return "变量";
    case "init":
      return "模块级初始化";
    case "section":
      return "章节";
    case "file":
      return "文件";
    case "export":
      return "导出";
    case "symbol":
      return "符号";
    default:
      return kind || "符号";
  }
}

export function confidenceZh(c: string): string {
  if (c === "high") return "高";
  if (c === "low") return "低";
  return "中";
}

export function sourceZh(s: string): string {
  if (s === "static+model") return "静态切片 + 模型命名";
  if (s === "model") return "模型生成";
  if (s === "user") return "手动笔记";
  if (s === "auto") return "自动说明";
  if (s === "on_demand") return "按需生成";
  return "静态切片";
}

/** 标题清洗：去掉行范围括注、合并相邻重复片段、同一选择器括注只保留一次。 */
export function tidyTitle(raw: string): string {
  let s = (raw ?? "").trim();
  if (!s) return s;
  s = s.replace(/[（(][^（）()]*L\d+[^（）()]*[）)]/g, "");
  const chars = Array.from(s);
  let changed = true;
  while (changed) {
    changed = false;
    const n = chars.length;
    for (let p = 1; p <= 8 && !changed; p++) {
      for (let i = 0; i + 2 * p <= n; i++) {
        let same = true;
        let cjk = false;
        for (let k = 0; k < p; k++) {
          if (chars[i + k] !== chars[i + p + k]) {
            same = false;
            break;
          }
          if (/[\u4e00-\u9fff]/.test(chars[i + k])) cjk = true;
        }
        if (same && cjk) {
          chars.splice(i, p);
          changed = true;
          break;
        }
      }
    }
  }
  s = chars.join("");
  const seen = new Set<string>();
  s = s.replace(/[（(]([.#][^（）()]*)[）)]/g, (_m, g1: string) => {
    const key = g1.trim();
    if (seen.has(key)) return "";
    seen.add(key);
    return `（${key}）`;
  });
  return s.replace(/\s+/g, " ").trim();
}

export function lineRange(start: number, end: number): string {
  return start === end ? `L${start}` : `L${start}–${end}`;
}

export function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function splitExt(name: string): { base: string; ext: string } {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return { base: name, ext: "" };
  return { base: name.slice(0, i), ext: name.slice(i) };
}

export interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
  file?: FileEntry;
}

export function buildTree(files: FileEntry[]): TreeNode[] {
  const rootChildren: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();
  const getDir = (path: string): TreeNode => {
    const existing = dirMap.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join("/");
    const node: TreeNode = { name, path, isDir: true, children: [] };
    dirMap.set(path, node);
    if (parentPath) {
      getDir(parentPath).children.push(node);
    } else {
      rootChildren.push(node);
    }
    return node;
  };
  for (const f of files) {
    const parts = f.rel_path.split("/");
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join("/");
    const fileNode: TreeNode = { name, path: f.rel_path, isDir: false, children: [], file: f };
    if (parentPath) {
      getDir(parentPath).children.push(fileNode);
    } else {
      rootChildren.push(fileNode);
    }
  }
  const sortRec = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
    });
    nodes.forEach((n) => sortRec(n.children));
  };
  sortRec(rootChildren);
  return rootChildren;
}

export function fileNameOf(root: string | null): string {
  if (!root) return "";
  const parts = root.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

export function dirPathOf(root: string | null): string {
  if (!root) return "";
  return root.replace(/\\/g, "/");
}

export interface FileUiState {
  collapsed?: string[];
  scrollPseudo?: number;
  scrollSource?: number;
  pcView?: "pseudo" | "source";
}

export type UiMap = Record<string, FileUiState>;

const UI_KEY = "axoncode.ui.v1";

export function loadUiMap(): UiMap {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (!raw) return {};
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

let saveTimer: number | null = null;
export function saveUiMap(map: UiMap) {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(map));
    } catch {
      /* ignore */
    }
  }, 180);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/** 去掉 Windows 规范路径前缀 "\\?\"，仅用于界面显示。 */
export function displayPath(p: string | null | undefined): string {
  if (!p) return "";
  return p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/i, "");
}

let _uiFontCache = "";
let _monoFontCache = "";
/** 统一从 CSS 变量取字体族（Canvas / Monaco 等无法用 CSS 的场景），避免组件内硬编码。 */
export function cssFont(varName: "--font-ui" | "--font-mono"): string {
  if (varName === "--font-mono") {
    if (_monoFontCache) return _monoFontCache;
    let v = "";
    try {
      v = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
    } catch {
      /* ignore */
    }
    _monoFontCache = v || "monospace";
    return _monoFontCache;
  }
  if (_uiFontCache) return _uiFontCache;
  let v = "";
  try {
    v = getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim();
  } catch {
    /* ignore */
  }
  _uiFontCache = v || "sans-serif";
  return _uiFontCache;
}

/** 中段省略：长路径 / 长符号名保留首尾，配合 title 显示全名。 */

export interface RecentProject {
  path: string;
  name: string;
}

const RECENT_KEY = "axoncode.recentProjects.v1";

export function loadRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is RecentProject => Boolean(x) && typeof x.path === "string" && typeof x.name === "string")
      .slice(0, 8);
  } catch {
    return [];
  }
}

export function rememberRecentProject(path: string, name: string): RecentProject[] {
  const clean = displayPath(path);
  if (!clean) return loadRecentProjects();
  const item: RecentProject = { path: clean, name: name || fileNameOf(clean) };
  const next = [
    item,
    ...loadRecentProjects().filter((p) => displayPath(p.path).toLowerCase() !== clean.toLowerCase()),
  ].slice(0, 8);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function removeRecentProject(path: string): RecentProject[] {
  const target = displayPath(path).toLowerCase();
  const next = loadRecentProjects().filter((p) => displayPath(p.path).toLowerCase() !== target);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function basename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? path;
}

export function joinPath(dir: string, file: string): string {
  if (!dir) return file;
  return `${dir.replace(/[\\/]+$/, "")}\\${file}`;
}
