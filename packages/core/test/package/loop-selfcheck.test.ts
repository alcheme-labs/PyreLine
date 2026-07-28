import { describe, expect, it } from "vitest";
import type { LoopSpec } from "@xinhuo/contracts";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { runSelfCheck } from "../../src/package/loop-selfcheck.js";

function types() {
  const t = new NodeTypeRegistry();
  registerBuiltinNodeTypes(t);
  return t;
}

function conditionSpec(): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: { value: {} },
    output_schema: { branch: {} },
    state_schema: {},
    nodes: [
      {
        node_id: "c",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: { expression: { op: "exists", path: "text" } },
        policy_overrides: {},
      },
    ],
    edges: [],
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
  };
}

describe("runSelfCheck", () => {
  it("clean single-node spec passes", () => {
    const r = runSelfCheck(conditionSpec(), types());
    expect(r.passed).toBe(true);
    expect(r.loop_heuristics).toHaveLength(0);
  });

  it("self-loop without budget is a critical heuristic", () => {
    const spec = conditionSpec();
    spec.edges = [
      {
        edge_id: "e_self",
        transition: {
          source_node: "c",
          source_terminal_status: "completed",
          target_node: "c",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        bindings: [],
      },
    ];
    const r = runSelfCheck(spec, types());
    expect(r.passed).toBe(false);
    expect(r.loop_heuristics.some((h) => h.code === "self_loop")).toBe(true);
  });

  it("flags over-ceiling budget estimate", () => {
    const spec = conditionSpec();
    spec.policy_requirements = {
      tool_catalog_version: "tc-1",
      resource_budget: { max_tool_calls: 999 },
    };
    const r = runSelfCheck(spec, types(), { ceiling_tool_calls: 50 });
    expect(r.budget_simulation.over_ceiling).toBe(true);
    expect(r.passed).toBe(false);
  });
});
