import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import type { FileEntry } from "../types";
import { buildTree, splitExt, type TreeNode } from "../utils";

/**
 * 折叠树子节点容器：整层只渲染「一条」竖线元素（不是每个子节点各画一段），
 * 长度在布局后按实际渲染高度量测：从第一个子节点行顶部到最后一个子节点行中线；
 * 折叠/展开或换行导致高度变化时重新量测，行间无缝隙（单一 1px 元素贯穿）。
 */
export function TreeChildren({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const kids = Array.from(el.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains("tnode"),
      );
      if (!kids.length) {
        setHeight(0);
        return;
      }
      const first = kids[0];
      const last = kids[kids.length - 1];
      const row = (last.querySelector<HTMLElement>(":scope > .trow") ?? last).getBoundingClientRect();
      const top = first.getBoundingClientRect().top;
      // 到最后一个子节点行中线（箭头中心）为止；按实际渲染行高计算
      const bottom = row.top + row.height / 2;
      setHeight(Math.max(0, Math.round((bottom - top) * 100) / 100));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) {
      if (c instanceof HTMLElement) ro.observe(c);
    }
    return () => ro.disconnect();
  }, [children]);
  return (
    <div className="tchildren" ref={ref}>
      <span
        className="tree-line-single"
        aria-hidden="true"
        style={height == null ? undefined : { height: `${height}px` }}
      />
      {children}
    </div>
  );
}

interface Props {
  files: FileEntry[];
  activeFileId: string | null;
  expanded: Set<string>;
  onToggleDir: (path: string) => void;
  onOpenFile: (file: FileEntry) => void;
}

export function FileTree({ files, activeFileId, expanded, onToggleDir, onOpenFile }: Props) {
  const tree = useMemo(() => buildTree(files), [files]);
  return (
    <div className="tree file-tree">
      {tree.map((node) => (
        <FileNode
          key={node.path}
          node={node}
          depth={0}
          activeFileId={activeFileId}
          expanded={expanded}
          onToggleDir={onToggleDir}
          onOpenFile={onOpenFile}
        />
      ))}
      {tree.length === 0 ? <div className="tree-empty">无文件</div> : null}
    </div>
  );
}

function FileNode({
  node,
  depth,
  activeFileId,
  expanded,
  onToggleDir,
  onOpenFile,
}: {
  node: TreeNode;
  depth: number;
  activeFileId: string | null;
  expanded: Set<string>;
  onToggleDir: (path: string) => void;
  onOpenFile: (file: FileEntry) => void;
}) {
  if (node.isDir) {
    const open = expanded.has(node.path);
    return (
      <div className="tnode">
        <div className={`trow ${open ? "open" : ""}`} onClick={() => onToggleDir(node.path)}>
          <span className="chev">
            <Icon name="chevron" />
          </span>
          <span className="nm dir">{node.name}</span>
        </div>
        {open && node.children.length > 0 && (
          <TreeChildren>
            {node.children.map((c) => (
              <FileNode
                key={c.path}
                node={c}
                depth={depth + 1}
                activeFileId={activeFileId}
                expanded={expanded}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
              />
            ))}
          </TreeChildren>
        )}
      </div>
    );
  }
  const f = node.file!;
  const { base, ext } = splitExt(node.name);
  return (
    <div className="tnode">
      <div
        className={`trow file ${activeFileId === f.id ? "active" : ""} ${f.sensitive ? "sensitive" : ""}`}
        onClick={() => onOpenFile(f)}
        title={f.rel_path}
      >
        <span className="chev blank" />
        <span className="nm file-nm">
          <span className="fn-base">{base}</span>
          {ext ? <span className="ext">{ext}</span> : null}
        </span>
        {f.analyzed === false ? <span className="tree-unanalyzed">未分析</span> : null}
      </div>
    </div>
  );
}
