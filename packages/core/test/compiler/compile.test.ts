import { describe, expect, it } from "vitest";
import type {
  CapabilityEnvelope,
  LoopSpec,
  RunContract,
} from "@xinhuo/contracts";
import { computePlanHash } from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import {
  compileExecutionPlan,
  type CompileInput,
} from "../../src/compiler/compile.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";

const ceiling: CapabilityEnvelope = {
  version: 1,
  allow_tools: [
    "model",
    "tools",
    "ledger",
    "memory",
    "approval",
    "child_run",
  ],
  fs_read: ["**/*"],
  fs_write: [],
  shell: "deny",
  network: "deny",
};

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:pkg",
};

function runContract(over: Partial<RunContract> = {}): RunContract {
  return {
    run_contract_id: "rc1",
    run_id: "r1",
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "model_1",
    goal_contract: {
      goal_id: "g1",
      task_id: "t1",
      goal_spine_version: 1,
      objective: "ship",
      definition_of_done: ["done"],
    },
    evidence_contract: {
      contract_id: "ec1",
      requirements: [],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "state_1",
    capability_envelope: ceiling,
    resource_budget: { max_tokens: 1000 },
    tool_catalog_snapshot: { version: "tc-1", tools: [] },
    callable_agent_catalog_snapshot: [],
    agent_invocation_policy: {
      enabled: false,
      allowed_package_versions: [],
      current_agent_depth: 0,
      max_child_depth: 0,
      max_active_children: 0,
      per_child_budget_ceiling: {},
      total_child_budget_ceiling: {},
      allowed_delegated_scopes: [],
      invocation_mode_allowlist: ["await"],
    },
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mem_0",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
    ...over,
  };
}

function linearSpec(): LoopSpec {
  return {
    loopspec_id: "ls1",
    version: "1",
    status: "draft",
    input_schema: { goal: {} },
    output_schema: { result: {} },
    state_schema: { run: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
    nodes: [
      {
        node_id: "n1",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
        label: "A",
        position: { x: 1, y: 2 },
      },
      {
        node_id: "n2",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: { expression: "true" },
        policy_overrides: {},
        label: "B",
        position: { x: 3, y: 4 },
      },
    ],
    edges: [
      {
        edge_id: "e1",
        transition: {
          source_node: "n1",
          source_terminal_status: "completed",
          target_node: "n2",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "n1", output_port: "result" },
            target: { node_id: "n2", input_port: "value" },
            mapping: { schema_ref: "json" },
            merge_policy: "single",
          },
        ],
      },
    ],
  };
}

function inputOf(spec: LoopSpec): CompileInput {
  const types = new NodeTypeRegistry();
  registerBuiltinNodeTypes(types);
  return {
    spec,
    run_contract: runContract(),
    package_ref: pkgRef,
    types,
    system_prompt_snapshot_ref: "prompt_1",
  };
}

describe("compileExecutionPlan", () => {
  it("stable plan_hash; label/position do not change hash", () => {
    const a = compileExecutionPlan(inputOf(linearSpec()));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.plan.plan_hash).toMatch(/^sha256:/);
    expect(a.plan.plan_hash).toBe(
      computePlanHash(
        (({ plan_hash: _, ...rest }) => rest)(a.plan),
      ),
    );

    const moved = linearSpec();
    moved.nodes[0]!.label = "CHANGED";
    moved.nodes[0]!.position = { x: 99, y: 99 };
    const b = compileExecutionPlan(inputOf(moved));
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.plan.plan_hash).toBe(a.plan.plan_hash);
  });

  it("returns ok:false for invalid graph", () => {
    const bad = linearSpec();
    bad.nodes.push({
      node_id: "orphan",
      type_ref: { type_id: "condition", contract_version: "1" },
      config: {},
      policy_overrides: {},
    });
    const r = compileExecutionPlan(inputOf(bad));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.length).toBeGreaterThan(0);
  });
});
