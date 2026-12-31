import React, { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type { ModelChoice } from "../modelNames";
import type { ContextAttachment, FileDetail, FileEntry, LineNote, PseudocodeFile, Settings } from "../types";
import { ChatPanel, type ChatItem } from "./ChatPanel";
import { FileDetailPanel, NodeDetailPanel } from "./DetailPanel";

interface Props {
  rail: "files" | "guide";
  pseudoOn: boolean;
  activeFile: FileEntry | null;
  pseudo: PseudocodeFile | null;
  selectedNodeId: string | null;
  notes: LineNote[];
  settings: Settings;
  refreshToken: number;
  rightTab: "detail" | "chat";
  onRightTabChange: (tab: "detail" | "chat") => void;
  onSelectNode: (id: string | null, scroll?: boolean) => void;
  onGotoFile: (fileId: string) => void;
  onGotoSymbol: (fileId: string, symbolName: string, line: number) => void;
  onRegenerate: () => Promise<{ ok: boolean; error: string | null }>;
  onOpenSettings: () => void;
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
    attachments?: ContextAttachment[];
    onRemoveAttachment?: (idx: number) => void;
    onGotoContext?: (att: ContextAttachment) => void;
  };
}

export function RightPanel(props: Props) {
  const {
    rail,
    pseudoOn,
    activeFile,
    pseudo,
    selectedNodeId,
    notes,
    settings,
    refreshToken,
    rightTab,
    onRightTabChange,
    onSelectNode,
    onGotoFile,
    onGotoSymbol,
    onRegenerate,
    onOpenSettings,
    chat,
  } = props;
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const resizeRef = useRef<{ startX: number; startW: number; current: number } | null>(null);

  // 右栏宽度可拖拽调整，并记住上次宽度；长文本按栏宽完整换行
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("axon.rightPanelWidth") || 0);
      if (saved >= 320 && saved <= 760) document.documentElement.style.setProperty("--right-w", `${saved}px`);
    } catch {
      /* ignore */
    }
  }, []);
  const onResizeDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const panelEl = (e.currentTarget as HTMLElement).parentElement;
    const startW = panelEl?.getBoundingClientRect().width ?? 400;
    resizeRef.current = { startX: e.clientX, startW, current: startW };
    const move = (ev: MouseEvent) => {
      if (!resizeRef.current) return;
      const w = Math.min(760, Math.max(320, resizeRef.current.startW + (resizeRef.current.startX - ev.clientX)));
      resizeRef.current.current = w;
      document.documentElement.style.setProperty("--right-w", `${w}px`);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const w = resizeRef.current?.current;
      resizeRef.current = null;
      if (w) {
        try {
          localStorage.setItem("axon.rightPanelWidth", String(Math.round(w)));
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  useEffect(() => {
    setRegenError(null);
  }, [activeFile?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!activeFile) {
      setDetail(null);
      setSource(null);
      return;
    }
    setLoading(true);
    setSource(null);
    api
      .getFileDetail(activeFile.id)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    if (!activeFile.sensitive) {
      api
        .readFile(activeFile.id)
        .then((c) => {
          if (!cancelled) setSource(c.content ?? "");
        })
        .catch(() => {
          if (!cancelled) setSource(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [activeFile?.id, refreshToken]);

  const node = selectedNodeId && pseudo ? pseudo.nodes.find((n) => n.id === selectedNodeId) ?? null : null;
  const mergedDetail = detail ? { ...detail, notes_count: notes.length } : null;

  const doRegenerate = async () => {
    setRegenerating(true);
    setRegenError(null);
    try {
      const res = await onRegenerate();
      if (!res.ok) setRegenError(res.error || "模型输出未通过校验，保留静态切块。");
    } catch (e) {
      setRegenError(String(e));
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div className="panel">
      <div className="panel-resizer" onMouseDown={onResizeDown} title="拖动调整右栏宽度" />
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
        {!activeFile ? (
          <div className="empty-center">未打开文件</div>
        ) : (pseudoOn || rail === "guide") && node && pseudo ? (
          <>
            <div className="nd-backbar">
              <button className="nd-back" onClick={() => onSelectNode(null)} title="返回文件详情">
                ← 返回文件详情
              </button>
            </div>
            <NodeDetailPanel
              file={activeFile}
              pseudo={pseudo}
              node={node}
              selectedNodeId={node.id}
              settings={settings}
              regenerating={regenerating}
              regenError={regenError}
              onSelectNode={onSelectNode}
              onGotoFile={onGotoFile}
              onRegenerate={doRegenerate}
              onOpenSettings={onOpenSettings}
            />
          </>
        ) : loading && !mergedDetail ? (
          <div className="empty-center">加载中</div>
        ) : mergedDetail ? (
          <FileDetailPanel
            detail={mergedDetail}
            pseudo={pseudo}
            notes={notes}
            settings={settings}
            source={source}
            onGotoSymbol={onGotoSymbol}
            onGotoFile={onGotoFile}
            onSelectNode={onSelectNode}
          />
        ) : (
          <div className="empty-center">无详情</div>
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
          model={settings.model}
          models={chat.models}
          onModelChange={chat.onModelChange}
          contextText={chat.contextText}
          focusTick={chat.focusTick}
          attachments={chat.attachments}
          onRemoveAttachment={chat.onRemoveAttachment}
          onGotoContext={chat.onGotoContext}
          onOpenSettings={onOpenSettings}
        />
      </div>
    </div>
  );
}
