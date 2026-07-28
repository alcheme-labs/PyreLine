import { describe, expect, it } from "vitest";
import {
  allowlistedTools,
  toolsForNodeConfig,
} from "../../../src/agent/model-node.js";
import type { XhTool } from "../../../src/agent/tools/index.js";
import { z } from "zod";

function fake(name: string): XhTool {
  return {
    name,
    description: name,
    params_schema: z.object({}),
    effect_profile: "read_only",
    async execute() {
      return { content: "ok" };
    },
  };
}

const all = ["read", "write", "edit", "bash", "grep"].map(fake);

describe("toolsForNodeConfig deferred", () => {
  it("filters to always_load when deferred", () => {
    const cfg = {
      allow_tools: ["read", "write", "edit", "bash", "grep"],
      harness: {
        tools: {
          deferred: true,
          always_load: ["read", "bash", "load_tool"],
        },
      },
    };
    const active = toolsForNodeConfig(cfg, all);
    expect(active.map((t) => t.name).sort()).toEqual(["bash", "read"]);
    const pool = allowlistedTools(cfg, all);
    expect(pool.map((t) => t.name).sort()).toEqual(
      ["bash", "edit", "grep", "read", "write"].sort(),
    );
  });

  it("uses parseHarness defaults for always_load when deferred alone", () => {
    const cfg = {
      allow_tools: ["read", "write", "edit", "bash", "grep"],
      harness: { tools: { deferred: true } },
    };
    expect(toolsForNodeConfig(cfg, all).map((t) => t.name).sort()).toEqual(
      ["bash", "edit", "read"].sort(),
    );
  });

  it("keeps allowlist when deferred off", () => {
    const cfg = {
      allow_tools: ["read", "write"],
      harness: { tools: { deferred: false } },
    };
    expect(toolsForNodeConfig(cfg, all).map((t) => t.name).sort()).toEqual([
      "read",
      "write",
    ]);
  });
});
