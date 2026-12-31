import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { modelDisplayName, type ModelChoice } from "../modelNames";
import type { ContextAttachment } from "../types";
import { RichText } from "./RichText";

export interface ChatItem {
  role: "user" | "assistant";
  content: string;
  error?: boolean;
  attachments?: ContextAttachment[];
  meta?: { tokens: number; elapsedMs: number; costUsd: number; model: string };
}

interface Props {
  messages: ChatItem[];
  input: string;
  onInputChange: (v: string) => void;
  onSend: (text?: string) => void;
  sending: boolean;
  sessionCost: number;
  model: string;
  models: ModelChoice[];
  onModelChange: (id: string) => void;
  contextText: string;
  focusTick: number;
  attachments?: ContextAttachment[];
  onRemoveAttachment?: (idx: number) => void;
  onGotoContext?: (att: ContextAttachment) => void;
  onOpenSettings: () => void;
}

export function ChatPanel({
  messages,
  input,
  onInputChange,
  onSend,
  sending,
  model,
  models,
  onModelChange,
  contextText,
  focusTick,
  attachments = [],
  onRemoveAttachment,
  onGotoContext,
  onOpenSettings,
}: Props) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const modelBoxRef = useRef<HTMLDivElement | null>(null);
  const displayName = modelDisplayName(model);

  useEffect(() => {
    if (!modelOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelBoxRef.current && !modelBoxRef.current.contains(e.target as Node)) setModelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModelOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [modelOpen]);

  const options: ModelChoice[] =
    models.length > 0
      ? models
      : model
        ? [{ id: model, note: "" }]
        : [];

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  useEffect(() => {
    if (focusTick > 0) {
      taRef.current?.focus();
    }
  }, [focusTick]);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const h = Math.min(120, Math.max(22, ta.scrollHeight));
    ta.style.height = `${h}px`;
  }, [input]);

  const send = () => {
    if (sending) return;
    const t = input.trim();
    if (!t && attachments.length === 0) return;
    onSend(t);
  };

  return (
    <div className="chat-panel">
      <div className="ai-ctx">
        <span className="k">上下文</span>
        <span className="sep">·</span>
        <span className="v">{contextText || "项目整体"}</span>
      </div>
      <div className="ai-body" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-line">尚未开始对话</div>
          </div>
        ) : (
          messages.map((m, i) => (
            <div className={`msg ${m.role === "user" ? "user" : "ai"} ${m.error ? "err" : ""}`} key={i}>
              <div className="who">{m.role === "user" ? "你" : "AXONCODE"}</div>
              <div className="text">
                {m.attachments && m.attachments.length > 0 ? (
                  <div className="msg-ctx-list">
                    {m.attachments.map((a, ai) => (
                      <button
                        className="msg-ctx"
                        key={`${a.rel_path}-${a.start_line}-${ai}`}
                        onClick={() => onGotoContext?.(a)}
                        title="跳回该位置"
                      >
                        <span className="msg-ctx-head">
                          {a.rel_path} {a.start_line === a.end_line ? `L${a.start_line}` : `L${a.start_line}–${a.end_line}`}
                          {a.title ? ` · ${a.title}` : ""}
                        </span>
                        <pre className="msg-ctx-code">{a.code.slice(0, 320)}</pre>
                      </button>
                    ))}
                  </div>
                ) : null}
                {m.role === "user" ? (
                  m.content ? <div className="msg-plain">{m.content}</div> : null
                ) : (
                  <RichText text={m.content} />
                )}
                {m.error ? (
                  /API Key|凭据|密钥/i.test(m.content) ? (
                    <button className="lp-link" onClick={onOpenSettings}>
                      前往设置
                    </button>
                  ) : null
                ) : null}
              </div>
              {m.meta ? (
                <div className="meta">
                  <span className="mono">{m.meta.tokens}</span> tokens ·{" "}
                  <span className="mono">{(m.meta.elapsedMs / 1000).toFixed(1)}</span> 秒 ·{" "}
                  <span className="mono">${m.meta.costUsd.toFixed(4)}</span>
                </div>
              ) : null}
            </div>
          ))
        )}
        {sending ? (
          <div className="msg ai">
            <div className="who">AXONCODE</div>
            <div className="text chat-loading">
              <span className="spinner" />
              <span>生成中</span>
            </div>
          </div>
        ) : null}
      </div>
      <div className="ai-compose">
        {attachments.length > 0 ? (
          <div className="ctx-chips">
            {attachments.map((a, i) => (
              <span className="ctx-chip" key={`${a.rel_path}-${a.start_line}-${i}`} title={`${a.rel_path} ${a.start_line}–${a.end_line}`}>
                <span className="mono">
                  {a.rel_path.split("/").pop()} {a.start_line}
                  {a.end_line !== a.start_line ? `–${a.end_line}` : ""}
                </span>
                <button className="ctx-chip-x" onClick={() => onRemoveAttachment?.(i)} title="移除">
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="compose-box">
          <div className="compose-line">
            <textarea
              ref={taRef}
              rows={1}
              value={input}
              placeholder="针对当前文件或符号提问"
              onChange={(e) => onInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button
              className="send-btn"
              onClick={send}
              disabled={sending || (!input.trim() && attachments.length === 0)}
              title="发送"
            >
              <Icon name="send" className="sm" />
            </button>
          </div>
          <div className="compose-hint">
            <span className="grow" />
            <div className={`model-select ${modelOpen ? "open" : ""}`} ref={modelBoxRef}>
              <button
                className="ms-btn"
                onClick={() => setModelOpen((v) => !v)}
                title="切换模型"
                disabled={sending}
              >
                <span className="ms-name">{displayName}</span>
                <Icon name="chevron" className="xs ms-chev" />
              </button>
              {modelOpen ? (
                <div className="ms-menu">
                  {options.map((m) => (
                    <button
                      key={m.id}
                      className={`ms-item ${m.id === model ? "on" : ""}`}
                      onClick={() => {
                        setModelOpen(false);
                        if (m.id !== model) onModelChange(m.id);
                      }}
                    >
                      <span className="ms-item-name">{modelDisplayName(m.id)}</span>
                      {m.note ? <span className="ms-item-note">{m.note}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
