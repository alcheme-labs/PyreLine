import { describe, expect, it } from "vitest";
import type { DataEnvelope, ExecutionPlan } from "@xinhuo/contracts";
import {
  EnvelopeMergeConflict,
  EnvelopeRouter,
} from "../../../src/agent/graph/envelope-router.js";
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

function basePlan(
  bindings: ExecutionPlan["resolved_port_bindings"],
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
    entry_nodes: ["A"],
    terminal_nodes: ["B"],
    resolved_node_instances: [],
    resolved_node_types: [],
    resolved_schemas: {},
    resolved_capabilities: {},
    resolved_callable_agent_catalog: [],
    resolved_agent_invocation_policy: invocationPolicy,
    resolved_port_bindings: bindings,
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

function env(
  id: string,
  hash: string,
  sequence: number,
  node = "A",
  port = "out",
): DataEnvelope {
  return {
    envelope_id: id,
    schema_ref: "json",
    schema_version: "1",
    payload: { id },
    producer: { run_id: "r", node_id: node, execution_id: "x" },
    target_binding_ref: port,
    sequence,
    content_hash: hash,
    provenance: [],
    goal_spine_version: 1,
    created_at: 1,
    sensitivity: "public",
  };
}

describe("EnvelopeRouter", () => {
  it("routes an envelope only through its declared output port", () => {
    const plan = basePlan([
      {
        source: { node_id: "clarify", output_port: "goal" },
        target: { node_id: "scale", input_port: "goal" },
        mapping: { schema_ref: "goal_contract" },
        merge_policy: "single",
      },
      {
        source: { node_id: "clarify", output_port: "need_input" },
        target: { node_id: "ask_user", input_port: "approval" },
        mapping: { schema_ref: "approval_envelope" },
        merge_policy: "single",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const runtime = createInitialGraphState(plan);

    const routed = router.route(
      "clarify",
      [
        env("goal", "goal-hash", 0, "clarify", "goal"),
        env("question", "question-hash", 1, "clarify", "need_input"),
      ],
      runtime,
    );

    expect(routed).toEqual([
      {
        target_node: "ask_user",
        envelopes: [
          expect.objectContaining({
            envelope_id: "question",
            target_binding_ref: "clarify.need_input->ask_user.approval",
          }),
        ],
      },
      {
        target_node: "scale",
        envelopes: [
          expect.objectContaining({
            envelope_id: "goal",
            target_binding_ref: "clarify.goal->scale.goal",
          }),
        ],
      },
    ]);
  });

  it("collect sorts by ordering/sequence reproducibly", () => {
    const plan = basePlan([
      {
        source: { node_id: "A", output_port: "out" },
        target: { node_id: "B", input_port: "in" },
        mapping: {},
        ordering: 2,
        merge_policy: "collect",
      },
      {
        source: { node_id: "A", output_port: "out2" },
        target: { node_id: "B", input_port: "in" },
        mapping: {},
        ordering: 1,
        merge_policy: "collect",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const runtime = createInitialGraphState(plan);
    const routed = router.route(
      "A",
      [env("e2", "h2", 0, "A", "out"), env("e1", "h1", 0, "A", "out2")],
      runtime,
    );
    expect(routed).toHaveLength(1);
    expect(routed[0]!.envelopes.map((e) => e.envelope_id)).toEqual([
      "e1",
      "e2",
    ]);
  });

  it("preserves collected inputs across producer completion batches", () => {
    const plan = basePlan([
      {
        source: { node_id: "A", output_port: "out" },
        target: { node_id: "C", input_port: "in" },
        mapping: {},
        ordering: 2,
        merge_policy: "collect",
      },
      {
        source: { node_id: "B", output_port: "out" },
        target: { node_id: "C", input_port: "in" },
        mapping: {},
        ordering: 1,
        merge_policy: "collect",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const fromA = env("e-a", "h-a", 0, "A");
    fromA.target_binding_ref = "A.out->C.in";
    const fromB = env("e-b", "h-b", 0, "B");
    fromB.target_binding_ref = "B.out->C.in";

    const afterA = router.mergeInputs("C", [fromA]);
    const afterB = router.mergeInputs("C", [...afterA, fromB]);

    expect(afterB.map((item) => item.envelope_id)).toEqual(["e-b", "e-a"]);
  });

  it("duplicate content_hash is ignored (R-5)", () => {
    const plan = basePlan([
      {
        source: { node_id: "A", output_port: "out" },
        target: { node_id: "B", input_port: "in" },
        mapping: {},
        merge_policy: "collect",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const a = env("e1", "same", 0);
    const b = env("e2", "same", 1);
    const merged = router.mergeInputs("B", [a, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.envelope_id).toBe("e1");
  });

  it("reject_conflict fails on different hashes", () => {
    const plan = basePlan([
      {
        source: { node_id: "A", output_port: "out" },
        target: { node_id: "B", input_port: "in" },
        mapping: {},
        merge_policy: "reject_conflict",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const a = env("e1", "h1", 0);
    a.target_binding_ref = "A.out->B.in";
    const b = env("e2", "h2", 1);
    b.target_binding_ref = "A.out->B.in";
    expect(() => router.mergeInputs("B", [a, b])).toThrow(EnvelopeMergeConflict);
  });

  it("reject_conflict still detects a conflict from a later batch", () => {
    const plan = basePlan([
      {
        source: { node_id: "A", output_port: "out" },
        target: { node_id: "B", input_port: "in" },
        mapping: {},
        merge_policy: "reject_conflict",
      },
    ]);
    const router = new EnvelopeRouter(plan);
    const first = env("e1", "h1", 0);
    first.target_binding_ref = "A.out->B.in";
    const changed = env("e2", "h2", 1);
    changed.target_binding_ref = "A.out->B.in";

    const pending = router.mergeInputs("B", [first]);

    expect(() => router.mergeInputs("B", [...pending, changed])).toThrow(
      EnvelopeMergeConflict,
    );
  });
});
