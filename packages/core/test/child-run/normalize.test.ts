import { describe, expect, it } from "vitest";
import type {
  CallableAgentEntry,
  DataEnvelope,
  GoalContract,
  RunContract,
} from "@xinhuo/contracts";
import {
  computeInvocationId,
  normalizeChildRunRequest,
  type ChildRunRequest,
} from "../../src/child-run/normalize.js";
import { contentHash } from "../../src/kernel/canonical.js";

const pkgRef = {
  package_id: "child-pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:child",
};

const cap = {
  version: 1,
  allow_tools: ["read"],
  deny_tools: [],
  fs_read: ["**/*"],
  fs_write: [],
  shell: "deny" as const,
  network: "deny" as const,
  secrets_access: "deny" as const,
};

const catalog: CallableAgentEntry[] = [
  {
    package_id: "child-pkg",
    exact_package_version: "1.0.0",
    display_name: "Child",
    purpose: "test",
    input_schema: {},
    output_schema: { type: "object" },
    evidence_schema: {
      requirements: [
        {
          requirement_id: "e1",
          description: "d",
          evidence_type: "file",
          required: true,
        },
      ],
    },
    required_capabilities: cap,
    default_budget: { max_tool_calls: 3 },
    package_content_hash: "sha256:child",
  },
];

const goal: GoalContract = {
  goal_id: "g1",
  task_id: "t1",
  goal_spine_version: 1,
  objective: "do",
  constraints: [],
  definition_of_done: ["done"],
};

function parentContract(): RunContract {
  return {
    run_contract_id: "rc1",
    run_id: "pr1",
    agent_package_version: {
      package_id: "parent",
      exact_version: "1",
      content_hash: "sha256:p",
    },
    model_config_snapshot_ref: "m",
    goal_contract: goal,
    evidence_contract: {
      contract_id: "ec",
      requirements: [
        {
          requirement_id: "parent-must",
          description: "p",
          evidence_type: "file",
          required: true,
          mandatory_for_descendants: true,
          min_count: 1,
        },
      ],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "sc",
    capability_envelope: cap,
    resource_budget: { max_tool_calls: 50 },
    tool_catalog_snapshot: { version: "1", tools: [] },
    callable_agent_catalog_snapshot: catalog,
    agent_invocation_policy: {
      enabled: true,
      allowed_package_versions: [pkgRef],
      current_agent_depth: 0,
      max_child_depth: 2,
      max_active_children: 2,
      per_child_budget_ceiling: { max_tool_calls: 10 },
      total_child_budget_ceiling: { max_tool_calls: 20 },
      allowed_delegated_scopes: ["fs", "tools"],
      invocation_mode_allowlist: ["await"],
    },
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
  };
}

function req(overrides: Partial<ChildRunRequest> = {}): ChildRunRequest {
  const env: DataEnvelope = {
    envelope_id: "e1",
    schema_ref: "in",
    schema_version: "1",
    payload: { x: 1 },
    producer: { run_id: "pr1", node_id: "n1", execution_id: "ex1" },
    target_binding_ref: "in",
    sequence: 0,
    content_hash: contentHash({ x: 1 }),
    provenance: [],
    goal_spine_version: 1,
    created_at: 1,
    sensitivity: "internal",
  };
  return {
    source: "dynamic_tool",
    parent_run_id: "pr1",
    parent_node_id: "n1",
    parent_execution_id: "ex1",
    source_key: "tool_call:tc1",
    child_agent_package_ref: pkgRef,
    goal,
    input_envelopes: [env],
    artifact_refs: [],
    delegated_scope_request: { fs: true },
    budget_request: { max_tool_calls: 5 },
    mode: "await",
    ...overrides,
  };
}

describe("normalizeChildRunRequest", () => {
  it("computes stable invocation_id", () => {
    const a = computeInvocationId({
      parent_run_id: "pr1",
      parent_node_id: "n1",
      source_key: "tool_call:tc1",
    });
    const b = computeInvocationId({
      parent_run_id: "pr1",
      parent_node_id: "n1",
      source_key: "tool_call:tc1",
    });
    expect(a).toBe(b);
    expect(a.startsWith("sha256:")).toBe(true);
  });

  it("accepts package in catalog ∩ allowed (R-31)", () => {
    const out = normalizeChildRunRequest(req(), parentContract(), catalog);
    expect(out.invocation_id).toBe(
      computeInvocationId({
        parent_run_id: "pr1",
        parent_node_id: "n1",
        source_key: "tool_call:tc1",
      }),
    );
    expect(out.handoff_draft.child_evidence_contract_ref).toMatch(/^evidence:/);
  });

  it("rejects package not in allowed_package_versions", () => {
    const parent = parentContract();
    parent.agent_invocation_policy.allowed_package_versions = [];
    expect(() =>
      normalizeChildRunRequest(req(), parent, catalog),
    ).toThrow(/allowed_package_versions/);
  });

  it("rejects scope outside allowlist", () => {
    expect(() =>
      normalizeChildRunRequest(
        req({ delegated_scope_request: { secrets: true } }),
        parentContract(),
        catalog,
      ),
    ).toThrow(/delegated_scope/);
  });

  it("invocation_replay_conflict on hash mismatch", () => {
    const parent = parentContract();
    const first = normalizeChildRunRequest(req(), parent, catalog);
    expect(() =>
      normalizeChildRunRequest(
        req({ budget_request: { max_tool_calls: 9 } }),
        parent,
        catalog,
        {
          invocation_id: first.invocation_id,
          request_hash: first.request_hash,
        },
      ),
    ).toThrow(/invocation_replay_conflict|request_hash/);
  });
});
