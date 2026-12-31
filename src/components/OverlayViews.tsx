import React, { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons";
import type { FileEntry, GlossaryTerm, Roadmap } from "../types";
import { RichText } from "./RichText";

function OverlayShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="ov-backdrop" onMouseDown={onClose}>
      <div className="ov-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="ov-head">
          <span className="ov-title">{title}</span>
          <span className="grow" />
          <button className="ov-x" onClick={onClose} title="关闭">
            <Icon name="close" className="sm" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  term: "术语",
  synonym: "异名同义",
  polysemy: "同名异义",
  acronym: "缩写",
};

export function GlossaryView({
  terms,
  files,
  onClose,
  onJump,
}: {
  terms: GlossaryTerm[];
  files: FileEntry[];
  onClose: () => void;
  onJump: (fileId: string, line: number) => void;
}) {
  const [query, setQuery] = useState("");
  const fileMap = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return terms;
    return terms.filter((t) =>
      `${t.term} ${t.aliases} ${t.meaning}`.toLowerCase().includes(q),
    );
  }, [terms, query]);

  return (
    <OverlayShell title="术语表" onClose={onClose}>
      <div className="ov-search">
        <span className="k">搜索</span>
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="术语、别名或含义"
          spellCheck={false}
        />
      </div>
      <div className="ov-body">
        {list.length === 0 ? (
          <div className="ov-empty">{terms.length === 0 ? "暂无术语" : "无匹配"}</div>
        ) : (
          list.map((t) => {
            const f = t.first_file ? fileMap.get(t.first_file) : undefined;
            const line = Math.max(1, t.first_line || 1);
            return (
              <div className="gl-row" key={t.id}>
                <div className="gl-main">
                  <div className="gl-top">
                    <span className="gl-term mono">{t.term}</span>
                    {t.aliases ? <span className="gl-alias">别名 {t.aliases}</span> : null}
                    <span className="gl-kind">{KIND_LABEL[t.kind] ?? t.kind}</span>
                  </div>
                  <div className="gl-meaning">
                    <RichText text={t.meaning || "无"} />
                  </div>
                </div>
                {f ? (
                  <button
                    className="gl-loc mono"
                    onClick={() => {
                      onJump(f.id, line);
                      onClose();
                    }}
                    title={`${f.rel_path} L${line}`}
                  >
                    {f.rel_path}:{line}
                  </button>
                ) : (
                  <span className="gl-loc dim">无</span>
                )}
              </div>
            );
          })
        )}
      </div>
    </OverlayShell>
  );
}

export function RoadmapView({
  roadmap,
  files,
  onClose,
  onJumpFile,
}: {
  roadmap: Roadmap | null;
  files: FileEntry[];
  onClose: () => void;
  onJumpFile: (fileId: string, line: number) => void;
}) {
  const fileByPath = useMemo(() => new Map(files.map((f) => [f.rel_path, f])), [files]);
  return (
    <OverlayShell title="项目路线图" onClose={onClose}>
      <div className="ov-body">
        {!roadmap ? (
          <div className="ov-empty">尚未生成项目路线图</div>
        ) : (
          <>
            <div className="rm-block">
              <div className="rm-summary">
                <RichText text={roadmap.summary || "无"} />
              </div>
              {roadmap.detail ? (
                <div className="rm-detail">
                  <RichText text={roadmap.detail} />
                </div>
              ) : null}
            </div>
            {roadmap.stages.length > 0 ? (
              <div className="rm-flow-wrap">
                <div className="rm-flow-hint">有向流程：从左侧起点按阶段顺序推进到右侧终点</div>
                <div className="rm-flow" role="list" aria-label="项目路线图阶段流程">
                  <div className="rm-endpoint start" aria-hidden>
                    起点
                  </div>
                  {roadmap.stages.map((s, i) => (
                    <React.Fragment key={`${s.title}-${s.files[0] ?? ""}-${i}`}>
                      <span className="rm-arrow" aria-hidden>
                        <i />
                        <b />
                      </span>
                      <div
                        className={`rm-node ${i === 0 ? "first" : ""} ${
                          i === roadmap.stages.length - 1 ? "last" : ""
                        }`}
                        role="listitem"
                      >
                        <div className="rm-node-head">
                          <span className="rm-node-num mono">{String(i + 1).padStart(2, "0")}</span>
                          <span className="rm-node-title">{s.title}</span>
                        </div>
                        {s.detail ? (
                          <div className="rm-node-detail">
                            <RichText text={s.detail} />
                          </div>
                        ) : null}
                        {s.files.length > 0 ? (
                          <div className="rm-node-files">
                            {s.files.map((rel) => {
                              const f = fileByPath.get(rel);
                              return f ? (
                                <button
                                  key={rel}
                                  className="rm-file mono"
                                  onClick={() => {
                                    onJumpFile(f.id, 1);
                                    onClose();
                                  }}
                                >
                                  {rel}
                                </button>
                              ) : (
                                <span key={rel} className="rm-file dim mono">
                                  {rel}
                                </span>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    </React.Fragment>
                  ))}
                  <span className="rm-arrow" aria-hidden>
                    <i />
                    <b />
                  </span>
                  <div className="rm-endpoint end" aria-hidden>
                    终点
                  </div>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </OverlayShell>
  );
}
