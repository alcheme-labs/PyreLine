import type { HookDecision } from "@xinhuo/contracts";
import type { ResourceBudget } from "@xinhuo/contracts";
import { EventStore } from "../kernel/event-store.js";

export type HookPoint =
  | "before_run"
  | "before_turn"
  | "before_tool"
  | "after_tool"
  | "on_error"
  | "before_completion"
  | "after_run"
  | "before_child_invocation"
  | "after_child_result";

export interface HookContext {
  run_id: string;
  node_id?: string;
  execution_id?: string;
  tool_name?: string;
  request_hash?: string;
  /** Current tool target / command text for failure-signature matching */
  tool_target?: string;
  tool_failed?: boolean;
  evidence_refs?: string[];
  budget?: ResourceBudget;
  scope?: string;
  task_id?: string;
  /** Active graph node config (e.g. tool_loop.config.supervisor) */
  node_config?: Record<string, unknown>;
}

export interface Hook {
  name: string;
  points: HookPoint[];
  mandatory: boolean;
  timeout_ms: number;
  run(point: HookPoint, ctx: HookContext): Promise<HookDecision>;
}

const RANK: Record<HookDecision["decision"], number> = {
  block: 0,
  ask: 1,
  steer: 2,
  warn: 3,
  allow: 4,
};

export function mergeHookDecisions(decisions: HookDecision[]): HookDecision {
  if (decisions.length === 0) {
    return { decision: "allow", evidence: [] };
  }
  let best = decisions[0]!;
  const evidence: string[] = [...best.evidence];
  for (let i = 1; i < decisions.length; i++) {
    const d = decisions[i]!;
    evidence.push(...d.evidence);
    if (RANK[d.decision] < RANK[best.decision]) {
      best = d;
    }
  }
  // Concatenate all steer texts so goal_check recover + supervisor memory coexist.
  const seen = new Set<string>();
  const steers: string[] = [];
  for (const d of decisions) {
    const s = d.steer_message?.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    steers.push(s);
  }
  // Fold losing warn reasons into steer/ask so on_drift=warn is not dropped
  // when supervisor_attach also steers (common with memory_refresh).
  const warnBits: string[] = [];
  for (const d of decisions) {
    if (d.decision !== "warn" || !d.reason?.trim()) continue;
    const w = `WARN: ${d.reason.trim()}`;
    if (!seen.has(w)) {
      seen.add(w);
      warnBits.push(w);
    }
  }
  const parts = [...steers, ...warnBits];
  const steer_message =
    parts.length > 0 ? parts.join("\n\n") : best.steer_message;
  // Attach steers on ask so free-loop can inject context before suspend.
  const attachSteer =
    best.decision === "steer" ||
    best.decision === "ask" ||
    (best.decision === "warn" && parts.length > 0);

  return {
    decision: best.decision,
    reason: best.reason,
    steer_message: attachSteer ? steer_message : best.steer_message,
    evidence,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("hook timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export class HookPipeline {
  constructor(
    private readonly hooks: Hook[],
    private readonly eventStore: EventStore,
  ) {}

  async dispatch(point: HookPoint, ctx: HookContext): Promise<HookDecision> {
    const applicable = this.hooks.filter((h) => h.points.includes(point));
    const decisions: HookDecision[] = [];

    for (const hook of applicable) {
      let d: HookDecision;
      let degraded = false;
      try {
        d = await withTimeout(hook.run(point, ctx), hook.timeout_ms);
      } catch (err) {
        degraded = true;
        const message = err instanceof Error ? err.message : String(err);
        if (hook.mandatory) {
          d = {
            decision: "block",
            reason: `mandatory hook ${hook.name} fail-closed: ${message}`,
            evidence: [`hook:${hook.name}`],
          };
        } else {
          d = {
            decision: "warn",
            reason: `optional hook ${hook.name} degraded: ${message}`,
            evidence: [`hook:${hook.name}`],
          };
        }
      }
      decisions.push(d);
      this.eventStore.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "hook_decision",
        payload: {
          point,
          hook: hook.name,
          decision: d.decision,
          reason: d.reason,
          evidence: d.evidence,
          mandatory: hook.mandatory,
          ...(degraded && hook.mandatory ? { fail_closed: true } : {}),
          ...(degraded && !hook.mandatory ? { degraded: true } : {}),
        },
      });
    }

    const merged = mergeHookDecisions(decisions);
    this.eventStore.append({
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
      type: "hook_decision",
      payload: {
        point,
        hook: "__merged__",
        decision: merged.decision,
        reason: merged.reason,
        evidence: merged.evidence,
      },
    });
    return merged;
  }
}
