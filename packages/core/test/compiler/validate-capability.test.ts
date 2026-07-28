import { describe, expect, it } from "vitest";
import type { CapabilityEnvelope, LoopSpec, NodeTypeContract } from "@xinhuo/contracts";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { validateCapabilityAndEffects } from "../../src/compiler/validate-capability.js";

function type(
  over: Partial<NodeTypeContract> & Pick<NodeTypeContract, "type_id">,
): NodeTypeContract {
  return {
    contract_version: "1",
    config_schema: {},
    input_ports: [],
    output_ports: [],
    state_access: { read: [], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
    lifecycle: {
      can_suspend: false,
      can_resume: false,
      can_cancel: true,
      can_compensate: false,
    },
    error_codes: [],
    ui_manifest: {},
    ...over,
  };
}

function ceiling(allow: string[]): CapabilityEnvelope {
  return {
    version: 1,
    allow_tools: allow,
    fs_read: [],
    fs_write: [],
    shell: "deny",
    network: "deny",
  };
}

function spec(
  over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">,
): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: {},
    output_schema: {},
    state_schema: {},
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
    ...over,
  };
}

describe("validateCapabilityAndEffects", () => {
  it("fails when capability_requirements exceed ceiling (R-9)", () => {
    const reg = new NodeTypeRegistry();
    reg.register(type({ type_id: "t.need", capability_requirements: ["tools", "ledger"] }));
    const s = spec({
      nodes: [
        {
          node_id: "n1",
          type_ref: { type_id: "t.need", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    const issues = validateCapabilityAndEffects(s, reg, ceiling(["tools"]));
    expect(issues.some((i) => i.code === "capability_exceeded")).toBe(true);
  });

  it("fails non_idempotent without recovery declaration (R-9)", () => {
    const reg = new NodeTypeRegistry();
    reg.register(
      type({
        type_id: "t.fx",
        effect_profile: "non_idempotent",
        capability_requirements: ["tools"],
      }),
    );
    const s = spec({
      nodes: [
        {
          node_id: "n1",
          type_ref: { type_id: "t.fx", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    const issues = validateCapabilityAndEffects(s, reg, ceiling(["tools"]));
    expect(issues.some((i) => i.code === "missing_recovery")).toBe(true);
  });

  it("passes non_idempotent with policy_overrides.recovery", () => {
    const reg = new NodeTypeRegistry();
    reg.register(
      type({
        type_id: "t.fx",
        effect_profile: "non_idempotent",
        capability_requirements: ["tools"],
      }),
    );
    const s = spec({
      nodes: [
        {
          node_id: "n1",
          type_ref: { type_id: "t.fx", contract_version: "1" },
          config: {},
          policy_overrides: { recovery: "human_confirm" },
        },
      ],
      edges: [],
    });
    expect(validateCapabilityAndEffects(s, reg, ceiling(["tools"]))).toEqual([]);
  });

  it("rejects empty tool_catalog_version and mandatory hook without timeout", () => {
    const reg = new NodeTypeRegistry();
    reg.register(type({ type_id: "t.ok" }));
    const s = spec({
      policy_requirements: {
        tool_catalog_version: "",
        hook_pipeline: [{ name: "deviation", mandatory: true }],
      },
      nodes: [
        {
          node_id: "n1",
          type_ref: { type_id: "t.ok", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    const issues = validateCapabilityAndEffects(s, reg, ceiling([]));
    expect(issues.some((i) => i.code === "tool_catalog_version_empty")).toBe(true);
    expect(issues.some((i) => i.code === "hook_timeout_missing")).toBe(true);
  });
});
