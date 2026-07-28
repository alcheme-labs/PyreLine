import { z } from "zod";
import { ProvenanceSchema } from "./primitives.js";

export const GoalSpineProjectionSchema = z.object({
  goal_spine_version: z.number().int(),
  task_id: z.string(),
  top_goal: z.string(),
  sub_goals: z.array(z.string()),
  success_criteria: z.array(z.string()),
  failure_modes: z.array(z.string()),
  current_focus: z.string(),
  projected_at: z.number().int(),
});
export type GoalSpineProjection = z.infer<typeof GoalSpineProjectionSchema>;

export const EpisodeSchema = z.object({
  episode_id: z.string(),
  scope: z.enum(["user", "project", "task"]),
  task_id: z.string().optional(),
  run_id: z.string().optional(),
  kind: z.enum([
    "success",
    "failure",
    "surprise",
    "blocker",
    "decision",
    "observation",
  ]),
  summary: z.string(),
  detail_ref: z.string().optional(),
  salience: z.number().min(0).max(1),
  goal_relevance: z.number().min(0).max(1),
  goal_spine_version: z.number().int(),
  provenance: z.array(ProvenanceSchema),
  created_at: z.number().int(),
});
export type Episode = z.infer<typeof EpisodeSchema>;

export const MemoryContextSchema = z.object({
  built_at: z.number().int(),
  goal_spine: GoalSpineProjectionSchema,
  episodes: z.array(
    z.object({
      episode: EpisodeSchema,
      selection_reason: z.string(),
    }),
  ),
  token_estimate: z.number().int(),
});
export type MemoryContext = z.infer<typeof MemoryContextSchema>;
