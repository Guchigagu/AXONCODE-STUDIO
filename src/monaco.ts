import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import { ALL_CODE_THEMES, getMonacoThemeData, monacoThemeNameFor, type CodeThemeId } from "./codeTheme";

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    if (label === "json") return new jsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new cssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};

monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: true,
});
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: true,
});
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
  target: monaco.languages.typescript.ScriptTarget.ES2020,
  allowNonTsExtensions: true,
  jsx: monaco.languages.typescript.JsxEmit.React,
  moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
});

let themesReady = false;

export function ensureMonacoThemes() {
  if (themesReady) return;
  themesReady = true;
  // 从随包分发的 VS Code 主题 JSON 派生 Monaco 主题（One Light / One Dark / Catppuccin Latte / Mocha）
  for (const t of ALL_CODE_THEMES) {
    const data = getMonacoThemeData(t.id);
    monaco.editor.defineTheme(
      monacoThemeNameFor(t.id),
      data as unknown as monaco.editor.IStandaloneThemeData,
    );
  }
}

export function monacoThemeForCode(id: CodeThemeId): string {
  return monacoThemeNameFor(id);
}

export function monacoThemeFor(resolved: "light" | "dark" | "gray", codeTheme?: CodeThemeId): string {
  if (codeTheme) return monacoThemeNameFor(codeTheme);
  return monacoThemeNameFor(resolved === "dark" ? "one-dark" : "one-light");
}

export interface TokenSpan {
  text: string;
  cls: string;
}

function classifyIdentifier(text: string, line: string, offset: number): string {
  const word = text.trim();
  if (!word) return "tk-o";
  const after = line.slice(offset + text.length);
  const before = line.slice(0, offset);
  const nextNon = after.match(/^\s*(.)/)?.[1] ?? "";
  const prevNon = before.match(/(.)\s*$/)?.[1] ?? "";
  if (word.length >= 2 && /^[A-Z][A-Z0-9_]*$/.test(word)) return "tk-a";
  if (/^[A-Z]/.test(word) && /[a-z]/.test(word)) return "tk-t";
  if (nextNon === "(") return "tk-f";
  if (prevNon === ".") return "tk-p";
  return "tk-v";
}

function classifyType(tokenType: string, text: string, line: string, offset: number): string {
  const t = tokenType.toLowerCase();
  if (t.startsWith("comment")) return "tk-c";
  if (t.startsWith("string")) return "tk-s";
  if (t.startsWith("regexp")) return "tk-r";
  if (t.startsWith("keyword")) return "tk-k";
  if (t.startsWith("number")) return "tk-n";
  if (t.startsWith("type") || t.startsWith("class") || t.startsWith("namespace") || t.startsWith("tag")) return "tk-t";
  if (t.startsWith("attribute") || t.startsWith("property")) return "tk-p";
  if (t.startsWith("annotation") || t.startsWith("constant")) return "tk-a";
  if (t.startsWith("operator")) return "tk-o";
  if (t.startsWith("delimiter") || t.startsWith("punctuation")) return "tk-d";
  if (t.startsWith("invalid")) return "tk-e";
  if (t.startsWith("identifier") || t.startsWith("variable")) {
    if (t.startsWith("variable")) return classifyIdentifier(text, line, offset);
    return classifyIdentifier(text, line, offset);
  }
  if (t === "" || t === "source") return classifyIdentifier(text, line, offset);
  return "tk-v";
}

export function tokenizeLines(content: string, monacoLanguage: string): TokenSpan[][] {
  const lines = content.split("\n");
  if (!monacoLanguage || monacoLanguage === "plaintext") {
    return lines.map((line) => [{ text: line, cls: "tk-v" }]);
  }
  let raw: monaco.Token[][] | null = null;
  try {
    raw = monaco.editor.tokenize(content, monacoLanguage);
  } catch {
    raw = null;
  }
  if (!raw || raw.length === 0) {
    return lines.map((line) => [{ text: line, cls: "tk-v" }]);
  }
  return lines.map((lineText, i) => {
    const tokens = raw![i] ?? [];
    if (tokens.length === 0) return [{ text: lineText, cls: "tk-v" }];
    const spans: TokenSpan[] = [];
    for (let j = 0; j < tokens.length; j++) {
      const start = Math.max(0, Math.min(lineText.length, tokens[j].offset));
      const end = j + 1 < tokens.length ? Math.max(start, Math.min(lineText.length, tokens[j + 1].offset)) : lineText.length;
      const piece = lineText.slice(start, end);
      if (!piece) continue;
      spans.push({ text: piece, cls: classifyType(tokens[j].type, piece, lineText, start) });
    }
    return spans.length ? spans : [{ text: lineText, cls: "tk-v" }];
  });
}

export { monaco };
