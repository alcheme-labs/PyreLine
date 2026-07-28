import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadModelsDevCatalog,
  mergeModelLists,
} from "../../src/agent/models-dev.js";

describe("models-dev", () => {
  it("mergeModelLists keeps local first then remote extras", () => {
    expect(
      mergeModelLists(["b", "a"], ["a", "c", "b"]),
    ).toEqual(["b", "a", "c"]);
  });

  it("loadModelsDevCatalog uses fetch and caches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xinhuo-md-"));
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return {
        ok: true,
        async json() {
          return {
            openrouter: {
              name: "OpenRouter",
              models: {
                "qwen/qwen3.6-flash": {},
                "~skip/me": {},
                "openai/gpt-4.1-mini": {},
              },
            },
          };
        },
      } as Response;
    }) as typeof fetch;

    const a = await loadModelsDevCatalog({
      cacheDir: dir,
      fetchImpl,
      now: 1_000,
    });
    expect(a.openrouter?.models).toEqual([
      "qwen/qwen3.6-flash",
      "openai/gpt-4.1-mini",
    ]);
    expect(calls).toBe(1);

    const b = await loadModelsDevCatalog({
      cacheDir: dir,
      fetchImpl,
      now: 2_000,
    });
    expect(b.openrouter?.models.length).toBe(2);
    expect(calls).toBe(1);
  });
});
