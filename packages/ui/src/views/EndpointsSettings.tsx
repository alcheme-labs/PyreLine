import { useEffect, useState } from "react";
import {
  api,
  type EndpointConfigRow,
  type ProviderCatalogRow,
} from "../api";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage } from "../i18n/messages";

type Draft = EndpointConfigRow & { api_key: string };

const PRESETS: Array<{ label: string; row: EndpointConfigRow }> = [
  {
    label: "OpenRouter",
    row: {
      endpoint_id: "openrouter",
      kind: "openai_compat",
      base_url: "https://openrouter.ai/api/v1",
      api_key_env: "OPENROUTER_API_KEY",
      models: ["qwen/qwen3.6-flash"],
      default_model: "qwen/qwen3.6-flash",
      display_name: "OpenRouter",
      headers: {
        "HTTP-Referer": "https://xinhuo.local",
        "X-Title": "PYRELINE",
      },
    },
  },
  {
    label: "OpenAI",
    row: {
      endpoint_id: "openai",
      kind: "openai",
      api_key_env: "OPENAI_API_KEY",
      models: ["gpt-4.1-mini"],
      default_model: "gpt-4.1-mini",
      display_name: "OpenAI",
    },
  },
  {
    label: "DeepSeek",
    row: {
      endpoint_id: "deepseek",
      kind: "openai_compat",
      base_url: "https://api.deepseek.com/v1",
      api_key_env: "DEEPSEEK_API_KEY",
      models: ["deepseek-chat"],
      default_model: "deepseek-chat",
      display_name: "DeepSeek",
    },
  },
  {
    label: "SiliconFlow",
    row: {
      endpoint_id: "siliconflow-cn",
      kind: "openai_compat",
      base_url: "https://api.siliconflow.cn/v1",
      api_key_env: "SILICONFLOW_CN_API_KEY",
      models: ["deepseek-ai/DeepSeek-V3"],
      default_model: "deepseek-ai/DeepSeek-V3",
      display_name: "SiliconFlow (China)",
    },
  },
  {
    label: "Kimi",
    row: {
      endpoint_id: "moonshotai-cn",
      kind: "openai_compat",
      base_url: "https://api.moonshot.cn/v1",
      api_key_env: "MOONSHOT_API_KEY",
      models: ["moonshot-v1-auto"],
      default_model: "moonshot-v1-auto",
      display_name: "Moonshot (China)",
    },
  },
  {
    label: "Ollama",
    row: {
      endpoint_id: "ollama",
      kind: "openai_compat",
      base_url: "http://127.0.0.1:11434/v1",
      api_key_env: "OLLAMA_API_KEY",
      models: ["llama3.2"],
      default_model: "llama3.2",
      display_name: "Ollama",
    },
  },
];

function emptyDraft(): Draft {
  return {
    endpoint_id: "",
    kind: "openai_compat",
    base_url: "https://",
    api_key_env: "",
    models: ["model-id"],
    default_model: "model-id",
    api_key: "",
  };
}

function headersToText(h?: Record<string, string>): string {
  if (!h) return "";
  return Object.entries(h)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf(":");
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function EndpointsSettings(props: {
  open: boolean;
  onClose(): void;
  onSaved(): void;
}) {
  const { ui } = useI18n();
  const [rows, setRows] = useState<Draft[]>([]);
  const [keyStatus, setKeyStatus] = useState<
    Record<string, { configured: boolean; local?: boolean }>
  >({});
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [probeMsg, setProbeMsg] = useState<Record<number, string>>({});
  const [catalogQ, setCatalogQ] = useState("");
  const [catalog, setCatalog] = useState<ProviderCatalogRow[]>([]);
  const [catalogBusy, setCatalogBusy] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setErr(null);
    setOk(null);
    setProbeMsg({});
    let cancelled = false;
    void (async () => {
      try {
        const [cfg, listed] = await Promise.all([
          api.getEndpointsConfig(),
          api.listEndpoints(),
        ]);
        if (cancelled) return;
        const status: Record<string, { configured: boolean; local?: boolean }> =
          {};
        for (const e of listed.endpoints) {
          status[e.api_key_env ?? e.endpoint_id] = {
            configured: !!e.key_configured,
            local: !!e.local_no_key,
          };
        }
        setKeyStatus(status);
        setRows(cfg.endpoints.map((e) => ({ ...e, api_key: "" })));
      } catch (e) {
        if (!cancelled) {
          setErr(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.open]);

  if (!props.open) return null;

  const update = (i: number, patch: Partial<Draft>) => {
    setRows((prev) =>
      prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)),
    );
  };

  const addPreset = (preset: EndpointConfigRow) => {
    setRows((prev) => {
      if (prev.some((r) => r.endpoint_id === preset.endpoint_id)) {
        setErr(formatMessage(ui.endpoints.exists, { endpoint: preset.endpoint_id }));
        return prev;
      }
      setErr(null);
      return [...prev, { ...preset, api_key: "" }];
    });
  };

  const searchCatalog = async (force = false) => {
    setCatalogBusy(true);
    setErr(null);
    try {
      const res = await api.listProviderCatalog({
        q: catalogQ.trim() || undefined,
        force,
      });
      setCatalog(res.providers.slice(0, 40));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setCatalogBusy(false);
    }
  };

  const addFromCatalog = async (id: string) => {
    setErr(null);
    try {
      const { draft } = await api.draftFromCatalog(id);
      addPreset(draft);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const probe = async (i: number) => {
    const r = rows[i];
    if (!r?.endpoint_id.trim()) {
      setProbeMsg((m) => ({ ...m, [i]: ui.endpoints.enterId }));
      return;
    }
    setProbeMsg((m) => ({ ...m, [i]: ui.endpoints.probing }));
    try {
      const res = await api.probeEndpoint({
        endpoint_id: r.endpoint_id.trim(),
        model_id: r.default_model.trim() || undefined,
        draft: {
          kind: r.kind,
          base_url: r.base_url,
          api_key_env: r.api_key_env,
          default_model: r.default_model,
          headers: r.headers,
          api_key: r.api_key.trim() || undefined,
        },
      });
      setProbeMsg((m) => ({
        ...m,
        [i]: res.ok ? `✓ ${res.message}` : `✗ ${res.message}`,
      }));
    } catch (e) {
      setProbeMsg((m) => ({
        ...m,
        [i]: e instanceof Error ? e.message : String(e),
      }));
    }
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const endpoints: EndpointConfigRow[] = rows.map((r) => {
        const endpoint_id = r.endpoint_id.trim();
        const api_key_env = r.api_key_env.trim();
        const default_model = r.default_model.trim();
        const models = (Array.isArray(r.models) ? r.models : [])
          .map((m) => m.trim())
          .filter(Boolean);
        if (!endpoint_id) throw new Error(ui.endpoints.idRequired);
        if (!api_key_env) throw new Error(formatMessage(ui.endpoints.keyEnvRequired, { endpoint: endpoint_id }));
        if (!default_model) throw new Error(formatMessage(ui.endpoints.defaultModelRequired, { endpoint: endpoint_id }));
        if (!models.includes(default_model)) models.unshift(default_model);
        const row: EndpointConfigRow = {
          endpoint_id,
          kind: r.kind,
          api_key_env,
          models,
          default_model,
        };
        if (r.display_name?.trim()) row.display_name = r.display_name.trim();
        if (r.headers && Object.keys(r.headers).length) row.headers = r.headers;
        if (r.kind === "openai_compat") {
          const base = (r.base_url ?? "").trim();
          if (!base) throw new Error(formatMessage(ui.endpoints.baseUrlRequired, { endpoint: endpoint_id }));
          row.base_url = base;
        } else if (r.base_url?.trim()) {
          row.base_url = r.base_url.trim();
        }
        return row;
      });
      const secrets: Record<string, string> = {};
      for (const r of rows) {
        const key = r.api_key.trim();
        if (key) secrets[r.api_key_env.trim()] = key;
      }
      await api.saveEndpointsConfig(endpoints, secrets);
      setOk(ui.endpoints.saved);
      props.onSaved();
      const listed = await api.listEndpoints();
      const status: Record<string, { configured: boolean; local?: boolean }> =
        {};
      for (const e of listed.endpoints) {
        status[e.api_key_env ?? e.endpoint_id] = {
          configured: !!e.key_configured,
          local: !!e.local_no_key,
        };
      }
      setKeyStatus(status);
      setRows((prev) => prev.map((r) => ({ ...r, api_key: "" })));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        className="modal-card endpoints-modal"
        role="dialog"
        aria-labelledby="endpoints-title"
      >
        <header className="modal-head">
          <h2 id="endpoints-title">{ui.endpoints.title}</h2>
          <button type="button" className="icon-btn" onClick={props.onClose}>
            ×
          </button>
        </header>
        <div className="modal-body endpoints-body">
          <p className="muted tiny">{ui.endpoints.help}</p>
          <div className="endpoints-presets">
            {PRESETS.map((p) => (
              <button
                key={p.row.endpoint_id}
                type="button"
                className="ghost"
                onClick={() => addPreset(p.row)}
              >
                + {p.row.endpoint_id === "siliconflow-cn" ? ui.endpoints.siliconFlow : p.label}
              </button>
            ))}
            <button
              type="button"
              className="ghost"
              onClick={() => setRows((prev) => [...prev, emptyDraft()])}
            >
              {ui.endpoints.custom}
            </button>
          </div>
          <div className="endpoints-catalog">
            <div className="endpoints-catalog-bar">
              <input
                value={catalogQ}
                onChange={(e) => setCatalogQ(e.target.value)}
                placeholder={ui.endpoints.catalogPlaceholder}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void searchCatalog();
                }}
              />
              <button
                type="button"
                className="ghost"
                disabled={catalogBusy}
                onClick={() => void searchCatalog()}
              >
                {catalogBusy ? "…" : ui.endpoints.search}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={catalogBusy}
                onClick={() => void searchCatalog(true)}
              >
                {ui.endpoints.refreshCatalog}
              </button>
            </div>
            {catalog.length > 0 && (
              <ul className="endpoints-catalog-list">
                {catalog.map((p) => (
                  <li key={p.id}>
                    <div>
                      <strong>{p.name}</strong>
                      <span className="muted tiny">
                        {" "}
                        {p.id} · {p.model_count} models
                        {p.api ? ` · ${p.api}` : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => void addFromCatalog(p.id)}
                    >
                      {ui.common.add}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {err && <div className="msg-warn">{err}</div>}
          {ok && <div className="msg-info">{ok}</div>}
          {rows.length === 0 ? (
            <p className="muted">{ui.endpoints.empty}</p>
          ) : (
            <ul className="endpoints-list">
              {rows.map((r, i) => (
                <li key={`${r.endpoint_id}-${i}`} className="endpoints-card">
                  <div className="endpoints-card-head">
                    <strong>
                      {r.display_name || r.endpoint_id || ui.endpoints.newEndpoint}
                    </strong>
                    <span
                      className={`key-pill ${
                        keyStatus[r.api_key_env]?.configured ||
                        keyStatus[r.api_key_env]?.local
                          ? "ok"
                          : "missing"
                      }`}
                    >
                      {keyStatus[r.api_key_env]?.configured
                        ? ui.endpoints.keyConfigured
                        : keyStatus[r.api_key_env]?.local
                          ? ui.endpoints.localNoKey
                          : ui.endpoints.keyMissing}
                    </span>
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => void probe(i)}
                    >
                      {ui.endpoints.probe}
                    </button>
                    <button
                      type="button"
                      className="linkish"
                      onClick={() =>
                        setRows((prev) => prev.filter((_, j) => j !== i))
                      }
                    >
                      {ui.common.delete}
                    </button>
                  </div>
                  {probeMsg[i] && (
                    <p className="muted tiny endpoints-probe">{probeMsg[i]}</p>
                  )}
                  <div className="endpoints-grid">
                    <label>
                      ID
                      <input
                        value={r.endpoint_id}
                        onChange={(e) =>
                          update(i, { endpoint_id: e.target.value })
                        }
                        placeholder="siliconflow"
                      />
                    </label>
                    <label>
                      {ui.endpoints.displayName}
                      <input
                        value={r.display_name ?? ""}
                        onChange={(e) =>
                          update(i, { display_name: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      {ui.endpoints.type}
                      <select
                        value={r.kind}
                        onChange={(e) =>
                          update(i, {
                            kind: e.target.value as EndpointConfigRow["kind"],
                          })
                        }
                      >
                        <option value="openai_compat">openai_compat</option>
                        <option value="openai">openai</option>
                        <option value="anthropic">anthropic</option>
                        <option value="google">google</option>
                      </select>
                    </label>
                    <label>
                      {ui.endpoints.envName}
                      <input
                        value={r.api_key_env}
                        onChange={(e) =>
                          update(i, { api_key_env: e.target.value })
                        }
                        placeholder="SILICONFLOW_API_KEY"
                      />
                    </label>
                    <label className="span-2">
                      Base URL
                      <input
                        value={r.base_url ?? ""}
                        onChange={(e) =>
                          update(i, { base_url: e.target.value })
                        }
                        placeholder="https://api.siliconflow.cn/v1"
                      />
                    </label>
                    <label className="span-2">
                      API Key
                      <input
                        type="password"
                        autoComplete="off"
                        value={r.api_key}
                        onChange={(e) => update(i, { api_key: e.target.value })}
                        placeholder={
                          keyStatus[r.api_key_env]?.configured
                            ? ui.endpoints.keySavedPlaceholder
                            : keyStatus[r.api_key_env]?.local
                              ? ui.endpoints.localKeyPlaceholder
                              : ui.endpoints.pasteKeyPlaceholder
                        }
                      />
                    </label>
                    <label>
                      {ui.endpoints.defaultModel}
                      <input
                        value={r.default_model}
                        onChange={(e) =>
                          update(i, { default_model: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      {ui.endpoints.presetModels}
                      <input
                        value={r.models.join(", ")}
                        onChange={(e) =>
                          update(i, {
                            models: e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                    </label>
                    <label className="span-2">
                      {ui.endpoints.headers}
                      <textarea
                        rows={2}
                        value={headersToText(r.headers)}
                        onChange={(e) =>
                          update(i, {
                            headers: textToHeaders(e.target.value),
                          })
                        }
                        placeholder={"HTTP-Referer: https://xinhuo.local"}
                      />
                    </label>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer className="modal-foot">
          <button type="button" className="ghost" onClick={props.onClose}>
            {ui.common.close}
          </button>
          <button
            type="button"
            className="solid"
            disabled={busy || rows.length === 0}
            onClick={() => void save()}
          >
            {busy ? ui.common.saving : ui.common.save}
          </button>
        </footer>
      </div>
    </div>
  );
}
