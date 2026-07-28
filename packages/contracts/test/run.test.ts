import { describe, expect, it } from "vitest";
import {
  AgentPackageRefSchema,
  AgentInvocationPolicySchema,
  CallableAgentEntrySchema,
  AgentPackageContractSchema,
  RunContractSchema,
  LineageControlSchema,
  ExecutionPlanSchema,
  computePlanHash,
  type ExecutionPlan,
} from "../src/run.js";

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:aaaa",
};

const capability = {
  version: 1,
  allow_tools: ["read_file"],
  fs_read: ["**/*"],
  fs_write: [],
  shell: "deny" as const,
  network: "deny" as const,
};

const budget = { max_tokens: 1000 };

const goal = {
  goal_id: "g1",
  task_id: "t1",
  goal_spine_version: 1,
  objective: "ship",
  definition_of_done: ["done"],
};

const evidence = {
  contract_id: "ec1",
  requirements: [],
  contract_hash: "sha256:e",
};

const invocationPolicy = {
  enabled: true,
  allowed_package_versions: [pkgRef],
  current_agent_depth: 0,
  max_child_depth: 1,
  max_active_children: 1,
  per_child_budget_ceiling: budget,
  total_child_budget_ceiling: budget,
  allowed_delegated_scopes: [],
  invocation_mode_allowlist: ["await"] as ["await"],
};

const callableEntry = {
  package_id: "pkg",
  exact_package_version: "1.0.0",
  display_name: "Coder",
  purpose: "code",
  input_schema: {},
  output_schema: {},
  evidence_schema: {},
  required_capabilities: capability,
  default_budget: budget,
  package_content_hash: "sha256:aaaa",
};

function minimalPlan(
  overrides: Partial<Omit<ExecutionPlan, "plan_hash">> = {},
): Omit<ExecutionPlan, "plan_hash"> {
  return {
    agent_package_version: pkgRef,
    loopspec_version: "1",
    run_contract_version: "1",
    system_prompt_snapshot_ref: "prompt_1",
    model_config_snapshot_ref: "model_1",
    entry_nodes: ["n1"],
    terminal_nodes: ["n1"],
    resolved_node_instances: [
      {
        node_id: "n1",
        type_ref: { type_id: "ModelNode", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
    ],
    resolved_node_types: [
      {
        type_id: "ModelNode",
        contract_version: "1",
        adapter_hash: "sha256:adapter",
      },
    ],
    resolved_schemas: {},
    resolved_capabilities: {},
    resolved_callable_agent_catalog: [callableEntry],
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
    ...overrides,
  };
}

describe("AgentPackageRefSchema", () => {
  it("accepts valid ref", () => {
    expect(AgentPackageRefSchema.parse(pkgRef).package_id).toBe("pkg");
  });
  it("rejects missing hash", () => {
    expect(() =>
      AgentPackageRefSchema.parse({ package_id: "p", exact_version: "1" }),
    ).toThrow();
  });
});

describe("AgentInvocationPolicySchema", () => {
  it("accepts valid policy", () => {
    expect(AgentInvocationPolicySchema.parse(invocationPolicy).enabled).toBe(true);
  });
  it("rejects non-await mode", () => {
    expect(() =>
      AgentInvocationPolicySchema.parse({
        ...invocationPolicy,
        invocation_mode_allowlist: ["async"],
      }),
    ).toThrow();
  });
});

describe("CallableAgentEntrySchema", () => {
  it("accepts valid entry", () => {
    expect(CallableAgentEntrySchema.parse(callableEntry).purpose).toBe("code");
  });
  it("rejects missing purpose", () => {
    const { purpose: _, ...rest } = callableEntry;
    expect(() => CallableAgentEntrySchema.parse(rest)).toThrow();
  });
});

describe("AgentPackageContractSchema", () => {
  const valid = {
    package_id: "pkg",
    package_version: "1.0.0",
    invocation_manifest: {},
    loopspec_version: "1",
    system_prompt_snapshot_ref: "p",
    node_type_allowlist: ["ModelNode"],
    tool_catalog_version: "1",
    capability_ceiling: capability,
    agent_invocation_defaults: {},
    model_capability_policy: {},
    recall_policy_defaults: {},
    budget_defaults: budget,
    input_schema: {},
    output_schema: {},
    evidence_schema: {},
    package_content_hash: "sha256:aaaa",
  };
  it("accepts valid package", () => {
    expect(AgentPackageContractSchema.parse(valid).package_id).toBe("pkg");
  });
  it("rejects missing package_content_hash", () => {
    const { package_content_hash: _, ...rest } = valid;
    expect(() => AgentPackageContractSchema.parse(rest)).toThrow();
  });
});

describe("RunContractSchema", () => {
  const valid = {
    run_contract_id: "rc1",
    run_id: "r1",
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "m1",
    goal_contract: goal,
    evidence_contract: evidence,
    state_contract_ref: "sc1",
    capability_envelope: capability,
    resource_budget: budget,
    tool_catalog_snapshot: {
      version: "1",
      tools: [{ name: "read_file", schema_ref: "s", effect_profile: "read_only" }],
    },
    callable_agent_catalog_snapshot: [callableEntry],
    agent_invocation_policy: invocationPolicy,
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb1",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
  };
  it("accepts valid run contract", () => {
    expect(RunContractSchema.parse(valid).run_id).toBe("r1");
  });
  it("rejects missing run_id", () => {
    const { run_id: _, ...rest } = valid;
    expect(() => RunContractSchema.parse(rest)).toThrow();
  });
});

describe("LineageControlSchema", () => {
  const valid = {
    lineage_id: "lin1",
    epoch: 1,
    owner_run_id: "r1",
    lease_expires_at: 100,
    fencing_token: "ft1",
  };
  it("accepts valid lineage", () => {
    expect(LineageControlSchema.parse(valid).epoch).toBe(1);
  });
  it("rejects missing fencing_token", () => {
    const { fencing_token: _, ...rest } = valid;
    expect(() => LineageControlSchema.parse(rest)).toThrow();
  });
});

describe("ExecutionPlanSchema and computePlanHash", () => {
  it("accepts valid plan", () => {
    const plan = { ...minimalPlan(), plan_hash: "sha256:x" };
    expect(ExecutionPlanSchema.parse(plan).plan_hash).toBe("sha256:x");
  });

  it("computePlanHash ignores label, position, and ui (R-3)", () => {
    const base = minimalPlan();
    const withUi = minimalPlan({
      resolved_node_instances: [
        {
          ...base.resolved_node_instances[0]!,
          label: "Pretty",
          position: { x: 10, y: 20 },
          ui: { width: 280, height: 160, parent_id: "g1" },
        },
      ],
    });
    expect(computePlanHash(base)).toBe(computePlanHash(withUi));
  });

  it("computePlanHash changes when semantic field changes", () => {
    const a = minimalPlan();
    const b = minimalPlan({ loopspec_version: "2" });
    expect(computePlanHash(a)).not.toBe(computePlanHash(b));
  });

  it("rejects plan missing plan_hash", () => {
    expect(() => ExecutionPlanSchema.parse(minimalPlan())).toThrow();
  });
});
