import type {
  CausalExperience,
  CausalPolicy,
  CausalScope,
} from "./causal-experience.js";

export interface RunEventLike {
  event_id: string;
  run_id: string;
  type: string;
  node_id?: string;
  payload: Record<string, unknown>;
  created_at: number;
}

export type CausalCandidate = Pick<
  CausalExperience,
  | "scope"
  | "scope_ref"
  | "state_digest"
  | "action"
  | "outcome"
  | "confidence"
  | "policy"
  | "because"
  | "signatures"
  | "harm_score"
> & { source_run_id: string; confirmed?: boolean };

function sigPart(key: string, val: string | undefined): string | null {
  if (!val || !val.trim()) return null;
  return `${key}=${val.trim().slice(0, 80)}`;
}

function buildDigest(parts: Array<string | null | undefined>): string {
  return parts.filter(Boolean).join(";");
}

/**
 * Failure-oriented S-A-O / lesson candidates (P0).
 * Skips successful tool_settled and run_completed noise.
 */
export function extractCausalCandidates(
  events: RunEventLike[],
  ctx: { scope: CausalScope; scope_ref: string; goal_focus?: string },
): CausalCandidate[] {
  const out: CausalCandidate[] = [];
  if (events.length === 0) return out;
  const run_id = events[0]!.run_id;
  const goal = ctx.goal_focus?.trim() || undefined;

  let lastNode = "start";
  let lastFailTool: string | undefined;

  for (const ev of events) {
    if (ev.node_id) lastNode = ev.node_id;

    if (ev.type === "tool_settled") {
      const p = ev.payload as {
        tool_name?: string;
        ok?: boolean;
        error?: string;
      };
      if (p.ok !== false) continue;
      const tool = p.tool_name ?? "unknown";
      lastFailTool = tool;
      const err =
        typeof p.error === "string"
          ? p.error.slice(0, 60)
          : "tool_failed";
      const digest = buildDigest([
        sigPart("goal_focus", goal),
        sigPart("tool", tool),
        sigPart("err", err),
        sigPart("node", ev.node_id ?? lastNode),
      ]);
      out.push({
        scope: ctx.scope,
        scope_ref: ctx.scope_ref,
        state_digest: digest || `tool=${tool};err=fail`,
        action: `tool:${tool}`,
        outcome: "failure",
        confidence: 0.55,
        source_run_id: run_id,
        policy: "avoid",
        because: "",
        signatures: [`tool:${tool}`, `err:${err}`],
        harm_score: 0.7,
      });
    } else if (ev.type === "node_failed") {
      const p = ev.payload as { error?: { code?: string; message?: string } };
      const code = p.error?.code ?? "unknown";
      const digest = buildDigest([
        sigPart("goal_focus", goal),
        sigPart("node", ev.node_id ?? lastNode),
        sigPart("err", code),
        lastFailTool ? sigPart("tool", lastFailTool) : null,
      ]);
      out.push({
        scope: ctx.scope,
        scope_ref: ctx.scope_ref,
        state_digest: digest || `node=${lastNode};err=${code}`,
        action: "node_execute",
        outcome: `failure:${code}`,
        confidence: 0.6,
        source_run_id: run_id,
        policy: "avoid",
        because: "",
        signatures: [`err:${code}`, `node:${ev.node_id ?? lastNode}`],
        harm_score: 0.75,
      });
    } else if (ev.type === "run_failed") {
      const digest = buildDigest([
        sigPart("goal_focus", goal),
        sigPart("err", "run_failed"),
        lastFailTool ? sigPart("tool", lastFailTool) : null,
      ]);
      out.push({
        scope: ctx.scope,
        scope_ref: ctx.scope_ref,
        state_digest: digest || "err=run_failed",
        action: "run",
        outcome: "failure",
        confidence: 0.65,
        source_run_id: run_id,
        policy: "avoid",
        because: "",
        signatures: ["err:run_failed"],
        harm_score: 0.8,
      });
    } else if (ev.type === "deviation_flagged") {
      const p = ev.payload as { reason?: string; tool_name?: string };
      const tool = p.tool_name ?? lastFailTool ?? "unknown";
      const reason = (p.reason ?? "deviation").slice(0, 60);
      const digest = buildDigest([
        sigPart("goal_focus", goal),
        sigPart("tool", tool),
        sigPart("err", reason),
      ]);
      out.push({
        scope: ctx.scope,
        scope_ref: ctx.scope_ref,
        state_digest: digest || `tool=${tool};err=deviation`,
        action: `tool:${tool}`,
        outcome: `deviation:${reason}`,
        confidence: 0.7,
        source_run_id: run_id,
        policy: "avoid",
        because: "",
        signatures: [`tool:${tool}`, "kind:deviation"],
        harm_score: 0.85,
      });
    }
  }
  return out;
}

/** @deprecated alias — clusters are failure-oriented candidates */
export const extractCausalClusters = extractCausalCandidates;

export function defaultPolicyForOutcome(outcome: string): CausalPolicy {
  if (outcome.startsWith("failure") || outcome.startsWith("deviation")) {
    return "avoid";
  }
  return "prefer";
}
