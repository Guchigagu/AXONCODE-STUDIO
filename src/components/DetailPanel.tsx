import React, { useMemo } from "react";
import type {
  FileDetail,
  FileEntry,
  GlossaryTerm,
  ImportInfo,
  LineNote,
  PseudoNode,
  PseudocodeFile,
  Settings,
} from "../types";
import { confidenceZh, formatTime, kindZh, lineRange, tidyTitle } from "../utils";
import { RichText } from "./RichText";

function cjkCount(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .split("")
    .filter((c) => /[a-z0-9\u4e00-\u9fff]/.test(c))
    .join("");
}

function similar(a: string, b: string): boolean {
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const m = Math.max(na.length, nb.length);
  let same = 0;
  const min = Math.min(na.length, nb.length);
  for (let i = 0; i < min; i++) if (na[i] === nb[i]) same++;
  return same / m >= 0.6;
}

/** 过滤空值、结构事实、软件交互描述、原文搬运与通用空话；无内容返回空字符串 */
function goodText(value: string | null | undefined, title = ""): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (/^(无|未发现|暂无|未知|-|—|\/|none|null|n\/a)$/i.test(raw)) return "";
  if (/^(无|未发现|暂无)[：:，,。]?$/.test(raw)) return "";
  if (/[-=_*]{3,}/.test(raw)) return "";
  if (/\/\*|\*\/|\/\/|<!--|-->/.test(raw)) return "";
  if (/^(上游|下游)[：:]/.test(raw) || raw.includes("所属文件") || raw.includes("组内内容块") || raw.includes("所属符号")) return "";
  if (/(所属模块|包含\s*\d+\s*行|所属文件|组内内容块)/.test(raw)) return "";
  if (/(默认折叠|默认收起|二级折叠|点击标题展开|点击展开查看|扫描状态|缓存|查看详情)/.test(raw)) return "";
  if (/^(定义|实现|执行|保存|约定|声明).*(完整逻辑|样式规则|CSS 变量|关键帧动画|数据结构与行为|数据契约|类型|枚举|常量|变量|模块级初始化|文档章节|脚本函数|脚本命令序列|样式指令|页面区块|配置项|大数组分段|内部分段)/.test(raw)) return "";
  if (/^(处理相关逻辑|定义了样式|执行操作|用于设置|用于处理|处理数据|执行一些操作)$/.test(raw)) return "";
  if (/包含\s*\d+\s*个符号|等\s*\d+\s*项|^定义\s+[^。]*、/.test(raw)) return "";
  if (raw.includes("{") && raw.includes("}")) return "";
  if (cjkCount(raw) < 2) return "";
  if (title && similar(raw, title)) return "";
  return raw;
}

function FieldValue({ text }: { text: string }) {
  return <RichText text={text} className="fval-text" />;
}

/** 详情面板的普通字段行：全部默认展开、标题不可点击、无折叠箭头。 */
function SectionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="frow">
      <div className="flabel">{label}</div>
      <div className="fval">{children}</div>
    </div>
  );
}

type Row = { label: string; node: React.ReactNode };

function TextRows({ rows }: { rows: Row[] }) {
  return (
    <div className="fields">
      {rows.slice(0, 5).map((r) => (
        <SectionRow key={r.label} label={r.label}>
          {r.node}
        </SectionRow>
      ))}
    </div>
  );
}

function nodeFieldMap(node: PseudoNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of node.fields ?? []) {
    const v = (f.value ?? "").trim();
    if (v) out[f.field] = v;
  }
  return out;
}

export function NodeDetailPanel({
  file,
  pseudo,
  node,
  settings,
  regenerating,
  regenError,
  onRegenerate,
  onOpenSettings,
}: {
  file: FileEntry;
  pseudo: PseudocodeFile;
  node: PseudoNode;
  selectedNodeId: string;
  settings: Settings;
  regenerating: boolean;
  regenError: string | null;
  onSelectNode: (id: string | null, scroll?: boolean) => void;
  onGotoFile: (fileId: string) => void;
  onRegenerate: () => void;
  onOpenSettings: () => void;
}) {
  const byId = useMemo(() => new Map(pseudo.nodes.map((n) => [n.id, n])), [pseudo.nodes]);
  const chain = useMemo(() => {
    const out: PseudoNode[] = [];
    let cur: PseudoNode | undefined = node;
    let guard = 0;
    while (cur && cur.kind !== "file" && guard++ < 50) {
      out.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return out;
  }, [node, byId]);

  const labelOf = (n: PseudoNode) =>
    n.kind === "symbol" ? `${kindZh(n.symbol_kind ?? "")} ${n.symbol ?? ""}`.trim() : tidyTitle(n.title);

  const facts = nodeFieldMap(node);
  const title = tidyTitle(node.title ?? "");
  const rawSummary = (node.summary ?? "").trim();
  const summary = goodText(rawSummary, title);
  const isStyle =
    Boolean(node.symbol_kind && (node.symbol_kind.startsWith("css") || node.symbol_kind === "html_section")) ||
    /样式|动画|变量|选择器/.test(title);
  const rows: Row[] = [];

  if (node.kind === "file") {
    const role = goodText(facts.role || summary, title);
    if (role) rows.push({ label: "作用", node: <FieldValue text={role} /> });
    const parts = file.rel_path.split("/");
    const loc = parts.length > 1 ? parts.slice(0, -1).join("/") : "项目根目录";
    rows.push({ label: "位置", node: <FieldValue text={loc} /> });
  } else if (node.kind === "group") {
    const kids = pseudo.nodes
      .filter((n) => n.parent_id === node.id && n.annotated)
      .sort((a, b) => a.start_line - b.start_line || a.order_index - b.order_index);
    const names = Array.from(new Set(kids.map((n) => n.title.trim()).filter(Boolean)));
    if (names.length > 0) {
      const text =
        names.slice(0, 4).join("、") + (names.length > 4 ? ` 等 ${kids.length} 个块` : kids.length > 4 ? ` 等 ${kids.length} 个块` : "");
      rows.push({ label: "覆盖内容", node: <FieldValue text={text} /> });
    }
    rows.push({ label: "划分依据", node: <FieldValue text="按主题相近的同类块聚合" /> });
    rows.push({ label: "块数", node: <FieldValue text={`${kids.length} 个块`} /> });
  } else if (isStyle) {
    const selector = node.symbol?.trim();
    if (selector) {
      rows.push({ label: "作用元素", node: <FieldValue text={`选择器 ${selector} 对应的界面元素`} /> });
    } else if (title) {
      rows.push({ label: "作用元素", node: <FieldValue text={`${title} 对应的界面元素`} /> });
    }
    const visual = goodText(summary || facts.role || facts.details, title);
    if (visual) rows.push({ label: "视觉效果", node: <FieldValue text={visual} /> });
    const risk = goodText(facts.side_effects || facts.failure_modes, title);
    if (risk) rows.push({ label: "改动风险", node: <FieldValue text={risk} /> });
  } else {
    const what = goodText(facts.role || summary, title);
    if (what) rows.push({ label: "做什么", node: <FieldValue text={what} /> });
    const input = goodText(facts.io, title);
    if (input) rows.push({ label: "输入", node: <FieldValue text={input} /> });
    const effect = goodText(facts.side_effects, title);
    if (effect) rows.push({ label: "结果与副作用", node: <FieldValue text={effect} /> });
    const fail = goodText(facts.failure_modes, title);
    if (fail) rows.push({ label: "出错会怎样", node: <FieldValue text={fail} /> });
    // 类/接口的补充字段，过滤空值后最多补足 5 行
    const extra: [string, string][] = [
      ["class_fields", "关键字段"],
      ["class_inheritance", "继承关系"],
      ["class_role", "职责边界"],
    ];
    for (const [k, label] of extra) {
      if (rows.length >= 5) break;
      const v = goodText(facts[k], title);
      if (v) rows.push({ label, node: <FieldValue text={v} /> });
    }
  }

  // 完整说明：原文直接在右侧栏内完整展示（栏内滚动），不再跳转到另一层；短文本自然只占一行
  if (rawSummary && rawSummary !== summary) {
    rows.unshift({ label: "说明", node: <FieldValue text={rawSummary} /> });
  }
  // 术语：只在有真正中文释义时出现，替换掉仅英文原词或空释义的条目
  const terms: GlossaryTerm[] = settings.glossary
    ? (pseudo.glossary ?? []).filter((g) => cjkCount(g.meaning ?? "") >= 4 && goodText(g.meaning ?? "", "").length > 0)
    : [];
  const rowsOut = rows;

  return (
    <>
      <div className="p-body">
        <div className="nd-crumb">
          <span className="mono" title={file.rel_path}>
            {file.rel_path}
          </span>
          {chain.map((n) => (
            <React.Fragment key={n.id}>
              <span className="nd-crumb-sep">›</span>
              <span className={n.id === node.id ? "on" : ""}>{labelOf(n)}</span>
            </React.Fragment>
          ))}
        </div>
        <div className="nd-head">
          <div className="nd-title" title={node.symbol ? `${title} (${node.symbol})` : title}>
            {title}
            {node.symbol ? (
              <span className="nd-sym mono" title={node.symbol}>
                {" "}
                ({node.symbol})
              </span>
            ) : null}
          </div>
          <div className="nd-meta">
            <span>{lineRange(node.start_line, node.end_line)}</span>
            {node.symbol_kind ? <span> · {kindZh(node.symbol_kind)}</span> : null}
            <span> · 置信度 {confidenceZh(node.confidence)}</span>
            {node.stale ? <span className="nd-stale"> · 内容已变化</span> : null}
          </div>
        </div>

        <div className="fields">
          {rowsOut.map((r) => (
            <SectionRow key={r.label} label={r.label}>
              {r.node}
            </SectionRow>
          ))}
          {terms.length > 0 ? (
            <SectionRow label="术语">
              <div className="fold-list">
                {terms.map((g) => (
                  <div className="fold-item" key={g.id}>
                    <div className="gl-line">
                      <RichText text={`${g.term}：${g.meaning}`} />
                    </div>
                  </div>
                ))}
              </div>
            </SectionRow>
          ) : null}
          {rowsOut.length === 0 && terms.length === 0 ? (
            <div className="fv-empty">该节点暂无更多解释信息</div>
          ) : null}
        </div>
      </div>
      <div className="p-foot">
        {pseudo.generated_model ? (
          <div className="p-gen-meta">
            <span className="mono">{pseudo.generated_model}</span>
            <span> · {formatTime(pseudo.generated_at)}</span>
            {pseudo.needs_review ? <span className="nd-stale"> · 待复核</span> : null}
          </div>
        ) : pseudo.needs_review ? (
          <div className="p-gen-meta">
            <span className="nd-stale">待复核</span>
          </div>
        ) : null}
        {regenError ? (
          <div className="p-regen-err">
            <span>{regenError}</span>
            {/API Key|凭据|密钥/i.test(regenError) ? (
              <button className="lp-link" onClick={onOpenSettings}>
                前往设置
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="p-foot-actions">
          <button className="btn p-btn" onClick={onRegenerate} disabled={regenerating}>
            {regenerating ? "生成中" : "重新生成"}
          </button>
        </div>
      </div>
    </>
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 路径过长时仅对路径做中段省略（悬停 title 给全称）；符号名不省略 */
function midEllipsisPath(p: string, max = 34): string {
  if (p.length <= max) return p;
  const head = Math.ceil((max - 1) * 0.55);
  const tail = max - 1 - head;
  return `${p.slice(0, head)}…${p.slice(p.length - tail)}`;
}

/** 在 / _ - . 与驼峰边界插入 <wbr>：英文标识符与路径优先在语义边界折行，不在词中间硬拆 */
function breakableParts(text: string): React.ReactNode[] {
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
  return parts.flatMap((p, idx) => (idx < parts.length - 1 ? [p, <wbr key={`w-${idx}`} />] : [p]));
}

/** 在源码里为该依赖的符号找到真实使用点，生成包含符号名与行号的具体说明 */
function describeSymbolUsage(
  source: string,
  sym: string,
  skipLines: Set<number>,
): { text: string; count: number } {
  const lines = source.split(/\r?\n/);
  const re = new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(sym)}([^A-Za-z0-9_$]|$)`);
  let first = -1;
  let firstLine = "";
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || skipLines.has(i + 1)) continue;
    if (/^(import|export\s+\{[^}]*\}\s+from|export\s+\*\s+from)\b/.test(t)) continue;
    if (/^(const|let|var)\s+.*=\s*require\(/.test(t)) continue;
    if (!re.test(t)) continue;
    count++;
    if (first < 0) {
      first = i + 1;
      firstLine = t;
    }
  }
  if (first < 0) {
    return { text: `导入 ${sym}，本文件源码中未找到直接引用点`, count: 0 };
  }
  const callRe = new RegExp(`${escapeRegExp(sym)}\\s*(\\([^)]*\\))?`);
  const call = callRe.exec(firstLine);
  if (new RegExp(`<\\s*${escapeRegExp(sym)}(\\s|/|>)`).test(firstLine)) {
    return { text: `在第 ${first} 行渲染 <${sym}>`, count };
  }
  if (call && call[0].includes("(")) {
    const args = (call[1] || "()").slice(0, 34);
    return { text: `在第 ${first} 行调用 ${sym}${args}`, count };
  }
  const mem = new RegExp(`${escapeRegExp(sym)}\\s*\\.\\s*([A-Za-z0-9_$]+)`).exec(firstLine);
  if (mem) return { text: `在第 ${first} 行通过 ${sym}.${mem[1]} 访问成员`, count };
  const snippet = firstLine.replace(/;$/, "").slice(0, 52);
  return { text: `在第 ${first} 行引用 ${sym}（${snippet}）`, count };
}

interface DepRow {
  specifier: string;
  display: string;
  names: string[];
  lines: number[];
  external: boolean;
  desc: string;
}

function buildDepGroups(imports: ImportInfo[], source?: string | null) {
  const map = new Map<string, { specifier: string; resolved: string | null; names: Set<string>; lines: number[] }>();
  for (const im of imports) {
    const key = im.resolved || im.specifier;
    const cur = map.get(key) ?? { specifier: im.specifier, resolved: im.resolved, names: new Set<string>(), lines: [] };
    for (const raw of im.names || []) {
      let t = raw.trim();
      if (t.startsWith("type ")) t = t.slice(5).trim();
      if (!t || t === "default" || t === "*") continue;
      cur.names.add(t);
    }
    cur.lines.push(im.line);
    map.set(key, cur);
  }
  const hasSource = typeof source === "string";
  const src = source ?? "";
  const skipLines = new Set(imports.map((i) => i.line));
  let invalidCount = 0;
  const rows: DepRow[] = [];
  for (const [key, v] of map) {
    const names = [...v.names];
    const external = !v.resolved && !/^(\.{1,2}\/|\/|@\/|src\/|~\/)/.test(v.specifier);
    let desc = "";
    if (hasSource) {
      if (names.length && src.trim()) {
        const parts: string[] = [];
        let totalRefs = 0;
        for (const sym of names.slice(0, 2)) {
          const u = describeSymbolUsage(src, sym, skipLines);
          parts.push(u.text);
          totalRefs += u.count;
        }
        desc = parts.join("；");
        if (totalRefs >= 3) {
          desc += `；共 ${totalRefs} 处引用 ${names.slice(0, 2).join("、")}，改动会影响这些调用点`;
        }
        // 校验：说明必须包含该依赖中真实存在的符号名，否则判定无效并退化为纯符号列表
        if (!names.some((s) => desc.includes(s))) {
          invalidCount++;
          desc = "";
        }
      } else {
        // 没有具名符号可校验/说明时宁缺不编，退回纯符号列表
        invalidCount++;
        desc = "";
      }
    }
    rows.push({ specifier: v.specifier, display: key, names, lines: v.lines, external, desc });
  }
  rows.sort((a, b) => a.display.localeCompare(b.display));
  return {
    internal: rows.filter((r) => !r.external),
    external: rows.filter((r) => r.external),
    invalidCount,
  };
}

export function FileDetailPanel({
  detail,
  pseudo,
  notes: _notes,
  settings,
  source,
  onGotoSymbol,
  onGotoFile,
  onSelectNode: _onSelectNode,
}: {
  detail: FileDetail;
  pseudo: PseudocodeFile | null;
  notes: LineNote[];
  settings: Settings;
  /** 当前文件源码，用于静态定位依赖符号的真实调用点 */
  source?: string | null;
  onGotoSymbol: (fileId: string, symbolName: string, line: number) => void;
  onGotoFile: (fileId: string) => void;
  onSelectNode?: (id: string | null, scroll?: boolean) => void;
}) {
  const f = detail.file;
  const rows: Row[] = [];
  if (f.sensitive) {
    rows.push({
      label: "状态",
      node: <FieldValue text="敏感文件：只标记存在，不读取内容，也不发送到模型。" />,
    });
  } else {
    const role = goodText(detail.summary_one, f.name);
    if (role) rows.push({ label: "作用", node: <FieldValue text={role} /> });
    const parts = f.rel_path.split("/");
    const dir = parts.length > 1 ? parts.slice(0, -1).join("/") : "项目根目录";
    const moduleText = detail.module_label && !/所属模块|模块：/.test(detail.module_label) ? detail.module_label.trim() : "";
    const ext = f.name.toLowerCase();
    let duty = "";
    if (/\.(css|scss|less)$/.test(ext)) duty = "全局样式层：定义设计变量、基础重置、布局骨架与组件外观";
    else if (/\.(js|ts|tsx|jsx|mjs|cjs)$/.test(ext)) duty = "交互层：页面初始化、事件绑定与状态更新入口";
    else if (/\.(html|htm|vue)$/.test(ext)) duty = "页面骨架层：声明 head 元信息与页面挂载结构";
    else if (/\.json$/.test(ext)) duty = "配置层：保存运行参数供其他模块读取";
    else if (/\.(md|markdown)$/.test(ext)) duty = "文档层：说明使用方法、流程与注意事项";
    else if (/\.(sh|ps1|bat|cmd)$/.test(ext)) duty = "脚本层：串联构建、维护与发布流程";
    else duty = moduleText || `${dir} 下的${f.language}文件`;
    const loc = moduleText && cjkCount(moduleText) > 0 && !duty.includes(moduleText) ? `${duty}（${moduleText}）` : duty;
    rows.push({ label: "位置", node: <FieldValue text={loc.replace(/^所属模块[：:]?\s*/, "")} /> });
    if (detail.exports.length > 0) {
      rows.push({
        label: "对外提供",
        node: (
          <div className="fold-list">
            {detail.exports.slice(0, 12).map((e, i) => (
              <button className="sym-row" key={`${e.name}-${i}`} onClick={() => onGotoSymbol(f.id, e.name, e.line)}>
                <span className="sym-kind">{kindZh(e.kind)}</span>
                <span className="mono sym-name" title={e.name}>
                  {e.name}
                </span>
              </button>
            ))}
          </div>
        ),
      });
    }
    if (detail.imports.length > 0) {
      const dep = buildDepGroups(detail.imports, source);
      const groups = [
        { title: "项目内模块", list: dep.internal },
        { title: "外部包", list: dep.external },
      ].filter((g) => g.list.length > 0);
      rows.push({
        label: "依赖关系",
        node: (
          <div className="dep-groups" data-invalid-count={dep.invalidCount}>
            {groups.map((g) => (
              <div className="dep-group" key={g.title}>
                <div className="dep-group-title">
                  {g.title}
                  <span className="dep-group-count">{g.list.length} 项</span>
                </div>
                {g.list.map((r) => (
                  <div className={`dep-row${r.desc ? "" : " solo"}`} key={r.display} data-has-desc={r.desc ? "1" : "0"}>
                    <div className="dep-left">
                      <span className="dep-name mono" title={r.display}>
                        {breakableParts(midEllipsisPath(r.display))}
                      </span>
                      <span className="dep-symbols">
                        {r.names.length ? breakableParts(r.names.join("、")) : "整包导入（无具名符号）"}
                      </span>
                      {!r.desc ? (
                        <span className="dep-meta">
                          {`第 ${r.lines.join("、")} 行引入`}
                        </span>
                      ) : null}
                    </div>
                    {r.desc ? <div className="dep-desc">{r.desc}</div> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ),
      });
    }
    const detailText = goodText(detail.summary_detail, detail.summary_one || f.name);
    if (detailText && rows.length < 5) {
      rows.push({ label: "功能说明", node: <FieldValue text={detailText} /> });
    }
  }
  const terms: GlossaryTerm[] = settings.glossary
    ? (pseudo?.glossary ?? detail.glossary ?? []).filter(
        (g) => cjkCount(g.meaning ?? "") >= 4 && goodText(g.meaning ?? "", "").length > 0,
      )
    : [];

  return (
    <>
      <div className="p-body">
        <div className="nd-crumb">
          {f.rel_path.split("/").map((seg, i, arr) => (
            <React.Fragment key={i}>
              {i > 0 && <span className="nd-crumb-sep">›</span>}
              <span className={i === arr.length - 1 ? "on" : ""} title={f.rel_path}>
                {seg}
              </span>
            </React.Fragment>
          ))}
        </div>
        <div className="nd-head">
          <div className="nd-title" title={f.rel_path}>
            {f.name}
          </div>
          <div className="nd-meta">
            <span>
              {f.sensitive ? `${f.language} · 敏感文件` : `${f.lines} 行 · ${f.language}`}
            </span>
            {f.parse_degraded ? <span className="nd-stale"> · 分段降级</span> : null}
          </div>
        </div>

        <div className="fields">
          {rows.slice(0, terms.length > 0 ? 4 : 5).map((r) => (
            <SectionRow key={r.label} label={r.label}>
              {r.node}
            </SectionRow>
          ))}
          {terms.length > 0 ? (
            <SectionRow label="术语">
              <div className="fold-list">
                {terms.map((g) => (
                  <div className="fold-item" key={g.id}>
                    <div className="gl-line">
                      <RichText text={`${g.term}：${g.meaning}`} />
                    </div>
                  </div>
                ))}
              </div>
            </SectionRow>
          ) : null}
        </div>
      </div>
      <div className="p-foot">
        {pseudo?.generated_model ? (
          <div className="p-gen-meta">
            <span className="mono">{pseudo.generated_model}</span>
            <span> · {formatTime(pseudo.generated_at)}</span>
          </div>
        ) : null}
      </div>
    </>
  );
}
