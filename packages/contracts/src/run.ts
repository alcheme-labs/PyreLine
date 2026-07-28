import { createHash } from "node:crypto";
import canonicalize from "canonicalize";
import { z } from "zod";
import {
  CapabilityEnvelopeSchema,
  ResourceBudgetSchema,
} from "./primitives.js";
import {
  EvidenceContractSchema,
  GoalContractSchema,
} from "./ledger.js";
import {
  ControlTransitionSchema,
  DataBindingSchema,
  NodeInstanceSchema,
} from "./loop.js";

export const AgentPackageRefSchema = z.object({
  package_id: z.string(),
  exact_version: z.string(),
  content_hash: z.string(),
});
export type AgentPackageRef = z.infer<typeof AgentPackageRefSchema>;

export const AgentInvocationPolicySchema = z.object({
  enabled: z.boolean(),
  allowed_package_versions: z.array(AgentPackageRefSchema),
  current_agent_depth: z.number().int(),
  max_child_depth: z.number().int(),
  max_active_children: z.number().int(),
  per_child_budget_ceiling: ResourceBudgetSchema,
  total_child_budget_ceiling: ResourceBudgetSchema,
  allowed_delegated_scopes: z.array(z.string()),
  invocation_mode_allowlist: z.array(z.literal("await")),
});
export type AgentInvocationPolicy = z.infer<typeof AgentInvocationPolicySchema>;

export const CallableAgentEntrySchema = z.object({
  package_id: z.string(),
  exact_package_version: z.string(),
  display_name: z.string(),
  purpose: z.string(),
  input_schema: z.record(z.string(), z.unknown()),
  output_schema: z.record(z.string(), z.unknown()),
  evidence_schema: z.record(z.string(), z.unknown()),
  required_capabilities: CapabilityEnvelopeSchema,
  default_budget: ResourceBudgetSchema,
  package_content_hash: z.string(),
});
export type CallableAgentEntry = z.infer<typeof CallableAgentEntrySchema>;

export const AgentPackageContractSchema = z.object({
  package_id: z.string(),
  package_version: z.string(),
  invocation_manifest: z.record(z.string(), z.unknown()),
  loopspec_version: z.string(),
  system_prompt_snapshot_ref: z.string(),
  node_type_allowlist: z.array(z.string()),
  tool_catalog_version: z.string(),
  capability_ceiling: CapabilityEnvelopeSchema,
  agent_invocation_defaults: z.record(z.string(), z.unknown()),
  model_capability_policy: z.record(z.string(), z.unknown()),
  recall_policy_defaults: z.record(z.string(), z.unknown()),
  budget_defaults: ResourceBudgetSchema,
  input_schema: z.record(z.string(), z.unknown()),
  output_schema: z.record(z.string(), z.unknown()),
  evidence_schema: z.record(z.string(), z.unknown()),
  package_content_hash: z.string(),
});
export type AgentPackageContract = z.infer<typeof AgentPackageContractSchema>;

export const RunContractSchema = z.object({
  run_contract_id: z.string(),
  run_id: z.string(),
  agent_package_version: AgentPackageRefSchema,
  model_config_snapshot_ref: z.string(),
  goal_contract: GoalContractSchema,
  evidence_contract: EvidenceContractSchema,
  state_contract_ref: z.string(),
  capability_envelope: CapabilityEnvelopeSchema,
  resource_budget: ResourceBudgetSchema,
  tool_catalog_snapshot: z.object({
    version: z.string(),
    tools: z.array(
      z.object({
        name: z.string(),
        schema_ref: z.string(),
        effect_profile: z.enum([
          "pure",
          "read_only",
          "idempotent_write",
          "non_idempotent",
        ]),
      }),
    ),
  }),
  callable_agent_catalog_snapshot: z.array(CallableAgentEntrySchema),
  agent_invocation_policy: AgentInvocationPolicySchema,
  model_capability_policy: z.record(z.string(), z.unknown()),
  recall_policy: z.record(z.string(), z.unknown()),
  memory_baseline_snapshot_ref: z.string(),
  run_memory_overlay_watermark: z.number().int(),
  parent_child_boundary: z.record(z.string(), z.unknown()),
});
export type RunContract = z.infer<typeof RunContractSchema>;

export const LineageControlSchema = z.object({
  lineage_id: z.string(),
  epoch: z.number().int(),
  owner_run_id: z.string(),
  lease_expires_at: z.number().int(),
  fencing_token: z.string(),
});
export type LineageControl = z.infer<typeof LineageControlSchema>;

export const ExecutionPlanSchema = z.object({
  agent_package_version: AgentPackageRefSchema,
  loopspec_version: z.string(),
  run_contract_version: z.string(),
  system_prompt_snapshot_ref: z.string(),
  model_config_snapshot_ref: z.string(),
  entry_nodes: z.array(z.string()),
  terminal_nodes: z.array(z.string()),
  resolved_node_instances: z.array(NodeInstanceSchema),
  resolved_node_types: z.array(
    z.object({
      type_id: z.string(),
      contract_version: z.string(),
      adapter_hash: z.string(),
    }),
  ),
  resolved_schemas: z.record(z.string(), z.unknown()),
  resolved_capabilities: z.record(z.string(), z.unknown()),
  resolved_callable_agent_catalog: z.array(CallableAgentEntrySchema),
  resolved_agent_invocation_policy: AgentInvocationPolicySchema,
  resolved_port_bindings: z.array(DataBindingSchema),
  resolved_mappings: z.record(z.string(), z.unknown()),
  transition_table: z.array(ControlTransitionSchema),
  state_access_plan: z.record(z.string(), z.unknown()),
  concurrency_plan: z.record(z.string(), z.unknown()),
  checkpoint_plan: z.record(z.string(), z.unknown()),
  hook_pipeline: z.array(z.record(z.string(), z.unknown())),
  deviation_policy: z.record(z.string(), z.unknown()),
  error_policies: z.record(z.string(), z.unknown()),
  fallback_targets: z.record(z.string(), z.unknown()),
  budget_allocation: z.record(z.string(), z.unknown()),
  plan_hash: z.string(),
});
export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;

function stripUiFields(
  plan: Omit<ExecutionPlan, "plan_hash">,
): Omit<ExecutionPlan, "plan_hash"> {
  return {
    ...plan,
    resolved_node_instances: plan.resolved_node_instances.map(
      ({ label: _l, position: _p, ui: _u, ...rest }) => rest,
    ),
  };
}

export function computePlanHash(plan: Omit<ExecutionPlan, "plan_hash">): string {
  const normalized = stripUiFields(plan);
  const json = canonicalize(normalized);
  if (json === undefined) {
    throw new Error("canonicalize returned undefined");
  }
  const hex = createHash("sha256").update(json, "utf8").digest("hex");
  return `sha256:${hex}`;
}
