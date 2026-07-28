import { z } from "zod";
import {
  ErrorEnvelopeSchema,
  ProvenanceSchema,
  ResourceBudgetSchema,
} from "./primitives.js";
import { DataEnvelopeSchema } from "./loop.js";
import { AgentPackageRefSchema } from "./run.js";

export const EffectIntentSchema = z.object({
  effect_id: z.string(),
  execution_id: z.string(),
  tool_call_index: z.number().int(),
  request_hash: z.string(),
  idempotency_key: z.string(),
  target: z.string(),
  lineage_epoch: z.number().int(),
  fencing_token: z.string(),
  owner_worker_id: z.string().optional(),
  lease_expires_at: z.number().int().optional(),
  attempt: z.number().int(),
  status: z.enum(["pending", "executing", "settled", "unknown"]),
});
export type EffectIntent = z.infer<typeof EffectIntentSchema>;

export const EffectReceiptSchema = z.object({
  effect_id: z.string(),
  provider_receipt: z.record(z.string(), z.unknown()),
  outcome: z.enum(["success", "failure"]),
  response_hash: z.string(),
  settled_at: z.number().int(),
  compensation_ref: z.string().optional(),
});
export type EffectReceipt = z.infer<typeof EffectReceiptSchema>;

export const ServiceProposalSchema = z.object({
  proposal_id: z.string(),
  idempotency_key: z.string(),
  service: z.enum(["ledger", "memory"]),
  expected_version: z.number().int().optional(),
  consistency: z.enum(["await_decision", "fire_and_observe"]),
  command: z.string(),
  payload: z.record(z.string(), z.unknown()),
  provenance: z.array(ProvenanceSchema),
  execution_id: z.string(),
});
export type ServiceProposal = z.infer<typeof ServiceProposalSchema>;

export const ServiceDecisionSchema = z.object({
  proposal_id: z.string(),
  accepted: z.boolean(),
  resulting_version: z.number().int().optional(),
  reason: z.string().optional(),
  decision_event_ref: z.string(),
});
export type ServiceDecision = z.infer<typeof ServiceDecisionSchema>;

export const ApprovalEnvelopeSchema = z.object({
  approval_id: z.string(),
  proposal_hash: z.string(),
  run_id: z.string(),
  node_id: z.string(),
  execution_id: z.string(),
  execution_plan_hash: z.string(),
  run_contract_version: z.string(),
  lineage_epoch: z.number().int(),
  fencing_token: z.string(),
  state_version: z.number().int(),
  capability_envelope_hash: z.string(),
  exact_parameters_hash: z.string(),
  expires_at: z.number().int(),
  single_use: z.boolean(),
  decision: z.enum(["pending", "approved", "denied"]),
  decided_by: z.string().optional(),
  decided_at: z.number().int().optional(),
});
export type ApprovalEnvelope = z.infer<typeof ApprovalEnvelopeSchema>;

export const ChildInvocationIntentSchema = z.object({
  invocation_id: z.string(),
  request_hash: z.string(),
  source_key: z.string(),
  parent_run_id: z.string(),
  parent_node_id: z.string(),
  parent_execution_id: z.string(),
  preallocated_child_run_id: z.string(),
  child_lineage_id: z.string(),
  child_owner_run_id: z.string(),
  child_agent_package_ref: AgentPackageRefSchema,
  normalized_handoff_draft_ref: z.string(),
  reserved_budget: ResourceBudgetSchema,
  reserved_slot: z.number().int(),
  lineage_epoch: z.number().int(),
  fencing_token: z.string(),
  child_effect_fence_epoch: z.number().int(),
  invocation_settlement_token_ref: z.string(),
  status: z.enum([
    "prepared",
    "dispatchable",
    "running",
    "settled",
    "cancelled",
  ]),
});
export type ChildInvocationIntent = z.infer<typeof ChildInvocationIntentSchema>;

export const ChildResultRecordSchema = z.object({
  invocation_id: z.string(),
  child_run_id: z.string(),
  child_lineage_owner_run_id: z.string(),
  terminal_status: z.enum(["completed", "failed", "cancelled"]),
  result_envelope_ref: z.string(),
  usage_settlement: z.record(z.string(), z.unknown()),
  parent_delivery_status: z.enum(["pending", "delivered", "late_archived"]),
  result_hash: z.string(),
});
export type ChildResultRecord = z.infer<typeof ChildResultRecordSchema>;

export const HandoffEnvelopeSchema = z.object({
  // Runtime §8
  schema_version: z.string(),
  parent_run_id: z.string(),
  parent_node_id: z.string(),
  invocation_id: z.string(),
  child_run_id: z.string(),
  child_agent_package_ref: AgentPackageRefSchema,
  goal_contract_ref: z.string(),
  goal_spine_version: z.number().int(),
  delegated_scope: z.record(z.string(), z.unknown()),
  input_envelopes: z.array(DataEnvelopeSchema),
  artifact_refs: z.array(z.string()),
  provenance: z.array(ProvenanceSchema),
  capability_envelope_ref: z.string(),
  execution_principal_ref: z.string(),
  sandbox_profile_ref: z.string(),
  delegated_resource_tokens: z.array(z.string()),
  resource_budget: ResourceBudgetSchema,
  child_evidence_contract_ref: z.string(),
  recall_policy_ref: z.string(),
  memory_baseline_snapshot_ref: z.string(),
  parent_memory_overlay_watermark: z.number().int(),
  expected_output_schema: z.record(z.string(), z.unknown()),
});
export type HandoffEnvelope = z.infer<typeof HandoffEnvelopeSchema>;

export const HookDecisionSchema = z.object({
  decision: z.enum(["allow", "warn", "ask", "block", "steer"]),
  reason: z.string().optional(),
  steer_message: z.string().optional(),
  evidence: z.array(z.string()),
});
export type HookDecision = z.infer<typeof HookDecisionSchema>;

export const NodeResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("completed"),
    outputs: z.array(DataEnvelopeSchema),
    state_patch: z.record(z.string(), z.unknown()),
    evidence: z.array(z.string()),
    effect_receipts: z.array(EffectReceiptSchema),
  }),
  z.object({
    status: z.literal("suspended"),
    reason: z.string(),
    resume_token: z.string(),
    wait_ref: z.string().optional(),
  }),
  z.object({
    status: z.literal("failed"),
    error: ErrorEnvelopeSchema,
  }),
  z.object({
    status: z.literal("cancelled"),
    reason: z.string(),
    settled_effects: z.array(z.string()),
  }),
]);
export type NodeResult = z.infer<typeof NodeResultSchema>;
