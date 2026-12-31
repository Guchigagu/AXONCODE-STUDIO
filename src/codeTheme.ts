// 代码区「糖色」主题：直接使用随包分发的开源 VS Code 主题 JSON（MIT）
// 来源：tm-themes（one-light、one-dark-pro、catppuccin-latte、catppuccin-mocha）
// 这里只做两件事：把 VS Code 主题 JSON 转成 Monaco 主题，并派生伪代码阅读区用的分类色板。
import oneLightRaw from "./themes/one-light.json";
import oneDarkRaw from "./themes/one-dark.json";
import catLatteRaw from "./themes/catppuccin-latte.json";
import catMochaRaw from "./themes/catppuccin-mocha.json";

export type CodeThemeId = "one-light" | "one-dark" | "catppuccin-latte" | "catppuccin-mocha";

export interface CodeThemeMeta {
  id: CodeThemeId;
  label: string;
  dark: boolean;
  source: string;
}

export const LIGHT_CODE_THEMES: CodeThemeMeta[] = [
  { id: "one-light", label: "One Light", dark: false, source: "one-light.json" },
  { id: "catppuccin-latte", label: "Catppuccin Latte", dark: false, source: "catppuccin-latte.json" },
];

export const DARK_CODE_THEMES: CodeThemeMeta[] = [
  { id: "one-dark", label: "One Dark", dark: true, source: "one-dark.json" },
  { id: "catppuccin-mocha", label: "Catppuccin Mocha", dark: true, source: "catppuccin-mocha.json" },
];

export const ALL_CODE_THEMES = [...LIGHT_CODE_THEMES, ...DARK_CODE_THEMES];

interface VscodeTokenRule {
  scope?: string | string[];
  settings?: { foreground?: string; fontStyle?: string };
}

interface VscodeTheme {
  colors?: Record<string, string>;
  tokenColors?: VscodeTokenRule[];
}

const THEME_JSON: Record<CodeThemeId, VscodeTheme> = {
  "one-light": oneLightRaw as unknown as VscodeTheme,
  "one-dark": oneDarkRaw as unknown as VscodeTheme,
  "catppuccin-latte": catLatteRaw as unknown as VscodeTheme,
  "catppuccin-mocha": catMochaRaw as unknown as VscodeTheme,
};

export interface MonacoThemeData {
  base: "vs" | "vs-dark";
  inherit: boolean;
  rules: { token: string; foreground?: string; background?: string; fontStyle?: string }[];
  colors: Record<string, string>;
}

type Cat = "k" | "o" | "s" | "r" | "c" | "n" | "t" | "f" | "p" | "a" | "v" | "d" | "e";

const CATS: Cat[] = ["k", "o", "s", "r", "c", "n", "t", "f", "p", "a", "v", "d", "e"];

/** 语言限定后缀：归一化 selector 时剥离，避免某一语言的专属规则覆盖通用类别。 */
const LANG_SEGMENTS = new Set([
  "js", "jsx", "ts", "tsx", "javascript", "typescript", "python", "py", "css", "scss", "sass", "less",
  "java", "rust", "rs", "go", "cs", "cpp", "cxx", "c", "h", "php", "ruby", "rb", "markdown", "md",
  "json", "ini", "yaml", "yml", "toml", "shell", "sh", "bash", "html", "ng", "flow", "elixir", "gdscript",
  "haskell", "unison", "perl", "swift", "kotlin", "scala", "clojure", "graphql", "sql", "latex", "tex",
  "diff", "julia", "lua", "r", "matlab", "objectivec", "objc", "vue", "svelte", "elm", "erlang", "ocaml",
  "fsharp", "dart", "groovy", "hs",
]);

function normalizeSelector(raw: string): { sel: string; specific: boolean } | null {
  const s = raw.trim().toLowerCase();
  if (!s || /\s/.test(s) || /[>+~]/.test(s)) return null;
  const parts = s.split(".");
  let specific = false;
  while (parts.length > 1 && LANG_SEGMENTS.has(parts[parts.length - 1])) {
    parts.pop();
    specific = true;
  }
  if (parts.length >= 2 && parts[parts.length - 1] === "language") {
    parts.pop();
    specific = true;
  }
  return { sel: parts.join("."), specific };
}

/** 每个语法类别的首选 scope（按优先级，归一化后精确匹配）。 */
const CAT_PRIORITY: Record<Cat, string[]> = {
  k: ["keyword", "keyword.control", "storage", "storage.type", "storage.modifier", "keyword.other"],
  o: ["keyword.operator", "keyword.operator.word", "punctuation.accessor", "operator"],
  s: ["string", "string.quoted", "string.template", "string.quoted.double", "string.quoted.single"],
  r: ["string.regexp", "regexp"],
  c: ["comment", "comment.line", "comment.block"],
  n: ["constant.numeric", "constant.language", "constant", "constant.other"],
  t: ["entity.name.type", "entity.name.class", "entity.name.struct", "entity.name.interface", "support.type", "support.class", "meta.type", "type"],
  f: ["entity.name.function", "support.function", "meta.function-call", "variable.function"],
  p: ["variable.parameter", "variable.other.property", "variable.object.property", "support.type.property-name", "meta.property"],
  a: ["entity.other.attribute-name", "meta.decorator", "meta.annotation", "punctuation.decorator"],
  v: ["variable.other.readwrite", "variable", "variable.other", "meta.definition.variable", "identifier"],
  d: ["punctuation", "punctuation.definition", "delimiter"],
  e: ["invalid.illegal", "invalid"],
};

function expandHex(v: string | undefined | null): string | null {
  if (!v) return null;
  let s = v.trim();
  if (!s.startsWith("#")) return null;
  s = s.slice(1);
  if (s.length === 3 || s.length === 4) {
    s = s
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return null;
  return s.toUpperCase();
}

function six(hex: string): string {
  return hex.length >= 6 ? hex.slice(0, 6) : hex;
}

function blend(bgHex: string, fgHex: string, alpha: number): string {
  const b = six(bgHex);
  const f = six(fgHex);
  const out = [0, 2, 4].map((i) => {
    const bv = parseInt(b.slice(i, i + 2), 16);
    const fv = parseInt(f.slice(i, i + 2), 16);
    const v = Math.round(bv + (fv - bv) * alpha);
    return Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0");
  });
  return out.join("").toUpperCase();
}

interface Palette {
  dark: boolean;
  fg: Record<Cat, string>; // 6 位十六进制，不含 #
  style: Record<Cat, string>;
  monaco: MonacoThemeData;
  css: Record<string, string>;
}

function buildPalette(id: CodeThemeId): Palette {
  const meta = ALL_CODE_THEMES.find((t) => t.id === id) ?? LIGHT_CODE_THEMES[0];
  const theme = THEME_JSON[id] ?? THEME_JSON["one-light"];
  const dark = meta.dark;
  const colors = theme.colors ?? {};
  const rawDefault = expandHex(colors["editor.foreground"]) ?? (dark ? "D4D4D4" : "383A42");
  const defaultFg = six(rawDefault) === "000000" ? (dark ? "D4D4D4" : "383A42") : six(rawDefault);

  // 收集所有规则：按归一化 selector 建表（同一 selector 以靠后的规则为准）
  const ruleMap = new Map<string, { fg?: string; style?: string; specific: boolean }>();
  for (const rule of theme.tokenColors ?? []) {
    const rawScopes = Array.isArray(rule.scope) ? rule.scope : rule.scope ? [rule.scope] : [];
    const scopes: { sel: string; specific: boolean }[] = [];
    for (const sc of rawScopes) {
      for (const piece of sc.split(",")) {
        const norm = normalizeSelector(piece);
        if (norm) scopes.push(norm);
      }
    }
    const settings = rule.settings ?? {};
    const ruleFg = expandHex(settings.foreground);
    const ruleStyle = settings.fontStyle ?? "";
    if (!ruleFg && !ruleStyle) continue;
    for (const { sel, specific } of scopes) {
      const prev = ruleMap.get(sel);
      // 通用 selector 优先；只有同为通用或此前只有语言专属规则时才允许覆盖
      if (prev && !prev.specific && specific) continue;
      ruleMap.set(sel, {
        fg: ruleFg ? (six(ruleFg) === "000000" ? defaultFg : six(ruleFg)) : prev?.fg,
        style: ruleStyle || prev?.style,
        specific,
      });
    }
  }

  const fg: Partial<Record<Cat, string>> = {};
  const style: Partial<Record<Cat, string>> = {};
  for (const cat of CATS) {
    const candidates = CAT_PRIORITY[cat];
    for (const sel of candidates) {
      const hit = ruleMap.get(sel);
      if (!hit) continue;
      if (!fg[cat] && hit.fg) fg[cat] = hit.fg;
      if (!style[cat] && hit.style) style[cat] = hit.style;
      if (fg[cat] && hit.fg) break;
    }
  }

  const errColor = colors["editorError.foreground"] ? expandHex(colors["editorError.foreground"]) : null;
  // 非法片段统一使用主题错误色（主题未提供时用低饱和错误红），不跟随语法高亮里的 invalid scope
  delete fg.e;
  const resolved: Record<Cat, string> = {} as Record<Cat, string>;
  const pick = (c: Cat, fallback: string) => {
    const v = fg[c] ?? fallback ?? defaultFg;
    return six(v) === "000000" ? defaultFg : six(v);
  };
  resolved.v = pick("v", defaultFg);
  resolved.p = pick("p", resolved.v);
  resolved.d = pick("d", defaultFg);
  resolved.o = pick("o", defaultFg);
  resolved.k = pick("k", defaultFg);
  resolved.s = pick("s", defaultFg);
  resolved.r = pick("r", resolved.s);
  resolved.c = pick("c", defaultFg);
  resolved.n = pick("n", defaultFg);
  resolved.t = pick("t", defaultFg);
  resolved.f = pick("f", defaultFg);
  resolved.a = pick("a", resolved.p);
  const errFallback = errColor ? six(errColor) : dark ? "F14C4C" : "B3261E";
  resolved.e = pick("e", errFallback);

  const resolvedStyle: Record<Cat, string> = {} as Record<Cat, string>;
  for (const c of CATS) resolvedStyle[c] = style[c] ?? "";

  // ---- Monaco 主题 ----
  const tokenMap: [string, Cat][] = [
    ["keyword", "k"],
    ["keyword.control", "k"],
    ["keyword.other", "k"],
    ["storage", "k"],
    ["storage.type", "k"],
    ["storage.modifier", "k"],
    ["keyword.operator", "o"],
    ["operator", "o"],
    ["string", "s"],
    ["string.quoted", "s"],
    ["string.template", "s"],
    ["attribute.value", "s"],
    ["string.regexp", "r"],
    ["regexp", "r"],
    ["comment", "c"],
    ["comment.line", "c"],
    ["comment.block", "c"],
    ["comment.doc", "c"],
    ["number", "n"],
    ["number.hex", "n"],
    ["number.float", "n"],
    ["constant.numeric", "n"],
    ["constant", "n"],
    ["constant.language", "n"],
    ["type", "t"],
    ["type.identifier", "t"],
    ["entity.name.type", "t"],
    ["entity.name.class", "t"],
    ["class", "t"],
    ["namespace", "t"],
    ["tag", "t"],
    ["predefined", "t"],
    ["function", "f"],
    ["entity.name.function", "f"],
    ["support.function", "f"],
    ["meta.function-call", "f"],
    ["parameter", "p"],
    ["variable.parameter", "p"],
    ["property", "p"],
    ["variable.other.property", "p"],
    ["support.type.property-name", "p"],
    ["annotation", "a"],
    ["decorator", "a"],
    ["attribute", "a"],
    ["attribute.name", "a"],
    ["identifier", "v"],
    ["variable", "v"],
    ["variable.other", "v"],
    ["delimiter", "d"],
    ["delimiter.bracket", "d"],
    ["delimiter.parenthesis", "d"],
    ["delimiter.curly", "d"],
    ["delimiter.square", "d"],
    ["punctuation", "d"],
    ["invalid", "e"],
    ["invalid.illegal", "e"],
  ];
  const rules: MonacoThemeData["rules"] = tokenMap
    .slice()
    .sort((a, b) => a[0].length - b[0].length)
    .map(([token, cat]) => {
      const r: { token: string; foreground: string; fontStyle?: string } = {
        token,
        foreground: resolved[cat],
      };
      if (resolvedStyle[cat]) r.fontStyle = resolvedStyle[cat];
      return r;
    });

  const setColor = (key: string, candidates: (string | undefined)[], fallback: string) => {
    let raw: string | null = null;
    for (const c of candidates) {
      raw = expandHex(c);
      if (raw) break;
    }
    const fb = expandHex(fallback);
    colorsOut[key] = "#" + (raw ?? fb ?? defaultFg);
  };
  const colorsOut: Record<string, string> = {};
  const editorBg = expandHex(colors["editor.background"]) ?? (dark ? "1E1E1E" : "FFFFFF");
  const gutterBg = six(editorBg);
  setColor("editor.background", [colors["editor.background"]], dark ? "#1E1E1E" : "#FFFFFF");
  colorsOut["editor.foreground"] = "#" + defaultFg;
  setColor("editorLineNumber.foreground", [colors["editorLineNumber.foreground"]], dark ? "#858585" : "#B3B3B3");
  setColor(
    "editorLineNumber.activeForeground",
    [colors["editorLineNumber.activeForeground"], colors["editor.foreground"]],
    dark ? "#C6C6C6" : "#383A42",
  );
  setColor("editorCursor.foreground", [colors["editorCursor.foreground"], colors["editor.foreground"]], dark ? "#D4D4D4" : "#383A42");
  setColor("editor.selectionBackground", [colors["editor.selectionBackground"]], dark ? "#264F78" : "#E5E5E6");
  const sel = colorsOut["editor.selectionBackground"];
  colorsOut["editor.inactiveSelectionBackground"] = sel;
  setColor("editor.lineHighlightBackground", [colors["editor.lineHighlightBackground"]], dark ? "#2A2D2E" : "#F5F5F5");
  colorsOut["editor.lineHighlightBorder"] = "#00000000";
  setColor(
    "editorIndentGuide.background1",
    [colors["editorIndentGuide.background1"], colors["editorIndentGuide.background"]],
    dark ? "#404040" : "#E5E5E5",
  );
  setColor(
    "editorIndentGuide.activeBackground1",
    [colors["editorIndentGuide.activeBackground1"], colors["editorIndentGuide.activeBackground"]],
    dark ? "#707070" : "#C8C8C8",
  );
  setColor("editorWhitespace.foreground", [colors["editorWhitespace.foreground"]], dark ? "#3B3B3B" : "#E3E3E3");
  colorsOut["editorGutter.background"] = "#" + gutterBg;
  setColor("editorWidget.background", [colors["editorWidget.background"], colors["editor.background"]], dark ? "#252526" : "#FFFFFF");
  colorsOut["editorWidget.border"] = "#" + blend(gutterBg, defaultFg, 0.12);
  setColor("scrollbarSlider.background", [colors["scrollbarSlider.background"]], dark ? "#FFFFFF1A" : "#00000014");
  setColor("scrollbarSlider.hoverBackground", [colors["scrollbarSlider.hoverBackground"]], dark ? "#FFFFFF2A" : "#00000022");
  colorsOut["editorOverviewRuler.border"] = "#00000000";
  colorsOut["editorError.foreground"] = "#" + resolved.e;

  const monaco: MonacoThemeData = {
    base: dark ? "vs-dark" : "vs",
    inherit: false,
    rules,
    colors: colorsOut,
  };

  // ---- 伪代码阅读区 CSS 变量（与 Monaco 使用同一份主题 JSON 的颜色） ----
  const css: Record<string, string> = {};
  for (const c of CATS) css[`--tk-${c}`] = "#" + resolved[c];
  css["--tk-c-style"] = resolvedStyle.c.includes("italic") ? "italic" : "normal";
  css["--tk-k-style"] = resolvedStyle.k.includes("bold") ? "600" : "normal";
  const codeBg = gutterBg;
  css["--code-bg"] = "#" + codeBg;
  css["--code-fg"] = "#" + defaultFg;
  const ln = expandHex(colors["editorLineNumber.foreground"]) ?? null;
  css["--code-ln"] = "#" + (ln ? six(ln) : blend(codeBg, defaultFg, 0.45));
  css["--inrange"] = "#" + blend(codeBg, defaultFg, 0.045);
  css["--hl-bg"] = "#" + blend(codeBg, defaultFg, 0.11);

  return { dark, fg: resolved, style: resolvedStyle, monaco, css };
}

const paletteCache = new Map<CodeThemeId, Palette>();

export function getCodeThemePalette(id: CodeThemeId): Palette {
  let p = paletteCache.get(id);
  if (!p) {
    p = buildPalette(id);
    paletteCache.set(id, p);
  }
  return p;
}

export function getMonacoThemeData(id: CodeThemeId): MonacoThemeData {
  return getCodeThemePalette(id).monaco;
}

export function isCodeThemeId(v: string | null | undefined): v is CodeThemeId {
  return !!v && ALL_CODE_THEMES.some((t) => t.id === v);
}

export function resolveCodeThemeId(chromeTheme: "light" | "dark" | "gray", lightId?: string, darkId?: string): CodeThemeId {
  if (chromeTheme === "dark") {
    return isCodeThemeId(darkId) && DARK_CODE_THEMES.some((t) => t.id === darkId) ? darkId : "one-dark";
  }
  return isCodeThemeId(lightId) && LIGHT_CODE_THEMES.some((t) => t.id === lightId) ? lightId : "one-light";
}

export function applyCodePalette(id: CodeThemeId) {
  const p = getCodeThemePalette(id);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p.css)) root.style.setProperty(k, v);
  root.setAttribute("data-code-theme", id);
  root.setAttribute("data-code-brightness", p.dark ? "dark" : "light");
}

export const MONACO_CODE_THEME_PREFIX = "axon-code-";

export function monacoThemeNameFor(id: CodeThemeId): string {
  return `${MONACO_CODE_THEME_PREFIX}${id}`;
}
