import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import type { FileEntry, Guide, PseudoNode, PseudocodeFile } from "../types";
import { FileTree } from "./FileTree";
import { tidyTitle } from "../utils";

function PseudoTree({
  pseudo,
  selectedNodeId,
  collapsed,
  onSelectNode,
  onToggleCollapse,
}: {
  pseudo: PseudocodeFile | null;
  selectedNodeId: string | null;
  collapsed: Set<string>;
  onSelectNode: (id: string) => void;
  onToggleCollapse: (id: string) => void;
}) {
  const groups = useMemo(() => {
    const rootFile = pseudo?.nodes.find((n) => n.kind === "file") ?? null;
    const byId = new Map<string, PseudoNode>();
    for (const n of pseudo?.nodes ?? []) byId.set(n.id, n);
    const childMap = new Map<string, PseudoNode[]>();
    for (const n of pseudo?.nodes ?? []) {
      if (n.kind === "file") continue;
      const pid = n.parent_id && byId.has(n.parent_id) ? n.parent_id : rootFile?.id ?? "__root__";
      if (!childMap.has(pid)) childMap.set(pid, []);
      childMap.get(pid)!.push(n);
    }
    for (const list of childMap.values()) {
      list.sort((a, b) => a.start_line - b.start_line || a.order_index - b.order_index);
    }
    const top = childMap.get(rootFile?.id ?? "__root__") ?? [];
    return { childMap, top };
  }, [pseudo]);

  if (!pseudo || groups.top.length === 0) {
    return <div className="tree-empty">该文件暂无伪代码块</div>;
  }

  const renderNode = (n: PseudoNode, depth: number): React.ReactNode => {
    const kids = groups.childMap.get(n.id) ?? [];
    const hasKids = kids.length > 0;
    const isCollapsed = collapsed.has(n.id);
    const selected = selectedNodeId === n.id;
    return (
      <div className="tnode" key={n.id}>
        <div
          className={`trow pc-row ${selected ? "sel" : ""}`}
          style={{ paddingLeft: 8 + depth * 12 }}
          title={`${tidyTitle(n.title)}（L${n.start_line}–${n.end_line}）`}
          onClick={() => onSelectNode(n.id)}
        >
          {hasKids ? (
            <span
              className={`chev ${isCollapsed ? "" : "open"}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(n.id);
              }}
            >
              <Icon name="chevron" className="xs" />
            </span>
          ) : (
            <span className="chev blank" />
          )}
          <span className={`nm ${n.kind === "group" ? "dir" : "file-nm"}`}>{tidyTitle(n.title)}</span>
          <span className="sym">
            {n.start_line === n.end_line ? `L${n.start_line}` : `L${n.start_line}–${n.end_line}`}
          </span>
        </div>
        {hasKids && !isCollapsed ? <div>{kids.map((k) => renderNode(k, depth + 1))}</div> : null}
      </div>
    );
  };

  return <div className="pc-tree">{groups.top.map((n) => renderNode(n, 0))}</div>;
}

interface Props {
  rail: "files" | "guide" | "graph";
  pcView: "source" | "pseudo";
  pseudo: PseudocodeFile | null;
  selectedNodeId: string | null;
  collapsed: Set<string>;
  onSelectPseudoNode: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  files: FileEntry[];
  excluded: string[];
  activeFileId: string | null;
  expanded: Set<string>;
  onToggleDir: (path: string) => void;
  onOpenFile: (f: FileEntry) => void;
  onOpenGlossary: () => void;
  onOpenRoadmap: () => void;
  guide: Guide | null;
  guideIndex: number;
  guideRead?: number[];
  onGuideResetProgress?: () => void;
  guideGenerating: boolean;
  guideError: string;
  hasKey: boolean;
  onGuideSelect: (index: number) => void;
  onGuidePrev: () => void;
  onGuideNext: () => void;
  onGuideRegenerate: () => void;
}

export function Sidebar(props: Props) {
  const {
    rail,
    pcView,
    pseudo,
    selectedNodeId,
    collapsed,
    onSelectPseudoNode,
    onToggleCollapse,
    files,
    excluded,
    activeFileId,
    expanded,
    onToggleDir,
    onOpenFile,
    onOpenGlossary,
    onOpenRoadmap,
    guide,
    guideIndex,
    guideRead = [],
    onGuideResetProgress,
    guideGenerating,
    guideError,
    hasKey,
    onGuideSelect,
    onGuidePrev,
    onGuideNext,
    onGuideRegenerate,
  } = props;
  const title = rail === "guide" ? "导览" : "文件";
  const [excludedOpen, setExcludedOpen] = useState(true);
  // 左栏展示开关（源码文件树 / 伪代码块树）：只响应用户直接点击并持久化；
  // 打开文件/切换中间视图/从导览跳转/加载项目/切标签页都不得改动它。
  const TREE_MODE_KEY = "axon.sidebar.treeMode";
  const [treeMode, setTreeModeState] = useState<"source" | "pseudo">(() => {
    try {
      const saved = localStorage.getItem(TREE_MODE_KEY);
      if (saved === "source" || saved === "pseudo") return saved;
    } catch {
      /* ignore */
    }
    return "source";
  });
  const setTreeMode = (mode: "source" | "pseudo") => {
    setTreeModeState(mode);
    try {
      localStorage.setItem(TREE_MODE_KEY, mode);
    } catch {
      /* ignore */
    }
  };

  // 左栏展示开关常驻文件/图谱视图头部；图谱页固定显示文件树
  const showPseudoSlider = rail === "files";
  const showPseudoTree = rail === "files" && treeMode === "pseudo";

  return (
    <aside className="sidebar">
      <div className="side-head">
        <span className="title">{title}</span>
        {showPseudoSlider ? (
          <div className="side-switch" role="tablist" aria-label="侧栏视图切换">
            <span className={`side-switch-thumb ${treeMode === "pseudo" ? "right" : ""}`} aria-hidden />
            <button
              className={`side-switch-btn ${treeMode === "source" ? "on" : ""}`}
              role="tab"
              aria-selected={treeMode === "source"}
              onClick={() => setTreeMode("source")}
            >
              源码
            </button>
            <button
              className={`side-switch-btn ${treeMode === "pseudo" ? "on" : ""}`}
              role="tab"
              aria-selected={treeMode === "pseudo"}
              onClick={() => setTreeMode("pseudo")}
            >
              伪代码
            </button>
          </div>
        ) : null}
      </div>

      {rail === "guide" ? (
        <div className="guide-side">
          {!guide ? (
            <div className="guide-empty">
              <div className="guide-empty-what">
                学习导览会按「先读什么 → 再读什么」串起关键文件，并回答：项目入口在哪、数据从哪来到哪去、改一处会牵动哪些文件、关键状态存在哪。
              </div>
              {files.length === 0 ? (
                <div className="guide-empty-line">项目尚未扫描或没有可读文件，请先完成扫描。</div>
              ) : null}
              {files.length > 0 && files.every((f) => f.analyzed === false) ? (
                <div className="guide-empty-line">文件尚未完成分析（伪代码与说明为空），请重新扫描后再生成导览。</div>
              ) : null}
              {!hasKey ? (
                <div className="guide-empty-line">需要先在设置中连接模型（API Key）后才能生成学习路径。</div>
              ) : (
                <>
                  <div className="guide-empty-line">尚未生成学习路径</div>
                  <button className="gd-regen" onClick={onGuideRegenerate} disabled={guideGenerating}>
                    {guideGenerating ? "生成中" : "生成学习路径"}
                  </button>
                  {guideError ? <div className="gd-error">{guideError}</div> : null}
                </>
              )}
            </div>
          ) : (
            <>
              <div className="gd-nav">
                <span className="gd-pos">
                  第 {Math.min(guide.steps.length, Math.max(1, guideIndex + 1))} 步 / 共 {guide.steps.length} 步
                  <span className="gd-progress">
                    {" "}· 已读 {guideRead.length}/{guide.steps.length}
                  </span>
                </span>
                <span className="grow" />
                <button className="gd-nav-btn" onClick={onGuidePrev} disabled={guideIndex <= 0}>
                  上一步
                </button>
                <button
                  className="gd-nav-btn"
                  onClick={onGuideNext}
                  disabled={guideIndex >= guide.steps.length - 1}
                >
                  下一步
                </button>
              </div>
              <div className="guide-scroll">
                {guide.summary ? <div className="gd-summary">{guide.summary}</div> : null}
                {guide.order_reason ? (
                  <div className="gd-order">
                    <div className="gd-order-k">阅读顺序</div>
                    <div className="gd-order-v">{guide.order_reason}</div>
                  </div>
                ) : null}
                {guide.concepts && guide.concepts.length > 0 ? (
                  <div className="gd-concepts">
                    <div className="gd-order-k">读之前先懂</div>
                    {guide.concepts.map((c) => (
                      <div className="gd-concept" key={c}>{c}</div>
                    ))}
                  </div>
                ) : null}
                <div className="gd-steps" role="list" aria-label="学习路径路线图">
                  {guide.steps.map((s, i) => {
                    const on = i === guideIndex;
                    const sf = files.find((x) => x.id === s.file_id) ?? files.find((x) => x.rel_path === s.rel_path);
                    const unanalyzed = !!sf && sf.analyzed === false;
                    const done = guideRead.includes(i);
                    return (
                      <div
                        className={`gd-step ${on ? "on" : ""} ${done ? "done" : ""}`}
                        role="listitem"
                        key={`${s.file_id}-${s.symbol ?? "file"}-${s.line}`}
                      >
                        <span className="gd-node" aria-hidden>
                          {done ? "✓" : i + 1}
                        </span>
                        <div className="gd-card">
                          <button className="gd-step-head" onClick={() => onGuideSelect(i)}>
                            <span className="gd-step-name mono" title={s.rel_path}>
                              {s.file_name}
                            </span>
                            {s.symbol ? (
                              <span className="gd-step-sym mono" title={s.symbol}>
                                {s.symbol}
                              </span>
                            ) : null}
                            <span className="gd-step-line mono">L{s.line}</span>
                          </button>
                          {unanalyzed ? (
                            <div className="gd-step-actions">
                              <span className="gd-unanalyzed">未分析 · 可重新扫描</span>
                            </div>
                          ) : null}
                          {s.role ? <div className="gd-step-role">{s.role}</div> : null}
                          {on ? (
                            <div className="gd-detail">
                              {s.question ? (
                                <div className="gd-field">
                                  <div className="gd-k">读懂</div>
                                  <div className="gd-v">{s.question}</div>
                                </div>
                              ) : null}
                              <div className="gd-field">
                                <div className="gd-k">问题</div>
                                <div className="gd-v">{s.problem || "无"}</div>
                              </div>
                              {s.callers && s.callers.length > 0 ? (
                                <div className="gd-field">
                                  <div className="gd-k">调用</div>
                                  <div className="gd-v mono">{s.callers.join("、")}</div>
                                </div>
                              ) : null}
                              {s.deps && s.deps.length > 0 ? (
                                <div className="gd-field">
                                  <div className="gd-k">依赖</div>
                                  <div className="gd-v mono">{s.deps.join("、")}</div>
                                </div>
                              ) : null}
                              {s.state ? (
                                <div className="gd-field">
                                  <div className="gd-k">状态</div>
                                  <div className="gd-v">{s.state}</div>
                                </div>
                              ) : null}
                              {s.impact ? (
                                <div className="gd-field">
                                  <div className="gd-k">影响</div>
                                  <div className="gd-v">{s.impact}</div>
                                </div>
                              ) : null}
                              {s.concepts && s.concepts.length > 0 ? (
                                <div className="gd-field">
                                  <div className="gd-k">概念</div>
                                  <div className="gd-v">{s.concepts.join("；")}</div>
                                </div>
                              ) : null}
                              <div className="gd-field">
                                <div className="gd-k">写法</div>
                                <div className="gd-v">{s.pattern || "无"}</div>
                              </div>
                              <div className="gd-field">
                                <div className="gd-k">下一步</div>
                                <div className="gd-v">
                                  {s.next || "无"}
                                  {s.reason ? <span className="gd-reason">（{s.reason}）</span> : null}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="gd-step-problem">{s.problem}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="gd-foot">
                  <button className="gd-regen" onClick={onGuideRegenerate} disabled={guideGenerating || !hasKey}>
                    {guideGenerating ? "生成中" : "重新生成"}
                  </button>
                  {onGuideResetProgress && guideRead.length > 0 ? (
                    <button className="gd-regen gd-regen-muted" onClick={onGuideResetProgress}>
                      重置已读进度
                    </button>
                  ) : null}
                  {guideError ? <div className="gd-error">{guideError}</div> : null}
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="side-scroll">
            {showPseudoTree ? (
              <PseudoTree
                pseudo={pseudo}
                selectedNodeId={selectedNodeId}
                collapsed={collapsed}
                onSelectNode={onSelectPseudoNode}
                onToggleCollapse={onToggleCollapse}
              />
            ) : (
              <FileTree
                files={files}
                activeFileId={activeFileId}
                expanded={expanded}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
              />
            )}
          </div>
          <div className="side-bottom">
            {excluded.length > 0 ? (
              <>
                <div className="side-sep" />
                <button className="group-h" onClick={() => setExcludedOpen((v) => !v)}>
                  <span className={`chev ${excludedOpen ? "open" : ""}`}>
                    <Icon name="chevron" className="xs" />
                  </span>
                  排除项
                </button>
                {excludedOpen
                  ? excluded.map((name) => (
                      <div className="grow-row dim" key={name}>
                        {name}
                      </div>
                    ))
                  : null}
              </>
            ) : null}
            <div className="side-sep" />
            <div className="side-links">
              <button className="side-link" onClick={onOpenGlossary}>
                <Icon name="book" className="sm" />
                术语表
              </button>
              <button className="side-link" onClick={onOpenRoadmap}>
                <Icon name="code" className="sm" />
                项目路线图
              </button>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
