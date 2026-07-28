import { z } from "zod";

export const TaskStatusSchema = z.enum([
  "draft",
  "ready",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskEdgeKindSchema = z.enum([
  "parent_child",
  "depends_on",
  "blocks",
  "relates_to",
]);
export type TaskEdgeKind = z.infer<typeof TaskEdgeKindSchema>;

export const EvidenceRequirementSchema = z.object({
  requirement_id: z.string(),
  description: z.string(),
  evidence_type: z.enum([
    "test_pass",
    "diff",
    "command_output",
    "artifact",
    "human_confirmation",
  ]),
  required: z.boolean(),
  mandatory_for_descendants: z.boolean().default(false), // Runtime §7.3 Evidence 合并
  goal_scope: z.string().optional(),
  min_count: z.number().int().min(1).default(1),
});
export type EvidenceRequirement = z.infer<typeof EvidenceRequirementSchema>;

export const GoalContractSchema = z.object({
  goal_id: z.string(),
  task_id: z.string(),
  goal_spine_version: z.number().int(),
  objective: z.string(),
  constraints: z.array(z.string()).default([]),
  definition_of_done: z.array(z.string()),
  /** Aux ledger role when task is a child 辅账; stored on goal JSON. */
  kind: z.enum(["task", "milestone", "lane"]).optional(),
});
export type GoalContract = z.infer<typeof GoalContractSchema>;

export const EvidenceContractSchema = z.object({
  contract_id: z.string(),
  requirements: z.array(EvidenceRequirementSchema),
  contract_hash: z.string(),
});
export type EvidenceContract = z.infer<typeof EvidenceContractSchema>;

export const TaskSchema = z.object({
  task_id: z.string(),
  project_id: z.string(),
  parent_task_id: z.string().nullable(),
  depth: z.number().int().min(0),
  title: z.string(),
  status: TaskStatusSchema,
  goal: GoalContractSchema.optional(),
  evidence_contract: EvidenceContractSchema.optional(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});
export type Task = z.infer<typeof TaskSchema>;
