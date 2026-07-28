import { z } from "zod";

export const SensitivitySchema = z.enum(["public", "internal", "secret"]);
export type Sensitivity = z.infer<typeof SensitivitySchema>;

export const ProvenanceSchema = z.object({
  origin_type: z.enum([
    "run_event",
    "tool_result",
    "user_input",
    "artifact",
    "ledger",
    "memory",
    "model_output",
  ]),
  origin_ref: z.string(),
  produced_at: z.number().int(),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const ErrorEnvelopeSchema = z.object({
  // Runtime §9
  code: z.string(),
  category: z.enum([
    "validation",
    "permission",
    "budget",
    "transient",
    "conflict",
    "effect",
  ]),
  retryable: z.boolean(),
  message: z.string(),
  recovery_hint: z.string().optional(),
  evidence: z.array(z.string()).default([]),
  caused_by: z.string().optional(),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export const ResourceBudgetSchema = z.object({
  max_tokens: z.number().int().positive().optional(),
  max_cost_usd: z.number().positive().optional(),
  max_wall_ms: z.number().int().positive().optional(),
  max_tool_calls: z.number().int().positive().optional(),
  max_no_progress_turns: z.number().int().positive().optional(),
});
export type ResourceBudget = z.infer<typeof ResourceBudgetSchema>;

export const CapabilityEnvelopeSchema = z.object({
  // 产品文档 PERM-002/003
  version: z.number().int(),
  allow_tools: z.array(z.string()),
  deny_tools: z.array(z.string()).default([]),
  fs_read: z.array(z.string()),
  fs_write: z.array(z.string()),
  shell: z.enum(["deny", "ask", "allow"]),
  network: z.enum(["deny", "ask", "allow"]),
  secrets_access: z.enum(["deny", "ask"]).default("deny"),
});
export type CapabilityEnvelope = z.infer<typeof CapabilityEnvelopeSchema>;
