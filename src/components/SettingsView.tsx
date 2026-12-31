import React, { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { DARK_CODE_THEMES, LIGHT_CODE_THEMES } from "../codeTheme";
import { modelDisplayName } from "../modelNames";
import { displayPath } from "../utils";
import { isVerifySuccess, normalizeVerifyResult, verifyFailureText } from "../verify";
import type {
  ModelCatalog,
  ModelEntry,
  ModelOption,
  NewModelInput,
  ProviderPreset,
  Settings,
} from "../types";

interface Props {
  settings: Settings;
  providers: ProviderPreset[];
  onChange: (next: Settings) => void;
  projectRoot: string | null;
  projectName: string;
  onOpenProject: () => void;
  onRescan: () => void;
  onCancelScan: () => void;
  scanning: boolean;
  scanPaused: boolean;
  onPauseScan: (paused: boolean) => void;
  catalog: ModelCatalog | null;
  onCatalogRefresh: (provider?: string, refresh?: boolean) => Promise<void>;
  onSetCurrentModel: (provider: string, id: string) => Promise<void>;
  onRemoveModel: (provider: string, id: string) => Promise<void>;
  onModelsChanged: (provider?: string, refresh?: boolean) => Promise<void>;
  onCacheCleared: () => void;
  keyConfigured: boolean;
  onUpdateApiKey: (key: string) => Promise<void>;
  onRemoveApiKey: () => Promise<void>;
}

type Cat = "models" | "scan" | "appearance" | "general" | "about";

const CATS: { id: Cat; label: string }[] = [
  { id: "models", label: "模型" },
  { id: "scan", label: "扫描" },
  { id: "appearance", label: "外观" },
  { id: "general", label: "通用" },
  { id: "about", label: "关于" },
];

const THEMES = [
  { v: "system", l: "跟随系统" },
  { v: "light", l: "浅色" },
  { v: "dark", l: "深色" },
  { v: "gray", l: "灰阶" },
];

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      className={`toggle ${checked ? "on" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

function Item({
  name,
  desc,
  extra,
  children,
  stack,
  num,
}: {
  name: string;
  desc?: React.ReactNode;
  extra?: React.ReactNode;
  children?: React.ReactNode;
  stack?: boolean;
  num?: boolean;
}) {
  const ctrlClass = stack ? "" : num ? "num" : "inline";
  return (
    <div className={`set-item ${stack ? "stack" : ""}`}>
      <div className="set-item-main">
        <div className="set-item-name">{name}</div>
        {desc ? <div className="set-item-desc">{desc}</div> : null}
        {extra}
      </div>
      {children ? <div className={`set-item-ctrl ${ctrlClass}`}>{children}</div> : null}
    </div>
  );
}

function ctxLabel(n: number | null | undefined): string {
  if (!n || n <= 0) return "";
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return `${Number.isInteger(v) ? v : v.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const v = n / 1_000;
    return `${Number.isInteger(v) ? v : v.toFixed(1)}K`;
  }
  return String(n);
}

function AddModelModal({
  providers,
  initialProvider,
  settings,
  onClose,
  onAdded,
}: {
  providers: ProviderPreset[];
  initialProvider: string;
  settings: Settings;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const initialPreset = providers.find((p) => p.id === initialProvider) ?? providers[0];
  const [providerId, setProviderId] = useState(initialPreset?.id ?? "deepseek");
  const [baseUrl, setBaseUrl] = useState(initialPreset?.base_url ?? "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [hasKey, setHasKeyState] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [list, setList] = useState<ModelOption[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [listMsg, setListMsg] = useState("");
  const [listErr, setListErr] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [manualId, setManualId] = useState("");
  const [manualCtx, setManualCtx] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .hasApiKey(providerId)
      .then((v) => {
        if (!cancelled) setHasKeyState(v);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [providerId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const selectProvider = (pid: string) => {
    const p = providers.find((x) => x.id === pid);
    setProviderId(pid);
    setBaseUrl(p?.base_url ?? "");
    setApiKey("");
    setList([]);
    setSelected(new Set());
    setListMsg("");
    setListErr("");
    setError("");
  };

  const fetchList = async () => {
    setFetching(true);
    setListErr("");
    setListMsg("");
    setError("");
    try {
      const res = await api.verifyProvider({
        provider: providerId,
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
        timeoutSecs: settings.timeout_secs,
        proxy: settings.proxy.trim() || undefined,
      });
      const norm = normalizeVerifyResult(res);
      if (isVerifySuccess(norm)) {
        setList(norm.models);
        setSelected(new Set(norm.models.filter((m) => m.default).map((m) => m.id)));
        if (norm.models.length === 0) {
          setListMsg(norm.message || "接口未返回模型列表，请在「高级」手动填写模型 id。");
        } else if (norm.message) {
          setListMsg(norm.message);
        }
      } else {
        setListErr(verifyFailureText(norm));
        if (norm.models.length > 0) setList(norm.models);
      }
    } catch (e) {
      setListErr(String(e));
    } finally {
      setFetching(false);
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const addSelected = async () => {
    setError("");
    const manual = manualId.trim();
    const inputs: NewModelInput[] = [];
    for (const id of selected) {
      const m = list.find((x) => x.id === id);
      inputs.push({ id, context_length: m?.context_length ?? null, manual: false });
    }
    if (manual) {
      // 已拿到服务商模型列表时，手动填写的模型 id 必须命中列表，非法模型名直接在设置页报错
      if (list.length > 0) {
        const matched = list.some((x) => x.id.toLowerCase() === manual.toLowerCase());
        if (!matched) {
          setError(
            `模型名「${manual}」不在服务商返回的模型列表中，请从列表勾选或核对模型 id（避免扫描时返回 HTTP 400）。`,
          );
          return;
        }
      }
      const rawCtx = manualCtx.trim() ? Number(manualCtx) : 0;
      inputs.push({
        id: manual,
        context_length: rawCtx > 0 ? Math.floor(rawCtx) : null,
        manual: true,
      });
    }
    if (inputs.length === 0) {
      setError("请先获取并勾选模型，或在「高级」中手动填写模型 id。");
      return;
    }
    setAdding(true);
    try {
      const key = apiKey.trim();
      if (key) {
        // 保存 Key 前先真实校验；失败不写入，原配置保持不变
        let keyRes;
        try {
          keyRes = await api.verifyProvider({
            provider: providerId,
            apiKey: key,
            baseUrl: baseUrl.trim() || undefined,
            timeoutSecs: settings.timeout_secs,
            proxy: settings.proxy.trim() || undefined,
          });
        } catch (e) {
          throw new Error(`API Key 校验失败，原配置保持不变：${String(e)}`);
        }
        const norm = normalizeVerifyResult(keyRes);
        if (!isVerifySuccess(norm)) {
          throw new Error(`API Key 校验失败，原配置保持不变：${verifyFailureText(norm)}`);
        }
      }
      await api.addModels(providerId, inputs, baseUrl.trim() || undefined);
      if (key) {
        try {
          await api.saveApiKey(providerId, key);
          setApiKey("");
          setHasKeyState(true);
        } catch (e) {
          throw new Error(`模型已添加，但 API Key 保存失败（原配置保持不变）：${String(e)}`);
        }
      }
      await onAdded();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setAdding(false);
    }
  };

  const count = selected.size;
  const addLabel = adding
    ? "添加中"
    : manualId.trim()
      ? count > 0
        ? `添加 ${count + 1} 个模型`
        : "添加手动模型"
      : count > 0
        ? `添加所选（${count}）`
        : "添加所选";

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-label="添加模型">
        <div className="modal-head">
          <div className="modal-title">添加模型</div>
          <button className="ov-x" onClick={onClose} aria-label="关闭">
            <Icon name="close" className="sm" />
          </button>
        </div>
        <div className="modal-body">
          <div className="mf">
            <label>服务商</label>
            <select
              className="set-select"
              value={providerId}
              onChange={(e) => selectProvider(e.target.value)}
              aria-label="服务商"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="mf">
            <label>API Key</label>
            <div className="set-input-wrap">
              <Icon name="key" className="sm" />
              <input
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={hasKey ? "已配置，留空沿用" : "粘贴 API Key"}
                spellCheck={false}
                autoComplete="off"
              />
              <button
                className="set-icon-btn"
                onClick={() => setShowKey((v) => !v)}
                title={showKey ? "隐藏" : "显示"}
                type="button"
              >
                <Icon name={showKey ? "eyeOff" : "eye"} className="sm" />
              </button>
            </div>
            <div className="mf-hint">
              {hasKey ? "已配置密钥（存于 Windows 凭据管理器），输入新的 Key 可替换。" : "仅存于 Windows 凭据管理器。"}
            </div>
          </div>

          <div className="mf-row">
            <button
              className="btn"
              onClick={fetchList}
              disabled={fetching || (!apiKey.trim() && !hasKey)}
            >
              <Icon name="refresh" className="sm" />
              {fetching ? "正在获取" : "获取模型列表"}
            </button>
            {list.length > 0 ? <span className="mf-hint">共 {list.length} 个模型</span> : null}
          </div>

          {listErr ? <div className="set-error">{listErr}</div> : null}
          {listMsg ? <div className="mf-hint">{listMsg}</div> : null}

          {list.length > 0 ? (
            <div className="mm-list">
              {list.map((m) => (
                <label key={m.id} className={`mm-row ${selected.has(m.id) ? "on" : ""}`}>
                  <input
                    type="checkbox"
                    checked={selected.has(m.id)}
                    onChange={() => toggle(m.id)}
                  />
                  <span className="mm-name">{modelDisplayName(m.id)}</span>
                  <span className="mm-id mono">{m.id}</span>
                  <span className="mm-ctx mono">
                    {m.manual ? "手动" : m.context_length ? ctxLabel(m.context_length) : ""}
                  </span>
                </label>
              ))}
            </div>
          ) : null}

          <button className="wz-adv-toggle" onClick={() => setAdvanced((v) => !v)} type="button">
            <Icon name="chevron" className={`xs ${advanced ? "rot90" : ""}`} />
            高级
          </button>
          {advanced ? (
            <div className="mm-adv">
              <div className="mf">
                <label>模型 ID</label>
                <input
                  className="set-input mono"
                  value={manualId}
                  onChange={(e) => setManualId(e.target.value)}
                  placeholder="手动填写模型 id"
                  spellCheck={false}
                />
              </div>
              <div className="mf-row">
                <div className="mf grow">
                  <label>Base URL</label>
                  <input
                    className="set-input mono"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://"
                    spellCheck={false}
                  />
                </div>
                <div className="mf ctx">
                  <label>上下文长度</label>
                  <input
                    className="set-input mono num"
                    type="number"
                    value={manualCtx}
                    onChange={(e) => setManualCtx(e.target.value)}
                    placeholder="未知"
                  />
                </div>
              </div>
              <div className="mf-hint">手动填写的模型 id 会以「手动」标记添加；上下文长度留空视为未知。</div>
            </div>
          ) : null}

          {error ? <div className="set-error">{error}</div> : null}
        </div>
        <div className="modal-foot">
          <button className="btn plain" onClick={onClose} type="button">
            取消
          </button>
          <span className="grow" />
          <button className="btn primary" onClick={addSelected} disabled={adding} type="button">
            {addLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SettingsView(props: Props) {
  const {
    settings,
    providers,
    onChange,
    projectRoot,
    projectName,
    onOpenProject,
    onRescan,
    onCancelScan,
    scanning,
    scanPaused,
    onPauseScan,
    catalog,
    onCatalogRefresh,
    onSetCurrentModel,
    onRemoveModel,
    onModelsChanged,
    onCacheCleared,
    keyConfigured,
    onUpdateApiKey,
    onRemoveApiKey,
  } = props;

  const [cat, setCat] = useState<Cat>("models");
  const [query, setQuery] = useState("");
  const [dataDir, setDataDir] = useState("");
  const [cacheError, setCacheError] = useState("");
  const [ignoreText, setIgnoreText] = useState(settings.ignore_rules.join("\n"));
  const [modalOpen, setModalOpen] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [modelError, setModelError] = useState("");
  const [newKey, setNewKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState("");
  const [keyMsg, setKeyMsg] = useState("");

  useEffect(() => {
    setIgnoreText(settings.ignore_rules.join("\n"));
  }, [settings.ignore_rules]);

  useEffect(() => {
    setNewKey("");
    setKeyError("");
    setKeyMsg("");
  }, [settings.provider]);

  const saveApiKey = async () => {
    const val = newKey.trim();
    if (!val) {
      setKeyError("请输入新的 API Key。");
      return;
    }
    setKeyBusy(true);
    setKeyError("");
    setKeyMsg("");
    try {
      await onUpdateApiKey(val);
      setNewKey("");
      setKeyMsg("API Key 已校验并保存。");
    } catch (e) {
      setKeyError(`保存失败，已回滚到上一个可用配置：${String(e)}`);
    } finally {
      setKeyBusy(false);
    }
  };

  const clearApiKey = async () => {
    setKeyBusy(true);
    setKeyError("");
    setKeyMsg("");
    try {
      await onRemoveApiKey();
    } catch (e) {
      setKeyError(`移除 Key 失败，原配置保持不变：${String(e)}`);
      setKeyBusy(false);
    }
  };

  useEffect(() => {
    api
      .getDataDir()
      .then((d) => setDataDir(d))
      .catch(() => {});
  }, []);

  const patch = (p: Partial<Settings>) => onChange({ ...settings, ...p });

  const q = query.trim().toLowerCase();
  const hit = (name: string) => q === "" || name.toLowerCase().includes(q);
  const vis = (c: Cat, name: string) => (q ? hit(name) : cat === c);

  // 扫描
  const showIgnore = vis("scan", "扫描忽略规则");
  const showConcurrency = vis("scan", "并发");
  const showBudget = vis("scan", "预算上限");
  const showPrices = vis("scan", "价格表");
  const showProject = vis("scan", "项目");
  const gScan = showIgnore || showConcurrency || showBudget || showPrices || showProject;

  // 外观
  const showTheme = vis("appearance", "主题");
  const showLightTheme = vis("appearance", "代码高亮（亮）");
  const showDarkTheme = vis("appearance", "代码高亮（暗）");
  const showCodeFont = vis("appearance", "代码字号");
  const showLineNumbers = vis("appearance", "行号");
  const showReduceMotion = vis("appearance", "动效减弱");
  const showDefaultView = vis("appearance", "默认视图");
  const gAppearance =
    showTheme ||
    showLightTheme ||
    showDarkTheme ||
    showCodeFont ||
    showLineNumbers ||
    showReduceMotion ||
    showDefaultView;

  // 通用
  const showTimeout = vis("general", "超时");
  const showProxy = vis("general", "代理");
  const showPitfalls = vis("general", "新手易错点");
  const showGlossary = vis("general", "术语表");

  const showReadonly = vis("general", "只读边界");
  const showDataDir = vis("general", "数据目录");
  const gReq = showTimeout || showProxy;
  const gAux = showPitfalls || showGlossary;
  const gPrivacy = showReadonly || showDataDir;

  // 模型页
  const modelKeywords = ["模型", "服务商", "上下文", "预算", "添加模型", "移除", "刷新", "api key"];
  const gModels =
    q === ""
      ? cat === "models"
      : modelKeywords.some((k) => k.includes(q) || q.includes(k.toLowerCase()));

  const showAbout = q ? hit("关于") || hit("版本") : cat === "about";

  // 请求预算
  const showRequestBudget = q ? hit("单次请求 token 预算") || hit("请求预算") : cat === "models";

  const commitIgnore = () => {
    const list = ignoreText
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const uniq = Array.from(new Set(list));
    if (uniq.join("\n") !== settings.ignore_rules.join("\n")) {
      patch({ ignore_rules: uniq });
    }
  };

  const clearCache = async () => {
    setCacheError("");
    try {
      await api.clearCache();
      onCacheCleared();
    } catch (e) {
      setCacheError(String(e));
    }
  };

  const refreshCatalog = async (refresh: boolean) => {
    setCatalogBusy(true);
    setModelError("");
    try {
      await onCatalogRefresh(settings.provider, refresh);
    } catch (e) {
      setModelError(String(e));
    } finally {
      setCatalogBusy(false);
    }
  };

  const setCurrent = async (provider: string, id: string) => {
    setModelBusy(true);
    setModelError("");
    try {
      await onSetCurrentModel(provider, id);
    } catch (e) {
      setModelError(`保存失败，已回滚到原模型：${String(e)}`);
    } finally {
      setModelBusy(false);
    }
  };

  const removeEntry = async (provider: string, id: string) => {
    setModelBusy(true);
    setModelError("");
    try {
      await onRemoveModel(provider, id);
    } catch (e) {
      setModelError(String(e));
    } finally {
      setModelBusy(false);
    }
  };

  const onModalAdded = async () => {
    setModelError("");
    await onModelsChanged(settings.provider, false);
  };

  const entries: ModelEntry[] = catalog?.models ?? [];
  const addedList = entries.filter((m) => m.added);
  const availableList = entries.filter((m) => !m.added);
  const currentWindow =
    entries.find((m) => m.is_current)?.context_length ??
    entries.find((m) => m.provider === settings.provider && m.id === settings.model)?.context_length ??
    null;
  const budget = settings.request_budget_tokens;
  const budgetErr =
    currentWindow && budget > currentWindow
      ? `单次请求预算 ${budget.toLocaleString()} 超过当前模型上下文窗口 ${currentWindow.toLocaleString()}，发送会被拦截。`
      : "";

  const providerName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;

  const renderModelRows = (items: ModelEntry[]) =>
    items.map((m) => (
      <tr key={`${m.provider}:${m.id}`} className={m.is_current ? "cur" : ""}>
        <td>
          <div className="mt-name">{modelDisplayName(m.id)}</div>
          <div className="mt-id mono">{m.id}</div>
        </td>
        <td>{providerName(m.provider)}</td>
        <td className="mono">
          {m.context_length ? ctxLabel(m.context_length) : <span className="mt-unknown">未知</span>}
        </td>
        <td>
          {m.is_current ? (
            <span className="mt-badge cur">当前</span>
          ) : m.manual ? (
            <span className="mt-badge manual">手动</span>
          ) : (
            <span className="mt-badge">可用</span>
          )}
        </td>
        <td className="mt-actions">
          <button
            className="btn plain"
            disabled={m.is_current || modelBusy}
            onClick={() => {
              if (!modelBusy) void setCurrent(m.provider, m.id);
            }}
          >
            {m.is_current ? "当前" : "设为当前"}
          </button>
          <button
            className="btn plain danger"
            disabled={modelBusy}
            onClick={() => removeEntry(m.provider, m.id)}
          >
            移除
          </button>
        </td>
      </tr>
    ));

  const themeLabel = THEMES.find((t) => t.v === settings.theme)?.l ?? settings.theme;
  const lightThemeLabel =
    LIGHT_CODE_THEMES.find((t) => t.id === settings.code_theme_light)?.label ?? settings.code_theme_light;
  const darkThemeLabel =
    DARK_CODE_THEMES.find((t) => t.id === settings.code_theme_dark)?.label ?? settings.code_theme_dark;

  const anyVisible =
    gModels || gScan || gAppearance || gReq || gAux || gPrivacy || showAbout;

  return (
    <div className="settings-root">
      <aside className="set-nav">
        <div className="set-search">
          <Icon name="search" className="sm" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索设置项"
            spellCheck={false}
            aria-label="搜索设置项"
          />
          {query ? (
            <button className="set-search-clear" onClick={() => setQuery("")} title="清除搜索" aria-label="清除搜索">
              <Icon name="close" className="xs" />
            </button>
          ) : null}
        </div>
        <nav className="set-nav-list" aria-label="设置分类">
          {CATS.map((c) => (
            <button
              key={c.id}
              className={`set-nav-item ${cat === c.id && !q ? "on" : ""}`}
              onClick={() => {
                setCat(c.id);
                setQuery("");
              }}
            >
              {c.label}
            </button>
          ))}
        </nav>
      </aside>

      <div className="settings-scroll">
        <div className="settings-page">
          {q ? <div className="set-search-title">搜索结果</div> : null}
          {!anyVisible ? <div className="set-empty">没有匹配的设置项</div> : null}

          {gModels ? (
            <>
              <div className="set-head model-head">
                <div>
                  <h1>模型</h1>
                  <p className="set-head-desc">
                    模型清单来自服务商 `/models` 接口并缓存在本地；接口不可用时可在「添加模型 → 高级」中手动填写模型 id。
                  </p>
                </div>
                <div className="set-head-actions">
                  <button className="btn" onClick={() => refreshCatalog(true)} disabled={catalogBusy}>
                    <Icon name="refresh" className="sm" />
                    {catalogBusy ? "刷新中" : "刷新"}
                  </button>
                  <button className="btn primary" onClick={() => setModalOpen(true)}>
                    <Icon name="plus" className="sm" />
                    添加模型
                  </button>
                </div>
              </div>

              <section className="set-key-block">
                <div className="set-key-head">
                  <div>
                    <div className="set-key-title">
                      API Key
                      <span className="set-key-provider">{providerName(settings.provider)}</span>
                    </div>
                    <div className="set-key-sub">
                      修改 Key 时会先真实校验并拉取模型列表，失败则保留原配置并回滚；移除 Key 将立即返回首次向导。
                    </div>
                  </div>
                  <span className={`mt-badge ${keyConfigured ? "cur" : "manual"}`}>
                    {keyConfigured ? "已配置" : "未配置"}
                  </span>
                </div>
                <div className="set-key-row">
                  <div className="set-key-input-wrap">
                    <input
                      type={showKey ? "text" : "password"}
                      className="set-key-input mono"
                      value={newKey}
                      onChange={(e) => {
                        setNewKey(e.target.value);
                        setKeyError("");
                        setKeyMsg("");
                      }}
                      placeholder={keyConfigured ? "输入新的 API Key 以替换" : "输入 API Key"}
                      spellCheck={false}
                      autoComplete="off"
                      aria-label="API Key"
                    />
                    <button
                      className="set-key-eye"
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      title={showKey ? "隐藏" : "显示"}
                      aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                    >
                      <Icon name={showKey ? "eyeOff" : "eye"} className="sm" />
                    </button>
                  </div>
                  <button
                    className="btn primary"
                    onClick={saveApiKey}
                    disabled={keyBusy || !newKey.trim()}
                  >
                    {keyBusy ? "校验中" : "保存并校验"}
                  </button>
                  <button
                    className="btn plain danger"
                    onClick={clearApiKey}
                    disabled={keyBusy || !keyConfigured}
                    title="移除后将立即返回首次向导"
                  >
                    移除 Key
                  </button>
                </div>
                {keyError ? <div className="set-error set-key-msg">{keyError}</div> : null}
                {keyMsg ? <div className="set-key-ok">{keyMsg}</div> : null}
              </section>

              {modelError ? <div className="set-error">{modelError}</div> : null}
              {catalog?.error ? (
                <div className="set-notice">
                  {catalog.error}
                  {catalog.stale ? "（当前显示的是本地缓存）" : ""}
                </div>
              ) : null}
              {catalog?.models_unavailable ? (
                <div className="set-notice">该服务商不支持自动列出模型，可在「添加模型 → 高级」中手动输入模型 id。</div>
              ) : null}

              <div className="model-table-wrap">
                {entries.length === 0 ? (
                  <div className="model-empty">
                    <div className="model-empty-line">尚未添加模型</div>
                    <div className="model-empty-desc">
                      点击右上「添加模型」选择服务商并获取模型列表，或手动填写模型 id。
                    </div>
                  </div>
                ) : (
                  <table className="model-table">
                    <thead>
                      <tr>
                        <th>模型名</th>
                        <th>服务商</th>
                        <th>上下文</th>
                        <th>状态</th>
                        <th className="mt-actions">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="mt-group">
                        <td colSpan={5}>已添加</td>
                      </tr>
                      {addedList.length > 0 ? (
                        renderModelRows(addedList)
                      ) : (
                        <tr className="mt-empty-row">
                          <td colSpan={5}>暂无已添加模型</td>
                        </tr>
                      )}
                      {availableList.length > 0 ? (
                        <>
                          <tr className="mt-group divider">
                            <td colSpan={5}>服务商列表</td>
                          </tr>
                          {renderModelRows(availableList)}
                        </>
                      ) : null}
                    </tbody>
                  </table>
                )}
              </div>

              {showRequestBudget ? (
                <section className="set-group model-budget">
                  <h2 className="set-group-title">请求预算</h2>
                  <Item
                    name="单次请求 token 预算"
                    desc="每次请求发送给模型的最大 token 数（产品策略，独立于模型上下文窗口）；超过当前模型窗口时禁止发送并提示。"
                    num
                  >
                    <input
                      className="set-input mono num"
                      type="number"
                      min={1000}
                      step={1000}
                      value={budget}
                      onChange={(e) =>
                        patch({ request_budget_tokens: Math.max(1000, Number(e.target.value) || 32000) })
                      }
                    />
                  </Item>
                  {budgetErr ? <div className="set-error">{budgetErr}</div> : null}
                  <div className="set-hint-line">
                    当前模型上下文窗口：
                    {currentWindow ? `${ctxLabel(currentWindow)} tokens` : "未知（接口未返回，可在添加模型时手动填写）"}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}

          {gScan ? (
            <section className="set-group">
              <h2 className="set-group-title">扫描与预算</h2>

              {showIgnore ? (
                <Item name="扫描忽略规则" desc="每行一个目录名或通配符，保存后对新扫描生效" stack>
                  <textarea
                    className="set-textarea mono"
                    rows={5}
                    value={ignoreText}
                    onChange={(e) => setIgnoreText(e.target.value)}
                    onBlur={commitIgnore}
                    spellCheck={false}
                    placeholder="每行一个目录名或通配符"
                  />
                </Item>
              ) : null}

              {showConcurrency ? (
                <Item name="并发" desc="同时进行的生成与解析请求数量（1–8）" num>
                  <input
                    className="set-input mono num"
                    type="number"
                    min={1}
                    max={8}
                    value={settings.concurrency}
                    onChange={(e) =>
                      patch({ concurrency: Math.min(8, Math.max(1, Number(e.target.value) || 4)) })
                    }
                  />
                </Item>
              ) : null}

              {showBudget ? (
                <Item
                  name="预算上限"
                  desc="扫描阶段 AI 生成累计消耗的 token 上限；达到后立即停止后续 AI 讲解，静态解析结果保留，弹窗会标明已触达预算上限"
                  num
                >
                  <input
                    className="set-input mono num"
                    type="number"
                    min={1000}
                    step={1000}
                    value={settings.max_budget_tokens}
                    onChange={(e) =>
                      patch({ max_budget_tokens: Math.max(1000, Number(e.target.value) || 400000) })
                    }
                  />
                </Item>
              ) : null}

              {showPrices ? (
                <div className="set-subgroup">
                  <h3 className="set-subgroup-title">价格表（高级，可选）</h3>
                  <Item name="输入价格（每百万 token，美元）" desc="未命中缓存的输入 token 单价；三项全为 0 时扫描结束显示「无法估算」" num>
                    <input
                      className="set-input mono num"
                      type="number"
                      min={0}
                      step={0.01}
                      value={settings.price_input_per_m}
                      onChange={(e) =>
                        patch({ price_input_per_m: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </Item>
                  <Item name="输出价格（每百万 token，美元）" desc="模型输出 token 单价" num>
                    <input
                      className="set-input mono num"
                      type="number"
                      min={0}
                      step={0.01}
                      value={settings.price_output_per_m}
                      onChange={(e) =>
                        patch({ price_output_per_m: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </Item>
                  <Item name="缓存命中价格（每百万 token，美元）" desc="命中提示缓存的输入 token 单价；留 0 时按输入价格计" num>
                    <input
                      className="set-input mono num"
                      type="number"
                      min={0}
                      step={0.01}
                      value={settings.price_cache_per_m}
                      onChange={(e) =>
                        patch({ price_cache_per_m: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </Item>
                  <div className="set-hint-line">
                    来源：{settings.price_source || "DeepSeek 官方价格页 https://api-docs.deepseek.com/quick_start/pricing"}
                    <br />
                    生效/抓取日期：{settings.price_effective || "2026-12-31；deepseek-flash 非高峰价，高峰时段（UTC 周一至周五 01:00–04:00、06:00–10:00）为 2 倍"}
                    <br />
                    默认填的是 deepseek-flash 非高峰价（输入未命中 $0.15、缓存命中 $0.003、输出 $0.60 每百万 token）；按实际服务商与时段修改，三项全为 0 时摘要显示「无法估算」。
                  </div>
                </div>
              ) : null}

              {showProject ? (
                <Item
                  name="项目"
                  desc={
                    projectRoot ? (
                      <span className="mono" title={displayPath(projectRoot)}>
                        {displayPath(projectRoot)}
                      </span>
                    ) : (
                      "未打开项目"
                    )
                  }
                  stack
                >
                  <div className="set-inline">
                    <button className="btn" onClick={onOpenProject}>
                      <Icon name="folder" className="sm" />
                      打开项目
                    </button>
                    {scanning ? (
                      <>
                        {scanPaused ? (
                          <button className="btn" onClick={() => onPauseScan(false)}>
                            继续扫描
                          </button>
                        ) : (
                          <button className="btn" onClick={() => onPauseScan(true)}>
                            暂停扫描
                          </button>
                        )}
                        <button className="btn plain" onClick={onCancelScan}>
                          取消扫描
                        </button>
                      </>
                    ) : (
                      <button className="btn" onClick={onRescan} disabled={!projectRoot}>
                        重新扫描
                      </button>
                    )}
                    {projectName ? <span className="set-hint">{projectName}</span> : null}
                  </div>
                </Item>
              ) : null}
            </section>
          ) : null}

          {gAppearance ? (
            <section className="set-group">
              <h2 className="set-group-title">显示与主题</h2>

              {showTheme ? (
                <Item name="主题" desc={`当前：${themeLabel}`}>
                  <div className="set-seg">
                    {THEMES.map((t) => (
                      <button
                        key={t.v}
                        className={settings.theme === t.v ? "on" : ""}
                        onClick={() => patch({ theme: t.v })}
                      >
                        {t.l}
                      </button>
                    ))}
                  </div>
                </Item>
              ) : null}

              {showLightTheme ? (
                <Item name="代码高亮（亮）" desc={`当前：${lightThemeLabel}`}>
                  <div className="set-seg">
                    {LIGHT_CODE_THEMES.map((t) => (
                      <button
                        key={t.id}
                        className={settings.code_theme_light === t.id ? "on" : ""}
                        onClick={() => patch({ code_theme_light: t.id })}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </Item>
              ) : null}

              {showDarkTheme ? (
                <Item name="代码高亮（暗）" desc={`当前：${darkThemeLabel}`}>
                  <div className="set-seg">
                    {DARK_CODE_THEMES.map((t) => (
                      <button
                        key={t.id}
                        className={settings.code_theme_dark === t.id ? "on" : ""}
                        onClick={() => patch({ code_theme_dark: t.id })}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </Item>
              ) : null}

              {showCodeFont ? (
                <Item name="代码字号" desc="调整代码编辑器字号（11–18px）">
                  <div className="set-inline">
                    <input
                      className="set-range"
                      type="range"
                      min={11}
                      max={18}
                      step={1}
                      value={settings.font_size}
                      onChange={(e) => patch({ font_size: Number(e.target.value) })}
                    />
                    <span className="set-range-val mono">{settings.font_size}px</span>
                  </div>
                </Item>
              ) : null}

              {showLineNumbers ? (
                <Item name="行号" desc="在代码编辑器中显示行号">
                  <Toggle
                    checked={settings.show_line_numbers}
                    onChange={(v) => patch({ show_line_numbers: v })}
                    label="行号"
                  />
                </Item>
              ) : null}

              {showReduceMotion ? (
                <Item name="动效减弱" desc="关闭过渡与动画效果">
                  <Toggle
                    checked={settings.reduce_motion}
                    onChange={(v) => patch({ reduce_motion: v })}
                    label="动效减弱"
                  />
                </Item>
              ) : null}

              {showDefaultView ? (
                <Item name="默认视图" desc="打开项目后默认进入的视图">
                  <div className="set-seg">
                    <button
                      className={settings.default_view === "files" ? "on" : ""}
                      onClick={() => patch({ default_view: "files" })}
                    >
                      文件
                    </button>
                    <button
                      className={settings.default_view === "pseudocode" ? "on" : ""}
                      onClick={() => patch({ default_view: "pseudocode" })}
                    >
                      伪代码
                    </button>
                  </div>
                </Item>
              ) : null}
            </section>
          ) : null}

          {gReq ? (
            <section className="set-group">
              <h2 className="set-group-title">请求与网络</h2>

              {showTimeout ? (
                <Item name="超时（秒）" desc="单次请求等待响应的最长时间">
                  <input
                    className="set-input mono num"
                    type="number"
                    value={settings.timeout_secs}
                    onChange={(e) => patch({ timeout_secs: Math.max(5, Number(e.target.value) || 120) })}
                  />
                </Item>
              ) : null}

              {showProxy ? (
                <Item name="代理" desc="访问服务商时使用的 HTTP 代理，可留空" stack>
                  <input
                    className="set-input mono"
                    value={settings.proxy}
                    onChange={(e) => patch({ proxy: e.target.value })}
                    placeholder="http://127.0.0.1:7890"
                    spellCheck={false}
                  />
                </Item>
              ) : null}
            </section>
          ) : null}

          {gAux ? (
            <section className="set-group">
              <h2 className="set-group-title">辅助讲解</h2>

              {showPitfalls ? (
                <Item name="新手易错点" desc="生成与展示新手容易误解的地方">
                  <Toggle
                    checked={settings.pitfalls}
                    onChange={(v) => patch({ pitfalls: v })}
                    label="新手易错点"
                  />
                </Item>
              ) : null}

              {showGlossary ? (
                <Item name="术语表" desc="汇总项目自造名词、别名与同名异义">
                  <Toggle
                    checked={settings.glossary}
                    onChange={(v) => patch({ glossary: v })}
                    label="术语表"
                  />
                </Item>
              ) : null}

            </section>
          ) : null}

          {gPrivacy ? (
            <section className="set-group">
              <h2 className="set-group-title">隐私与只读</h2>

              {showReadonly ? (
                <Item
                  name="只读边界"
                  desc="不修改项目目录中的任何文件；索引、缓存与笔记只写入应用数据目录，API Key 只存于 Windows 凭据管理器。敏感文件（.env、*.pem、*.key、id_rsa*、secrets.*）只标记存在，不读取内容。"
                />
              ) : null}

              {showDataDir ? (
                <Item name="数据目录" desc="索引、缓存与笔记的存放位置" stack>
                  <div className="set-inline">
                    <span className="set-path mono">{dataDir ? displayPath(dataDir) : "未知"}</span>
                    <button className="btn" onClick={clearCache}>
                      <Icon name="trash" className="sm" />
                      清理缓存
                    </button>
                  </div>
                  {cacheError ? <div className="set-error">{cacheError}</div> : null}
                </Item>
              ) : null}
            </section>
          ) : null}

          {showAbout ? (
            <section className="set-group">
              <h2 className="set-group-title">关于</h2>
              <div className="set-about">
                <div className="set-about-brand">
                  AXONCODE <span>STUDIO</span>
                </div>
                <div className="set-about-meta">
                  版本 0.1.0 · Tauri 2 · React · Monaco Editor · tree-sitter · SQLite · d3-force
                </div>
                <div className="set-about-meta">面向非技术用户与新手开发者的本地只读项目阅读器</div>
              </div>
            </section>
          ) : null}
        </div>
      </div>

      {modalOpen ? (
        <AddModelModal
          providers={providers}
          initialProvider={settings.provider}
          settings={settings}
          onClose={() => setModalOpen(false)}
          onAdded={onModalAdded}
        />
      ) : null}
    </div>
  );
}
