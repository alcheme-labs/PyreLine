import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeCompatBaseUrl } from "./endpoint-url.js";

const MODELS_DEV_URL = "https://models.dev/api.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Bump when cache shape changes (forces refetch). */
const CACHE_VERSION = 2;

export type ModelsDevProvider = {
  id: string;
  name?: string;
  models: string[];
  /** Env var names from models.dev (first is preferred). */
  env: string[];
  /** OpenAI-compatible / provider API base URL when present. */
  api?: string;
  /** AI SDK package hint from models.dev. */
  npm?: string;
};

type CacheFile = {
  version: number;
  fetched_at: number;
  providers: Record<string, ModelsDevProvider>;
};

function parseApiJson(raw: unknown): Record<string, ModelsDevProvider> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, ModelsDevProvider> = {};
  for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const o = val as Record<string, unknown>;
    const modelsObj = o.models;
    if (!modelsObj || typeof modelsObj !== "object") continue;
    const models = Object.keys(modelsObj as Record<string, unknown>).filter(
      (m) => !m.startsWith("~"),
    );
    if (models.length === 0) continue;
    const env = Array.isArray(o.env)
      ? o.env.filter((e): e is string => typeof e === "string" && !!e)
      : [];
    out[id] = {
      id,
      name: typeof o.name === "string" ? o.name : id,
      models,
      env,
      api: typeof o.api === "string" ? o.api : undefined,
      npm: typeof o.npm === "string" ? o.npm : undefined,
    };
  }
  return out;
}

function readCache(cachePath: string): CacheFile | null {
  try {
    if (!existsSync(cachePath)) return null;
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as CacheFile;
    if (!parsed?.fetched_at || !parsed.providers) return null;
    if (parsed.version !== CACHE_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(cachePath: string, data: CacheFile): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(data), "utf8");
}

/**
 * Load models.dev provider catalog (same source OpenCode uses).
 * Offline: serve stale cache; never throws.
 */
export async function loadModelsDevCatalog(opts: {
  cacheDir: string;
  fetchImpl?: typeof fetch;
  now?: number;
  force?: boolean;
}): Promise<Record<string, ModelsDevProvider>> {
  const cachePath = join(opts.cacheDir, "models.dev.json");
  const now = opts.now ?? Date.now();
  const cached = readCache(cachePath);
  if (
    !opts.force &&
    cached &&
    now - cached.fetched_at < CACHE_TTL_MS
  ) {
    return cached.providers;
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return cached?.providers ?? {};
  }

  try {
    const res = await fetchFn(MODELS_DEV_URL, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`models.dev HTTP ${res.status}`);
    const providers = parseApiJson(await res.json());
    writeCache(cachePath, {
      version: CACHE_VERSION,
      fetched_at: now,
      providers,
    });
    return providers;
  } catch {
    return cached?.providers ?? {};
  }
}

/** Local presets first, then models.dev extras (deduped). */
export function mergeModelLists(
  local: string[],
  remote: string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of local) {
    if (!m || seen.has(m)) continue;
    seen.add(m);
    out.push(m);
  }
  if (remote) {
    for (const m of [...remote].sort((a, b) => a.localeCompare(b))) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

/** Map models.dev npm package → our EndpointConfig.kind. */
export function kindFromNpm(
  npm: string | undefined,
): "openai_compat" | "openai" | "anthropic" | "google" {
  if (!npm) return "openai_compat";
  if (npm.includes("anthropic")) return "anthropic";
  // Vertex needs ADC/project wiring we don't support yet → treat as compat stub
  if (npm.includes("google-vertex")) return "openai_compat";
  if (npm.includes("google")) return "google";
  if (npm === "@ai-sdk/openai" || npm.endsWith("/openai")) return "openai";
  return "openai_compat";
}

export function providerToEndpointDraft(p: ModelsDevProvider): {
  endpoint_id: string;
  kind: "openai_compat" | "openai" | "anthropic" | "google";
  base_url?: string;
  api_key_env: string;
  models: string[];
  default_model: string;
  display_name?: string;
} {
  const kind = kindFromNpm(p.npm);
  const default_model = p.models[0] ?? "model";
  const api_key_env =
    p.env[0] ??
    `${p.id.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase()}_API_KEY`;
  const draft: {
    endpoint_id: string;
    kind: "openai_compat" | "openai" | "anthropic" | "google";
    base_url?: string;
    api_key_env: string;
    models: string[];
    default_model: string;
    display_name?: string;
  } = {
    endpoint_id: p.id,
    kind,
    api_key_env,
    models: p.models.slice(0, 8),
    default_model,
    display_name: p.name,
  };
  if (kind === "openai_compat") {
    const base = normalizeCompatBaseUrl(p.api);
    if (base) draft.base_url = base;
  } else if (p.api) {
    draft.base_url = p.api.replace(/\/+$/, "");
  }
  return draft;
}
