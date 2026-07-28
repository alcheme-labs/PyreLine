import type Database from "better-sqlite3";
import type { Task } from "@xinhuo/contracts";
import type { MilestoneRequirementProgress } from "./goal-check.js";

export type MilestoneProgressSnapshot = {
  /** Agent-actionable required reqs only (excludes human_confirmation). */
  requirements: MilestoneRequirementProgress[];
  /** max(created_at) of evidence_added / goal_updated; 0 if none */
  progress_ts: number;
  next_milestone?: string;
};

/**
 * Progress for goal-check milestone stall.
 * Aligns with completion.ts: required + matching evidence_type;
 * human_confirmation is never a stall target (agent cannot clear it).
 */
export function readMilestoneProgress(
  db: Database.Database,
  task: Task | null,
): MilestoneProgressSnapshot {
  const raw = task?.evidence_contract?.requirements ?? [];
  if (!raw.length || !task) {
    return { requirements: [], progress_ts: 0 };
  }

  const stallReqs = raw.filter(
    (r) =>
      r.required !== false && r.evidence_type !== "human_confirmation",
  );
  if (!stallReqs.length) {
    const row0 = db
      .prepare(
        `SELECT MAX(created_at) AS ts FROM task_event
         WHERE task_id = ? AND type IN ('evidence_added','goal_updated')`,
      )
      .get(task.task_id) as { ts: number | null } | undefined;
    return { requirements: [], progress_ts: row0?.ts ?? 0 };
  }

  const counts = db
    .prepare(
      `SELECT requirement_id, evidence_type, COUNT(*) AS n FROM evidence
       WHERE task_id = ?
       GROUP BY requirement_id, evidence_type`,
    )
    .all(task.task_id) as Array<{
    requirement_id: string;
    evidence_type: string;
    n: number;
  }>;
  const byKey = new Map(
    counts.map((c) => [`${c.requirement_id}:${c.evidence_type}`, c.n]),
  );

  const requirements: MilestoneRequirementProgress[] = stallReqs.map((r) => ({
    requirement_id: r.requirement_id,
    description: r.description,
    min_count: r.min_count ?? 1,
    satisfied: byKey.get(`${r.requirement_id}:${r.evidence_type}`) ?? 0,
  }));

  const row = db
    .prepare(
      `SELECT MAX(created_at) AS ts FROM task_event
       WHERE task_id = ? AND type IN ('evidence_added','goal_updated')`,
    )
    .get(task.task_id) as { ts: number | null } | undefined;
  const progress_ts = row?.ts ?? 0;

  const next = requirements.find((r) => r.satisfied < r.min_count);
  return {
    requirements,
    progress_ts,
    next_milestone: next
      ? next.description || next.requirement_id
      : undefined,
  };
}
