import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { Rail } from "./components/Rail";
import { Sidebar } from "./components/Sidebar";
import { PlainTitleBar, TitleBar } from "./components/TitleBar";
import { ProjectPicker, Wizard } from "./components/Wizard";
import { CodePage, type GuideAnchorProps } from "./components/CodePage";
import { PseudocodePage } from "./components/PseudocodePage";
import { GraphView } from "./components/GraphView";
import { GraphPanel } from "./components/GraphPanel";
import { RightPanel } from "./components/RightPanel";
import { SettingsView } from "./components/SettingsView";
import { ScanModal } from "./components/ScanModal";
import { GlossaryView, RoadmapView } from "./components/OverlayViews";
import type { ChatItem } from "./components/ChatPanel";
import { Icon } from "./icons";
import { applyCodePalette, resolveCodeThemeId } from "./codeTheme";
import { modelDisplayName, recallSessionModel, rememberSessionModel, type ModelChoice } from "./modelNames";
import type {
  ChatContext,
  ChatMessage,
  ContextAttachment,
  FileContent,
  FileEntry,
  GlossaryTerm,
  GraphData,
  Guide,
  LineNote,
  ModelCatalog,
  ProjectSnapshot,
  ProviderPreset,
  PseudocodeFile,
  Rail as RailKind,
  Roadmap,
  ScanProgress,
  Settings,
  VerifyResult,
} from "./types";
import { isVerifySuccess, networkVerifyResult, normalizeVerifyResult, verifyFailureText } from "./verify";
import {
  fileNameOf,
  loadRecentProjects,
  loadUiMap,
  rememberRecentProject,
  removeRecentProject,
  saveUiMap,
  type FileUiState,
  type RecentProject,
  type UiMap,
} from "./utils";

const EMPTY_GRAPH: GraphData = { nodes: [], edges: [], groups: [], cycles: [] };

const EMPTY_SCAN: ScanProgress = {
  running: false,
  paused: false,
  phase: "",
  done: 0,
  total: 0,
  ai_done: 0,
  ai_total: 0,
  current_file: null,
  message: "",
  error: null,
};

const GRAPH_TAB_ID = "__graph__";
const PHASE_LABEL: Record<string, string> = {
  inventory: "读取文件树",
  parse: "解析代码",
  graph: "计算依赖",
  ai: "生成伪代码与关系",
  write: "写入结果",
  done: "完成",
  error: "扫描中断",
  cancelled: "已取消",
};

function initExpanded(files: FileEntry[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const parts = f.rel_path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (i <= 2) out.add(parts.slice(0, i).join("/"));
    }
  }
  return out;
}

export function App() {
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState("");
  const [providers, setProviders] = useState<ProviderPreset[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;
  const [hasKey, setHasKey] = useState(false);
  const [authOk, setAuthOk] = useState<boolean | null>(null);
  const [bootVerify, setBootVerify] = useState<VerifyResult | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const models = useMemo<ModelChoice[]>(
    () =>
      catalog
        ? catalog.models.map((m) => ({
            id: m.id,
            context_length: m.context_length,
            note: m.manual ? "手动" : "",
          }))
        : [],
    [catalog],
  );

  const [projectRoot, setProjectRoot] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("");
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => loadRecentProjects());
  useEffect(() => {
    if (!projectRoot) return;
    setRecentProjects(rememberRecentProject(projectRoot, projectName || fileNameOf(projectRoot)));
  }, [projectRoot, projectName]);
  const projectRootRef = useRef<string | null>(null);
  projectRootRef.current = projectRoot;
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [, setScanned] = useState(false);
  const [scan, setScan] = useState<ScanProgress>(EMPTY_SCAN);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const scanRef = useRef<ScanProgress>(EMPTY_SCAN);
  scanRef.current = scan;
  const scanActionRef = useRef(false);
  const scanCancelRef = useRef(false);

  const [rail, setRail] = useState<RailKind>("files");
  const railRef = useRef<RailKind>(rail);
  railRef.current = rail;
  const prevRailRef = useRef<RailKind>("files");
  useEffect(() => {
    if (rail !== "settings") prevRailRef.current = rail;
  }, [rail]);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [vw, setVw] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1600));
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [rightTab, setRightTab] = useState<"detail" | "chat">("detail");

  const [tabs, setTabs] = useState<string[]>([]);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; fileId: string } | null>(null);
  const tabsBarRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const [tabThumb, setTabThumb] = useState({ show: false, left: 8, width: 0, can: false });
  const tabHoverRef = useRef(false);
  const tabHideTimerRef = useRef<number | null>(null);
  const tabDragRef = useRef<{ x: number; start: number } | null>(null);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const activeFileIdRef = useRef<string | null>(null);
  activeFileIdRef.current = activeFileId;
  const activeFileRef = useRef<string | null>(null);
  activeFileRef.current = activeFileId;
  const filesRef = useRef<FileEntry[]>([]);
  filesRef.current = files;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [contents, setContents] = useState<Record<string, FileContent>>({});
  const [pseudos, setPseudos] = useState<Record<string, PseudocodeFile | null>>({});
  const pseudosRef = useRef<Record<string, PseudocodeFile | null>>({});
  pseudosRef.current = pseudos;
  const [pseudoLoading, setPseudoLoading] = useState(false);
  const [notes, setNotes] = useState<LineNote[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const selectedNodeRef = useRef<string | null>(null);
  selectedNodeRef.current = selectedNodeId;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const collapsedRef = useRef<Set<string>>(new Set());
  collapsedRef.current = collapsed;
  const [pcView, setPcView] = useState<"pseudo" | "source">("pseudo");
  const pcViewRef = useRef<"pseudo" | "source">("pseudo");
  pcViewRef.current = pcView;
  const [scrollTo, setScrollTo] = useState<{ nodeId: string | null; token: number } | null>(null);
  const [codeJump, setCodeJump] = useState<{ line: number; token: number } | null>(null);
  const [cursorLine, setCursorLine] = useState<number | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [graphRefresh, setGraphRefresh] = useState(0);
  const [graphData, setGraphData] = useState<GraphData>(EMPTY_GRAPH);
  const [graphSelectedId, setGraphSelectedId] = useState<string | null>(null);
  const [roadmap, setRoadmap] = useState<Roadmap | null>(null);
  const [guide, setGuide] = useState<Guide | null>(null);
  const guideRef = useRef<Guide | null>(null);
  guideRef.current = guide;
  const [guideIndex, setGuideIndex] = useState(0);
  const guideIndexRef = useRef(0);
  guideIndexRef.current = guideIndex;
  const [guideGenerating, setGuideGenerating] = useState(false);
  const [guideError, setGuideError] = useState("");
  const guideAppliedRef = useRef<number>(-1);
  const [guideRead, setGuideRead] = useState<number[]>([]);
  const [guideNoteOpen, setGuideNoteOpen] = useState(true);
  const [guideNoteWidth, setGuideNoteWidth] = useState(340);
  const guideProgressReadyRef = useRef<string | null>(null);
  const [glossary, setGlossary] = useState<GlossaryTerm[]>([]);
  const [overlay, setOverlay] = useState<"glossary" | "roadmap" | null>(null);



  const [chatMessages, setChatMessages] = useState<ChatItem[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [pendingCtx, setPendingCtx] = useState<ContextAttachment[]>([]);
  const pendingCtxRef = useRef<ContextAttachment[]>([]);
  pendingCtxRef.current = pendingCtx;
  const setPendingCtxBoth = useCallback((next: ContextAttachment[]) => {
    pendingCtxRef.current = next;
    setPendingCtx(next);
  }, []);
  const [lineNotesOn, setLineNotesOn] = useState(true);
  const [ctxNotice, setCtxNotice] = useState("");
  const ctxNoticeTimer = useRef<number | null>(null);
  const contentRef = useRef<FileContent | null>(null);
  const [chatSending, setChatSending] = useState(false);
  const [chatCost, setChatCost] = useState(0);
  const [chatFocusTick, setChatFocusTick] = useState(0);

  const [systemDark, setSystemDark] = useState<boolean>(() => {
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  });

  const uiRef = useRef<UiMap>(loadUiMap());
  const pendingSelectRef = useRef<{ fileId: string; nodeId: string | null; scroll: boolean } | null>(null);
  const scrollSeq = useRef(0);
  const jumpSeq = useRef(0);
  const lastPhaseRef = useRef("");
  const saveSettingsTimer = useRef<number | null>(null);

  const themeMode = settings?.theme ?? "system";
  const resolvedTheme: "light" | "dark" | "gray" =
    themeMode === "system" ? (systemDark ? "dark" : "light") : themeMode === "dark" ? "dark" : themeMode === "gray" ? "gray" : "light";

  const codeThemeId = resolveCodeThemeId(
    resolvedTheme,
    settings?.code_theme_light,
    settings?.code_theme_dark,
  );

  useEffect(() => {
    applyCodePalette(codeThemeId);
  }, [codeThemeId]);

  const activeFile = useMemo(
    () => (activeFileId ? files.find((f) => f.id === activeFileId) ?? null : null),
    [files, activeFileId],
  );
  const activePseudo = activeFileId ? pseudos[activeFileId] ?? null : null;
  const content = activeFileId ? contents[activeFileId] ?? null : null;
  contentRef.current = content;
  const selectedNode = selectedNodeId && activePseudo ? activePseudo.nodes.find((n) => n.id === selectedNodeId) ?? null : null;

  const sessionKey = useMemo(() => {
    return `${projectRoot ?? "global"}|${settings?.provider ?? ""}`;
  }, [projectRoot, settings?.provider]);

  // theme + motion
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolvedTheme);
    document.documentElement.classList.toggle("reduce-motion", Boolean(settings?.reduce_motion));
  }, [resolvedTheme, settings?.reduce_motion]);

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const fn = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);

  const loadCatalog = useCallback(async (providerId?: string, refresh = false) => {
    try {
      const c = await api.getModelCatalog(providerId, refresh);
      setCatalog(c);
    } catch {
      /* ignore */
    }
  }, []);

  const loadRoadmap = useCallback(async () => {
    try {
      const rm = await api.getRoadmap();
      setRoadmap(rm);
    } catch {
      setRoadmap(null);
    }
  }, []);

  const loadGuide = useCallback(async () => {
    try {
      const g = await api.getGuide();
      setGuide(g);
      guideRef.current = g;
      guideAppliedRef.current = -1;
    } catch {
      setGuide(null);
    }
  }, []);

  // 导览阅读进度与说明卡偏好：按项目持久化，重开项目自动续读
  useEffect(() => {
    if (!projectRoot) {
      guideProgressReadyRef.current = null;
      return;
    }
    try {
      const raw = localStorage.getItem(`axoncode.guide.${projectRoot}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { index?: number; read?: number[] };
        const idx = typeof parsed.index === "number" && parsed.index >= 0 ? Math.floor(parsed.index) : 0;
        const read = Array.isArray(parsed.read) ? parsed.read.filter((n) => typeof n === "number") : [];
        setGuideIndex(idx);
        setGuideRead(read);
      } else {
        setGuideIndex(0);
        setGuideRead([]);
      }
    } catch {
      setGuideIndex(0);
      setGuideRead([]);
    }
    try {
      const pref = localStorage.getItem("axoncode.guide.note");
      if (pref) {
        const p = JSON.parse(pref) as { open?: boolean; width?: number };
        if (typeof p.open === "boolean") setGuideNoteOpen(p.open);
        if (typeof p.width === "number") setGuideNoteWidth(Math.min(560, Math.max(240, p.width)));
      }
    } catch {
      /* ignore */
    }
    guideProgressReadyRef.current = projectRoot;
  }, [projectRoot]);

  useEffect(() => {
    if (!projectRoot || guideProgressReadyRef.current !== projectRoot) return;
    try {
      localStorage.setItem(
        `axoncode.guide.${projectRoot}`,
        JSON.stringify({ index: guideIndex, read: guideRead }),
      );
    } catch {
      /* ignore */
    }
  }, [projectRoot, guideIndex, guideRead]);

  useEffect(() => {
    try {
      localStorage.setItem("axoncode.guide.note", JSON.stringify({ open: guideNoteOpen, width: guideNoteWidth }));
    } catch {
      /* ignore */
    }
  }, [guideNoteOpen, guideNoteWidth]);

  const reloadFiles = useCallback(async () => {
    try {
      const fl = await api.getFiles();
      setFiles(fl.files);
      setExcluded(fl.excluded);
      setScanned(fl.scanned);
    } catch {
      /* ignore */
    }
  }, []);

  // boot：本地无有效 Key 或真实校验未通过 → 直接进向导，不渲染主界面骨架
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [provs, st, snap, status] = await Promise.all([
          api.getProviders(),
          api.getSettings(),
          api.getSnapshot(),
          api.getScanStatus(),
        ]);
        if (cancelled) return;
        setProviders(provs);
        setSettings(st);
        setScan(status ?? EMPTY_SCAN);
        setRail("files");
        let localKey = false;
        try {
          localKey = await api.hasApiKey(st.provider);
        } catch {
          localKey = false;
        }
        let verified = false;
        let failRes: VerifyResult | null = null;
        if (localKey) {
          try {
            const raw = await api.verifyProvider({
              provider: st.provider,
              baseUrl: st.base_url || undefined,
              model: st.model || undefined,
              timeoutSecs: Math.min(st.timeout_secs || 120, 20),
              proxy: st.proxy || undefined,
            });
            if (cancelled) return;
            const res = normalizeVerifyResult(raw);
            if (isVerifySuccess(res)) verified = true;
            else failRes = res;
          } catch (e) {
            if (cancelled) return;
            failRes = networkVerifyResult(e);
          }
        }
        setHasKey(localKey && verified);
        setAuthOk(verified);
        setBootVerify(failRes);
        if (!verified) {
          // 直接进入向导第一页；不加载项目数据、不启动扫描
          setBooted(true);
          return;
        }
        if (snap.root) {
          setProjectRoot(snap.root);
          setProjectName(snap.name ?? fileNameOf(snap.root));
          setFiles(snap.files);
          setExcluded(snap.excluded);
          setScanned(snap.scanned);
          setExpanded(initExpanded(snap.files));
        }
        if (st.default_view === "pseudocode") {
          setPcView("pseudo");
          pcViewRef.current = "pseudo";
        }
        setBooted(true);
        loadCatalog(st.provider, false);
        if (st.onboarding_done) {
          api.getRoadmap().then((rm) => setRoadmap(rm)).catch(() => {});
          if (snap.root) loadGuide();
        }
        if (snap.root && st.onboarding_done && !snap.scanned && !status?.running) {
          setScanModalOpen(true);
          api.startScan(snap.root).catch(() => {});
        }
      } catch (e) {
        if (!cancelled) {
          setBootError(String(e));
          setBooted(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCatalog]);

  // 标签栏横向滚动：隐藏原生滚动条，滚轮横向滚动 + 底边细滑块（绝对定位，不参与布局）
  const measureTabsThumb = useCallback(() => {
    const el = tabsScrollRef.current;
    const bar = tabsBarRef.current;
    if (!el || !bar) return { can: false, left: 8, width: 0 };
    const cw = el.clientWidth;
    const sw = el.scrollWidth;
    const can = sw > cw + 1 && cw > 0;
    if (!can) return { can: false, left: 8, width: 0 };
    const track = Math.max(1, bar.clientWidth - 16);
    const width = Math.max(40, Math.min(track, (cw / sw) * track));
    const maxScroll = sw - cw;
    const ratio = maxScroll > 0 ? el.scrollLeft / maxScroll : 0;
    const left = 8 + ratio * (track - width);
    return { can: true, left, width };
  }, []);

  const syncTabsThumb = useCallback(
    (showOverride?: boolean) => {
      const m = measureTabsThumb();
      setTabThumb((prev) => ({
        ...m,
        show: m.can && (showOverride !== undefined ? showOverride : prev.show),
      }));
    },
    [measureTabsThumb],
  );

  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    syncTabsThumb(tabHoverRef.current);
    const onScroll = () => {
      syncTabsThumb(true);
      if (tabHideTimerRef.current) window.clearTimeout(tabHideTimerRef.current);
      tabHideTimerRef.current = window.setTimeout(() => {
        tabHideTimerRef.current = null;
        if (!tabHoverRef.current) syncTabsThumb(false);
      }, 1200);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => syncTabsThumb(tabHoverRef.current));
    ro.observe(el);
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!delta) return;
      e.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      ro.disconnect();
      if (tabHideTimerRef.current) {
        window.clearTimeout(tabHideTimerRef.current);
        tabHideTimerRef.current = null;
      }
    };
  }, [tabs, rail, vw, syncTabsThumb]);

  // listen scan progress
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<ScanProgress>("scan-progress", (ev) => {
      if (disposed) return;
      const payload = ev.payload;
      setScan(payload);
      if (payload.running) setScanModalOpen(true);
      if (payload.phase === "cancelled") setScanModalOpen(false);
      if (payload.phase === "error" && !payload.running) setScanModalOpen(true);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // handle scan phase transitions
  useEffect(() => {
    const phase = scan.phase;
    if (!phase) return;
    if (phase === lastPhaseRef.current) return;
    lastPhaseRef.current = phase;
    if (phase === "graph" || phase === "ai") {
      reloadFiles();
    }
    if (phase === "cancelled") {
      // 取消后立即刷新文件状态：已完成文件保留，未完成文件显示「未分析」
      reloadFiles();
    }
    if (phase === "done") {
      reloadFiles();
      setRefreshToken((t) => t + 1);
      setGraphRefresh((t) => t + 1);
      loadRoadmap();
      loadGuide();
    }
  }, [scan.phase, reloadFiles, loadRoadmap, loadGuide]);

  // restore model remembered for this project session
  useEffect(() => {
    if (!settings || !projectRoot) return;
    const recalled = recallSessionModel(`${projectRoot}|${settings.provider}`);
    if (recalled && recalled !== settings.model) {
      const next = { ...settings, model: recalled };
      setSettings(next);
      api.updateSettings(next).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRoot, settings?.provider]);

  // key presence
  useEffect(() => {
    if (!settings) return;
    let cancelled = false;
    api
      .hasApiKey(settings.provider)
      .then((v) => {
        if (!cancelled) setHasKey(v);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [settings?.provider, refreshToken]);

  // 大文件（内容块 > 200）首次打开默认折叠二级分组；折叠状态写入 per-file UI 状态，
  // 切换或关闭标签后再次打开不会退化为一次性渲染全部块。返回本次新增的折叠 id（无变化返回 null）。
  const applyDefaultGroups = useCallback((fid: string, p: PseudocodeFile | null): string[] | null => {
    if (!p || p.nodes.length <= 200) return null;
    const st = uiRef.current[fid] ?? {};
    if (st.collapsed !== undefined) return null;
    const gids = p.nodes.filter((n) => n.kind === "group").map((n) => n.id);
    if (gids.length === 0) return null;
    uiRef.current[fid] = { ...st, collapsed: gids };
    saveUiMap(uiRef.current);
    return gids;
  }, []);

  // active file -> load content + pseudocode
  useEffect(() => {
    if (!activeFileId) {
      setNotes([]);
      return;
    }
    const fid = activeFileId;
    let cancelled = false;
    if (pseudosRef.current[fid] === undefined) setPseudoLoading(true);
    Promise.all([api.readFile(fid), api.getPseudocode(fid)])
      .then(([c, p]) => {
        if (cancelled) return;
        setContents((prev) => ({ ...prev, [fid]: c }));
        setPseudos((prev) => ({ ...prev, [fid]: p }));
        setNotes(p?.notes ?? []);
        const gids = applyDefaultGroups(fid, p);
        if (gids && activeFileIdRef.current === fid) setCollapsed(new Set(gids));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPseudoLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeFileId, refreshToken]);

  // per-file UI state on file switch
  useEffect(() => {
    if (!activeFileId) {
      setSelectedNodeId(null);
      setCollapsed(new Set());
      return;
    }
    const st = uiRef.current[activeFileId] ?? {};
    setCollapsed(new Set(st.collapsed ?? []));
    setPcView(st.pcView ?? pcViewRef.current);
    setCursorLine(null);
    const pending = pendingSelectRef.current;
    if (pending && pending.fileId === activeFileId) {
      pendingSelectRef.current = null;
      setSelectedNodeId(pending.nodeId);
      if (pending.nodeId && pending.scroll) {
        setScrollTo({ nodeId: pending.nodeId, token: ++scrollSeq.current });
      }
    } else {
      setSelectedNodeId(null);
    }
  }, [activeFileId]);

  const updateUi = useCallback((fileId: string, patch: Partial<FileUiState>) => {
    uiRef.current[fileId] = { ...(uiRef.current[fileId] ?? {}), ...patch };
    saveUiMap(uiRef.current);
  }, []);

  const expandAncestors = useCallback((relPath: string) => {
    const parts = relPath.split("/");
    if (parts.length <= 1) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join("/"));
      return next;
    });
  }, []);

  const openFileById = useCallback(
    (fileId: string, opts?: { line?: number; railSwitch?: RailKind }) => {
      const f = files.find((x) => x.id === fileId);
      if (!f) return;
      setTabs((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]));
      setActiveFileId(f.id);
      expandAncestors(f.rel_path);
      if (opts?.line) setCodeJump({ line: opts.line, token: ++jumpSeq.current });
      if (opts?.railSwitch) setRail(opts.railSwitch);
    },
    [files, expandAncestors],
  );

  const openFile = useCallback(
    (f: FileEntry) => {
      openFileById(f.id);
      if (railRef.current === "graph") setRail("files");
    },
    [openFileById],
  );

  const closeTabsByIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const closing = new Set(ids);
      const curTabs = tabs;
      const activeId = railRef.current === "graph" ? GRAPH_TAB_ID : activeFileIdRef.current;
      const nextTabs = curTabs.filter((id) => !closing.has(id));
      setTabs(nextTabs);
      let dirty = false;
      for (const id of ids) {
        if (id !== GRAPH_TAB_ID && uiRef.current[id]) {
          delete uiRef.current[id];
          dirty = true;
        }
      }
      if (dirty) saveUiMap(uiRef.current);
      if (activeId && closing.has(activeId)) {
        const idx = curTabs.indexOf(activeId);
        let pick: string | null = null;
        for (let j = idx + 1; j < curTabs.length; j++) {
          if (!closing.has(curTabs[j])) {
            pick = curTabs[j];
            break;
          }
        }
        if (!pick) {
          for (let j = idx - 1; j >= 0; j--) {
            if (!closing.has(curTabs[j])) {
              pick = curTabs[j];
              break;
            }
          }
        }
        if (pick === GRAPH_TAB_ID) {
          setRail("graph");
        } else {
          setActiveFileId(pick);
          if (railRef.current === "graph") setRail("files");
        }
        if (!pick) {
          setActiveFileId(null);
          if (railRef.current === "graph") setRail("files");
          setSelectedNodeId(null);
          setCollapsed(new Set());
        }
      }
    },
    [tabs],
  );

  const closeTab = useCallback(
    (fileId: string) => closeTabsByIds([fileId]),
    [closeTabsByIds],
  );

  const closeOtherTabs = useCallback(
    (fileId: string) => closeTabsByIds(tabs.filter((id) => id !== fileId)),
    [closeTabsByIds, tabs],
  );

  const closeRightTabs = useCallback(
    (fileId: string) => {
      const idx = tabs.indexOf(fileId);
      if (idx < 0) return;
      closeTabsByIds(tabs.slice(idx + 1));
    },
    [closeTabsByIds, tabs],
  );

  const closeAllTabs = useCallback(() => closeTabsByIds([...tabs]), [closeTabsByIds, tabs]);

  const selectNode = useCallback(
    (id: string | null, scroll?: boolean) => {
      setSelectedNodeId(id);
      if (id && scroll !== false && activeFileIdRef.current) {
        if (pcViewRef.current === "source") {
          const pseudo = pseudosRef.current[activeFileIdRef.current];
          const node = pseudo?.nodes.find((n) => n.id === id);
          if (node) setCodeJump({ line: node.start_line, token: ++jumpSeq.current });
        } else {
          setScrollTo({ nodeId: id, token: ++scrollSeq.current });
        }
      }
    },
    [],
  );

  const selectPseudoNodeFromTree = useCallback(
    (id: string) => {
      const fid = activeFileIdRef.current;
      if (id && fid) {
        const pseudo = pseudosRef.current[fid];
        if (pseudo) {
          const byId = new Map(pseudo.nodes.map((n) => [n.id, n]));
          const ancestors: string[] = [];
          let p = byId.get(id)?.parent_id ?? null;
          let guard = 0;
          while (p && guard++ < 100) {
            if (byId.get(p)?.kind !== "file") ancestors.push(p);
            p = byId.get(p)?.parent_id ?? null;
          }
          if (ancestors.length > 0) {
            setCollapsed((prev) => {
              const next = new Set(prev);
              let changed = false;
              for (const a of ancestors) {
                if (next.delete(a)) changed = true;
              }
              if (changed) updateUi(fid, { collapsed: Array.from(next) });
              return changed ? next : prev;
            });
          }
        }
      }
      selectNode(id, true);
    },
    [selectNode, updateUi],
  );

  const toggleCollapse = useCallback(
    (id: string) => {
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        if (activeFileIdRef.current) updateUi(activeFileIdRef.current, { collapsed: Array.from(next) });
        return next;
      });
    },
    [updateUi],
  );

  const changeView = useCallback(
    (view: "pseudo" | "source") => {
      setPcView(view);
      if (activeFileIdRef.current) updateUi(activeFileIdRef.current, { pcView: view });
    },
    [updateUi],
  );

  const selectAndScroll = useCallback(
    (nodeId: string | null, scroll = true) => {
      if (activeFileIdRef.current) {
        updateUi(activeFileIdRef.current, { pcView: "pseudo" });
        setPcView("pseudo");
      }
      selectNode(nodeId, scroll);
    },
    [selectNode, updateUi],
  );

  const gotoFileSymbol = useCallback(
    async (fileId: string, symbolName: string, line: number) => {
      const f = files.find((x) => x.id === fileId);
      if (!f) return;
      setTabs((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]));
      setActiveFileId(f.id);
      expandAncestors(f.rel_path);
      setRail("files");
      let pseudo = pseudosRef.current[fileId];
      if (pseudo === undefined) {
        try {
          pseudo = await api.getPseudocode(fileId);
          setPseudos((prev) => ({ ...prev, [fileId]: pseudo ?? null }));
        } catch {
          pseudo = null;
        }
      }
      const node =
        pseudo?.nodes.find((n) => n.kind === "symbol" && n.symbol === symbolName) ??
        pseudo?.nodes.find((n) => n.kind !== "file" && n.start_line <= line && line <= n.end_line) ??
        null;
      updateUi(fileId, { pcView: "pseudo" });
      setCollapsed(
        (() => {
          const st = uiRef.current[fileId] ?? {};
          return new Set(st.collapsed ?? []);
        })(),
      );
      pendingSelectRef.current = { fileId, nodeId: node?.id ?? null, scroll: Boolean(node) };
      if (activeFileIdRef.current === fileId) {
        pendingSelectRef.current = null;
        setPcView("pseudo");
        setSelectedNodeId(node?.id ?? null);
        if (node) setScrollTo({ nodeId: node.id, token: ++scrollSeq.current });
      }
    },
    [files, expandAncestors, updateUi],
  );

  const regenerate = useCallback(async (): Promise<{ ok: boolean; error: string | null }> => {
    const fid = activeFileIdRef.current;
    if (!fid) return { ok: false, error: "未打开文件。" };
    try {
      const res = await api.generatePseudocode(fid, true);
      setPseudos((prev) => ({ ...prev, [fid]: res.pseudocode }));
      if (activeFileIdRef.current === fid) {
        setNotes(res.pseudocode.notes ?? []);
        const gids = applyDefaultGroups(fid, res.pseudocode);
        if (gids) setCollapsed(new Set(gids));
      }
      setRefreshToken((t) => t + 1);
      setGraphRefresh((t) => t + 1);
      return { ok: res.ok, error: res.error };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }, []);

  const handleNotesChange = useCallback((list: LineNote[]) => {
    setNotes(list);
    const fid = activeFileIdRef.current;
    if (fid) {
      setPseudos((prev) => {
        const p = prev[fid];
        return p ? { ...prev, [fid]: { ...p, notes: list } } : prev;
      });
    }
  }, []);

  // settings changes (debounced persist)
  const changeSettings = useCallback(
    (next: Settings) => {
      const prevProvider = settingsRef.current?.provider;
      setSettings(next);
      if (prevProvider !== next.provider) {
        api.hasApiKey(next.provider).then((v) => setHasKey(v)).catch(() => setHasKey(false));
        loadCatalog(next.provider, true);
      }
      if (saveSettingsTimer.current) window.clearTimeout(saveSettingsTimer.current);
      saveSettingsTimer.current = window.setTimeout(() => {
        api.updateSettings(next).catch(() => {});
      }, 280);
    },
    [loadCatalog],
  );

  const changeModel = useCallback(
    async (id: string) => {
      const cur = settingsRef.current;
      if (!cur) return;
      try {
        const next = await api.setCurrentModel(cur.provider, id);
        setSettings(next);
        settingsRef.current = next;
        rememberSessionModel(sessionKey, id);
        loadCatalog(next.provider, false);
      } catch {
        /* ignore */
      }
    },
    [loadCatalog, sessionKey],
  );

  const syncSettingsAndCatalog = useCallback(
    async (provider?: string, refresh = false) => {
      try {
        const st = await api.getSettings();
        setSettings(st);
        settingsRef.current = st;
        api.hasApiKey(st.provider).then((v) => setHasKey(v)).catch(() => {});
      } catch {
        /* ignore */
      }
      await loadCatalog(provider, refresh);
    },
    [loadCatalog],
  );

  const setModelAsCurrent = useCallback(
    async (provider: string, id: string) => {
      const cur = settingsRef.current;
      if (cur && cur.provider !== provider) {
        // 切换服务商前必须有可用 Key，否则会把应用带入无 Key 状态
        const has = await api.hasApiKey(provider).catch(() => false);
        if (!has) throw new Error("该服务商尚未配置 API Key，请先在该服务商下保存并校验 Key。");
      }
      const next = await api.setCurrentModel(provider, id);
      setSettings(next);
      settingsRef.current = next;
      setHasKey(true);
      setAuthOk(true);
      await loadCatalog(next.provider, false);
    },
    [loadCatalog],
  );

  const removeModelEntry = useCallback(
    async (provider: string, id: string) => {
      const next = await api.removeModel(provider, id);
      setSettings(next);
      settingsRef.current = next;
      await loadCatalog(next.provider, false);
    },
    [loadCatalog],
  );

  const refreshProjectData = useCallback(async () => {
    try {
      const snap: ProjectSnapshot = await api.getSnapshot();
      if (snap.root) {
        setProjectRoot(snap.root);
        setProjectName(snap.name ?? fileNameOf(snap.root));
        setFiles(snap.files);
        setExcluded(snap.excluded);
        setScanned(snap.scanned);
      }
      setRefreshToken((t) => t + 1);
      setGraphRefresh((t) => t + 1);
      loadRoadmap();
    } catch {
      /* ignore */
    }
  }, [loadRoadmap]);

  const applyProjectSnapshot = useCallback(
    async (snap: ProjectSnapshot, rootFallback?: string) => {
      const root = snap.root ?? rootFallback ?? null;
      setProjectRoot(root);
      setProjectName(snap.name ?? fileNameOf(root));
      setFiles(snap.files);
      setExcluded(snap.excluded);
      setScanned(snap.scanned);
      setExpanded(initExpanded(snap.files));
      setTabs([]);
      setActiveFileId(null);
      setContents({});
      setPseudos({});
      setNotes([]);
      setSelectedNodeId(null);
      setCollapsed(new Set());
      setGraphData(EMPTY_GRAPH);
      setGraphSelectedId(null);
      setRoadmap(null);
      setGuide(null);
      guideRef.current = null;
      guideAppliedRef.current = -1;
      setGuideIndex(0);
      setGuideGenerating(false);
      setGuideError("");
      setChatMessages([]);
      setChatInput("");
      setChatCost(0);
      setRail("files");
      setSidebarOpen(true);
      setCursorLine(null);
      lastPhaseRef.current = "";
      if (root) {
        const prov = settingsRef.current?.provider ?? "";
        const recalled = recallSessionModel(`${root}|${prov}`);
        if (recalled && settingsRef.current && recalled !== settingsRef.current.model) {
          const next = { ...settingsRef.current, model: recalled };
          setSettings(next);
          settingsRef.current = next;
          api.updateSettings(next).catch(() => {});
        }
      }
    },
    [],
  );

  const openProjectByRoot = useCallback(
    async (root: string) => {
      setBootError("");
      try {
        const snap = await api.openProject(root);
        await applyProjectSnapshot(snap, root);
        const canonicalRoot = snap.root ?? root;
        if (!snap.scanned) {
          await api.startScan(canonicalRoot);
        } else {
          setRefreshToken((t) => t + 1);
          setGraphRefresh((t) => t + 1);
          loadRoadmap();
          loadGuide();
        }
      } catch (e) {
        setBootError(String(e));
      }
    },
    [applyProjectSnapshot, loadRoadmap, loadGuide],
  );

  const pickAndOpenProject = useCallback(async () => {
    try {
      const res = await open({ directory: true, multiple: false, title: "选择项目文件夹" });
      if (typeof res === "string") await openProjectByRoot(res);
    } catch (e) {
      setBootError(String(e));
    }
  }, [openProjectByRoot]);

  const updateApiKey = useCallback(
    async (newKey: string) => {
      const cur = settingsRef.current;
      if (!cur) throw new Error("配置尚未加载。");
      const key = newKey.trim();
      if (!key) throw new Error("API Key 不能为空。");
      const raw = await api.verifyProvider({
        provider: cur.provider,
        apiKey: key,
        baseUrl: cur.base_url || undefined,
        model: cur.model || undefined,
        timeoutSecs: cur.timeout_secs,
        proxy: cur.proxy || undefined,
      });
      const res = normalizeVerifyResult(raw);
      if (!isVerifySuccess(res)) {
        throw new Error(verifyFailureText(res));
      }
      // 校验通过后才写入凭据；失败时原 Key 保持不变
      await api.saveApiKey(cur.provider, key);
      setHasKey(true);
      setAuthOk(true);
      setBootVerify(null);
      await loadCatalog(cur.provider, false);
    },
    [loadCatalog],
  );

  const removeApiKey = useCallback(async () => {
    const cur = settingsRef.current;
    if (!cur) return;
    await api.deleteApiKey(cur.provider);
    // 立即退出主界面，渲染向导第一页；主界面不可操作
    setHasKey(false);
    setAuthOk(false);
    setBootVerify(null);
  }, []);

  const onWizardComplete = useCallback(
    async (finalSettings: Settings, root: string) => {
      setSettings(finalSettings);
      settingsRef.current = finalSettings;
      setHasKey(true);
      setAuthOk(true);
      setBootVerify(null);
      loadCatalog(finalSettings.provider, true);
      try {
        const snap = await api.openProject(root);
        await applyProjectSnapshot(snap, root);
        await api.startScan(snap.root ?? root);
      } catch (e) {
        setBootError(String(e));
      }
      setRail("files");
    },
    [applyProjectSnapshot, loadCatalog],
  );

  // graph load：仅在首次打开图谱标签、换项目或重新扫描后拉取；切走再切回保留画布状态
  const graphLoadKeyRef = useRef("");
  useEffect(() => {
    if (!tabs.includes(GRAPH_TAB_ID) || !projectRoot) return;
    const key = `${projectRoot}|${refreshToken}|${graphRefresh}`;
    if (graphLoadKeyRef.current === key) return;
    graphLoadKeyRef.current = key;
    let cancelled = false;
    api
      .getGraph()
      .then((g) => {
        if (!cancelled) setGraphData(g);
      })
      .catch(() => {
        if (!cancelled) setGraphData(EMPTY_GRAPH);
      });
    return () => {
      cancelled = true;
    };
  }, [tabs, projectRoot, graphRefresh, refreshToken]);

  useEffect(() => {
    if (graphSelectedId && !graphData.nodes.some((n) => n.id === graphSelectedId)) {
      setGraphSelectedId(null);
    }
  }, [graphData, graphSelectedId]);

  // Ctrl+K -> chat input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setRightTab("chat");
        setChatFocusTick((t) => t + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 标签快捷键：Ctrl+W 关闭当前；Ctrl+Shift+W 关闭所有
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() !== "w") return;
      e.preventDefault();
      if (e.shiftKey) {
        closeAllTabs();
      } else if (railRef.current === "graph") {
        closeTab(GRAPH_TAB_ID);
      } else if (activeFileIdRef.current) {
        closeTab(activeFileIdRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeAllTabs, closeTab]);

  // 标签右键菜单：点击外部关闭
  useEffect(() => {
    if (!tabMenu) return;
    const off = () => setTabMenu(null);
    window.addEventListener("mousedown", off);
    window.addEventListener("blur", off);
    window.addEventListener("resize", off);
    return () => {
      window.removeEventListener("mousedown", off);
      window.removeEventListener("blur", off);
      window.removeEventListener("resize", off);
    };
  }, [tabMenu]);

  const openGlossary = useCallback(() => {
    setOverlay("glossary");
    api.getGlossary().then(setGlossary).catch(() => setGlossary([]));
  }, []);

  const chatContextText = activeFile
    ? `${activeFile.rel_path}${selectedNode ? ` · ${selectedNode.title}` : ""}${
        (rail === "files" || rail === "guide") && cursorLine ? ` · L${cursorLine}` : ""
      }`
    : "";

  const showCtxNotice = useCallback((msg: string) => {
    setCtxNotice(msg);
    if (ctxNoticeTimer.current) window.clearTimeout(ctxNoticeTimer.current);
    ctxNoticeTimer.current = window.setTimeout(() => setCtxNotice(""), 1800);
  }, []);

  const addChatContext = useCallback(
    (att: ContextAttachment) => {
      const prev = pendingCtxRef.current;
      const merged = { ...att };
      let replaced = false;
      const rest: ContextAttachment[] = [];
      for (const p of prev) {
        if (
          p.rel_path === merged.rel_path &&
          !(p.end_line < merged.start_line - 1 || p.start_line > merged.end_line + 1)
        ) {
          merged.start_line = Math.min(p.start_line, merged.start_line);
          merged.end_line = Math.max(p.end_line, merged.end_line);
          merged.title = merged.title || p.title;
          merged.breadcrumb = merged.breadcrumb || p.breadcrumb;
          merged.mode = merged.mode || p.mode;
          const c = contentRef.current;
          const targetFile = filesRef.current.find((f) => f.rel_path === merged.rel_path);
          if (c && targetFile && targetFile.id === activeFileIdRef.current) {
            const ls = c.content.split("\n");
            const head = merged.mode === "pseudo" && merged.title ? `# ${merged.title}\n` : "";
            merged.code = head + ls.slice(merged.start_line - 1, merged.end_line).join("\n");
          } else {
            merged.code = `${p.code}\n${merged.code}`;
          }
          replaced = true;
        } else {
          rest.push(p);
        }
      }
      if (!replaced && prev.length >= 8) {
        showCtxNotice("最多加入 8 个上下文，请先移除一个标签");
        return;
      }
      setPendingCtxBoth([...rest, merged]);
      showCtxNotice(replaced ? "已合并重复区间" : "已加入对话");
    },
    [setPendingCtxBoth, showCtxNotice],
  );
  const removePendingCtx = useCallback(
    (idx: number) => {
      setPendingCtxBoth(pendingCtxRef.current.filter((_, i) => i !== idx));
    },
    [setPendingCtxBoth],
  );

  const goToContext = useCallback(
    (att: ContextAttachment) => {
      const f = filesRef.current.find((x) => x.rel_path === att.rel_path);
      if (!f) return;
      setTabs((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]));
      setActiveFileId(f.id);
      expandAncestors(f.rel_path);
      const pseudo = pseudosRef.current[f.id];
      if (att.mode === "pseudo" && pseudo) {
        setPcView("pseudo");
        const nodes = pseudo.nodes
          .filter((n) => n.start_line <= att.start_line && att.end_line <= n.end_line && n.kind !== "file")
          .sort((a, b) => a.end_line - a.start_line - (b.end_line - b.start_line));
        if (nodes.length) {
          setSelectedNodeId(nodes[0].id);
          setScrollTo({ nodeId: nodes[0].id, token: ++scrollSeq.current });
        }
      } else {
        setPcView("source");
        setCodeJump({ line: Math.max(1, att.start_line), token: ++jumpSeq.current });
      }
    },
    [expandAncestors, setPcView, setScrollTo],
  );

  const sendChat = useCallback(
    async (text?: string) => {
      if (chatSending) return;
      const raw = (text ?? chatInput).trim();
      const attached = pendingCtx;
      if (!raw && attached.length === 0) return;
      const userItem: ChatItem = {
        role: "user",
        content: raw,
        attachments: attached.length ? attached : undefined,
      };
      const snapshotMessages = [...chatMessages, userItem];
      setChatMessages(snapshotMessages);
      setChatInput("");
      setPendingCtxBoth([]);
      const curSettings = settingsRef.current;
      if (!curSettings) return;
      let keyOk = hasKey;
      try {
        keyOk = await api.hasApiKey(curSettings.provider);
        if (!keyOk) setHasKey(false);
      } catch {
        /* keep hasKey */
      }
      if (!keyOk) {
        setChatMessages((prev) => [
          ...prev,
          { role: "assistant", content: "尚未配置 API Key，请先在设置中连接模型。", error: true },
        ]);
        return;
      }
      setChatSending(true);
      try {
        const apiMsgs: ChatMessage[] = snapshotMessages
          .filter((m) => !m.error)
          .map((m) => ({
            role: m.role,
            content:
              m.role === "user" && !m.content.trim() && m.attachments?.length
                ? "请结合所选上下文片段回答。"
                : m.content,
          }));
        const ctx: ChatContext = {
          ...(activeFile
            ? {
                file_id: activeFile.id,
                rel_path: activeFile.rel_path,
                symbol: selectedNode ? selectedNode.symbol ?? selectedNode.title : null,
                line: pcViewRef.current !== "pseudo" ? cursorLine : null,
              }
            : {}),
          attachments: attached,
        };
        const res = await api.chat(apiMsgs, ctx);
        setChatMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: res.content,
            meta: {
              tokens: res.prompt_tokens + res.completion_tokens,
              elapsedMs: res.elapsed_ms,
              costUsd: res.cost_usd,
              model: res.model,
            },
          },
        ]);
        setChatCost((c) => c + res.cost_usd);
      } catch (e) {
        setChatMessages((prev) => [...prev, { role: "assistant", content: String(e), error: true }]);
      } finally {
        setChatSending(false);
      }
    },
    [chatSending, chatInput, chatMessages, hasKey, activeFile, selectedNode, cursorLine, pendingCtx],
  );

  const applyGuideStep = useCallback(
    async (rawIdx: number) => {
      const g = guideRef.current;
      if (!g || g.steps.length === 0) return;
      const idx = Math.min(g.steps.length - 1, Math.max(0, rawIdx));
      setGuideIndex(idx);
      setGuideRead((prev) => (prev.includes(idx) ? prev : [...prev, idx].sort((a, b) => a - b)));
      const step = g.steps[idx];
      const f = files.find((x) => x.id === step.file_id) ?? files.find((x) => x.rel_path === step.rel_path);
      if (!f) return;
      setTabs((prev) => (prev.includes(f.id) ? prev : [...prev, f.id]));
      setActiveFileId(f.id);
      expandAncestors(f.rel_path);
      setCodeJump({ line: Math.max(1, step.line), token: ++jumpSeq.current });
      let pseudo = pseudosRef.current[f.id];
      if (pseudo === undefined) {
        try {
          pseudo = await api.getPseudocode(f.id);
          setPseudos((prev) => ({ ...prev, [f.id]: pseudo ?? null }));
        } catch {
          pseudo = null;
        }
      }
      const node =
        (step.symbol
          ? pseudo?.nodes.find((n) => n.kind === "symbol" && n.symbol === step.symbol)
          : null) ??
        pseudo?.nodes.find(
          (n) => n.kind !== "file" && n.start_line <= Math.max(1, step.line) && Math.max(1, step.line) <= n.end_line,
        ) ??
        null;
      if (activeFileIdRef.current === f.id) {
        setSelectedNodeId(node?.id ?? null);
      } else {
        pendingSelectRef.current = { fileId: f.id, nodeId: node?.id ?? null, scroll: false };
      }
    },
    [files, expandAncestors],
  );

  useEffect(() => {
    if (rail !== "guide") {
      guideAppliedRef.current = -1;
      return;
    }
    if (!guide || guide.steps.length === 0) return;
    const idx = Math.min(guide.steps.length - 1, Math.max(0, guideIndex));
    if (guideAppliedRef.current === idx) return;
    guideAppliedRef.current = idx;
    void applyGuideStep(idx);
  }, [rail, guide, guideIndex, applyGuideStep]);

  const selectGuideStep = (idx: number) => {
    if (idx === guideIndexRef.current) {
      guideAppliedRef.current = -1;
      setGuideIndex(idx);
      void applyGuideStep(idx);
      guideAppliedRef.current = idx;
    } else {
      setGuideIndex(idx);
    }
  };

  const guidePrev = () => {
    const i = Math.max(0, guideIndexRef.current - 1);
    setGuideIndex(i);
  };

  const guideNext = () => {
    const g = guideRef.current;
    if (!g) return;
    const i = Math.min(g.steps.length - 1, guideIndexRef.current + 1);
    setGuideIndex(i);
  };

  const regenerateGuide = async () => {
    if (guideGenerating || !hasKey) return;
    setGuideGenerating(true);
    setGuideError("");
    try {
      const g = await api.generateGuide();
      setGuide(g);
      guideRef.current = g;
      guideAppliedRef.current = -1;
      setGuideIndex(0);
      setGuideRead([]);
      if (railRef.current === "guide") {
        void applyGuideStep(0);
        guideAppliedRef.current = 0;
      }
    } catch (e) {
      setGuideError(String(e));
    } finally {
      setGuideGenerating(false);
    }
  };

  const onRailSelect = (r: RailKind) => {
    if (r === rail) {
      if (r !== "settings") setSidebarOpen((v) => !v);
      return;
    }
    if (r === "graph") {
      setTabs((prev) => (prev.includes(GRAPH_TAB_ID) ? prev : [...prev, GRAPH_TAB_ID]));
    }
    if (r === "files" && !activeFileIdRef.current) {
      const firstFile = tabs.find((id) => id !== GRAPH_TAB_ID);
      if (firstFile) setActiveFileId(firstFile);
    }
    setRail(r);
    if (r !== "settings") setSidebarOpen(true);
    if (r === "guide" && !guideRef.current) loadGuide();
  };

  const toggleSettings = () => {
    if (railRef.current === "settings") setRail(prevRailRef.current || "files");
    else setRail("settings");
  };

  const onGraphNode = (fileId: string | null, openCode?: boolean) => {
    setGraphSelectedId(fileId);
    if (openCode && fileId) {
      openFileById(fileId, { railSwitch: "files" });
    }
  };

  const onGraphOpen = (fileId: string) => {
    openFileById(fileId, { railSwitch: "files" });
  };

  const startScan = useCallback(async () => {
    const root = projectRootRef.current;
    if (!root) return;
    // 防抖/并发闸门：已有任务或正在发起时忽略重复点击
    if (scanActionRef.current || scanRef.current.running) return;
    scanActionRef.current = true;
    try {
      lastPhaseRef.current = "";
      setScanModalOpen(true);
      const snap = await api.getSnapshot();
      if (snap.root) {
        setFiles(snap.files);
        setExcluded(snap.excluded);
      }
      await api.startScan(root);
    } catch (e) {
      setScan((prev) => ({ ...prev, error: String(e), phase: "error", running: false }));
    } finally {
      scanActionRef.current = false;
    }
  }, []);

  const pauseScan = async (paused: boolean) => {
    if (scanActionRef.current) return;
    const cur = scanRef.current;
    if (!cur.running || cur.paused === paused) return;
    scanActionRef.current = true;
    // 乐观更新文案，真正继续由后端 pause 标记驱动
    setScan((prev) => ({ ...prev, paused, running: true }));
    try {
      await api.pauseScan(paused);
    } catch {
      setScan((prev) => ({ ...prev, paused: cur.paused }));
    } finally {
      scanActionRef.current = false;
    }
  };

  const cancelScan = async () => {
    const cur = scanRef.current;
    if (!cur.running || scanCancelRef.current) return;
    scanCancelRef.current = true;
    // 乐观进入取消中；最终由后端 cancelled 事件收尾（状态栏复原、进度条消失）
    setScan((prev) => ({ ...prev, paused: false, message: "正在取消" }));
    try {
      await api.cancelScan();
    } catch (e) {
      setScan((prev) => ({
        ...prev,
        error: String(e),
        phase: "error",
        running: false,
        paused: false,
      }));
    } finally {
      setTimeout(() => {
        scanCancelRef.current = false;
      }, 300);
    }
  };

  const onTabThumbDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = tabsScrollRef.current;
    if (!el) return;
    e.preventDefault();
    tabDragRef.current = { x: e.clientX, start: el.scrollLeft };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    syncTabsThumb(true);
  };

  const onTabThumbMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = tabDragRef.current;
    const el = tabsScrollRef.current;
    const bar = tabsBarRef.current;
    if (!d || !el || !bar) return;
    const m = measureTabsThumb();
    const track = Math.max(1, bar.clientWidth - 16);
    const maxThumbMove = Math.max(1, track - m.width);
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    el.scrollLeft = d.start + ((e.clientX - d.x) * maxScroll) / maxThumbMove;
  };

  const onTabThumbUp = (e: React.PointerEvent<HTMLDivElement>) => {
    tabDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!tabHoverRef.current) syncTabsThumb(false);
  };

  const onCacheCleared = useCallback(() => {
    setFiles([]);
    setExcluded([]);
    setScanned(false);
    setTabs([]);
    setActiveFileId(null);
    setContents({});
    setPseudos({});
    setNotes([]);
    setSelectedNodeId(null);
    setGraphData(EMPTY_GRAPH);
    setRoadmap(null);
    setGuide(null);
    guideRef.current = null;
    guideAppliedRef.current = -1;
    setGuideIndex(0);
    setGuideError("");
    setScan(EMPTY_SCAN);
    setRefreshToken((t) => t + 1);
  }, []);

  const activeGuideStep =
    guide && guide.steps.length > 0 ? guide.steps[Math.min(guide.steps.length - 1, Math.max(0, guideIndex))] : null;
  const guideAnchor: GuideAnchorProps | null =
    rail === "guide" && guide && activeGuideStep && activeFile && activeFile.id === activeGuideStep.file_id
      ? {
          step: activeGuideStep,
          index: Math.min(guide.steps.length - 1, Math.max(0, guideIndex)),
          total: guide.steps.length,
          readCount: guideRead.length,
          open: guideNoteOpen,
          width: guideNoteWidth,
          onWidth: setGuideNoteWidth,
          onClose: () => setGuideNoteOpen(false),
          onOpen: () => setGuideNoteOpen(true),
          onPrev: guidePrev,
          onNext: guideNext,
          onGotoRel: (rel: string) => {
            const f = files.find((x) => x.rel_path === rel);
            if (f) openFileById(f.id);
          },
        }
      : null;
  const resetGuideProgress = () => {
    setGuideRead([]);
    setGuideIndex(0);
    guideAppliedRef.current = -1;
  };

  if (!booted) {
    return (
      <div className="app">
        <PlainTitleBar />
        <div className="boot-screen">
          <div className="wordmark">
            AXONCODE <span className="lite">STUDIO</span>
          </div>
        </div>
      </div>
    );
  }

  if (bootError && !settings) {
    return (
      <div className="app">
        <PlainTitleBar />
        <div className="boot-screen">
          <div className="boot-error">{bootError}</div>
        </div>
      </div>
    );
  }

  if (!settings) return null;

  if (!settings.onboarding_done || authOk !== true) {
    return (
      <div className="app">
        <PlainTitleBar />
        <Wizard
          providers={providers}
          initialSettings={settings}
          initialVerify={bootVerify}
          onComplete={onWizardComplete}
        />
      </div>
    );
  }

  if (!projectRoot) {
    return (
      <>
        <TitleBar
          projectName="未打开项目"
          currentProjectPath={projectRoot ?? ""}
          recentProjects={recentProjects}
          onOpenProject={pickAndOpenProject}
          onOpenRecentProject={(root) => {
            void openProjectByRoot(root);
          }}
          onRemoveRecentProject={(root) => setRecentProjects(removeRecentProject(root))}
        />
        {bootError ? <div className="global-error">{bootError}</div> : null}
        <ProjectPicker onPicked={(root) => openProjectByRoot(root)} />
      </>
    );
  }

  // 窄窗口先折叠右栏（1320 档）；侧栏在 1080 以下改为覆盖抽屉，仍随图标栏开合，避免文件树/导览不可用
  const showSidebar = rail !== "settings" && sidebarOpen;
  const showRight = rail !== "settings" && vw >= 1320;
  const narrowSide = vw < 1080;
  const scanActive = scan.running || scan.phase === "error";
  const scanPhaseLabel = PHASE_LABEL[scan.phase] ?? scan.phase;
  let scanPct = 0;
  if (scan.phase === "ai" && scan.ai_total > 0) scanPct = Math.round((scan.ai_done / scan.ai_total) * 100);
  else if (scan.total > 0) scanPct = Math.round((scan.done / scan.total) * 100);
  if (scan.phase === "done") scanPct = 100;

  const initialScrollPseudo = activeFileId ? uiRef.current[activeFileId]?.scrollPseudo ?? 0 : 0;
  const initialScrollSource = activeFileId ? uiRef.current[activeFileId]?.scrollSource ?? 0 : 0;
  const activeTabId = rail === "graph" ? GRAPH_TAB_ID : activeFileId;

  return (
    <div className="app">
      <TitleBar
        projectName={projectName}
        currentProjectPath={projectRoot ?? ""}
        activeFileName={activeFile?.name ?? ""}
        recentProjects={recentProjects}
        onOpenProject={pickAndOpenProject}
        onOpenRecentProject={(root) => {
          void openProjectByRoot(root);
        }}
        onRemoveRecentProject={(root) => setRecentProjects(removeRecentProject(root))}
        onOpenSettings={toggleSettings}
        settingsActive={rail === "settings"}
      />
      <div className={`workspace${narrowSide ? " narrow-side" : ""}`}>
        <Rail active={rail} onSelect={onRailSelect} />
        {showSidebar ? (
          <Sidebar
            rail={rail as "files" | "guide" | "graph"}
            pcView={pcView}
            pseudo={activePseudo}
            selectedNodeId={selectedNodeId}
            collapsed={collapsed}
            onSelectPseudoNode={selectPseudoNodeFromTree}
            onToggleCollapse={toggleCollapse}
            files={files}
            excluded={excluded}
            activeFileId={activeFileId}
            expanded={expanded}
            onToggleDir={(p) =>
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(p)) next.delete(p);
                else next.add(p);
                return next;
              })
            }
            onOpenFile={openFile}
            onOpenGlossary={openGlossary}
            onOpenRoadmap={() => setOverlay("roadmap")}
            guide={guide}
            guideIndex={guideIndex}
            guideRead={guideRead}
            onGuideResetProgress={resetGuideProgress}
            guideGenerating={guideGenerating}
            guideError={guideError}
            hasKey={hasKey}
            onGuideSelect={selectGuideStep}
            onGuidePrev={guidePrev}
            onGuideNext={guideNext}
            onGuideRegenerate={regenerateGuide}
          />
        ) : null}

        <main className="center">
          {rail === "files" || rail === "graph" ? (
            <div
              className="tabs"
              ref={tabsBarRef}
              onMouseEnter={() => {
                tabHoverRef.current = true;
                syncTabsThumb(true);
              }}
              onMouseLeave={() => {
                tabHoverRef.current = false;
                syncTabsThumb(false);
              }}
            >
              <div className="tabs-scroll" ref={tabsScrollRef}>
                {tabs.map((id) => {
                  const isGraph = id === GRAPH_TAB_ID;
                  const f = isGraph ? null : files.find((x) => x.id === id);
                  if (!isGraph && !f) return null;
                  const fullName = isGraph ? "关系图谱" : f!.name;
                  return (
                    <div
                      key={id}
                      className={`tab ${isGraph ? "graph-tab" : ""} ${id === activeTabId ? "active" : ""}`}
                      onClick={() => {
                        if (isGraph) {
                          setRail("graph");
                        } else {
                          setRail("files");
                          setActiveFileId(id);
                        }
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          closeTab(id);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setTabMenu({ x: e.clientX, y: e.clientY, fileId: id });
                      }}
                      title={isGraph ? "关系图谱" : f!.rel_path}
                    >
                      <span className="tab-name" title={isGraph ? "关系图谱" : f!.name}>
                        {fullName}
                      </span>
                      <button
                        className="x"
                        title="关闭"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(id);
                        }}
                      >
                        <Icon name="close" className="xs" />
                      </button>
                    </div>
                  );
                })}
              </div>
              {tabThumb.can ? (
                <div
                  className={`tabs-thumb ${tabThumb.show ? "show" : ""}`}
                  style={{ left: tabThumb.left, width: tabThumb.width }}
                  onPointerDown={onTabThumbDown}
                  onPointerMove={onTabThumbMove}
                  onPointerUp={onTabThumbUp}
                  onPointerCancel={onTabThumbUp}
                />
              ) : null}
            </div>
          ) : null}

          {scanActive ? (
            <div className={`scan-bar ${scan.phase === "error" ? "err" : ""}`}>
              <div className="scan-line">
                <span className="scan-phase">
                  {scan.paused ? "已暂停" : scanPhaseLabel}
                </span>
                {scan.phase === "ai" ? (
                  <span className="scan-file mono">{scan.current_file ?? scan.message}</span>
                ) : scan.current_file ? (
                  <span className="scan-file mono">{scan.current_file}</span>
                ) : null}
                <span className="grow" />
                {scan.running ? (
                  scan.paused ? (
                    <button className="scan-btn" onClick={() => pauseScan(false)}>
                      继续
                    </button>
                  ) : (
                    <button className="scan-btn" onClick={() => pauseScan(true)}>
                      暂停
                    </button>
                  )
                ) : null}
                {scan.running ? (
                  <button className="scan-btn" onClick={cancelScan}>
                    取消
                  </button>
                ) : (
                  <>
                    <button className="scan-btn" onClick={startScan}>
                      重新扫描
                    </button>
                    <button
                      className="scan-btn"
                      onClick={() => setScan({ ...EMPTY_SCAN })}
                    >
                      关闭
                    </button>
                  </>
                )}
              </div>
              {scan.phase !== "error" ? (
                <div className="scan-progress">
                  <i style={{ width: `${Math.max(2, scanPct)}%` }} />
                </div>
              ) : null}
              {scan.error ? <div className="scan-error">{scan.error}</div> : null}
            </div>
          ) : null}

          {rail !== "settings" && tabs.includes(GRAPH_TAB_ID) ? (
            <div className="graph-host" style={{ display: rail === "graph" ? "flex" : "none" }}>
              <GraphView
                graph={graphData}
                selectedId={graphSelectedId}
                theme={resolvedTheme}
                active={rail === "graph"}
                onSelectFile={onGraphNode}
              />
            </div>
          ) : null}
          {rail === "settings" ? (
            <SettingsView
              settings={settings}
              providers={providers}
              onChange={changeSettings}
              projectRoot={projectRoot}
              projectName={projectName}
              onOpenProject={pickAndOpenProject}
              onRescan={startScan}
              onCancelScan={cancelScan}
              scanning={scan.running}
              scanPaused={scan.paused}
              onPauseScan={pauseScan}
              catalog={catalog}
              onCatalogRefresh={loadCatalog}
              onSetCurrentModel={setModelAsCurrent}
              onRemoveModel={removeModelEntry}
              onModelsChanged={syncSettingsAndCatalog}
              onCacheCleared={onCacheCleared}
              keyConfigured={hasKey}
              onUpdateApiKey={updateApiKey}
              onRemoveApiKey={removeApiKey}
            />
          ) : rail === "graph" ? null : rail === "guide" || pcView === "pseudo" ? (
            <PseudocodePage
              key={activeFileId ?? "none"}
              file={activeFile}
              content={content}
              pseudo={activePseudo}
              selectedNodeId={selectedNodeId}
              collapsed={collapsed}
              scrollTo={scrollTo}
              initialScrollPseudo={initialScrollPseudo}
              pseudoLoading={pseudoLoading}
              onTogglePseudo={(on) => changeView(on ? "pseudo" : "source")}
              onSelectNode={selectNode}
              onToggleCollapse={toggleCollapse}
              onScrollSavePseudo={(top) => activeFileId && updateUi(activeFileId, { scrollPseudo: top })}
              onAddContext={addChatContext}
              guide={guideAnchor}
              lockPseudo={rail === "guide"}
            />
          ) : (
            <CodePage
              key={activeFileId ?? "none"}
              file={activeFile}
              content={content}
              pseudo={activePseudo}
              notes={notes}
              theme={resolvedTheme}
              codeTheme={codeThemeId}
              fontSize={settings.font_size}
              lineNumbers={settings.show_line_numbers}
              jump={codeJump}
              onCursorLine={(line) => setCursorLine(line)}
              onOpenSettings={() => setRail("settings")}
              onNotesChange={handleNotesChange}
              onTogglePseudo={() => changeView("pseudo")}
              onAddContext={addChatContext}
              guide={guideAnchor}
            />
          )}
        </main>

        {showRight ? (
          rail === "graph" ? (
            <GraphPanel
              graph={graphData}
              selectedId={graphSelectedId}
              refreshToken={refreshToken}
              onSelectFile={(id) => setGraphSelectedId(id)}
              onOpenCode={onGraphOpen}
              rightTab={rightTab}
              onRightTabChange={setRightTab}
              model={settings.model}
              chat={{
                messages: chatMessages,
                input: chatInput,
                onInputChange: setChatInput,
                onSend: (text) => sendChat(text),
                sending: chatSending,
                sessionCost: chatCost,
                contextText: chatContextText,
                focusTick: chatFocusTick,
                models,
                onModelChange: changeModel,
                onOpenSettings: () => setRail("settings"),
                attachments: pendingCtx,
                onRemoveAttachment: removePendingCtx,
                onGotoContext: goToContext,
              }}
            />
          ) : (
            <RightPanel
              rail={rail as "files" | "guide"}
              pseudoOn={pcView === "pseudo"}
              activeFile={activeFile}
              pseudo={activePseudo}
              selectedNodeId={selectedNodeId}
              notes={notes}
              settings={settings}
              refreshToken={refreshToken}
              rightTab={rightTab}
              onRightTabChange={setRightTab}
              onSelectNode={selectAndScroll}
              onGotoFile={(fileId) => openFileById(fileId)}
              onGotoSymbol={gotoFileSymbol}
              onRegenerate={regenerate}
              onOpenSettings={() => setRail("settings")}
              chat={{
                messages: chatMessages,
                input: chatInput,
                onInputChange: setChatInput,
                onSend: (text) => sendChat(text),
                sending: chatSending,
                sessionCost: chatCost,
                contextText: chatContextText,
                focusTick: chatFocusTick,
                models,
                onModelChange: changeModel,
                attachments: pendingCtx,
                onRemoveAttachment: removePendingCtx,
                onGotoContext: goToContext,
              }}
            />
          )
        ) : null}
      </div>

      <footer className="statusbar">
        <div className="item">
          <span className="hi mono">{activeFile?.rel_path ?? ""}</span>
        </div>
        <div className="spacer" />
        {activeFile ? <div className="item">{activeFile.language}</div> : null}
        <div className="item">只读</div>
      </footer>

      {tabMenu
        ? (() => {
            const idx = tabs.indexOf(tabMenu.fileId);
            const width = 168;
            const height = 158;
            const left = Math.max(4, Math.min(tabMenu.x, vw - width - 4));
            const top = Math.max(4, Math.min(tabMenu.y, window.innerHeight - height - 4));
            return (
              <div
                className="tab-menu"
                style={{ left, top, width }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <button
                  className="tab-menu-item"
                  onClick={() => {
                    closeTab(tabMenu.fileId);
                    setTabMenu(null);
                  }}
                >
                  关闭
                </button>
                <button
                  className="tab-menu-item"
                  disabled={tabs.length <= 1}
                  onClick={() => {
                    closeOtherTabs(tabMenu.fileId);
                    setTabMenu(null);
                  }}
                >
                  关闭其他
                </button>
                <button
                  className="tab-menu-item"
                  disabled={idx < 0 || idx >= tabs.length - 1}
                  onClick={() => {
                    closeRightTabs(tabMenu.fileId);
                    setTabMenu(null);
                  }}
                >
                  关闭右侧全部
                </button>
                <div className="tab-menu-sep" />
                <button
                  className="tab-menu-item"
                  disabled={tabs.length === 0}
                  onClick={() => {
                    closeAllTabs();
                    setTabMenu(null);
                  }}
                >
                  关闭所有
                </button>
              </div>
            );
          })()
        : null}

      {scanModalOpen && booted ? (
        <ScanModal
          open={scanModalOpen}
          scan={scan}
          onClose={() => setScanModalOpen(false)}
          onCancel={cancelScan}
          priceInfo={
            settings &&
            ((settings.price_input_per_m ?? 0) > 0 ||
              (settings.price_output_per_m ?? 0) > 0 ||
              (settings.price_cache_per_m ?? 0) > 0)
              ? { source: settings.price_source, effective: settings.price_effective }
              : null
          }
        />
      ) : null}

      {ctxNotice ? <div className="ctx-toast">{ctxNotice}</div> : null}

      {overlay === "glossary" ? (
        <GlossaryView
          terms={glossary}
          files={files}
          onClose={() => setOverlay(null)}
          onJump={(fileId, line) => openFileById(fileId, { line })}
        />
      ) : null}
      {overlay === "roadmap" ? (
        <RoadmapView
          roadmap={roadmap}
          files={files}
          onClose={() => setOverlay(null)}
          onJumpFile={(fileId, line) => openFileById(fileId, { line })}
        />
      ) : null}
    </div>
  );
}
