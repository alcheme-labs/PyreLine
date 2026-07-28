import type Database from "better-sqlite3";
import type { HookDecision, ResourceBudget } from "@xinhuo/contracts";
import { EpisodicStore } from "../memory/episodic-store.js";
import type { Hook, HookContext, HookPoint } from "./hooks.js";
import { readSupervisorConfig } from "./supervisor-attach.js";

interface UsageSnapshot {
  tokens?: number;
  cost_usd?: number;
  wall_ms?: number;
  tool_calls?: number;
  no_progress_turns?: number;
}

function consecutiveFailures(
  db: Database.Database,
  runId: string,
  toolName: string,
  requestHash: string,
): number {
  const rows = db
    .prepare(
      `SELECT payload FROM run_event
       WHERE run_id = ? AND type = 'tool_settled'
       ORDER BY event_id DESC`,
    )
    .all(runId) as Array<{ payload: string }>;

  let count = 0;
  for (const row of rows) {
    const p = JSON.parse(row.payload) as {
      tool_name?: string;
      request_hash?: string;
      ok?: boolean;
    };
    if (p.tool_name !== toolName || p.request_hash !== requestHash) {
      // different key breaks the consecutive streak only if we were counting;
      // skip unrelated events when scanning trailing streak for this key
      continue;
    }
    if (p.ok === false) {
      count += 1;
      continue;
    }
    break;
  }
  return count;
}

function readUsage(db: Database.Database, runId: string): UsageSnapshot {
  const row = db
    .prepare(
      `SELECT value FROM run_state WHERE run_id = ? AND path = 'control.usage'`,
    )
    .get(runId) as { value: string } | undefined;
  if (!row) return {};
  return JSON.parse(row.value) as UsageSnapshot;
}

function budgetExceeded(usage: UsageSnapshot, budget: ResourceBudget): string | null {
  if (budget.max_tokens !== undefined && (usage.tokens ?? 0) > budget.max_tokens) {
    return `budget exceeded: tokens ${usage.tokens} > ${budget.max_tokens}`;
  }
  if (
    budget.max_cost_usd !== undefined &&
    (usage.cost_usd ?? 0) > budget.max_cost_usd
  ) {
    return `budget exceeded: cost ${usage.cost_usd} > ${budget.max_cost_usd}`;
  }
  if (budget.max_wall_ms !== undefined && (usage.wall_ms ?? 0) > budget.max_wall_ms) {
    return `budget exceeded: wall_ms ${usage.wall_ms} > ${budget.max_wall_ms}`;
  }
  if (
    budget.max_tool_calls !== undefined &&
    (usage.tool_calls ?? 0) > budget.max_tool_calls
  ) {
    return `budget exceeded: tool_calls ${usage.tool_calls} > ${budget.max_tool_calls}`;
  }
  if (
    budget.max_no_progress_turns !== undefined &&
    (usage.no_progress_turns ?? 0) > budget.max_no_progress_turns
  ) {
    return `budget exceeded: no_progress_turns ${usage.no_progress_turns} > ${budget.max_no_progress_turns}`;
  }
  return null;
}

function knownFailureEpisode(
  db: Database.Database,
  ctx: HookContext,
): { episode_id: string; summary: string } | null {
  if (!ctx.tool_target) return null;
  const has = db
    .prepare(
      `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='episode'`,
    )
    .get() as { ok: number } | undefined;
  if (!has) return null;

  let sql = `SELECT episode_id, summary FROM episode WHERE kind = 'failure'`;
  const params: unknown[] = [];
  if (ctx.scope) {
    sql += ` AND scope = ?`;
    params.push(ctx.scope);
  }
  if (ctx.task_id) {
    sql += ` AND task_id = ?`;
    params.push(ctx.task_id);
  }
  sql += ` ORDER BY created_at DESC LIMIT 50`;

  const rows = db.prepare(sql).all(...params) as Array<{
    episode_id: string;
    summary: string;
  }>;
  for (const row of rows) {
    if (ctx.tool_target.startsWith(row.summary)) {
      return row;
    }
  }
  return null;
}

function checkToolPoints(
  db: Database.Database,
  ctx: HookContext,
): HookDecision {
  const toolName = ctx.tool_name ?? "";
  const requestHash = ctx.request_hash ?? "";

  // 1. no-progress consecutive failures
  if (toolName && requestHash) {
    const n = consecutiveFailures(db, ctx.run_id, toolName, requestHash);
    if (n >= 3) {
      return {
        decision: "block",
        reason: `no progress: ${n} consecutive failures for ${toolName}`,
        evidence: [`tool:${toolName}`, `request_hash:${requestHash}`],
      };
    }
    if (n >= 2) {
      return {
        decision: "ask",
        reason: `no progress: ${n} consecutive failures for ${toolName}`,
        evidence: [`tool:${toolName}`, `request_hash:${requestHash}`],
      };
    }
  }

  // 2. budget
  if (ctx.budget) {
    const usage = readUsage(db, ctx.run_id);
    const reason = budgetExceeded(usage, ctx.budget);
    if (reason) {
      return {
        decision: "block",
        reason,
        evidence: ["path:control.usage"],
      };
    }
  }

  // 3. known failure signature
  const ep = knownFailureEpisode(db, ctx);
  if (ep) {
    return {
      decision: "warn",
      reason: `known failure signature: ${ep.summary}`,
      evidence: [`episode:${ep.episode_id}`],
    };
  }

  return { decision: "allow", evidence: [] };
}

function writeUnexpectedFailureEpisode(
  episodic: EpisodicStore,
  ctx: HookContext,
): string | null {
  const summary =
    ctx.tool_target ??
    `${ctx.tool_name ?? "tool"}: unexpected failure`;
  const written = episodic.write({
    scope: ctx.scope === "user" || ctx.scope === "project" ? ctx.scope : "task",
    task_id: ctx.task_id,
    run_id: ctx.run_id,
    kind: "failure",
    summary,
    salience: 0.9,
    goal_relevance: 0.9,
    goal_spine_version: 0,
    provenance: [
      {
        origin_type: "run_event",
        origin_ref: `${ctx.run_id}:${ctx.execution_id ?? "x"}:${ctx.request_hash ?? "h"}`,
        produced_at: Date.now(),
      },
    ],
  });
  return written?.episode_id ?? null;
}

export function deviationGuardHook(deps: {
  db: Database.Database;
  episodic?: EpisodicStore;
}): Hook {
  const { db } = deps;
  const episodic = deps.episodic ?? new EpisodicStore(db);
  return {
    name: "deviation_guard",
    points: ["before_tool", "after_tool", "before_completion"],
    mandatory: true,
    timeout_ms: 5_000,
    async run(point: HookPoint, ctx: HookContext): Promise<HookDecision> {
      const sup = readSupervisorConfig(ctx.node_config);
      const deviation = sup?.deviation;
      // Explicit disable on tool_loop supervisor attachment
      if (
        deviation &&
        deviation.enabled === false &&
        (point === "before_tool" || point === "after_tool")
      ) {
        return { decision: "allow", evidence: ["supervisor:deviation_off"] };
      }

      if (point === "before_completion") {
        const refs = ctx.evidence_refs ?? [];
        if (refs.length === 0) {
          return {
            decision: "ask",
            reason: "completion proposal requires non-empty evidence_refs",
            evidence: [],
          };
        }
        return { decision: "allow", evidence: [] };
      }
      if (point === "after_tool" && ctx.tool_failed) {
        const episode_id = writeUnexpectedFailureEpisode(episodic, ctx);
        let base = checkToolPoints(db, ctx);
        base = mapOnHit(base, deviation?.on_hit);
        if (episode_id) {
          return {
            ...base,
            evidence: [...base.evidence, `episode:${episode_id}`],
          };
        }
        return base;
      }
      if (point === "before_tool" || point === "after_tool") {
        return mapOnHit(checkToolPoints(db, ctx), deviation?.on_hit);
      }
      return { decision: "allow", evidence: [] };
    },
  };
}

function mapOnHit(
  base: HookDecision,
  on_hit: "steer" | "ask" | "block" | "warn" | undefined,
): HookDecision {
  if (!on_hit || base.decision === "allow") return base;
  // Only upgrade/remap soft hits (warn) to configured action
  if (base.decision === "warn" || base.decision === "steer") {
    if (on_hit === "steer") {
      return {
        ...base,
        decision: "steer",
        steer_message:
          base.steer_message ??
          base.reason ??
          "Deviation guard: reconsider this action.",
      };
    }
    if (on_hit === "ask") return { ...base, decision: "ask" };
    if (on_hit === "block") return { ...base, decision: "block" };
    if (on_hit === "warn") return { ...base, decision: "warn" };
  }
  return base;
}
