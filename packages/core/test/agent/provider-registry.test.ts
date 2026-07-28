import { describe, expect, it, afterEach } from "vitest";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEndpoints, EndpointConfigSchema } from "../../src/agent/endpoints-config.js";
import { ProviderRegistry } from "../../src/agent/pi/provider-registry.js";

const ENV = "XINHUO_TEST_API_KEY";

afterEach(() => {
  delete process.env[ENV];
});

describe("EndpointConfigSchema / loadEndpoints", () => {
  it("loads valid config", () => {
    const dir = mkdtempSync(join(tmpdir(), "xinhuo-ep-"));
    const file = join(dir, "endpoints.json");
    writeFileSync(
      file,
      JSON.stringify([
        {
          endpoint_id: "local",
          kind: "openai_compat",
          base_url: "http://127.0.0.1:8080/v1",
          api_key_env: ENV,
          models: ["m1"],
          default_model: "m1",
        },
      ]),
    );
    const eps = loadEndpoints(file);
    expect(eps).toHaveLength(1);
    expect(eps[0]!.endpoint_id).toBe("local");
  });

  it("rejects openai_compat without base_url", () => {
    expect(() =>
      EndpointConfigSchema.parse({
        endpoint_id: "local",
        kind: "openai_compat",
        api_key_env: ENV,
        models: ["m1"],
        default_model: "m1",
      }),
    ).toThrow();
  });
});

describe("ProviderRegistry", () => {
  it("lists available handles", () => {
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "http://127.0.0.1:1",
        api_key_env: ENV,
        models: ["a", "b"],
        default_model: "a",
      },
    ]);
    expect(reg.listAvailable()).toEqual([
      { endpoint_id: "e1", model_id: "a" },
      { endpoint_id: "e1", model_id: "b" },
    ]);
  });

  it("resolve throws when remote env key missing", () => {
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "https://api.example.com/v1",
        api_key_env: ENV,
        models: ["a"],
        default_model: "a",
      },
    ]);
    try {
      reg.resolve({ endpoint_id: "e1", model_id: "a" });
      expect.unreachable();
    } catch (err) {
      const e = err as { category?: string; code?: string };
      expect(e.category).toBe("validation");
      expect(e.code).toBe("MISSING_API_KEY");
    }
  });

  it("localhost resolves without mutating process.env", () => {
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "http://127.0.0.1:1",
        api_key_env: ENV,
        models: ["a"],
        default_model: "a",
      },
    ]);
    const ref = reg.resolve({ endpoint_id: "e1", model_id: "a" });
    expect(ref.apiKey).toBe("local");
    expect(process.env[ENV]).toBeUndefined();
  });

  it("passes endpoint headers on PiModelRef", () => {
    process.env[ENV] = "sk-test";
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "https://openrouter.ai/api/v1",
        api_key_env: ENV,
        models: ["a"],
        default_model: "a",
        headers: { "X-Title": "XinHuo" },
      },
    ]);
    const ref = reg.resolve({ endpoint_id: "e1", model_id: "a" });
    expect(ref.headers).toEqual({ "X-Title": "XinHuo" });
  });

  it("openai_compat resolves model_id not in preset list", () => {
    process.env[ENV] = "sk-test";
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "http://127.0.0.1:1",
        api_key_env: ENV,
        models: ["a"],
        default_model: "a",
      },
    ]);
    const ref = reg.resolve({
      endpoint_id: "e1",
      model_id: "vendor/custom-model",
    });
    expect(ref.model_id).toBe("vendor/custom-model");
  });

  it("resolve returns ref when env key present", () => {
    process.env[ENV] = "sk-test";
    const reg = new ProviderRegistry([
      {
        endpoint_id: "e1",
        kind: "openai_compat",
        base_url: "http://127.0.0.1:1",
        api_key_env: ENV,
        models: ["a"],
        default_model: "a",
      },
    ]);
    const ref = reg.resolve({ endpoint_id: "e1", model_id: "a" });
    expect(ref.endpoint_id).toBe("e1");
    expect(ref.model_id).toBe("a");
  });
});
