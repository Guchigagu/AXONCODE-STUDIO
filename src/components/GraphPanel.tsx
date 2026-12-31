import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type { ModelChoice } from "../modelNames";
import type { ContextAttachment, FileDetail, GraphData } from "../types";
import { RichText } from "./RichText";
import { ChatPanel, type ChatItem } from "./ChatPanel";

interface Props {
  graph: GraphData;
  selectedId: string | null;
  refreshToken: number;
  onSelectFile: (id: string | null) => void;
  onOpenCode: (id: string) => void;
  rightTab: "detail" | "chat";
  onRightTabChange: (tab: "detail" | "chat") => void;
  model: string;
  chat: {
    messages: ChatItem[];
    input: string;
    onInputChange: (v: string) => void;
    onSend: (text?: string) => void;
    sending: boolean;
    sessionCost: number;
    contextText: string;
    focusTick: number;
    models: ModelChoice[];
    onModelChange: (id: string) => void;
    onOpenSettings: () => void;
    attachments?: ContextAttachment[];
    onRemoveAttachment?: (idx: number) => void;
    onGotoContext?: (att: ContextAttachment) => void;
  };
}

export function GraphPanel({
  graph,
  selectedId,
  refreshToken,
  onSelectFile,
  onOpenCode,
  rightTab,
  onRightTabChange,
  model,
  chat,
}: Props) {
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const node = useMemo(() => graph.nodes.find((n) => n.id === selectedId) ?? null, [graph.nodes, selectedId]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const logicLinks = useMemo(() => {
    if (!node) return [];
    return graph.edges
      .filter((e) => e.kind === "logic" && (e.source === node.id || e.target === node.id))
      .map((e) => ({ otherId: e.source === node.id ? e.target : e.source, reason: e.reason || "逻辑交接" }))
      .filter((x) => nodeById.has(x.otherId));
  }, [graph.edges, node, nodeById]);
  useEffect(() => {
    setCopied(false);
  }, [node?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    api
      .getFileDetail(selectedId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, refreshToken]);

  const d = node && detail && detail.file.id === node.id ? detail : null;
  const selfCycle = d && node ? d.cycles.filter((c) => c.includes(node.id)) : [];

  return (
    <div className="panel graph-panel">
      <div className="r-head">
        <div className="r-tabs">
          <button className={`r-tab ${rightTab === "detail" ? "on" : ""}`} onClick={() => onRightTabChange("detail")}>
            <Icon name="detail" />
            详情
          </button>
          <button className={`r-tab ${rightTab === "chat" ? "on" : ""}`} onClick={() => onRightTabChange("chat")}>
            <Icon name="chat" />
            对话
          </button>
        </div>
        <span className="grow" />
      </div>
      <div className="r-pane" style={{ display: rightTab === "detail" ? "flex" : "none" }}>
        {!node ? (
          <div className="empty-center">未选择文件</div>
        ) : (
          <>
      <div className="p-body">
        <div className="nd-crumb">
          <span>模块</span>
          <span className="nd-crumb-sep">›</span>
          <span className="on">{node.module_label}</span>
        </div>
        <div className="nd-head">
          <div className="nd-title">
            <button
              className="nd-path mono"
              title={node.rel_path}
              onClick={() => {
                navigator.clipboard?.writeText(node.rel_path).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                }).catch(() => {});
              }}
            >
              {node.rel_path}
            </button>
          </div>
          <div className="nd-meta">
            <span>{copied ? "已复制路径" : "点击路径复制"}</span>
          </div>
        </div>

        <div className="fields">
          <div className="frow">
            <div className="flabel">作用</div>
            <div className="fval">
              <RichText text={node.summary || "无"} className="fval-text" />
            </div>
          </div>

          <div className="frow">
            <div className="flabel">导出与接口</div>
            <div className="fval">
              {!d ? (
                <div className="fv-empty">{loading ? "加载中" : "无"}</div>
              ) : d.exports.length === 0 ? (
                <div className="fv-empty">无</div>
              ) : (
                <div className="fsubs">
                  {d.exports.map((ex, i) => (
                    <div className="fsub iface-sub" key={`${ex.name}-${i}`}>
                      <span className="fsub-k">{ex.kind === "type" ? "类型" : ex.kind === "class" ? "类" : ex.kind === "default" ? "默认" : "导出"}</span>
                      <div className="fsub-v">
                        <span className="iface-name" title={ex.name}>{ex.name}</span>
                        {ex.signature ? (
                          <div className="iface-sig mono">
                            {ex.signature.replace(/^export\s+(default\s+)?/, "").slice(0, 160)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="frow">
            <div className="flabel">导入</div>
            <div className="fval">
              {!d ? (
                <div className="fv-empty">{loading ? "加载中" : "无"}</div>
              ) : d.imports.length === 0 ? (
                <div className="fv-empty">无</div>
              ) : (
                <div className="fsubs">
                  {d.imports.map((im, i) => {
                    const target = d.imports && im.resolved ? graph.nodes.find((n) => n.rel_path === im.resolved) : undefined;
                    return (
                      <div className="fsub" key={`${im.specifier}-${i}`}>
                        <span className="fsub-k">{im.kind === "type" ? "类型" : "依赖"}</span>
                        <div className="fsub-v">
                          {target ? (
                            <button className="dep-link mono" onClick={() => onSelectFile(target.id)} title={im.resolved ?? ""}>
                              {im.resolved ?? ""}
                            </button>
                          ) : (
                            <span className="dep-text mono">{im.resolved ?? im.specifier}</span>
                          )}
                          {im.names.length > 0 ? <span className="dep-syms">{[...im.names].slice(0, 6).join("、")}</span> : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="frow">
            <div className="flabel">被依赖</div>
            <div className="fval">
              {!d ? (
                <div className="fv-empty">{loading ? "加载中" : "无"}</div>
              ) : d.importers.length === 0 ? (
                <div className="fv-empty">无</div>
              ) : (
                <div className="fsubs">
                  {d.importers.map((imp, i) => {
                    const src = nodeById.get(imp.file_id) ?? graph.nodes.find((n) => n.id === imp.file_id);
                    return (
                      <div className="fsub" key={`${imp.file_id}-${i}`}>
                        <span className="fsub-k">{imp.kind === "type" ? "类型" : "引用"}</span>
                        <div className="fsub-v">
                          {src ? (
                            <button className="dep-link mono" onClick={() => onSelectFile(src.id)} title={src.rel_path}>
                              {src.rel_path}
                            </button>
                          ) : (
                            <span className="dep-text mono">{imp.file_id}</span>
                          )}
                          {imp.symbols.length > 0 ? (
                            <span className="dep-syms">{[...new Set(imp.symbols)].slice(0, 6).join("、")}</span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {logicLinks.length > 0 ? (
            <div className="frow">
              <div className="flabel">关联</div>
              <div className="fval">
                <div className="fsubs">
                  {logicLinks.map((lk, i) => {
                    const other = nodeById.get(lk.otherId)!;
                    return (
                      <div className="fsub" key={`${lk.otherId}-${i}`}>
                        <span className="fsub-k">逻辑</span>
                        <div className="fsub-v">
                          <button className="dep-link mono" onClick={() => onSelectFile(other.id)} title={other.rel_path}>
                            {other.name}
                          </button>
                          <span className="dep-syms">{lk.reason}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          <div className="frow">
            <div className="flabel">循环依赖</div>
            <div className="fval">
              {!d ? (
                <div className="fv-empty">{loading ? "加载中" : "无"}</div>
              ) : selfCycle.length === 0 ? (
                <div className="fv-empty">无</div>
              ) : (
                <div className="fsubs">
                  {selfCycle.map((cycle, i) => (
                    <div className="fsub" key={i}>
                      <span className="fsub-k">环</span>
                      <div className="fsub-v">
                        <span className="cycle-chain mono">
                          {cycle
                            .map((id) => nodeById.get(id)?.name ?? id)
                            .concat(nodeById.get(cycle[0])?.name ?? "")
                            .join(" → ")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="p-foot">
        <div className="p-foot-actions">
          <button className="btn primary p-btn" onClick={() => onOpenCode(node.id)}>
            打开文件
          </button>
        </div>
      </div>
          </>
        )}
      </div>
      <div className="r-pane" style={{ display: rightTab === "chat" ? "flex" : "none" }}>
        <ChatPanel
          messages={chat.messages}
          input={chat.input}
          onInputChange={chat.onInputChange}
          onSend={chat.onSend}
          sending={chat.sending}
          sessionCost={chat.sessionCost}
          model={model}
          models={chat.models}
          onModelChange={chat.onModelChange}
          contextText={chat.contextText}
          focusTick={chat.focusTick}
          onOpenSettings={chat.onOpenSettings}
          attachments={chat.attachments}
          onRemoveAttachment={chat.onRemoveAttachment}
          onGotoContext={chat.onGotoContext}
        />
      </div>
    </div>
  );
}
