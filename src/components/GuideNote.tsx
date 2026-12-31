import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import type { GuideStep } from "../types";

export function GuideNote({
  step,
  index,
  total,
  readCount,
  top,
  width,
  onWidth,
  onClose,
  onPrev,
  onNext,
  onGotoRel,
}: {
  step: GuideStep;
  index: number;
  total: number;
  readCount: number;
  top: number | null;
  width: number;
  onWidth: (w: number) => void;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onGotoRel?: (relPath: string) => void;
}) {
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const noteRef = useRef<HTMLElement | null>(null);
  const moveRef = useRef<{ startX: number; startY: number; left: number; top: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(() => {
    try {
      const raw = localStorage.getItem("axon.guideNotePos");
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p?.left === "number" && typeof p?.top === "number") return { left: p.left, top: p.top };
      }
    } catch {
      /* ignore */
    }
    return null;
  });
  // 拖动范围夹在窗口/父容器可视区内；窗口尺寸变化时重新夹取；双击顶部复位到默认位置
  useEffect(() => {
    const onResize = () => {
      setPos((cur) => {
        if (!cur) return cur;
        const parent = noteRef.current?.offsetParent as HTMLElement | null;
        const pr = parent?.getBoundingClientRect();
        const rect = noteRef.current?.getBoundingClientRect();
        const pw = parent?.clientWidth ?? window.innerWidth;
        const ph = parent?.clientHeight ?? window.innerHeight;
        const w = rect?.width ?? width;
        const h = rect?.height ?? 300;
        const maxL = Math.max(4, Math.min(window.innerWidth - (pr?.left ?? 0) - w - 4, pw - w - 4));
        const maxT = Math.max(4, Math.min(window.innerHeight - (pr?.top ?? 0) - h - 4, ph - h - 4));
        const next = { left: Math.min(maxL, Math.max(4, cur.left)), top: Math.min(maxT, Math.max(4, cur.top)) };
        if (Math.abs(next.left - cur.left) < 0.5 && Math.abs(next.top - cur.top) < 0.5) return cur;
        try {
          localStorage.setItem("axon.guideNotePos", JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [width]);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const m = moveRef.current;
      if (!m) return;
      const dx = e.clientX - m.startX;
      const dy = e.clientY - m.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) m.moved = true;
      const parent = noteRef.current?.offsetParent as HTMLElement | null;
      const pr = parent?.getBoundingClientRect();
      const rect = noteRef.current?.getBoundingClientRect();
      const pw = parent?.clientWidth ?? window.innerWidth;
      const ph = parent?.clientHeight ?? window.innerHeight;
      const w = rect?.width ?? width;
      const h = rect?.height ?? 300;
      // 父容器坐标 + 父容器视口偏移都要计入，保证矩形四边始终在窗口内
      const maxL = Math.max(4, Math.min(window.innerWidth - (pr?.left ?? 0) - w - 4, pw - w - 4));
      const maxT = Math.max(4, Math.min(window.innerHeight - (pr?.top ?? 0) - h - 4, ph - h - 4));
      const next = {
        left: Math.min(maxL, Math.max(4, m.left + dx)),
        top: Math.min(maxT, Math.max(4, m.top + dy)),
      };
      setPos(next);
    };
    const onUp = () => {
      const m = moveRef.current;
      if (m) {
        if (m.moved) {
          suppressClickRef.current = true;
          setTimeout(() => (suppressClickRef.current = false), 60);
          setPos((cur) => {
            if (cur) {
              try {
                localStorage.setItem("axon.guideNotePos", JSON.stringify(cur));
              } catch {
                /* ignore */
              }
            }
            return cur;
          });
          document.body.classList.remove("dragging-guide-note");
        }
        moveRef.current = null;
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [width]);
  const onHeadDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const rect = noteRef.current?.getBoundingClientRect();
    const parentRect = (noteRef.current?.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    if (!rect) return;
    const left = pos ? pos.left : rect.left - (parentRect?.left ?? 0);
    const topNow = pos ? pos.top : rect.top - (parentRect?.top ?? 0);
    moveRef.current = { startX: e.clientX, startY: e.clientY, left, top: topNow, moved: false };
    document.body.classList.add("dragging-guide-note");
    e.preventDefault();
  };
  const resetPos = () => {
    setPos(null);
    try {
      localStorage.removeItem("axon.guideNotePos");
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const next = Math.min(560, Math.max(240, dragRef.current.startW + (dragRef.current.startX - e.clientX)));
      onWidth(next);
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.classList.remove("resizing-guide-note");
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [onWidth]);

  const callers = step.callers ?? [];
  const deps = step.deps ?? [];
  const concepts = step.concepts ?? [];
  const lineText = step.line === step.end_line ? `L${step.line}` : `L${step.line}–${step.end_line}`;
  return (
    <aside
      ref={noteRef}
      className="guide-note"
      style={
        pos
          ? { width, left: pos.left, top: pos.top, right: "auto" }
          : { width, top: top == null ? 12 : top }
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      aria-label="导览说明"
    >
      <div
        className="guide-note-resize"
        title="拖动调整说明宽度"
        onMouseDown={(e) => {
          dragRef.current = { startX: e.clientX, startW: width };
          document.body.classList.add("resizing-guide-note");
          e.preventDefault();
        }}
      />
      <div
        className="guide-note-head"
        onMouseDown={onHeadDown}
        onDoubleClick={resetPos}
        title="拖动移动卡片，双击复位"
      >
        <span className="guide-note-step">
          第 {index + 1} / {total} 步
        </span>
        <span className="guide-note-read">已读 {readCount}</span>
        <span className="grow" />
        <button className="guide-note-x" onClick={onClose} title="关闭说明">
          <Icon name="close" className="xs" />
        </button>
      </div>
      <div className="guide-note-title-row">
        <div className="guide-note-file mono">{step.file_name}</div>
        <div className="guide-note-range mono">{lineText}</div>
      </div>
      {step.question ? <div className="guide-note-q">{step.question}</div> : null}
      <div className="guide-note-body">
        <div className="guide-note-sec">
          <div className="guide-note-k">它在整体里做什么</div>
          <div className="guide-note-v">
            {step.role || step.problem || "该文件尚未生成说明。"}
            {step.module ? <span className="guide-note-tag">模块：{step.module}</span> : null}
          </div>
        </div>
        <div className="guide-note-sec">
          <div className="guide-note-k">谁调用它</div>
          <div className="guide-note-v">
            {callers.length > 0 ? (
              <div className="guide-note-links">
                {callers.map((rel) => (
                  <button
                    key={rel}
                    className="guide-note-link mono"
                    disabled={!onGotoRel}
                    onClick={() => onGotoRel?.(rel)}
                    title={rel}
                  >
                    {rel}
                  </button>
                ))}
              </div>
            ) : (
              <span className="guide-note-muted">没有其他文件直接引用它（可从入口文件反向追踪）。</span>
            )}
          </div>
        </div>
        <div className="guide-note-sec">
          <div className="guide-note-k">它依赖谁</div>
          <div className="guide-note-v">
            {deps.length > 0 ? (
              <div className="guide-note-links">
                {deps.map((rel) => (
                  <button
                    key={rel}
                    className="guide-note-link mono"
                    disabled={!onGotoRel}
                    onClick={() => onGotoRel?.(rel)}
                    title={rel}
                  >
                    {rel}
                  </button>
                ))}
              </div>
            ) : (
              <span className="guide-note-muted">没有解析到文件级依赖，主要依赖标准库/运行时。</span>
            )}
          </div>
        </div>
        <div className="guide-note-sec">
          <div className="guide-note-k">关键状态 / 数据结构</div>
          <div className="guide-note-v">{step.state || "暂无显式数据结构信息。"}</div>
        </div>
        <div className="guide-note-sec">
          <div className="guide-note-k">改动会影响什么</div>
          <div className="guide-note-v">{step.impact || "暂无影响面信息。"}</div>
        </div>
        {concepts.length > 0 ? (
          <div className="guide-note-sec">
            <div className="guide-note-k">读之前先懂</div>
            <div className="guide-note-v">
              {concepts.map((c) => (
                <div key={c} className="guide-note-concept">
                  {c}
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <div className="guide-note-sec">
          <div className="guide-note-k">为什么这样写</div>
          <div className="guide-note-v">{step.pattern || "暂无写法说明。"}</div>
        </div>
        <div className="guide-note-sec">
          <div className="guide-note-k">下一步</div>
          <div className="guide-note-v">
            {step.next || "继续看下一步。"}
            {step.reason ? <span className="guide-note-muted">（{step.reason}）</span> : null}
          </div>
        </div>
      </div>
      <div className="guide-note-foot">
        <button className="guide-note-btn" onClick={onPrev} disabled={index <= 0}>
          上一步
        </button>
        <button className="guide-note-btn primary" onClick={onNext} disabled={index >= total - 1}>
          下一步
        </button>
      </div>
    </aside>
  );
}
