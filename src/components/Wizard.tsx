import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { Estimate, ModelOption, ProviderPreset, Settings, VerifyResult } from "../types";
import { modelDisplayName } from "../modelNames";
import { Icon } from "../icons";
import { isVerifySuccess, networkVerifyResult, normalizeVerifyResult, verifyFailureText } from "../verify";

interface Props {
  providers: ProviderPreset[];
  initialSettings: Settings;
  initialVerify?: VerifyResult | null;
  onComplete: (settings: Settings, root: string) => void;
}

const STEPS = [
  { n: "01", title: "连接模型", desc: "你的 API Key 只进入 Windows 凭据管理器，不落明文。" },
  { n: "02", title: "选择项目", desc: "项目目录全程只读，缓存写入应用数据目录。" },
  { n: "03", title: "生成路线图", desc: "扫描完成后，可以在设置中更换模型或清理缓存。" },
];

/** 校验失败块：一句话结论 + 可执行建议（最多 2 行），原始响应折叠进「详情」可展开/复制。 */
function VerifyFailBlock({
  res,
  onRetry,
  onChangeProvider,
  busy,
  retrying,
}: {
  res: VerifyResult;
  onRetry: () => void;
  onChangeProvider: () => void;
  busy: boolean;
  retrying: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = verifyFailureText(res);
  const detail = (res.error_detail || "").trim();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(detail || text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  };
  return (
    <>
      <div className="wz-verify-row wz-verify-fail">
        <span className="err-mark">!</span>
        <span className="err-text" title={text}>
          {text}
        </span>
        <span className="wz-verify-actions">
          <button className="wz-link wz-retry" onClick={onRetry} disabled={busy}>
            {retrying ? (
              <>
                <span className="spinner xs" />
                校验中
              </>
            ) : (
              "重试"
            )}
          </button>
          <button className="wz-link" onClick={onChangeProvider} disabled={busy}>
            更换服务商
          </button>
        </span>
      </div>
      {detail ? (
        <div className="wz-verify-detail-wrap">
          <button
            className="wz-detail-toggle"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            <Icon name="chevron" className={`xs ${open ? "rot90" : ""}`} />
            详情
          </button>
          {open ? (
            <div className="wz-verify-detail">
              <div className="wz-verify-detail-bar">
                <span>原始响应</span>
                <button className="wz-link" onClick={copy}>
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
              <pre className="mono">{detail}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function Wizard({ providers, initialSettings, initialVerify, onComplete }: Props) {
  const [step, setStep] = useState(1);
  const [providerId, setProviderId] = useState(initialSettings.provider || "deepseek");
  const [baseUrl, setBaseUrl] = useState(initialSettings.base_url || "https://api.deepseek.com");
  const [model, setModel] = useState(initialSettings.model || "");
  const [timeoutSecs, setTimeoutSecs] = useState(initialSettings.timeout_secs || 120);
  const [proxy, setProxy] = useState(initialSettings.proxy || "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [verify, setVerify] = useState<VerifyResult | null>(initialVerify ?? null);
  const [verifying, setVerifying] = useState(false);
  const [formError, setFormError] = useState("");
  const [stepError, setStepError] = useState("");
  const [projectPath, setProjectPath] = useState(initialSettings.last_project ?? "");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [starting, setStarting] = useState(false);
  const providerGridRef = useRef<HTMLDivElement | null>(null);
  const verifySeq = useRef(0);
  const currentProvider = useMemo(
    () => providers.find((p) => p.id === providerId) ?? providers[0],
    [providers, providerId],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .hasApiKey(providerId)
      .then((v) => {
        if (!cancelled) setKeyConfigured(v);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [providerId]);

  const selectProvider = (p: ProviderPreset) => {
    setProviderId(p.id);
    setBaseUrl(p.base_url);
    setModel(p.default_model);
    setApiKey("");
    setVerify(null);
    setFormError("");
    setStepError("");
  };

  const doVerify = useCallback(
    async (opts?: { silent?: boolean }): Promise<VerifyResult | null> => {
      const key = apiKey.trim();
      const useSaved = !key && keyConfigured;
      if (!key && !useSaved) {
        if (!opts?.silent) setFormError("请先填写 API Key。");
        return null;
      }
      if (!baseUrl.trim()) {
        if (!opts?.silent) setFormError("Base URL 不能为空，请在「高级」中填写。");
        return null;
      }
      const seq = ++verifySeq.current;
      setVerifying(true);
      if (!opts?.silent) setFormError("");
      try {
        const raw = await api.verifyProvider({
          provider: providerId,
          apiKey: key || undefined,
          baseUrl: baseUrl.trim() || undefined,
          model: model.trim() || undefined,
          timeoutSecs,
          proxy: proxy.trim() || undefined,
        });
        if (seq !== verifySeq.current) return raw;
        const res = normalizeVerifyResult(raw);
        setVerify(res);
        if (isVerifySuccess(res)) {
          setFormError("");
          const opts2 = res.models;
          if (!model.trim() && opts2.length > 0) {
            const def = opts2.find((m) => m.default) ?? opts2[0];
            setModel(def.id);
          }
        }
        return res;
      } catch (e) {
        if (seq !== verifySeq.current) return null;
        const res = networkVerifyResult(e);
        setVerify(res);
        return res;
      } finally {
        if (seq === verifySeq.current) setVerifying(false);
      }
    },
    [apiKey, baseUrl, keyConfigured, model, providerId, proxy, timeoutSecs],
  );

  useEffect(() => {
    if (step !== 1) return;
    const key = apiKey.trim();
    if (key.length < 8 && !(keyConfigured && !key)) return;
    if (!baseUrl.trim()) return;
    const t = window.setTimeout(() => {
      doVerify({ silent: true });
    }, 700);
    return () => window.clearTimeout(t);
  }, [apiKey, baseUrl, keyConfigured, providerId, doVerify, step]);

  const pickModel = (m: ModelOption) => {
    setModel(m.id);
  };

  const changeProvider = () => {
    verifySeq.current++;
    setVerifying(false);
    setVerify(null);
    setApiKey("");
    setFormError("");
    setStepError("");
    setStep(1);
    requestAnimationFrame(() => providerGridRef.current?.scrollIntoView({ block: "nearest" }));
  };

  const continueStep1 = async () => {
    setFormError("");
    const key = apiKey.trim();
    if (!key && !keyConfigured) {
      setFormError("请先填写 API Key。");
      return;
    }
    // 必须通过一次真实校验（拉取模型列表成功）才允许进入下一步
    const res = await doVerify();
    if (!res || !isVerifySuccess(res)) {
      if (res && !res.ok) setFormError(verifyFailureText(res));
      return;
    }
    if (key) {
      try {
        await api.saveApiKey(providerId, key);
      } catch (e) {
        setFormError(`保存 API Key 失败：${String(e)}`);
        return;
      }
      setApiKey("");
      setKeyConfigured(true);
    }
    const next: Settings = {
      ...initialSettings,
      provider: providerId,
      base_url: baseUrl.trim() || currentProvider?.base_url || "",
      model: model.trim(),
      adapter: currentProvider?.adapter ?? "openai",
      timeout_secs: timeoutSecs,
      proxy: proxy.trim(),
    };
    try {
      await api.updateSettings(next);
    } catch (e) {
      setFormError(String(e));
      return;
    }
    setStep(2);
  };

  const pickFolder = async () => {
    try {
      const res = await open({ directory: true, multiple: false, title: "选择项目文件夹" });
      if (typeof res === "string") {
        setProjectPath(res);
        setEstimate(null);
        setStepError("");
      }
    } catch (e) {
      setStepError(String(e));
    }
  };

  const goEstimate = async () => {
    if (!projectPath.trim()) {
      setStepError("请选择一个项目文件夹。");
      return;
    }
    setEstimating(true);
    setStepError("");
    try {
      const est = await api.estimateProject(projectPath, initialSettings.ignore_rules, true);
      setEstimate(est);
      setStep(3);
    } catch (e) {
      setStepError(String(e));
    } finally {
      setEstimating(false);
    }
  };

  const startScan = async () => {
    if (!projectPath.trim()) return;
    setStarting(true);
    setStepError("");
    // 进入应用前再真实校验一次（拉取模型列表成功），失败留在当前页
    const res = await doVerify();
    if (!res || !isVerifySuccess(res)) {
      if (res && !res.ok) setStepError(verifyFailureText(res));
      setStarting(false);
      return;
    }
    try {
      const finalSettings: Settings = {
        ...initialSettings,
        provider: providerId,
        base_url: baseUrl.trim() || currentProvider?.base_url || "",
        model: model.trim(),
        adapter: currentProvider?.adapter ?? "openai",
        timeout_secs: timeoutSecs,
        proxy: proxy.trim(),
        onboarding_done: true,
        last_project: projectPath,
      };
      await api.updateSettings(finalSettings);
      await api.openProject(projectPath);
      onComplete(finalSettings, projectPath);
    } catch (e) {
      setStepError(String(e));
      setStarting(false);
    }
  };

  const models = verify?.models ?? [];

  return (
    <div className="wizard-root">
      <div className="wizard">
        <div className="wz-left">
          <div className="wz-left-main">
            <div className="wz-brand">
              AXONCODE <span>STUDIO</span>
            </div>
            <div className="wz-cmd mono">&gt; axoncode studio</div>
            <h1>
              先读懂，
              <br />
              再动手。
            </h1>
            <p className="wz-lead">
              面向非技术用户与新手开发者的只读代码阅读环境。本地解析与切块、领域语言讲解、AI 对话与影响面分析，全部从同一份只读项目视图展开。
            </p>
            <div className="wz-steps">
              {STEPS.map((s) => (
                <div key={s.n} className={`wz-step ${step === Number(s.n) ? "on" : ""} ${step > Number(s.n) ? "done" : ""}`}>
                  <div className="wz-step-n mono">{s.n}</div>
                  <div>
                    <div className="wz-step-t">{s.title}</div>
                    <div className="wz-step-d">{s.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="wz-foot">本地只读 · 缓存仅位于应用数据目录</div>
        </div>

        <div className="wz-right">
          <div className="wz-panel">
            {step === 1 && (
              <>
                <div className="wz-panel-head">
                  <div className="wz-eyebrow mono">STEP 01 / 03</div>
                  <h2>
                    连接你的 AI 模型<span className="caret">_</span>
                  </h2>
                  <p className="wz-sub">选择服务商，填入 API Key。其余参数已按常用配置预填，可在「高级」中调整。</p>
                </div>
                <div className="wz-provider-grid" ref={providerGridRef}>
                  {providers.map((p) => (
                    <button
                      key={p.id}
                      className={`wz-provider ${providerId === p.id ? "on" : ""}`}
                      onClick={() => selectProvider(p)}
                    >
                      <span className="wz-provider-name">{p.name}</span>
                      <span className="wz-provider-host">{p.key_url ? p.host_hint : "自定义 / 本地"}</span>
                    </button>
                  ))}
                </div>
                <div className="wz-preset mono">
                  {currentProvider?.key_url ? currentProvider.key_url : "自定义或本地模型（Ollama / LM Studio）"}
                </div>

                <div className="wz-field">
                  <label>API Key</label>
                  <div className="wz-input-wrap">
                    <Icon name="key" className="sm" />
                    <input
                      type={showKey ? "text" : "password"}
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setVerify(null);
                        setFormError("");
                      }}
                      placeholder={keyConfigured ? "已配置密钥，留空保持不变" : "粘贴你的 API Key"}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button className="wz-icon-btn" onClick={() => setShowKey((v) => !v)} title={showKey ? "隐藏" : "显示"}>
                      <Icon name={showKey ? "eyeOff" : "eye"} className="sm" />
                    </button>
                  </div>
                </div>

                <button className="wz-adv-toggle" onClick={() => setAdvanced((v) => !v)}>
                  <Icon name="chevron" className={`xs ${advanced ? "rot90" : ""}`} />
                  高级
                </button>
                {advanced && (
                  <div className="wz-adv-grid">
                    <div className="wz-field">
                      <label>Base URL</label>
                      <input className="wz-input mono" value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setVerify(null); }} spellCheck={false} />
                    </div>
                    <div className="wz-field">
                      <label>模型 ID</label>
                      <input
                        className="wz-input mono"
                        value={model}
                        onChange={(e) => { setModel(e.target.value); setVerify(null); }}
                        placeholder="手动填写模型 id"
                        spellCheck={false}
                      />
                    </div>
                    <div className="wz-field half">
                      <label>超时（秒）</label>
                      <input
                        className="wz-input mono"
                        type="number"
                        value={timeoutSecs}
                        onChange={(e) => setTimeoutSecs(Number(e.target.value) || 120)}
                      />
                    </div>
                    <div className="wz-field half">
                      <label>并发</label>
                      <input className="wz-input mono" value={initialSettings.concurrency} disabled />
                    </div>
                    <div className="wz-field half">
                      <label>代理（可选）</label>
                      <input
                        className="wz-input mono"
                        value={proxy}
                        onChange={(e) => setProxy(e.target.value)}
                        placeholder="http://127.0.0.1:7890"
                        spellCheck={false}
                      />
                    </div>
                  </div>
                )}

                <div className={`wz-verify ${verifying ? "busy" : verify ? (verify.ok ? "ok" : "err") : ""}`}>
                  {verifying && !(verify && !verify.ok) && (
                    <div className="wz-verify-row">
                      <span className="spinner" />
                      <span>正在校验连接并获取模型列表</span>
                    </div>
                  )}
                  {!verifying && !verify && (
                    <div className="wz-verify-row muted">
                      <span className="dot-muted" />
                      <span>填写 Key 后自动校验</span>
                    </div>
                  )}
                  {!verifying && verify && verify.ok && (
                    <>
                      <div className="wz-verify-row">
                        <Icon name="check" className="sm ok-ic" />
                        <span className="ok-text">已连接</span>
                        <span className="wz-verify-lat mono">{verify.latency_ms} ms</span>
                        <button className="wz-link" onClick={() => doVerify()}>
                          重新校验
                        </button>
                      </div>
                      {verify.message ? <div className="wz-verify-note">{verify.message}</div> : null}
                      <div className="wz-models">
                        {models.map((m) => (
                          <button
                            key={m.id}
                            className={`wz-model ${model === m.id ? "on" : ""}`}
                            onClick={() => pickModel(m)}
                          >
                            <span className="wz-model-radio" />
                            <span className="wz-model-id mono">{modelDisplayName(m.id)}</span>
                            <span className="wz-model-note">
                              {m.manual ? "手动" : m.context_length ? `${Math.round(m.context_length / 1000)}K` : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {verify && !verify.ok && (
                    <VerifyFailBlock
                      res={verify}
                      onRetry={() => doVerify()}
                      onChangeProvider={changeProvider}
                      busy={verifying}
                      retrying={verifying}
                    />
                  )}
                </div>

                {formError ? <div className="wz-form-error">{formError}</div> : null}

                <div className="wz-actions">
                  <button className="btn primary wz-next" onClick={continueStep1} disabled={verifying}>
                    继续选择项目 →
                  </button>
                </div>
                <div className="wz-legal">Key 仅保存在 Windows 凭据管理器，不写入配置文件与项目目录。</div>
              </>
            )}

            {step === 2 && (
              <>
                <div className="wz-panel-head">
                  <div className="wz-eyebrow mono">STEP 02 / 03</div>
                  <h2>
                    选择项目<span className="caret">_</span>
                  </h2>
                  <p className="wz-sub">选择本地代码目录。AXONCODE STUDIO 只读取文件，不修改项目中的任何内容。</p>
                </div>
                <div className="wz-project-box">
                  <div className="wz-field">
                    <label>项目文件夹</label>
                    <div className="wz-path-row">
                      <div className={`wz-path mono ${projectPath ? "" : "empty"}`} title={projectPath}>
                        {projectPath || "尚未选择文件夹"}
                      </div>
                      <button className="btn" onClick={pickFolder}>
                        <Icon name="folder" className="sm" />
                        选择文件夹
                      </button>
                    </div>
                  </div>
                </div>
                <div className="wz-info-line">
                  <Icon name="check" className="sm" />
                  模型已连接：<span className="mono">{model || "—"}</span>
                </div>
                {stepError ? <div className="wz-form-error">{stepError}</div> : null}
                <div className="wz-actions">
                  <button className="btn" onClick={() => setStep(1)}>
                    <Icon name="arrowLeft" className="sm" />
                    上一步
                  </button>
                  <button className="btn primary" onClick={goEstimate} disabled={estimating || !projectPath}>
                    {estimating ? "正在估算" : "下一步 →"}
                  </button>
                </div>
              </>
            )}

            {step === 3 && estimate && (
              <>
                <div className="wz-panel-head">
                  <div className="wz-eyebrow mono">STEP 03 / 03</div>
                  <h2>
                    生成路线图<span className="caret">_</span>
                  </h2>
                  <p className="wz-sub">先做本地静态扫描：文件树、语言、导入关系、符号切块与依赖图谱。开启模型时再生成中文标题与讲解。</p>
                </div>
                <div className="wz-project-path mono" title={projectPath}>
                  {projectPath}
                </div>
                <div className="wz-est-grid">
                  <div className="wz-est-card">
                    <div className="wz-est-k">文件</div>
                    <div className="wz-est-v mono">{estimate.files}</div>
                  </div>
                  <div className="wz-est-card">
                    <div className="wz-est-k">代码文件</div>
                    <div className="wz-est-v mono">{estimate.source_files}</div>
                  </div>
                  <div className="wz-est-card">
                    <div className="wz-est-k">分批</div>
                    <div className="wz-est-v mono">{estimate.batches}</div>
                  </div>
                  <div className="wz-est-card">
                    <div className="wz-est-k">预计费用</div>
                    <div className="wz-est-v mono">{`≈ $${estimate.est_cost_usd.toFixed(3)}`}</div>
                  </div>
                </div>
                <div className="wz-est-detail">
                  <div className="wz-kv">
                    <span>每批最多</span>
                    <span className="ui-text">6 个文件</span>
                  </div>
                  <div className="wz-kv">
                    <span>预计输入 tokens</span>
                    <span className="mono">{estimate.est_input_tokens.toLocaleString()}</span>
                  </div>
                  <div className="wz-kv">
                    <span>预计输出 tokens</span>
                    <span className="mono">{estimate.est_output_tokens.toLocaleString()}</span>
                  </div>
                  <div className="wz-kv">
                    <span>预算上限</span>
                    <span className="mono">{`${initialSettings.max_budget_tokens.toLocaleString()} tokens`}</span>
                  </div>
                </div>
                <div className="wz-info-line">
                  <Icon name="check" className="sm" />
                  模型：<span className="mono">{model || "—"}</span>
                </div>
                {estimate.excluded.length > 0 ? (
                  <div className="wz-excluded">
                    <span className="wz-excluded-k">排除项</span>
                    <span className="wz-excluded-v mono">{estimate.excluded.join(" · ")}</span>
                  </div>
                ) : null}
                {verify && !verify.ok ? (
                  <div className="wz-final-verify">
                    <VerifyFailBlock
                      res={verify}
                      onRetry={startScan}
                      onChangeProvider={changeProvider}
                      busy={starting || verifying}
                      retrying={starting || verifying}
                    />
                  </div>
                ) : null}
                {stepError ? <div className="wz-form-error">{stepError}</div> : null}
                <div className="wz-actions">
                  <button className="btn" onClick={() => setStep(2)} disabled={starting}>
                    <Icon name="arrowLeft" className="sm" />
                    上一步
                  </button>
                  <button className="btn primary" onClick={startScan} disabled={starting || verifying}>
                    {starting || verifying ? "正在校验连接" : "开始扫描 →"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProjectPicker({ onPicked }: { onPicked: (root: string) => void }) {
  const [err, setErr] = useState("");
  const pick = async () => {
    setErr("");
    try {
      const res = await open({ directory: true, multiple: false, title: "选择项目文件夹" });
      if (typeof res === "string") onPicked(res);
    } catch (e) {
      setErr(String(e));
    }
  };
  return (
    <div className="picker-root">
      <div className="picker-card">
        <div className="wz-brand">
          AXONCODE <span>STUDIO</span>
        </div>
        <h2>选择项目</h2>
        <p>选择一个本地代码目录开始只读阅读。</p>
        <div className="wz-actions">
          <button className="btn primary" onClick={pick}>
            <Icon name="folder" className="sm" />
            选择项目文件夹
          </button>
        </div>
        {err ? <div className="wz-form-error">{err}</div> : null}
      </div>
    </div>
  );
}
