import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type {
  ContextAttachment,
  ExplainResult,
  FileContent,
  FileEntry,
  GuideStep,
  LineNote,
  PseudoNode,
  PseudocodeFile,
} from "../types";
import type { CodeThemeId } from "../codeTheme";
import { copyText, kindZh } from "../utils";
import { CodeEditor, type CodeEditorHandle } from "./CodeEditor";
import { GuideNote } from "./GuideNote";
import { PseudoSwitch } from "./PseudoSwitch";
import { RichText } from "./RichText";

export interface GuideAnchorProps {
  step: GuideStep;
  index: number;
  total: number;
  readCount: number;
  open: boolean;
  width: number;
  onWidth: (w: number) => void;
  onClose: () => void;
  onOpen: () => void;
  onPrev: () => void;
  onNext: () => void;
  onGotoRel?: (relPath: string) => void;
}

interface Props {
  file: FileEntry | null;
  content: FileContent | null;
  pseudo: PseudocodeFile | null;
  notes: LineNote[];
  theme: "light" | "dark" | "gray";
  codeTheme: CodeThemeId;
  fontSize: number;
  lineNumbers: boolean;
  jump: { line: number; token: number } | null;
  onCursorLine: (line: number) => void;
  onOpenSettings: () => void;
  onNotesChange: (notes: LineNote[]) => void;
  onTogglePseudo: () => void;
  onAddContext?: (att: ContextAttachment) => void;
  /** 导览模式：右侧锚定说明卡（可开关、可调宽度） */
  guide?: GuideAnchorProps | null;
}

interface MenuState {
  x: number;
  y: number;
  line: number;
  startLine: number;
  endLine: number;
  symbol: PseudoNode | null;
}

interface CtxMenuItem {
  key: string;
  sep?: boolean;
  base: string;
  icon?: React.ReactNode;
  label?: React.ReactNode;
  onClick?: () => void;
}

interface PopoverState {
  kind: "explain" | "range" | "note";
  line: number;
  startLine: number;
  endLine: number;
  left: number;
  top: number;
  loading?: boolean;
  result?: ExplainResult;
  error?: string;
  seq?: number;
  noteText?: string;
  symbolTitle?: string;
}

const POP_W = 500;

export function CodePage({
  file,
  content,
  pseudo,
  notes,
  theme,
  codeTheme,
  fontSize,
  lineNumbers,
  jump,
  onCursorLine,
  onOpenSettings,
  onNotesChange,
  onTogglePseudo,
  onAddContext,
  guide,
}: Props) {
  const editorRef = useRef<CodeEditorHandle | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [edScrollTop, setEdScrollTop] = useState(0);
  const [anchorTop, setAnchorTop] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [menuIdx, setMenuIdx] = useState(0);
  const [pop, setPop] = useState<PopoverState | null>(null);
  const seqRef = useRef(0);
  const noteTextRef = useRef("");

  useEffect(() => {
    setMenu(null);
    setPop(null);
  }, [file?.id]);

  // 导览说明卡锚定到步骤行范围：随编辑器滚动实时重算纵向位置，夹在代码区可视范围内
  useEffect(() => {
    if (!guide || !guide.open) {
      setAnchorTop(null);
      return;
    }
    const recompute = () => {
      const ed = editorRef.current;
      const body = bodyRef.current;
      if (!ed || !body) return;
      const lineTop = ed.getTopForLine(Math.max(1, guide.step.line));
      const st = ed.getScrollTop();
      const raw = lineTop - st + 8;
      const maxTop = Math.max(8, body.clientHeight - 200);
      setAnchorTop(Math.max(8, Math.min(raw, maxTop)));
    };
    recompute();
    const t = window.setTimeout(recompute, 60);
    return () => window.clearTimeout(t);
  }, [guide, guide?.step.line, guide?.open, edScrollTop, content, file?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
        setPop(null);
      }
    };
    const onDown = () => setMenu(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, []);

  const noteLines = useMemo(() => Array.from(new Set(notes.map((n) => n.line))).sort((a, b) => a - b), [notes]);
  const noteAt = useCallback((line: number) => notes.find((n) => n.line === line) ?? null, [notes]);

  const findSymbolNode = useCallback(
    (line: number): PseudoNode | null => {
      if (!pseudo) return null;
      const syms = pseudo.nodes.filter(
        (n) => n.kind === "symbol" && n.symbol_kind !== "init" && n.start_line <= line && line <= n.end_line,
      );
      if (!syms.length) return null;
      syms.sort((a, b) => a.end_line - a.start_line - (b.end_line - b.start_line) || b.level - a.level);
      return syms[0];
    },
    [pseudo],
  );

  const openMenu = useCallback(
    (line: number, clientX: number, clientY: number, startLine?: number, endLine?: number) => {
      const rect = bodyRef.current?.getBoundingClientRect();
      if (!rect) return;
      const symbol = findSymbolNode(line);
      const s = startLine ?? line;
      const e2 = endLine ?? line;
      const x = Math.min(Math.max(clientX - rect.left, 8), rect.width - 246);
      const y = Math.min(Math.max(clientY - rect.top, 8), rect.height - 236);
      setPop(null);
      setMenuIdx(0);
      setMenu({ x, y, line, startLine: Math.min(s, e2), endLine: Math.max(s, e2), symbol });
    },
    [findSymbolNode],
  );

  const computePopoverPos = useCallback((line: number, anchor?: { x: number; y: number }) => {
    const rect = bodyRef.current?.getBoundingClientRect();
    if (!rect) return { left: 24, top: 24 };
    const ed = editorRef.current;
    const lineTop = ed ? ed.getTopForLine(line) : 0;
    const scrollTop = ed ? ed.getScrollTop() : 0;
    const maxLeft = Math.max(8, rect.width - POP_W - 16);
    const left = anchor ? Math.min(Math.max(anchor.x - rect.left + 14, 16), maxLeft) : Math.min(28, maxLeft);
    const rawTop = anchor ? lineTop - scrollTop - 6 : lineTop - scrollTop - 6;
    const maxTop = Math.max(8, rect.height - 320);
    const top = Math.min(Math.max(rawTop, 10), maxTop);
    return { left, top };
  }, []);

  const runExplain = useCallback(
    async (kind: "explain" | "range", line: number, startLine: number, endLine: number, symbolTitle?: string) => {
      if (!file) return;
      const pos = computePopoverPos(line);
      const seq = ++seqRef.current;
      setPop({
        kind,
        line,
        startLine,
        endLine,
        left: pos.left,
        top: pos.top,
        loading: true,
        symbolTitle,
        seq,
      });
      try {
        const res =
          kind === "explain"
            ? await api.explainLine(file.id, line)
            : await api.explainRange(file.id, startLine, endLine);
        if (seqRef.current !== seq) return;
        setPop((p) => (p && p.seq === seq ? { ...p, loading: false, result: res, error: undefined } : p));
      } catch (e) {
        if (seqRef.current !== seq) return;
        setPop((p) => (p && p.seq === seq ? { ...p, loading: false, error: String(e) } : p));
      }
    },
    [computePopoverPos, file],
  );

  const openNote = useCallback(
    (line: number) => {
      const existing = noteAt(line);
      const pos = computePopoverPos(line);
      noteTextRef.current = existing?.text ?? "";
      setPop({
        kind: "note",
        line,
        startLine: line,
        endLine: line,
        left: pos.left,
        top: pos.top,
        noteText: existing?.text ?? "",
      });
    },
    [computePopoverPos, noteAt],
  );

  const saveNoteForPop = useCallback(async () => {
    if (!file || !pop) return;
    const text = noteTextRef.current;
    try {
      const saved = await api.saveLineNote(
        file.id,
        pop.startLine,
        text,
        pop.result ? pop.result.prompt_tokens + pop.result.completion_tokens : undefined,
        pop.result?.elapsed_ms,
      );
      if (saved) {
        const rest = notes.filter((n) => n.line !== saved.line);
        onNotesChange([...rest, saved].sort((a, b) => a.line - b.line));
      } else {
        onNotesChange(notes.filter((n) => n.line !== pop.startLine));
      }
      if (pop.kind === "note") {
        setPop(null);
      }
    } catch (e) {
      setPop((p) => (p ? { ...p, error: String(e) } : p));
    }
  }, [file, notes, onNotesChange, pop]);

  const saveResultAsNote = useCallback(async () => {
    if (!file || !pop || !pop.result) return;
    try {
      const saved = await api.saveLineNote(
        file.id,
        pop.startLine,
        pop.result.text,
        pop.result.prompt_tokens + pop.result.completion_tokens,
        pop.result.elapsed_ms,
      );
      if (saved) {
        const rest = notes.filter((n) => n.line !== saved.line);
        onNotesChange([...rest, saved].sort((a, b) => a.line - b.line));
      }
    } catch (e) {
      setPop((p) => (p ? { ...p, error: String(e) } : p));
    }
  }, [file, notes, onNotesChange, pop]);

  const guideAnchorRange = useMemo(
    () =>
      guide
        ? { start: guide.step.line, end: Math.max(guide.step.line, guide.step.end_line) }
        : null,
    [guide?.step.line, guide?.step.end_line, guide !== null],
  );
  const visible = Boolean(file && content && !content.sensitive && !content.binary);
  const unsupported = Boolean(file && (file.binary || file.sensitive || (content && (content.binary || content.sensitive))));
  const lineText = (line: number) => content?.content.split("\n")[line - 1] ?? "";

  const headerLine = (() => {
    if (!pop) return "";
    if (pop.startLine === pop.endLine) return `第 ${pop.startLine} 行`;
    return `第 ${pop.startLine}–${pop.endLine} 行`;
  })();
  const headerRange = pop
    ? pop.startLine === pop.endLine
      ? `L${pop.startLine}`
      : `L${pop.startLine}–${pop.endLine}`
    : "";
  const savedNote = pop ? notes.find((n) => n.line === pop.startLine && n.source === "user") : null;

  const buildCtxAtt = (startLine: number, endLine: number): ContextAttachment | null => {
    if (!file || !content) return null;
    const lines = content.content.split("\n");
    const s = Math.max(1, Math.min(startLine, endLine));
    const e2 = Math.max(s, Math.max(startLine, endLine));
    const symbol = findSymbolNode(menu?.line ?? s);
    const chain: string[] = [];
    if (pseudo && symbol) {
      const byId = new Map(pseudo.nodes.map((n) => [n.id, n]));
      let cur = symbol.parent_id ? byId.get(symbol.parent_id) : undefined;
      let guard = 0;
      while (cur && cur.kind !== "file" && guard++ < 50) {
        chain.unshift(cur.title);
        cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
      }
    }
    const symTitle = symbol
      ? `${kindZh(symbol.symbol_kind ?? "")} ${symbol.symbol ?? ""}`.trim() || symbol.title
      : file.name;
    const breadcrumb = [...chain, symTitle].filter(Boolean).join(" › ");
    const snippet = lines.slice(s - 1, e2).join("\n");
    return {
      rel_path: file.rel_path,
      start_line: s,
      end_line: e2,
      title: symTitle,
      breadcrumb,
      mode: "source",
      code: snippet,
    };
  };

  const menuItems: CtxMenuItem[] = [];
  if (menu && file) {
    menuItems.push({
      key: "explain",
      base: "ctx-item primary",
      icon: <Icon name="sparkle" className="sm" />,
      label: (
        <>
          <span className="ctx-label">解释这一行</span>
          <span className="ctx-ai">AI</span>
        </>
      ),
      onClick: () => {
        const line = menu.line;
        setMenu(null);
        runExplain("explain", line, line, line);
      },
    });
    if (menu.symbol) {
      menuItems.push({
        key: "range",
        base: "ctx-item",
        icon: <Icon name="sparkle" className="sm ctx-dim" />,
        label: (
          <>
            <span className="ctx-label">
              解释整个{menu.symbol.symbol_kind === "method" ? "方法" : menu.symbol.symbol_kind === "class" ? "类" : "函数"}
            </span>
            <span className="ctx-meta mono">L{menu.symbol.start_line}–{menu.symbol.end_line}</span>
          </>
        ),
        onClick: () => {
          const sym = menu.symbol!;
          const title = `${kindZh(sym.symbol_kind ?? "")} ${sym.symbol ?? ""}`.trim();
          setMenu(null);
          runExplain("range", sym.start_line, sym.start_line, sym.end_line, title || sym.title);
        },
      });
    } else {
      menuItems.push({
        key: "range",
        base: "ctx-item primary",
        icon: <Icon name="sparkle" className="sm" />,
        label: <span className="ctx-label">解释整段</span>,
        onClick: () => {
          setMenu(null);
          runExplain("range", menu.line, 1, content?.lines ?? 1);
        },
      });
    }
    if (onAddContext) {
      menuItems.push({
        key: "addctx",
        base: "ctx-item",
        icon: <Icon name="chat" className="sm ctx-dim" />,
        label: (
          <>
            <span className="ctx-label">加入对话</span>
            <span className="ctx-meta mono">
              {menu.startLine === menu.endLine ? `L${menu.startLine}` : `L${menu.startLine}–${menu.endLine}`}
            </span>
          </>
        ),
        onClick: () => {
          const att = buildCtxAtt(menu.startLine, menu.endLine);
          setMenu(null);
          if (att) onAddContext(att);
        },
      });
    }
    menuItems.push({ key: "sep1", sep: true, base: "" });
    menuItems.push({
      key: "copy",
      base: "ctx-item",
      icon: <Icon name="copy" className="sm ctx-dim" />,
      label: <span className="ctx-label">复制该行</span>,
      onClick: () => {
        copyText(lineText(menu.line));
        setMenu(null);
      },
    });
    menuItems.push({
      key: "copyref",
      base: "ctx-item",
      icon: <Icon name="external" className="sm ctx-dim" />,
      label: (
        <>
          <span className="ctx-label">复制引用</span>
          <span className="ctx-meta mono">{file.name}:{menu.line}</span>
        </>
      ),
      onClick: () => {
        copyText(`${file.rel_path}:${menu.line}`);
        setMenu(null);
      },
    });
    menuItems.push({ key: "sep2", sep: true, base: "" });
    menuItems.push({
      key: "note",
      base: "ctx-item",
      icon: <Icon name="note" className="sm ctx-dim" />,
      label: <span className="ctx-label">添加笔记</span>,
      onClick: () => {
        const line = menu.line;
        setMenu(null);
        openNote(line);
      },
    });
  }
  const menuItemsRef = useRef<CtxMenuItem[]>([]);
  menuItemsRef.current = menuItems;
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      const acts = menuItemsRef.current.filter((m) => !m.sep);
      if (!acts.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setMenuIdx((i) => (i + (e.key === "ArrowDown" ? 1 : acts.length - 1)) % acts.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        acts[Math.min(menuIdx, acts.length - 1)]?.onClick?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, menuIdx]);

  return (
    <div className="code-page">
      <div className="pc-viewbar code-head">
        <div className="pc-crumb">
          <span className="pc-crumb-seg">
            文件 <span className="mono">{file?.name ?? ""}</span>
          </span>
          {file ? (
            <>
              <span className="pc-crumb-sep">·</span>
              <span className="pc-crumb-lang">{file.language}</span>
            </>
          ) : null}
        </div>
        <div className="pc-switch-wrap">
          <PseudoSwitch
            checked={false}
            label="编辑区伪代码"
            disabled={!file || unsupported}
            onChange={(v) => {
              if (v && !unsupported) onTogglePseudo();
            }}
          />
        </div>
      </div>
      <div className="code-body" ref={bodyRef}>
        {!file && <div className="empty-center">未打开文件</div>}
        {file && !content && <div className="empty-center">加载中</div>}
        {file && content && (content.sensitive || content.binary) && (
          <div className="notice-center">
            <Icon name="lock" />
            <div>{content.binary || file.binary ? "该文件不支持预览" : content.notice || "该文件不读取内容"}</div>
            <div className="notice-path mono">{content.rel_path}</div>
          </div>
        )}
        {file && content && visible && (
          <CodeEditor
            ref={editorRef}
            fileId={file.id}
            relPath={file.rel_path}
            content={content.content}
            language={content.language}
            monacoLanguage={content.monaco_language}
            large={content.large}
            theme={theme}
            codeTheme={codeTheme}
            fontSize={fontSize}
            lineNumbers={lineNumbers}
            noteLines={noteLines}
            onCursorLine={onCursorLine}
            onContextLine={openMenu}
            onScrollTopChange={setEdScrollTop}
            revealLine={jump}
            anchorRange={guideAnchorRange}
          />
        )}

        {guide && file && content && visible ? (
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

        {menu && file && (
          <div
            className="ctx-menu"
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {menuItems.map((it) => {
              if (it.sep) return <div key={it.key} className="ctx-sep" />;
              const ai = menuItems.filter((m) => !m.sep).indexOf(it);
              return (
                <button
                  key={it.key}
                  className={`${it.base}${ai === menuIdx ? " active" : ""}`}
                  onMouseEnter={() => setMenuIdx(ai)}
                  onClick={it.onClick}
                >
                  {it.icon}
                  {it.label}
                </button>
              );
            })}
          </div>
        )}

        {pop && file && (
          <div
            className="line-pop"
            style={{ left: pop.left, top: pop.top, width: POP_W }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="lp-head">
              <span className="lp-title">{headerLine}</span>
              <span className="lp-dot">·</span>
              <span className="lp-line mono">{headerRange}</span>
              <span className="grow" />
              {pop.kind === "note" ? <span className="lp-tag">笔记</span> : null}
              <button className="lp-x" onClick={() => setPop(null)} title="关闭">
                <Icon name="close" className="xs" />
              </button>
            </div>
            <div className="lp-body">
              {pop.kind === "note" ? (
                <textarea
                  className="lp-note-input"
                  autoFocus
                  value={pop.noteText ?? ""}
                  placeholder="写这条笔记"
                  onChange={(e) => {
                    noteTextRef.current = e.target.value;
                    setPop((p) => (p ? { ...p, noteText: e.target.value } : p));
                  }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      saveNoteForPop();
                    }
                  }}
                />
              ) : pop.loading ? (
                <div className="lp-loading">
                  <span className="spinner" />
                  <span>正在生成说明</span>
                </div>
              ) : pop.error ? (
                <div className="lp-error">
                  <div>{pop.error}</div>
                  {/API Key|凭据|密钥/i.test(pop.error) ? (
                    <button
                      className="lp-link"
                      onClick={() => {
                        setPop(null);
                        onOpenSettings();
                      }}
                    >
                      前往设置
                    </button>
                  ) : null}
                </div>
              ) : pop.result ? (
                <RichText text={pop.result.text} className="lp-rich" />
              ) : null}
            </div>
            {pop.kind !== "note" && pop.result && !pop.loading && (
              <div className="lp-meta">
                <span>
                  上下文 L{pop.result.context_start}–{pop.result.context_end}
                  {pop.startLine === pop.endLine
                    ? `（第 ${pop.startLine} 行 + 上下 11 行）`
                    : "（上下各 3 行）"}
                </span>
                <span>
                  <span className="mono">{pop.result.prompt_tokens + pop.result.completion_tokens}</span> tokens ·{" "}
                  <span className="mono">{(pop.result.elapsed_ms / 1000).toFixed(1)}</span> 秒
                </span>
              </div>
            )}
            {pop.kind === "note" ? (
              <div className="lp-actions">
                <button className="lp-act strong" onClick={saveNoteForPop}>
                  保存
                </button>
                <button className="lp-act" onClick={() => setPop(null)}>
                  取消
                </button>
                <span className="grow" />
                <span className="lp-state">Ctrl+Enter</span>
              </div>
            ) : pop.result && !pop.loading ? (
              <div className="lp-actions">
                <button className="lp-act strong" onClick={saveResultAsNote}>
                  保存为笔记
                </button>
                <button
                  className="lp-act"
                  onClick={() => copyText(pop.result?.text ?? "")}
                >
                  复制
                </button>
                <button
                  className="lp-act"
                  onClick={() =>
                    runExplain(
                      pop.kind === "range" ? "range" : "explain",
                      pop.line,
                      pop.startLine,
                      pop.endLine,
                      pop.symbolTitle,
                    )
                  }
                >
                  重新解释
                </button>
                <span className="grow" />
                <span className="lp-state">{savedNote ? "笔记" : "未保存"}</span>
              </div>
            ) : (
              !pop.loading &&
              pop.error && (
                <div className="lp-actions">
                  <button
                    className="lp-act strong"
                    onClick={() =>
                      runExplain(
                        pop.kind === "range" ? "range" : "explain",
                        pop.line,
                        pop.startLine,
                        pop.endLine,
                        pop.symbolTitle,
                      )
                    }
                  >
                    重新解释
                  </button>
                  <span className="grow" />
                </div>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
