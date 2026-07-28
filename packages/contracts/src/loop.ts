import { z } from "zod";
import {
  ProvenanceSchema,
  ResourceBudgetSchema,
  SensitivitySchema,
} from "./primitives.js";

export const PortContractSchema = z.object({
  name: z.string(),
  schema_ref: z.string(),
  required: z.boolean(),
  cardinality: z.enum(["single", "collection", "stream"]),
  sensitivity: SensitivitySchema,
  delivery: z.enum(["value", "artifact_ref"]),
});
export type PortContract = z.infer<typeof PortContractSchema>;

export const NodeTypeContractSchema = z.object({
  type_id: z.string(),
  contract_version: z.string(),
  config_schema: z.record(z.string(), z.unknown()),
  input_ports: z.array(PortContractSchema),
  output_ports: z.array(PortContractSchema),
  state_access: z.object({
    read: z.array(z.string()),
    write: z.array(z.string()),
  }),
  capability_requirements: z.array(z.string()),
  effect_profile: z.enum([
    "pure",
    "read_only",
    "idempotent_write",
    "non_idempotent",
  ]),
  lifecycle: z.object({
    can_suspend: z.boolean(),
    can_resume: z.boolean(),
    can_cancel: z.boolean(),
    can_compensate: z.boolean(),
  }),
  error_codes: z.array(z.string()),
  ui_manifest: z.record(z.string(), z.unknown()),
});
export type NodeTypeContract = z.infer<typeof NodeTypeContractSchema>;

export const NodeInstanceSchema = z.object({
  node_id: z.string(),
  type_ref: z.object({
    type_id: z.string(),
    contract_version: z.string(),
  }),
  config: z.record(z.string(), z.unknown()),
  policy_overrides: z.record(z.string(), z.unknown()),
  label: z.string().optional(),
  position: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  /** Canvas-only chrome (frame size / parent); stripped from plan_hash. */
  ui: z
    .object({
      parent_id: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    })
    .optional(),
});
export type NodeInstance = z.infer<typeof NodeInstanceSchema>;

export const ControlTransitionSchema = z.object({
  source_node: z.string(),
  source_terminal_status: z.string(),
  target_node: z.string(),
  kind: z.enum(["success", "conditional", "error", "cancel"]),
  condition: z.record(z.string(), z.unknown()).optional(),
  priority: z.number().int(),
});
export type ControlTransition = z.infer<typeof ControlTransitionSchema>;

export const DataBindingSchema = z.object({
  source: z.object({
    node_id: z.string(),
    output_port: z.string(),
  }),
  target: z.object({
    node_id: z.string(),
    input_port: z.string(),
  }),
  target_state_path: z.string().optional(),
  mapping: z.record(z.string(), z.unknown()),
  ordering: z.number().int().optional(),
  merge_policy: z.enum(["single", "collect", "reject_conflict"]),
});
export type DataBinding = z.infer<typeof DataBindingSchema>;

export const EdgeContractSchema = z.object({
  edge_id: z.string(),
  transition: ControlTransitionSchema,
  bindings: z.array(DataBindingSchema),
});
export type EdgeContract = z.infer<typeof EdgeContractSchema>;

export const DataEnvelopeSchema = z
  .object({
    envelope_id: z.string(),
    schema_ref: z.string(),
    schema_version: z.string(),
    payload: z.unknown().optional(),
    artifact_ref: z.string().optional(),
    producer: z.object({
      run_id: z.string(),
      node_id: z.string(),
      execution_id: z.string(),
    }),
    target_binding_ref: z.string(),
    sequence: z.number().int(),
    stream_id: z.string().optional(),
    stream_closed: z.boolean().optional(),
    content_hash: z.string(),
    provenance: z.array(ProvenanceSchema),
    goal_spine_version: z.number().int(),
    created_at: z.number().int(),
    sensitivity: SensitivitySchema,
  })
  .refine(
    (v) => (v.payload !== undefined) !== (v.artifact_ref !== undefined),
    { message: "payload and artifact_ref are mutually exclusive; one required" },
  );
export type DataEnvelope = z.infer<typeof DataEnvelopeSchema>;

export const LoopSpecSchema = z.object({
  loopspec_id: z.string(),
  version: z.string(),
  status: z.enum(["draft", "published", "deprecated"]),
  input_schema: z.record(z.string(), z.unknown()),
  output_schema: z.record(z.string(), z.unknown()),
  state_schema: z.record(z.string(), z.unknown()),
  nodes: z.array(NodeInstanceSchema),
  edges: z.array(EdgeContractSchema),
  policy_requirements: z.record(z.string(), z.unknown()),
  error_routes: z.array(z.record(z.string(), z.unknown())),
  test_cases: z.array(z.record(z.string(), z.unknown())),
});
export type LoopSpec = z.infer<typeof LoopSpecSchema>;

export const SubagentNodeConfigSchema = z.object({
  // Runtime §8
  child_agent_package_ref: z.object({
    package_id: z.string(),
    exact_version: z.string(),
    content_hash: z.string(),
  }),
  goal_input_port: z.string(),
  payload_input_ports: z.array(z.string()),
  artifact_input_ports: z.array(z.string()),
  delegated_scope_request: z.record(z.string(), z.unknown()),
  budget_request: ResourceBudgetSchema,
  mode: z.literal("await"),
});
export type SubagentNodeConfig = z.infer<typeof SubagentNodeConfigSchema>;
