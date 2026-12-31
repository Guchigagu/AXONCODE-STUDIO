import React, { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { Icon } from "../icons";
import { displayPath, type RecentProject } from "../utils";

function safeWindow() {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

/**
 * 窗口控制按钮：最小化 / 最大化-还原 / 关闭。
 * 热区 46×32px，位于标题栏最右端（距右边界 0）；最大化状态随窗口 resize 实时同步。
 */
export function WindowControlButtons() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const w = safeWindow();
    if (!w) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    let timer = 0;
    const sync = () => {
      w.isMaximized()
        .then((v) => {
          if (!alive) return;
          setMaximized(v);
          document.documentElement.classList.toggle("win-maximized", v);
        })
        .catch(() => {});
    };
    sync();
    const onResize = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(sync, 40);
    };
    w.onResized(onResize)
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
      unlisten?.();
      document.documentElement.classList.remove("win-maximized");
    };
  }, []);

  const minimize = () => {
    safeWindow()
      ?.minimize()
      .catch(() => {});
  };
  const toggleMax = () => {
    safeWindow()
      ?.toggleMaximize()
      .catch(() => {});
  };
  const close = () => {
    safeWindow()
      ?.close()
      .catch(() => {});
  };

  return (
    <>
      <button className="win-btn min" onClick={minimize} title="最小化" aria-label="最小化">
        <svg viewBox="0 0 12 12" width="11" height="11">
          <path d="M1 6h10" />
        </svg>
      </button>
      <button
        className="win-btn max"
        onClick={toggleMax}
        title={maximized ? "还原" : "最大化"}
        aria-label={maximized ? "还原" : "最大化"}
        aria-pressed={maximized}
      >
        {maximized ? (
          <svg viewBox="0 0 12 12" width="11" height="11">
            <rect x="1.5" y="3.5" width="7" height="7" />
            <path d="M3.5 3.5V1.5h7v7h-2" />
          </svg>
        ) : (
          <svg viewBox="0 0 12 12" width="11" height="11">
            <rect x="1.5" y="1.5" width="9" height="9" />
          </svg>
        )}
      </button>
      <button className="win-btn close" onClick={close} title="关闭" aria-label="关闭">
        <svg viewBox="0 0 12 12" width="11" height="11">
          <path d="M1.5 1.5l9 9M10.5 1.5l-9 9" />
        </svg>
      </button>
    </>
  );
}

/** 首次向导 / 启动阶段的精简标题栏：保留拖拽区与窗口控制按钮 */
export function PlainTitleBar() {
  return (
    <div className="titlebar plain" data-tauri-drag-region>
      <div className="tb-left" data-tauri-drag-region>
        <div className="wordmark" data-tauri-drag-region>
          AXONCODE <span className="lite">STUDIO</span>
        </div>
      </div>
      <div className="tb-mid" data-tauri-drag-region />
      <div className="win-controls">
        <WindowControlButtons />
      </div>
    </div>
  );
}

export function TitleBar({
  projectName,
  currentProjectPath,
  activeFileName,
  recentProjects = [],
  onOpenProject,
  onOpenRecentProject,
  onRemoveRecentProject,
  onOpenSettings,
  settingsActive = false,
}: {
  projectName: string;
  currentProjectPath?: string;
  activeFileName?: string;
  recentProjects?: RecentProject[];
  onOpenProject?: () => void;
  onOpenRecentProject?: (root: string) => void;
  onRemoveRecentProject?: (root: string) => void;
  onOpenSettings?: () => void;
  settingsActive?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const [menuNotice, setMenuNotice] = useState("");
  const [ctx, setCtx] = useState<{ path: string; x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const currentKey = displayPath(currentProjectPath ?? "").toLowerCase();
  const isCurrent = (path: string) => {
    const p = displayPath(path).toLowerCase();
    return Boolean(currentKey) && p === currentKey;
  };

  useEffect(() => {
    if (!menuOpen) return;
    setCtx(null);
    setMenuNotice("");
    let cancelled = false;
    (async () => {
      const next: Record<string, boolean> = {};
      await Promise.all(
        recentProjects.map(async (r) => {
          try {
            const ok = await api.projectExists(r.path);
            if (!ok) next[r.path] = true;
          } catch {
            /* 检查失败时按存在处理 */
          }
        }),
      );
      if (!cancelled) setMissing(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [menuOpen, recentProjects]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current && !wrapRef.current.contains(t)) {
        setMenuOpen(false);
        setCtx(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setCtx(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const removeItem = (path: string) => {
    if (isCurrent(path)) return;
    setMissing((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
    setCtx(null);
    onRemoveRecentProject?.(path);
  };

  const hasProjectMenu = Boolean(onOpenProject || onOpenRecentProject);

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="tb-left" data-tauri-drag-region>
        <div className="wordmark" data-tauri-drag-region>
          AXONCODE <span className="lite">STUDIO</span>
        </div>
        <span className="sep" data-tauri-drag-region>
          ·
        </span>
        {hasProjectMenu ? (
          <div className="proj-wrap" ref={wrapRef}>
            <button
              className={`proj-btn ${menuOpen ? "open" : ""}`}
              onClick={() => {
                setCtx(null);
                setMenuOpen((v) => !v);
              }}
              title="切换项目"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <span className="proj-name">{projectName || "未打开项目"}</span>
              <Icon name="chevron" className="proj-chev" />
            </button>
            {menuOpen ? (
              <div className="proj-menu" role="menu">
                {recentProjects.length > 0 ? (
                  <>
                    <div className="proj-menu-label">最近项目</div>
                    {recentProjects.map((r) => {
                      const cur = isCurrent(r.path);
                      const gone = Boolean(missing[r.path]);
                      return (
                        <div
                          key={r.path}
                          className={`proj-menu-row ${cur ? "current" : ""} ${gone ? "missing" : ""}`}
                        >
                          <button
                            className="proj-menu-item"
                            role="menuitem"
                            onClick={() => {
                              setCtx(null);
                              if (gone) {
                                setMenuNotice(`路径不存在：${displayPath(r.path)}`);
                                return;
                              }
                              setMenuOpen(false);
                              onOpenRecentProject?.(r.path);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              if (cur) return;
                              setMenuNotice("");
                              setCtx({
                                path: r.path,
                                x: Math.min(e.clientX, window.innerWidth - 140),
                                y: Math.min(e.clientY, window.innerHeight - 48),
                              });
                            }}
                            title={gone ? `路径不存在：${displayPath(r.path)}` : displayPath(r.path)}
                          >
                            <span className="proj-menu-name">{r.name}</span>
                            <span className="proj-menu-path mono">{displayPath(r.path)}</span>
                          </button>
                          {!cur ? (
                            <button
                              className={`proj-item-x ${gone ? "show" : ""}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                removeItem(r.path);
                              }}
                              title="从列表移除"
                              aria-label="从列表移除"
                            >
                              <Icon name="close" className="xs" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                    <div className="proj-menu-sep" />
                  </>
                ) : null}
                {menuNotice ? <div className="proj-menu-error">{menuNotice}</div> : null}
                {onOpenProject ? (
                  <button
                    className="proj-menu-item action"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setCtx(null);
                      onOpenProject();
                    }}
                  >
                    <Icon name="folder" className="sm" />
                    <span>打开项目</span>
                  </button>
                ) : null}
                {ctx && !isCurrent(ctx.path) ? (
                  <div
                    className="proj-ctx"
                    style={{ left: ctx.x, top: ctx.y }}
                    role="menu"
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <button
                      className="proj-ctx-item"
                      role="menuitem"
                      onClick={() => removeItem(ctx.path)}
                    >
                      从列表移除
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <span className="proj">{projectName || "未打开项目"}</span>
        )}
      </div>

      <div className="tb-mid" data-tauri-drag-region>
        {activeFileName || ""}
      </div>

      <div className="win-controls">
        {onOpenSettings ? (
          <button
            className={`win-btn gear ${settingsActive ? "active" : ""}`}
            onClick={onOpenSettings}
            title="设置"
            aria-label="设置"
          >
            <Icon name="settings" />
          </button>
        ) : null}
        <WindowControlButtons />
      </div>
    </div>
  );
}
