import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import type { ContextAttachment, FileContent, FileEntry, PseudoNode, PseudocodeFile } from "../types";
import { kindZh, tidyTitle } from "../utils";
import { AnnotatedReader } from "./AnnotatedReader";
import type { GuideAnchorProps } from "./CodePage";
import { GuideNote } from "./GuideNote";
import { PseudoSwitch } from "./PseudoSwitch";

interface Props {
  file: FileEntry | null;
  content: FileContent | null;
  pseudo: PseudocodeFile | null;
  selectedNodeId: string | null;
  collapsed: Set<string>;
  scrollTo: { nodeId: string | null; token: number } | null;
  initialScrollPseudo: number;
  pseudoLoading: boolean;
  onTogglePseudo: (on: boolean) => void;
  onSelectNode: (id: string | null, scroll?: boolean) => void;
  onToggleCollapse: (id: string) => void;
  onScrollSavePseudo: (top: number) => void;
  onAddContext?: (att: ContextAttachment) => void;
  guide?: GuideAnchorProps | null;
  /** 导览模式锁定伪代码视图：与编辑区伪代码共用同一组件，仅隐藏视图切换开关 */
  lockPseudo?: boolean;
}

export function PseudocodePage({
  file,
  content,
  pseudo,
  selectedNodeId,
  collapsed,
  scrollTo,
  initialScrollPseudo,
  pseudoLoading,
  onTogglePseudo,
  onSelectNode,
  onToggleCollapse,
  onScrollSavePseudo,
  onAddContext,
  guide,
  lockPseudo = false,
}: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [anchorTop, setAnchorTop] = useState<number | null>(null);

  // 伪代码页锚定：找到步骤行范围对应的第一行/第一个方框，说明卡跟随滚动
  useEffect(() => {
    if (!guide || !guide.open) {
      setAnchorTop(null);
      return;
    }
    const root = bodyRef.current;
    if (!root) return;
    const scroll = root.querySelector<HTMLElement>(".annotated-scroll");
    if (!scroll) return;
    const compute = () => {
      const bodyRect = root.getBoundingClientRect();
      const line = Math.max(1, guide.step.line);
      const rows = Array.from(scroll.querySelectorAll<HTMLElement>(".arow-code[data-line], .arow-box"));
      let target: HTMLElement | null = null;
      for (const el of rows) {
        const l = el.dataset.line ? Number(el.dataset.line) : 0;
        if (l && l >= line) {
          target = el;
          break;
        }
      }
      if (!target) target = rows[0] ?? null;
      const raw = target ? target.getBoundingClientRect().top - bodyRect.top + 6 : 12;
      const maxTop = Math.max(8, root.clientHeight - 200);
      setAnchorTop(Math.max(8, Math.min(raw, maxTop)));
    };
    compute();
    const onScroll = () => window.requestAnimationFrame(compute);
    scroll.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(compute);
    ro.observe(root);
    return () => {
      scroll.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [guide, guide?.step.line, guide?.open, pseudo, content, collapsed]);

  const chain = useMemo(() => {
    if (!pseudo) return [];
    const byId = new Map(pseudo.nodes.map((n) => [n.id, n]));
    if (!selectedNodeId) return [];
    const out: PseudoNode[] = [];
    let cur: PseudoNode | undefined = byId.get(selectedNodeId);
    let guard = 0;
    while (cur && cur.kind !== "file" && guard++ < 50) {
      out.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    const labelFor = (n: PseudoNode) =>
      n.kind === "symbol" ? `${kindZh(n.symbol_kind ?? "")} ${n.symbol ?? ""}`.trim() : tidyTitle(n.title);
    return out.map((n) => ({ node: n, label: labelFor(n) }));
  }, [pseudo, selectedNodeId]);

  if (!file) {
    return (
      <div className="pseudo-page">
        <div className="empty-center">未打开文件</div>
      </div>
    );
  }

  const notice = content && (content.sensitive || content.binary) ? content.notice : null;
  const unsupported = Boolean(file.binary || file.sensitive || (content && (content.binary || content.sensitive)));
  const unanalyzed = file.analyzed === false;
  const noNodes = !pseudoLoading && (!pseudo || pseudo.nodes.length === 0);

  return (
    <div className="pseudo-page">
      <div className="pc-viewbar">
        <div className="pc-crumb">
          <button className="pc-crumb-seg" onClick={() => onSelectNode(null, true)}>
            文件 <span className="mono-text">{file.name}</span>
          </button>
          <span className="pc-crumb-sep">·</span>
          <span className="pc-crumb-lang">{file.language}</span>
          {chain.map((seg, i) => (
            <React.Fragment key={seg.node.id}>
              <span className="pc-crumb-sep">›</span>
              <button
                className={`pc-crumb-seg ${i === chain.length - 1 ? "on" : ""}`}
                onClick={() => onSelectNode(seg.node.id, true)}
              >
                {seg.label}
              </button>
            </React.Fragment>
          ))}
        </div>
        <div className="pc-switch-wrap">
          {!lockPseudo ? (
            <PseudoSwitch checked label="编辑区伪代码" onChange={onTogglePseudo} disabled={unsupported} />
          ) : null}
        </div>
      </div>
      <div className="pc-body" ref={bodyRef}>
        {unsupported ? (
          <div className="notice-center">
            <Icon name="lock" />
            <div>{file.binary || content?.binary ? "该文件不支持预览" : notice || "该文件不读取内容"}</div>
            <div className="notice-path mono">{file.rel_path}</div>
          </div>
        ) : unanalyzed ? (
          <div className="empty-center unanalyzed-center">
            <div>未分析</div>
            <div className="empty-sub">该文件尚未完成解析，请重新扫描项目</div>
          </div>
        ) : pseudoLoading && !pseudo ? (
          <div className="empty-center">加载中</div>
        ) : noNodes ? (
          <div className="empty-center">{pseudo?.needs_review ? "讲解待复核，暂无切块" : "尚未生成伪代码"}</div>
        ) : pseudo && content ? (
          <AnnotatedReader
            pseudo={pseudo}
            content={content}
            selectedNodeId={selectedNodeId}
            collapsed={collapsed}
            scrollTo={scrollTo}
            initialScrollTop={initialScrollPseudo}
            onSelectNode={onSelectNode}
            onToggleCollapse={onToggleCollapse}
            onScrollSave={onScrollSavePseudo}
            onAddContext={onAddContext}
            guideRange={
              guide ? { start: guide.step.line, end: Math.max(guide.step.line, guide.step.end_line) } : null
            }
          />
        ) : (
          <div className="empty-center">加载中</div>
        )}
        {guide ? (
          guide.open ? (
            <GuideNote
              step={guide.step}
              index={guide.index}
              total={guide.total}
              readCount={guide.readCount}
              top={anchorTop}
              width={guide.width}
              onWidth={guide.onWidth}
              onClose={guide.onClose}
              onPrev={guide.onPrev}
              onNext={guide.onNext}
              onGotoRel={guide.onGotoRel}
            />
          ) : (
            <button className="guide-note-toggle" onClick={guide.onOpen} title="打开导览说明">
              导览说明
            </button>
          )
        ) : null}
      </div>
    </div>
  );
}
