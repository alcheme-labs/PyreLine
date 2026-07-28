import type Database from "better-sqlite3";
import type { HookDecision, Task } from "@xinhuo/contracts";
import type { Hook, HookContext, HookPoint } from "./hooks.js";
import {
  evaluateGoalCheckAsync,
  parseGoalCheckConfig,
  recoverSteerMessage,
  type GoalCheckJudge,
} from "./goal-check.js";
import { readMilestoneProgress } from "./milestone-progress.js";
import { readSupervisorConfig } from "./supervisor-attach.js";

function readJson(
  db: Database.Database,
  runId: string,
  path: string,
): unknown {
  const row = db
    .prepare(`SELECT value FROM run_state WHERE run_id = ? AND path = ?`)
    .get(runId, path) as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as unknown;
  } catch {
    return null;
  }
}

function writeJson(
  db: Database.Database,
  runId: string,
  path: string,
  value: unknown,
): void {
  const verRow = db
    .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
    .get(runId) as { state_version: number } | undefined;
  const version = verRow?.state_version ?? 1;
  db.prepare(
    `INSERT INTO run_state (run_id, path, value, version, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(run_id, path) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  ).run(runId, path, JSON.stringify(value), version, Date.now());
}

/** Recent tool activity for overlap — never include steer text (poisons score). */
export function recentToolSummaries(
  db: Database.Database,
  runId: string,
  limit = 12,
): string[] {
  const rows = db
    .prepare(
      `SELECT type, payload FROM run_event
       WHERE run_id = ? AND type IN ('tool_settled','tool_denied')
       ORDER BY event_id DESC LIMIT ?`,
    )
    .all(runId, limit) as Array<{ type: string; payload: string }>;
  const out: string[] = [];
  for (const r of rows.reverse()) {
    try {
      const p = JSON.parse(r.payload) as {
        tool_name?: string;
        tool?: string;
        summary?: string;
        reason?: string;
      };
      if (typeof p.summary === "string" && p.summary.trim()) {
        out.push(p.summary.trim().slice(0, 200));
        continue;
      }
      const name = p.tool_name ?? p.tool;
      if (name) out.push(name);
      if (typeof p.reason === "string" && r.type === "tool_denied") {
        out.push(p.reason.slice(0, 80));
      }
    } catch {
      /* ignore */
    }
  }
  return out;
}

function syncProgressWatermark(
  db: Database.Database,
  runId: string,
  turn_index: number,
  progress_ts: number,
): number {
  const watermark = Number(
    readJson(db, runId, "control.goal_check.progress_watermark") ?? 0,
  );
  let lastProgressTurn = Number(
    readJson(db, runId, "control.goal_check.last_progress_turn") ?? 0,
  );
  if (progress_ts > watermark) {
    writeJson(db, runId, "control.goal_check.progress_watermark", progress_ts);
    writeJson(db, runId, "control.goal_check.last_progress_turn", turn_index);
    lastProgressTurn = turn_index;
  } else if (lastProgressTurn === 0) {
    // first observation with no ledger progress yet — anchor at turn 0
    writeJson(db, runId, "control.goal_check.last_progress_turn", 0);
  }
  return Math.max(0, turn_index - lastProgressTurn);
}

export function goalCheckHook(deps: {
  db: Database.Database;
  resolveObjective: (taskId: string) => string | null;
  resolveTask?: (taskId: string) => Task | null;
  judge?: GoalCheckJudge;
}): Hook {
  return {
    name: "goal_check",
    points: ["before_turn"],
    mandatory: false,
    // rule + bounded judge (2.5s) must finish before pipeline degrade-to-warn
    timeout_ms: 4_000,
    async run(_point: HookPoint, ctx: HookContext): Promise<HookDecision> {
      const sup = readSupervisorConfig(ctx.node_config);
      const cfg = parseGoalCheckConfig(sup?.goal_check);

      // Forced recover after human confirmed drift ask
      const pending = readJson(
        deps.db,
        ctx.run_id,
        "control.goal_check.pending_recover",
      ) as {
        objective?: string;
        reason?: string;
        next_milestone?: string;
      } | null;
      if (pending?.objective) {
        writeJson(deps.db, ctx.run_id, "control.goal_check.pending_recover", null);
        return {
          decision: "steer",
          reason: "goal_check recover",
          steer_message: recoverSteerMessage(
            pending.objective,
            pending.reason ?? "human confirmed drift",
            pending.next_milestone,
          ),
          evidence: ["goal_check:recover"],
        };
      }

      if (!cfg.enabled || !ctx.task_id) {
        return { decision: "allow", evidence: ["goal_check:off"] };
      }

      const objective = deps.resolveObjective(ctx.task_id);
      if (!objective) {
        return { decision: "allow", evidence: ["goal_check:no_objective"] };
      }

      const prev = Number(readJson(deps.db, ctx.run_id, "control.turn_index") ?? 0);
      const turn_index = prev + 1;
      writeJson(deps.db, ctx.run_id, "control.turn_index", turn_index);

      const task = deps.resolveTask?.(ctx.task_id) ?? null;
      const progress = readMilestoneProgress(deps.db, task);
      const msCfg = cfg.milestone ?? { enabled: true, stall_after_turns: 10 };
      const turns_since_progress = syncProgressWatermark(
        deps.db,
        ctx.run_id,
        turn_index,
        progress.progress_ts,
      );

      const recent = recentToolSummaries(deps.db, ctx.run_id);
      const result = await evaluateGoalCheckAsync(
        {
          objective,
          recent_tool_summaries: recent,
          turn_index,
          config: cfg,
          milestone: {
            enabled: msCfg.enabled !== false && progress.requirements.length > 0,
            stall_after_turns: msCfg.stall_after_turns ?? 10,
            turns_since_progress,
            requirements: progress.requirements,
          },
        },
        deps.judge,
      );

      if (result.status === "skip" || result.status === "on_track") {
        return {
          decision: "allow",
          evidence: [`goal_check:${result.status}`],
        };
      }

      const on = cfg.on_drift ?? "ask";
      const reason = `疑似偏离目标（确认则拉回）。${result.reason}`;
      const next_milestone = result.next_milestone ?? progress.next_milestone;
      if (on === "warn") {
        return {
          decision: "warn",
          reason,
          evidence: ["goal_check:drift", `score:${result.score.toFixed(2)}`],
        };
      }
      if (on === "steer") {
        return {
          decision: "steer",
          reason,
          steer_message: recoverSteerMessage(
            objective,
            result.reason,
            next_milestone,
          ),
          evidence: ["goal_check:drift_steer"],
        };
      }
      // ask: suspend for human; accept → pending_recover next turn
      writeJson(deps.db, ctx.run_id, "control.goal_check.ask_payload", {
        objective,
        reason: result.reason,
        score: result.score,
        next_milestone: next_milestone ?? null,
      });
      return {
        decision: "ask",
        reason,
        evidence: ["goal_check:drift_ask", `score:${result.score.toFixed(2)}`],
      };
    },
  };
}
