import { describe, expect, it } from "vitest";
import type { ExecutionPlan } from "@xinhuo/contracts";
import { resolveErrorRoute } from "../../../src/agent/graph/error-policy.js";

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

function plan(over: Partial<ExecutionPlan> = {}): ExecutionPlan {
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
    entry_nodes: ["A"],
    terminal_nodes: ["E"],
    resolved_node_instances: [],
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
    ...over,
  };
}

const err = {
  code: "X",
  category: "transient" as const,
  retryable: true,
  message: "boom",
  evidence: [] as string[],
};

describe("resolveErrorRoute", () => {
  it("prefers error edge from transition_table", () => {
    const p = plan({
      transition_table: [
        {
          source_node: "A",
          source_terminal_status: "failed",
          target_node: "E",
          kind: "error",
          priority: 0,
        },
      ],
      fallback_targets: { A: "F" },
    });
    const route = resolveErrorRoute(p, "A", err);
    expect(route?.target_node).toBe("E");
  });

  it("uses fallback_targets when no error edge", () => {
    const p = plan({ fallback_targets: { A: "F" } });
    expect(resolveErrorRoute(p, "A", err)?.target_node).toBe("F");
  });

  it("returns null when no route → run failed", () => {
    expect(resolveErrorRoute(plan(), "A", err)).toBeNull();
  });
});
