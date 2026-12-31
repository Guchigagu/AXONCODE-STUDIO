import React, { useMemo } from "react";
import { Icon } from "../icons";
import type { PseudoNode, PseudocodeFile } from "../types";
import { buildRangeHierarchy, lineRange } from "../utils";
import { TreeChildren } from "./FileTree";

interface Props {
  pseudo: PseudocodeFile | null;
  selectedNodeId: string | null;
  collapsed: Set<string>;
  query: string;
  onToggleCollapse: (id: string) => void;
  onSelectNode: (id: string | null, scroll?: boolean) => void;
  loading?: boolean;
}

const KIND_LABEL: Record<string, string> = {
  function: "函数",
  class: "类",
  method: "方法",
  interface: "接口",
  type: "类型",
  enum: "枚举",
  constant: "常量",
  variable: "变量",
  init: "模块级初始化",
  section: "章节",
};

export function PseudocodeTree({
  pseudo,
  selectedNodeId,
  collapsed,
  query,
  onToggleCollapse,
  onSelectNode,
  loading,
}: Props) {
  const model = useMemo(() => {
    if (!pseudo) return null;
    const included = (n: PseudoNode) => n.kind === "file" || n.annotated;
    const visibleNodes = pseudo.nodes.filter(included);
    const byId = new Map<string, PseudoNode>();
    for (const n of visibleNodes) byId.set(n.id, n);
    const root = pseudo.nodes.find((n) => n.kind === "file") ?? null;
    const totalLines = Math.max(root?.end_line ?? 0, ...visibleNodes.map((n) => n.end_line));
    const useChar = visibleNodes.some((n) => n.char_start != null && n.char_end != null);
    // 不采信模型给的 level/parent_id：按区间包含关系重建层级并做结构断言
    const hier = buildRangeHierarchy(visibleNodes, totalLines, useChar);
    const byParent = new Map<string | null, PseudoNode[]>();
    const parentById = new Map<string, string | null>();
    for (const n of visibleNodes) {
      if (root && n.id === root.id) continue;
      const pid = hier.parentById.get(n.id) ?? root?.id ?? null;
      parentById.set(n.id, pid);
      const arr = byParent.get(pid) ?? [];
      arr.push(n);
      byParent.set(pid, arr);
    }
    byParent.forEach((arr) =>
      arr.sort((a, b) => a.start_line - b.start_line || (a.char_start ?? 0) - (b.char_start ?? 0) || a.order_index - b.order_index),
    );
    const rootChildren = root ? byParent.get(root.id) ?? [] : [];
    const symbolsCount = rootChildren.filter((n) => n.kind === "symbol").length;

    const q = query.trim().toLowerCase();
    const visible = new Set<string>();
    if (q) {
      for (const n of byId.values()) {
        if (n.kind === "file") continue;
        const hay = `${n.title} ${n.symbol ?? ""} ${n.summary ?? ""}`.toLowerCase();
        if (hay.includes(q)) {
          visible.add(n.id);
          let p = parentById.get(n.id) ?? null;
          let guard = 0;
          while (p && guard++ < 100) {
            visible.add(p);
            p = parentById.get(p) ?? null;
          }
        }
      }
    }
    return { byParent, byId, root, rootChildren, symbolsCount, visible, searching: q.length > 0, assert: hier.assert };
  }, [pseudo, query]);

  if (loading && !pseudo) {
    return <div className="tree"><div className="tree-empty">加载中</div></div>;
  }
  if (!pseudo || !model || !model.root) {
    return <div className="tree"><div className="tree-empty">尚未生成伪代码</div></div>;
  }
  const root = model.root;
  const rootOpen = model.searching || !collapsed.has(root.id);
  const rootActive = selectedNodeId === null || selectedNodeId === root.id;

  const renderNode = (node: PseudoNode) => {
    if (model.searching && !model.visible.has(node.id)) return null;
    const kids = model.byParent.get(node.id) ?? [];
    const hasKids = kids.length > 0;
    const open = model.searching || !collapsed.has(node.id);
    const selected = selectedNodeId === node.id;
    const isBlock = node.kind !== "symbol";
    return (
      <div className="tnode" key={node.id}>
        <div
          className={`trow pc-row ${selected ? "sel" : ""} ${isBlock ? "mute" : ""}`}
          onClick={() => onSelectNode(node.id, true)}
        >
          <span
            className={`chev ${hasKids ? "" : "blank"} ${open ? "open" : ""}`}
            onClick={(e) => {
              if (!hasKids) return;
              e.stopPropagation();
              onToggleCollapse(node.id);
            }}
          >
            <Icon name="chevron" />
          </span>
          <span className="nm" title={node.title}>
            {node.title}
          </span>
          {node.symbol ? (
            <span className="sym" title={node.symbol}>
              ({node.symbol})
            </span>
          ) : null}
        </div>
        {selected && node.summary ? <div className="tdesc">{node.summary}</div> : null}
        <div className="tsub">{node.char_start != null && node.char_end != null ? `字符 ${node.char_start}–${node.char_end}` : lineRange(node.start_line, node.end_line)}</div>
        {hasKids && open && (
          <TreeChildren>{kids.map((c) => renderNode(c))}</TreeChildren>
        )}
      </div>
    );
  };

  return (
    <div
      className="tree pc-tree"
      data-assert-crossing={model.assert.crossing}
      data-assert-outofrange={model.assert.outOfRange}
      data-assert-dangling={model.assert.dangling}
      data-assert-uncovered={model.assert.uncovered}
      data-assert-totallines={model.assert.totalLines}
    >
      <div className="tnode">
        <div
          className={`trow pc-row root ${rootActive ? "sel" : ""}`}
          onClick={() => onSelectNode(null, true)}
        >
          <span
            className={`chev ${rootOpen ? "open" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(root.id);
            }}
          >
            <Icon name="chevron" />
          </span>
          <span className="nm file-nm">
            <span className="fn-base">{root.title}</span>
            {pseudo.ext ? <span className="ext">.{pseudo.ext}</span> : null}
          </span>
        </div>
        {pseudo.needs_review ? <div className="tsub root-sub">待复核</div> : null}
        {rootOpen && model.rootChildren.length > 0 && (
          <TreeChildren>{model.rootChildren.map((c) => renderNode(c))}</TreeChildren>
        )}
      </div>
    </div>
  );
}

export { KIND_LABEL };
