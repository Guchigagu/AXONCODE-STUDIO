import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ensureMonacoThemes, monaco, monacoThemeForCode } from "../monaco";
import type { CodeThemeId } from "../codeTheme";
import { cssFont } from "../utils";

export interface CodeEditorHandle {
  revealLine: (line: number) => void;
  getTopForLine: (line: number) => number;
  getScrollTop: () => number;
}

interface Props {
  fileId: string;
  relPath: string;
  content: string;
  language: string;
  monacoLanguage: string;
  large: boolean;
  theme: "light" | "dark" | "gray";
  codeTheme: CodeThemeId;
  fontSize: number;
  lineNumbers: boolean;
  noteLines?: number[];
  onCursorLine?: (line: number) => void;
  onContextLine?: (line: number, clientX: number, clientY: number, startLine?: number, endLine?: number) => void;
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
  revealLine?: { line: number; token: number } | null;
  /** 当前导览步骤锚定的行范围：整行高亮，随步骤切换 */
  anchorRange?: { start: number; end: number } | null;
}

let activeEditors = 0;
let editorSeq = 0;

export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(props, ref) {
  const instanceId = useRef(++editorSeq);
  const {
    fileId,
    relPath,
    content,
    monacoLanguage,
    large,
    codeTheme,
    fontSize,
    lineNumbers,
    noteLines,
    onCursorLine,
    onContextLine,
    initialScrollTop,
    onScrollTopChange,
    revealLine,
    anchorRange,
  } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const decoRef = useRef<string[]>([]);
  const guideDecoRef = useRef<string[]>([]);
  const cbRef = useRef({ onCursorLine, onContextLine, onScrollTopChange });
  cbRef.current = { onCursorLine, onContextLine, onScrollTopChange };
  const suppressScrollRef = useRef(false);
  const lastFileRef = useRef<string>("");
  const [highlightLarge, setHighlightLarge] = useState(false);
  /** 把指定行滚动到编辑区视野的 fraction 位置（导览：1/3 处） */
  const scrollLineToFraction = (line: number, fraction: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    const top = ed.getTopForLineNumber(Math.max(1, line));
    const h = ed.getLayoutInfo().height || ed.getDomNode()?.clientHeight || 600;
    ed.setScrollPosition({ scrollTop: Math.max(0, top - h * fraction) });
  };

  useEffect(() => {
    ensureMonacoThemes();
    if (!containerRef.current) return;
    activeEditors += 1;
    const editor = monaco.editor.create(containerRef.current, {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      contextmenu: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: false,
      cursorBlinking: "smooth",
      cursorWidth: 1,
      renderLineHighlight: "line",
      renderLineHighlightOnlyWhenFocus: false,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      glyphMargin: true,
      folding: true,
      showFoldingControls: "mouseover",
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 8,
      padding: { top: 8, bottom: 24 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      wordWrap: "off",
      fontFamily: cssFont("--font-mono"),
      fontSize,
      lineHeight: Math.round(fontSize * 1.65),
      fontLigatures: false,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
      // 代码区不画任何缩进引导线 / 括号引导线：只保留文字与背景
      guides: {
        indentation: false,
        bracketPairs: false,
        bracketPairsHorizontal: false,
        highlightActiveIndentation: false,
        highlightActiveBracketPair: false,
      },
      bracketPairColorization: { enabled: false },
      fixedOverflowWidgets: true,
    });
    editorRef.current = editor;
    monaco.editor.setTheme(monacoThemeForCode(codeTheme));

    const sub1 = editor.onDidChangeCursorPosition((e) => {
      cbRef.current.onCursorLine?.(e.position.lineNumber);
    });
    const sub2 = editor.onMouseDown((e) => {
      const line = e.target.position?.lineNumber;
      if (e.event.rightButton && line) {
        let s = line;
        let e2 = line;
        const sel = editor.getSelection();
        if (sel && !sel.isEmpty() && line >= sel.startLineNumber && line <= sel.endLineNumber) {
          s = Math.min(sel.startLineNumber, sel.endLineNumber);
          e2 = Math.max(sel.startLineNumber, sel.endLineNumber);
        }
        cbRef.current.onContextLine?.(line, e.event.posx, e.event.posy, s, e2);
      } else if (line) {
        cbRef.current.onCursorLine?.(line);
      }
    });
    const sub3 = editor.onDidScrollChange(() => {
      if (suppressScrollRef.current) return;
      cbRef.current.onScrollTopChange?.(editor.getScrollTop());
    });
    const dom = editor.getDomNode();
    const prevent = (ev: Event) => ev.preventDefault();
    dom?.addEventListener("contextmenu", prevent);

    return () => {
      activeEditors -= 1;
      dom?.removeEventListener("contextmenu", prevent);
      sub1.dispose();
      sub2.dispose();
      sub3.dispose();
      editor.dispose();
      editorRef.current = null;
      if (modelRef.current) {
        modelRef.current.dispose();
        modelRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // theme
  useEffect(() => {
    ensureMonacoThemes();
    monaco.editor.setTheme(monacoThemeForCode(codeTheme));
  }, [codeTheme]);

  // options
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.updateOptions({
      fontSize,
      lineHeight: Math.round(fontSize * 1.65),
      lineNumbers: lineNumbers ? "on" : "off",
    });
  }, [fontSize, lineNumbers]);

  // reset highlight on file change
  useEffect(() => {
    if (lastFileRef.current !== fileId) {
      lastFileRef.current = fileId;
      setHighlightLarge(false);
    }
  }, [fileId]);

  // model
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const lang = large && !highlightLarge ? "plaintext" : monacoLanguage || "plaintext";
    // 每个编辑器实例使用独立 URI，避免热重载或快速切换文件时与旧模型冲突
    let uri: monaco.Uri;
    try {
      uri = monaco.Uri.parse(`file:///axoncode/${instanceId.current}/${encodeURI(relPath)}`);
    } catch {
      uri = monaco.Uri.parse(`file:///axoncode/${instanceId.current}/file-${encodeURIComponent(fileId)}`);
    }
    const old = modelRef.current;
    const existing = monaco.editor.getModel(uri);
    if (existing && existing !== old) {
      existing.dispose();
    }
    const model = monaco.editor.createModel(content, lang, uri);
    modelRef.current = model;
    decoRef.current = [];
    ed.setModel(model);
    if (initialScrollTop && initialScrollTop > 0) {
      suppressScrollRef.current = true;
      ed.setScrollPosition({ scrollTop: initialScrollTop });
      window.setTimeout(() => {
        suppressScrollRef.current = false;
      }, 60);
    }
    if (old) old.dispose();
    return () => {
      // model disposed on next change / unmount
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, content, relPath, monacoLanguage, large, highlightLarge]);

  // note decorations
  useEffect(() => {
    const ed = editorRef.current;
    const model = modelRef.current;
    if (!ed || !model) return;
    const decos: monaco.editor.IModelDeltaDecoration[] = (noteLines ?? []).map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: false,
        glyphMarginClassName: "note-glyph",
        glyphMarginHoverMessage: { value: "行级笔记" },
      },
    }));
    try {
      decoRef.current = ed.deltaDecorations(decoRef.current, decos);
    } catch {
      /* ignore */
    }
  }, [noteLines, content, fileId]);

  // 导览步骤锚定范围：整段高亮 + 左侧标记，并把步骤起始行滚到视野 1/3 处
  useEffect(() => {
    const ed = editorRef.current;
    const model = modelRef.current;
    if (!ed || !model) return;
    const decos: monaco.editor.IModelDeltaDecoration[] = [];
    if (anchorRange) {
      const start = Math.max(1, Math.min(anchorRange.start, anchorRange.end));
      const end = Math.max(anchorRange.start, anchorRange.end);
      let last = Math.min(model.getLineCount(), Math.max(start, end));
      if (last < start) last = start;
      decos.push({
        range: new monaco.Range(start, 1, last, 1),
        options: {
          isWholeLine: true,
          className: "guide-range-hl",
          linesDecorationsClassName: "guide-range-mark",
        },
      });
    }
    try {
      guideDecoRef.current = ed.deltaDecorations(guideDecoRef.current, decos);
    } catch {
      /* ignore */
    }
    if (anchorRange) {
      const start = Math.max(1, Math.min(anchorRange.start, anchorRange.end));
      const raf = requestAnimationFrame(() => {
        try {
          scrollLineToFraction(start, 1 / 3);
        } catch {
          /* ignore */
        }
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [anchorRange, content, fileId]);

  // reveal line：导览步骤范围内时同样滚到 1/3 处，其余情况居中
  useEffect(() => {
    if (!revealLine) return;
    const ed = editorRef.current;
    if (!ed) return;
    const line = Math.max(1, revealLine.line);
    try {
      if (anchorRange && line >= Math.min(anchorRange.start, anchorRange.end) && line <= Math.max(anchorRange.start, anchorRange.end)) {
        scrollLineToFraction(line, 1 / 3);
      } else {
        ed.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
      }
      ed.setPosition({ lineNumber: line, column: 1 });
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealLine]);


  useImperativeHandle(ref, () => ({
    revealLine: (line: number) => {
      const ed = editorRef.current;
      if (!ed) return;
      ed.revealLineInCenter(Math.max(1, line), monaco.editor.ScrollType.Immediate);
    },
    getTopForLine: (line: number) => {
      const ed = editorRef.current;
      if (!ed) return 0;
      return ed.getTopForLineNumber(Math.max(1, line));
    },
    getScrollTop: () => editorRef.current?.getScrollTop() ?? 0,
  }));

  const showBanner = large && !highlightLarge;

  return (
    <div className="code-editor-wrap">
      {showBanner && (
        <div className="large-banner">
          <span>大文件：已关闭语法高亮，仍可正常阅读代码</span>
          <button className="large-banner-btn" onClick={() => setHighlightLarge(true)}>
            仍然高亮
          </button>
        </div>
      )}
      <div className="code-editor" ref={containerRef} />
    </div>
  );
});
