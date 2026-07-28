import { describe, expect, it } from "vitest";
import type {
  ControlTransition,
  ExecutionPlan,
  NodeResult,
} from "@xinhuo/contracts";
import {
  GraphScheduler,
  createInitialGraphState,
} from "../../../src/agent/graph/scheduler.js";

const invocationPolicy = {
  enabled: false,
  allowed_package_versions: [],
  current_agent_depth: 0,
  max_child_depth: 0,
  max_active_children: 0,
  per_child_budget_ceiling: {},
  total_child_budget_ceiling: {},
  allowed_delegated_scopes: [],
  invocation_mode_allowlist: ["await"] as ["await"],
};

function planOf(
  transitions: ControlTransition[],
  entry: string[],
  terminal: string[],
  nodeIds: string[],
): ExecutionPlan {
  return {
    agent_package_version: {
      package_id: "p",
      exact_version: "1",
      content_hash: "sha256:a",
    },
    loopspec_version: "1",
    run_contract_version: "1",
    system_prompt_snapshot_ref: "p",
    model_config_snapshot_ref: "m",
    entry_nodes: entry,
    terminal_nodes: terminal,
    resolved_node_instances: nodeIds.map((node_id) => ({
      node_id,
      type_ref: { type_id: "condition", contract_version: "1" },
      config: {},
      policy_overrides: {},
    })),
    resolved_node_types: [],
    resolved_schemas: {},
    resolved_capabilities: {},
    resolved_callable_agent_catalog: [],
    resolved_agent_invocation_policy: invocationPolicy,
    resolved_port_bindings: [],
    resolved_mappings: {},
    transition_table: transitions,
    state_access_plan: {},
    concurrency_plan: {},
    checkpoint_plan: {},
    hook_pipeline: [],
    deviation_policy: {},
    error_policies: {},
    fallback_targets: {},
    budget_allocation: {},
    plan_hash: "sha256:plan",
  };
}

function completed(matched?: boolean): NodeResult {
  if (matched === undefined) {
    return {
      status: "completed",
      outputs: [],
      state_patch: {},
      evidence: [],
      effect_receipts: [],
    };
  }
  return {
    status: "completed",
    outputs: [
      {
        envelope_id: "e1",
        schema_ref: "json",
        schema_version: "1",
        payload: { matched },
        producer: { run_id: "r", node_id: "c", execution_id: "x" },
        target_binding_ref: "branch",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 1,
        created_at: 1,
        sensitivity: "public",
      },
    ],
    state_patch: {},
    evidence: [],
    effect_receipts: [],
  };
}

describe("GraphScheduler", () => {
  it("linear A→B→C activates in order", () => {
    const plan = planOf(
      [
        {
          source_node: "A",
          source_terminal_status: "completed",
          target_node: "B",
          kind: "success",
          priority: 0,
        },
        {
          source_node: "B",
          source_terminal_status: "completed",
          target_node: "C",
          kind: "success",
          priority: 0,
        },
      ],
      ["A"],
      ["C"],
      ["A", "B", "C"],
    );
    const sched = new GraphScheduler(plan);
    const state = createInitialGraphState(plan);
    expect(sched.seedReady(state)).toEqual(["A"]);
    expect(sched.onNodeTerminal("A", completed(), state).activate).toEqual([
      "B",
    ]);
    expect(sched.onNodeTerminal("B", completed(), state).activate).toEqual([
      "C",
    ]);
    sched.onNodeTerminal("C", completed(), state);
    expect(sched.isTerminal(state)).toBe(true);
    expect(state.node_status).toMatchObject({
      A: "completed",
      B: "completed",
      C: "completed",
    });
  });

  it("conditional: only one branch lives; sibling skipped (R-22)", () => {
    const plan = planOf(
      [
        {
          source_node: "C",
          source_terminal_status: "completed",
          target_node: "T",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        {
          source_node: "C",
          source_terminal_status: "completed",
          target_node: "F",
          kind: "conditional",
          condition: { matched: false },
          priority: 1,
        },
      ],
      ["C"],
      ["T", "F"],
      ["C", "T", "F"],
    );
    const sched = new GraphScheduler(plan);
    const state = createInitialGraphState(plan);
    sched.seedReady(state);
    const { activate, skip } = sched.onNodeTerminal(
      "C",
      completed(true),
      state,
    );
    expect(activate).toEqual(["T"]);
    expect(skip).toContain("F");
    expect(state.node_status.F).toBe("skipped");
    expect(state.producer_skipped).toContain("F");
  });

  it("error edge activates fallback target", () => {
    const plan = planOf(
      [
        {
          source_node: "A",
          source_terminal_status: "failed",
          target_node: "E",
          kind: "error",
          priority: 0,
        },
      ],
      ["A"],
      ["E"],
      ["A", "E"],
    );
    const sched = new GraphScheduler(plan);
    const state = createInitialGraphState(plan);
    sched.seedReady(state);
    const { activate } = sched.onNodeTerminal(
      "A",
      {
        status: "failed",
        error: {
          code: "X",
          category: "transient",
          retryable: true,
          message: "boom",
          evidence: [],
        },
      },
      state,
    );
    expect(activate).toEqual(["E"]);
    expect(state.node_status.A).toBe("failed");
  });
});
