export type GoalCheckMilestoneConfig = {
  enabled?: boolean;
  stall_after_turns?: number;
};

export type GoalCheckConfig = {
  enabled?: boolean;
  every_n_turns?: number;
  on_drift?: "ask" | "steer" | "warn";
  recover?: "steer";
  min_overlap?: number;
  milestone?: GoalCheckMilestoneConfig;
};

export type MilestoneRequirementProgress = {
  requirement_id: string;
  description: string;
  min_count: number;
  satisfied: number;
};

export type MilestoneStallInput = {
  enabled: boolean;
  stall_after_turns: number;
  turns_since_progress: number;
  requirements: MilestoneRequirementProgress[];
};

export type MilestoneStallResult =
  | { stalled: false; next_milestone?: string }
  | { stalled: true; next_milestone: string; reason: string };

export type GoalCheckInput = {
  objective: string;
  recent_tool_summaries: string[];
  turn_index: number;
  config: GoalCheckConfig;
  /** Optional S4 ledger stall; applied after overlap on evaluation turns. */
  milestone?: MilestoneStallInput;
};

export type GoalCheckResult =
  | { status: "skip" }
  | { status: "on_track"; score: number; next_milestone?: string }
  | {
      status: "drift_suspected";
      score: number;
      reason: string;
      next_milestone?: string;
    };

export type GoalCheckJudge = (
  objective: string,
  recent: string[],
) => Promise<"on_track" | "drift">;

export const GOAL_CHECK_TOOL = "__goal_check__";

export function parseGoalCheckConfig(raw: unknown): GoalCheckConfig {
  if (!raw || typeof raw !== "object") return { enabled: false };
  const o = raw as Record<string, unknown>;
  const on =
    o.on_drift === "steer" || o.on_drift === "warn" || o.on_drift === "ask"
      ? o.on_drift
      : "ask";
  const ms =
    o.milestone && typeof o.milestone === "object"
      ? (o.milestone as Record<string, unknown>)
      : null;
  return {
    enabled: o.enabled === true,
    every_n_turns:
      typeof o.every_n_turns === "number" && o.every_n_turns >= 1
        ? Math.floor(o.every_n_turns)
        : 5,
    on_drift: on,
    recover: "steer",
    min_overlap:
      typeof o.min_overlap === "number" ? clamp(o.min_overlap, 0, 1) : 0.15,
    milestone: {
      // default on when parent enabled (caller still gates parent)
      enabled: ms ? ms.enabled !== false : true,
      stall_after_turns:
        typeof ms?.stall_after_turns === "number" && ms.stall_after_turns >= 1
          ? Math.floor(ms.stall_after_turns)
          : 10,
    },
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Tokenize objective / tool text for overlap (CJK bigrams + latin words). */
export function tokenizeGoalText(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z][a-z0-9_./-]{1,}/g) ?? []) {
    out.add(w);
  }
  const cjk = lower.replace(/[^\u4e00-\u9fff]/g, "");
  for (let i = 0; i < cjk.length - 1; i++) {
    out.add(cjk.slice(i, i + 2));
  }
  return out;
}

export function overlapScore(objective: string, recent: string[]): number {
  const obj = tokenizeGoalText(objective);
  if (obj.size === 0) return 1;
  const recentText = recent.join(" ");
  if (!recentText.trim()) return 1; // no activity yet → not drift
  const act = tokenizeGoalText(recentText);
  if (act.size === 0) return 0;
  let hit = 0;
  for (const t of act) {
    if (obj.has(t)) hit += 1;
  }
  return hit / act.size;
}

export function nextUnmetMilestone(
  requirements: MilestoneRequirementProgress[],
): MilestoneRequirementProgress | null {
  for (const r of requirements) {
    if (r.satisfied < r.min_count) return r;
  }
  return null;
}

/**
 * Ledger milestone stall: unmet evidence requirement + N turns without progress.
 * No requirements → never stall (avoids false positives).
 */
export function evaluateMilestoneStall(
  input: MilestoneStallInput,
): MilestoneStallResult {
  if (!input.enabled) return { stalled: false };
  if (!input.requirements.length) return { stalled: false };
  const next = nextUnmetMilestone(input.requirements);
  if (!next) {
    return { stalled: false };
  }
  const next_milestone = next.description || next.requirement_id;
  if (input.turns_since_progress < input.stall_after_turns) {
    return { stalled: false, next_milestone };
  }
  return {
    stalled: true,
    next_milestone,
    reason: `milestone stall: ${input.turns_since_progress} turns without evidence progress (need: ${next_milestone})`,
  };
}

function mergeMilestone(
  base: GoalCheckResult,
  stall: MilestoneStallResult | null,
): GoalCheckResult {
  if (!stall) return base;
  if (base.status === "skip") return base;
  if (stall.stalled) {
    if (base.status === "drift_suspected") {
      return {
        ...base,
        reason: `${base.reason}; ${stall.reason}`,
        next_milestone: stall.next_milestone,
      };
    }
    // on_track → upgrade to drift
    return {
      status: "drift_suspected",
      score: base.status === "on_track" ? base.score : 0,
      reason: stall.reason,
      next_milestone: stall.next_milestone,
    };
  }
  if (base.status === "on_track" || base.status === "drift_suspected") {
    return { ...base, next_milestone: stall.next_milestone };
  }
  return base;
}

/**
 * P0 rule goal-check. Optional async judge can override after rule suspects drift.
 * Optional milestone stall can upgrade on_track → drift_suspected.
 */
export function evaluateGoalCheck(input: GoalCheckInput): GoalCheckResult {
  const cfg = parseGoalCheckConfig(input.config);
  if (!cfg.enabled) return { status: "skip" };
  const every = cfg.every_n_turns ?? 5;
  if (input.turn_index <= 0 || input.turn_index % every !== 0) {
    return { status: "skip" };
  }
  const objective = input.objective.trim();
  if (!objective) return { status: "skip" };

  const score = overlapScore(objective, input.recent_tool_summaries);
  const min = cfg.min_overlap ?? 0.15;
  const base: GoalCheckResult =
    score >= min
      ? { status: "on_track", score }
      : {
          status: "drift_suspected",
          score,
          reason: `recent tools overlap ${score.toFixed(2)} < ${min} vs objective`,
        };

  const stall = input.milestone
    ? evaluateMilestoneStall(input.milestone)
    : null;
  return mergeMilestone(base, stall);
}

export async function evaluateGoalCheckAsync(
  input: GoalCheckInput,
  judge?: GoalCheckJudge,
): Promise<GoalCheckResult> {
  // Overlap (+ milestone merge) first; judge only runs on overlap-only drift,
  // then milestone re-applied so stall cannot be judged away.
  const cfg = parseGoalCheckConfig(input.config);
  if (!cfg.enabled) return { status: "skip" };
  const every = cfg.every_n_turns ?? 5;
  if (input.turn_index <= 0 || input.turn_index % every !== 0) {
    return { status: "skip" };
  }
  const objective = input.objective.trim();
  if (!objective) return { status: "skip" };

  const score = overlapScore(objective, input.recent_tool_summaries);
  const min = cfg.min_overlap ?? 0.15;
  let overlap: GoalCheckResult =
    score >= min
      ? { status: "on_track", score }
      : {
          status: "drift_suspected",
          score,
          reason: `recent tools overlap ${score.toFixed(2)} < ${min} vs objective`,
        };

  if (overlap.status === "drift_suspected" && judge) {
    const j = await runJudgeWithTimeout(
      judge,
      input.objective,
      input.recent_tool_summaries,
    );
    if (j === "on_track") {
      overlap = { status: "on_track", score: Math.max(overlap.score, 0.5) };
    }
  }

  const stall = input.milestone
    ? evaluateMilestoneStall(input.milestone)
    : null;
  return mergeMilestone(overlap, stall);
}

export function recoverSteerMessage(
  objective: string,
  reason: string,
  next_milestone?: string,
): string {
  const lines = [
    "GOAL-CHECK: confirmed or forced recover.",
    `Stay on objective: ${objective}`,
    `Why: ${reason}`,
  ];
  if (next_milestone?.trim()) {
    lines.push(`Next milestone / evidence: ${next_milestone.trim()}`);
  }
  lines.push("Drop unrelated tangents; resume the current goal focus.");
  return lines.join("\n");
}

/** Compact tool activity text for overlap / events (paths, cmds). */
export function summarizeToolParams(toolName: string, params: unknown): string {
  const bits: string[] = [toolName];
  if (!params || typeof params !== "object") return toolName;
  const o = params as Record<string, unknown>;
  for (const k of [
    "path",
    "file",
    "filepath",
    "command",
    "cmd",
    "query",
    "url",
    "target",
    "pattern",
    "content",
    "reason",
  ]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) {
      bits.push(v.trim().slice(0, 160));
    }
  }
  if (bits.length === 1) {
    try {
      bits.push(JSON.stringify(params).slice(0, 160));
    } catch {
      /* ignore */
    }
  }
  return bits.join(" ");
}

/** Race judge; on timeout/error keep rule result (drift stays actionable). */
export async function runJudgeWithTimeout(
  judge: GoalCheckJudge,
  objective: string,
  recent: string[],
  timeout_ms = 2_500,
): Promise<"on_track" | "drift" | "timeout"> {
  try {
    const result = await new Promise<"on_track" | "drift" | "timeout">(
      (resolve, reject) => {
        const t = setTimeout(() => resolve("timeout"), timeout_ms);
        Promise.resolve(judge(objective, recent)).then(
          (v) => {
            clearTimeout(t);
            resolve(v);
          },
          (e) => {
            clearTimeout(t);
            reject(e);
          },
        );
      },
    );
    return result;
  } catch {
    return "timeout";
  }
}
