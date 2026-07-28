import type Database from "better-sqlite3";
import type { GoalContract, GoalSpineProjection, Task } from "@xinhuo/contracts";
import { now } from "../kernel/ids.js";
import type { LedgerStore } from "../ledger/ledger-store.js";

type ChainNode = { task: Task; goal: GoalContract | undefined };

function goalSignature(input: {
  top_goal: string;
  sub_goals: string[];
  success_criteria: string[];
  current_focus: string;
  avoid_modes: string[];
}): string {
  return JSON.stringify(input);
}

export class GoalSpineProjector {
  constructor(
    private readonly db: Database.Database,
    private readonly ledger: LedgerStore,
  ) {}

  project(taskId: string): GoalSpineProjection {
    const chain = this.ancestorChain(taskId);
    if (chain.length === 0) {
      throw Object.assign(new Error(`task not found: ${taskId}`), {
        code: "TASK_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `task not found: ${taskId}`,
        evidence: [],
      });
    }

    const current = chain[chain.length - 1]!;
    const root = chain[0]!;
    const top_goal = root.goal?.objective ?? root.task.title;
    const sub_goals = chain.map((n) => n.goal?.objective ?? n.task.title);
    const success_criteria = [...(current.goal?.definition_of_done ?? [])];
    const avoid_modes = (current.goal?.constraints ?? [])
      .filter((c) => c.startsWith("avoid:"))
      .map((c) => c.slice("avoid:".length).trim());

    const failureEpisodes = this.db
      .prepare(
        `SELECT summary FROM episode
         WHERE task_id = ? AND kind = 'failure'
         ORDER BY created_at DESC
         LIMIT 3`,
      )
      .all(taskId) as Array<{ summary: string }>;

    const failure_modes = [...avoid_modes, ...failureEpisodes.map((e) => e.summary)];
    const current_focus = current.goal?.objective ?? current.task.title;
    const sig = goalSignature({
      top_goal,
      sub_goals,
      success_criteria,
      current_focus,
      avoid_modes,
    });

    const latest = this.db
      .prepare(
        `SELECT version, body FROM goal_spine_projection
         WHERE task_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(taskId) as { version: number; body: string } | undefined;

    let version = 1;
    if (latest) {
      const prev = JSON.parse(latest.body) as GoalSpineProjection & {
        _goal_sig?: string;
      };
      const prevSig =
        prev._goal_sig ??
        goalSignature({
          top_goal: prev.top_goal,
          sub_goals: prev.sub_goals,
          success_criteria: prev.success_criteria,
          current_focus: prev.current_focus,
          avoid_modes: prev.failure_modes.filter(
            (m) => !failureEpisodes.some((e) => e.summary === m),
          ),
        });
      if (prevSig === sig) {
        return {
          goal_spine_version: latest.version,
          task_id: taskId,
          top_goal,
          sub_goals,
          success_criteria,
          failure_modes,
          current_focus,
          projected_at: now(),
        };
      }
      version = latest.version + 1;
    }

    const projection: GoalSpineProjection & { _goal_sig?: string } = {
      goal_spine_version: version,
      task_id: taskId,
      top_goal,
      sub_goals,
      success_criteria,
      failure_modes,
      current_focus,
      projected_at: now(),
      _goal_sig: sig,
    };

    this.db
      .prepare(
        `INSERT INTO goal_spine_projection (task_id, version, body, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(taskId, version, JSON.stringify(projection), projection.projected_at);

    const { _goal_sig: _, ...publicProj } = projection;
    return publicProj;
  }

  currentVersion(taskId: string): number {
    const row = this.db
      .prepare(
        `SELECT version FROM goal_spine_projection
         WHERE task_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(taskId) as { version: number } | undefined;
    return row?.version ?? 0;
  }

  private ancestorChain(taskId: string): ChainNode[] {
    const chain: ChainNode[] = [];
    let id: string | null = taskId;
    while (id) {
      const task = this.ledger.getTask(id);
      if (!task) break;
      chain.push({ task, goal: task.goal });
      id = task.parent_task_id;
    }
    return chain.reverse();
  }
}
