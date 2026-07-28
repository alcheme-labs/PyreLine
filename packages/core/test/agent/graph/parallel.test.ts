import { describe, expect, it } from "vitest";
import type { ExecutionPlan } from "@xinhuo/contracts";
import {
  partitionReadyNodes,
  runParallel,
} from "../../../src/agent/graph/parallel.js";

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

function emptyPlan(): ExecutionPlan {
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
    entry_nodes: [],
    terminal_nodes: [],
    resolved_node_instances: [
      {
        node_id: "r1",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
      {
        node_id: "r2",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
      {
        node_id: "w1",
        type_ref: { type_id: "tool", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
    ],
    resolved_node_types: [],
    resolved_schemas: {},
    resolved_capabilities: {},
    resolved_callable_agent_catalog: [],
    resolved_agent_invocation_policy: invocationPolicy,
    resolved_port_bindings: [],
    resolved_mappings: {},
    transition_table: [],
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

describe("parallel", () => {
  it("two read_only nodes go parallel", async () => {
    const plan = emptyPlan();
    const types = new Map([
      ["r1", { effect_profile: "read_only" }],
      ["r2", { effect_profile: "read_only" }],
    ]);
    const { parallel, serial } = partitionReadyNodes(
      plan,
      ["r1", "r2"],
      types,
    );
    expect(parallel).toEqual(["r1", "r2"]);
    expect(serial).toEqual([]);

    const started: string[] = [];
    const results = await runParallel(parallel, async (id) => {
      started.push(id);
      await new Promise((r) => setTimeout(r, 20));
      return {
        status: "completed" as const,
        outputs: [],
        state_patch: {},
        evidence: [],
        effect_receipts: [],
      };
    });
    expect(started).toHaveLength(2);
    expect(results.size).toBe(2);
  });

  it("writer is serial and exclusive vs read", () => {
    const plan = emptyPlan();
    const types = new Map([
      ["r1", { effect_profile: "read_only" }],
      ["w1", { effect_profile: "idempotent_write" }],
    ]);
    const { parallel, serial } = partitionReadyNodes(
      plan,
      ["r1", "w1"],
      types,
    );
    expect(parallel).toEqual(["r1"]);
    expect(serial).toEqual(["w1"]);
  });
});
