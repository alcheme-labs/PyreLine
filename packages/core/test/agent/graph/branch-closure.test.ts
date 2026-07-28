import { describe, expect, it } from "vitest";
import type { ControlTransition, ExecutionPlan } from "@xinhuo/contracts";
import {
  computeBranchClosure,
  readyWhenProducersSettled,
} from "../../../src/agent/graph/branch-closure.js";
import { createInitialGraphState } from "../../../src/agent/graph/scheduler.js";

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

function diamond(): ExecutionPlan {
  const transitions: ControlTransition[] = [
    {
      source_node: "S",
      source_terminal_status: "completed",
      target_node: "L",
      kind: "conditional",
      condition: { matched: true },
      priority: 0,
    },
    {
      source_node: "S",
      source_terminal_status: "completed",
      target_node: "R",
      kind: "conditional",
      condition: { matched: false },
      priority: 1,
    },
    {
      source_node: "L",
      source_terminal_status: "completed",
      target_node: "J",
      kind: "success",
      priority: 0,
    },
    {
      source_node: "R",
      source_terminal_status: "completed",
      target_node: "J",
      kind: "success",
      priority: 0,
    },
  ];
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
    entry_nodes: ["S"],
    terminal_nodes: ["J"],
    resolved_node_instances: ["S", "L", "R", "J"].map((node_id) => ({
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

describe("branch-closure", () => {
  it("skips inactive branch transitively; join not blocked by skipped producer", () => {
    const plan = diamond();
    const skip = computeBranchClosure(plan, "S", ["L"]);
    expect(skip).toContain("R");
    expect(skip).not.toContain("J");
    expect(skip).not.toContain("L");

    const runtime = createInitialGraphState(plan);
    runtime.node_status.S = "completed";
    runtime.node_status.L = "completed";
    runtime.node_status.R = "skipped";
    runtime.producer_skipped = ["R"];
    expect(readyWhenProducersSettled(plan, "J", runtime)).toBe(true);
  });

  it("join waits while active producer still running", () => {
    const plan = diamond();
    const runtime = createInitialGraphState(plan);
    runtime.node_status.S = "completed";
    runtime.node_status.L = "running";
    runtime.node_status.R = "skipped";
    runtime.producer_skipped = ["R"];
    expect(readyWhenProducersSettled(plan, "J", runtime)).toBe(false);
  });
});
