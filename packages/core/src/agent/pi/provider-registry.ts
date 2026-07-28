import {
  createProvider,
  envApiKeyAuth,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import type { ErrorEnvelope } from "@xinhuo/contracts";
import type { EndpointConfig } from "../endpoints-config.js";
import { isLocalBaseUrl } from "../endpoint-url.js";

export interface ModelHandle {
  endpoint_id: string;
  model_id: string;
}

/** 内部类型，不出 packages/core/src/agent/pi/ */
export interface PiModelRef {
  endpoint_id: string;
  model_id: string;
  provider: Provider;
  model: Model<string>;
  /** Resolved at resolve(); createProvider.streamSimple does not inject auth. */
  apiKey: string;
  /** Must be passed into streamSimple options (Provider.headers are not auto-merged). */
  headers?: Record<string, string>;
}

const DEFAULT_BASE: Record<EndpointConfig["kind"], string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com",
  openai_compat: "",
};

function validationError(message: string, code: string): ErrorEnvelope {
  return {
    code,
    category: "validation",
    retryable: false,
    message,
    evidence: [],
  };
}

function throwEnvelope(env: ErrorEnvelope): never {
  throw Object.assign(new Error(env.message), env);
}

function buildModel(
  ep: EndpointConfig,
  modelId: string,
  api: string,
  baseUrl: string,
): Model<string> {
  return {
    id: modelId,
    name: modelId,
    api,
    provider: ep.endpoint_id,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8192,
  };
}

function buildProvider(ep: EndpointConfig): Provider {
  const baseUrl = ep.base_url ?? DEFAULT_BASE[ep.kind];
  if (ep.kind === "openai_compat" && !baseUrl) {
    throwEnvelope(validationError("openai_compat requires base_url", "MISSING_BASE_URL"));
  }
  const models = ep.models.map((id) => {
    const api =
      ep.kind === "anthropic"
        ? "anthropic-messages"
        : ep.kind === "google"
          ? "google-generative-ai"
          : ep.kind === "openai"
            ? "openai-responses"
            : "openai-completions";
    return buildModel(ep, id, api, baseUrl);
  });
  const api =
    ep.kind === "anthropic"
      ? anthropicMessagesApi()
      : ep.kind === "google"
        ? googleGenerativeAIApi()
        : ep.kind === "openai"
          ? openAIResponsesApi()
          : openAICompletionsApi();
  const headers = { ...(ep.headers ?? {}) };
  delete headers.authorization;
  delete headers.Authorization;
  return createProvider({
    id: ep.endpoint_id,
    name: ep.display_name ?? ep.endpoint_id,
    baseUrl,
    headers: Object.keys(headers).length ? headers : undefined,
    auth: {
      apiKey: envApiKeyAuth(`${ep.endpoint_id} API key`, [ep.api_key_env]),
    },
    models,
    api,
  });
}

export class ProviderRegistry {
  private readonly byId: Map<string, EndpointConfig>;
  private readonly providers = new Map<string, Provider>();

  constructor(endpoints: EndpointConfig[]) {
    this.byId = new Map(endpoints.map((e) => [e.endpoint_id, e]));
  }

  /** Hot-reload endpoint configs (clears cached providers). */
  replace(endpoints: EndpointConfig[]): void {
    this.byId.clear();
    this.providers.clear();
    for (const e of endpoints) this.byId.set(e.endpoint_id, e);
  }

  resolve(handle: ModelHandle): PiModelRef {
    const ep = this.byId.get(handle.endpoint_id);
    if (!ep) {
      throwEnvelope(
        validationError(`unknown endpoint: ${handle.endpoint_id}`, "UNKNOWN_ENDPOINT"),
      );
    }
    // Preset + models.dev merge are menus, not hard allowlists.
    const baseUrl = ep.base_url ?? DEFAULT_BASE[ep.kind];
    const local = isLocalBaseUrl(baseUrl);
    const envKey = process.env[ep.api_key_env];
    let apiKey = envKey;
    if (!apiKey) {
      if (local) {
        apiKey = "local";
      } else {
        throwEnvelope(
          validationError(
            `missing env ${ep.api_key_env}`,
            "MISSING_API_KEY",
          ),
        );
      }
    }
    let provider = this.providers.get(ep.endpoint_id);
    if (!provider) {
      provider = buildProvider(ep);
      this.providers.set(ep.endpoint_id, provider);
    }
    let model = provider.getModels().find((m) => m.id === handle.model_id);
    if (!model) {
      const api =
        ep.kind === "anthropic"
          ? "anthropic-messages"
          : ep.kind === "google"
            ? "google-generative-ai"
            : ep.kind === "openai"
              ? "openai-responses"
              : "openai-completions";
      model = buildModel(ep, handle.model_id, api, baseUrl);
    }
    const headers = { ...(ep.headers ?? {}) };
    delete headers.authorization;
    delete headers.Authorization;
    return {
      endpoint_id: handle.endpoint_id,
      model_id: handle.model_id,
      provider,
      model,
      apiKey,
      headers: Object.keys(headers).length ? headers : undefined,
    };
  }

  listAvailable(): ModelHandle[] {
    const out: ModelHandle[] = [];
    for (const ep of this.byId.values()) {
      for (const model_id of ep.models) {
        out.push({ endpoint_id: ep.endpoint_id, model_id });
      }
    }
    return out;
  }
}
