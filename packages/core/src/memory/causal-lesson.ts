import type {
  CausalExperience,
  CausalRecallPolicy,
  CausalScope,
  NewCausalExperience,
} from "./causal-experience.js";
import type { CausalCandidate } from "./causal-extractor.js";
import { defaultPolicyForOutcome } from "./causal-extractor.js";

const BECAUSE_MAX = 200;

/** Template lesson text from a failure-oriented candidate. */
export function lessonsFromCluster(c: CausalCandidate): NewCausalExperience {
  const policy = c.policy ?? defaultPolicyForOutcome(c.outcome);
  const tool =
    c.signatures.find((s) => s.startsWith("tool:"))?.slice(5) ??
    (c.action.startsWith("tool:") ? c.action.slice(5) : null);
  const err =
    c.signatures.find((s) => s.startsWith("err:"))?.slice(4) ??
    (c.outcome.includes(":") ? c.outcome.split(":").slice(1).join(":") : c.outcome);

  let because: string;
  if (policy === "avoid" && tool) {
    because = `Avoid repeating failed tool "${tool}" under similar conditions (${err}). Check args/path/permissions before retry.`;
  } else if (policy === "avoid") {
    because = `Avoid repeating this failure pattern (${err}). Reassess goal constraints before continuing.`;
  } else {
    because = `Prefer this successful pattern when signatures match.`;
  }
  if (because.length > BECAUSE_MAX) because = because.slice(0, BECAUSE_MAX);

  const signatures = [
    ...new Set([
      ...(c.signatures ?? []),
      c.action,
      `outcome:${c.outcome.split(":")[0]}`,
    ]),
  ];

  return {
    scope: c.scope,
    scope_ref: c.scope_ref,
    state_digest: c.state_digest,
    action: c.action,
    outcome: c.outcome,
    confidence: c.confidence,
    confirmed: c.confidence >= 0.75,
    source_run_id: c.source_run_id,
    policy,
    because,
    signatures,
    hit_count: 0,
    last_hit_at: null,
    harm_score: c.harm_score ?? 0.6,
    heat: 0,
    tier: "short",
    recall_count: 0,
  };
}

export type CausalRecallQuery = {
  goal_focus?: string;
  recent_tools?: string[];
  error_signatures?: string[];
};

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9_.:/=-]+/)
    .filter((t) => t.length > 1);
}

/** Score a lesson against the current query (0–1). */
export function scoreCausalLesson(
  e: CausalExperience,
  query: CausalRecallQuery,
): number {
  if (e.tier === "archived" || !e.confirmed) return 0;
  let score = 0;
  const qSigs = new Set<string>();
  for (const t of query.recent_tools ?? []) qSigs.add(`tool:${t}`);
  for (const err of query.error_signatures ?? []) {
    qSigs.add(err.startsWith("err:") ? err : `err:${err}`);
  }
  if (query.goal_focus) {
    for (const tok of tokenize(query.goal_focus)) qSigs.add(tok);
  }

  const lessonSigs = new Set(
    e.signatures.map((s) => s.toLowerCase()).concat(tokenize(e.state_digest)),
  );
  let hits = 0;
  for (const s of qSigs) {
    if (lessonSigs.has(s.toLowerCase())) hits += 1;
    else if ([...lessonSigs].some((ls) => ls.includes(s) || s.includes(ls))) {
      hits += 0.5;
    }
  }
  if (qSigs.size > 0) score += Math.min(1, hits / Math.max(2, qSigs.size * 0.5));
  else score += 0.15; // weak baseline when query empty

  score = score * 0.7 + e.confidence * 0.2 + Math.min(1, e.heat) * 0.1;
  return Math.min(1, score);
}

export function recallCausalLessons(
  lessons: CausalExperience[],
  query: CausalRecallQuery,
  policy: CausalRecallPolicy,
): Array<{ experience: CausalExperience; selection_reason: string; score: number }> {
  if (!policy.enabled) return [];
  const minScore = policy.min_score ?? 0.35;
  const topK = policy.top_k ?? 5;
  const scored: Array<{
    experience: CausalExperience;
    selection_reason: string;
    score: number;
  }> = [];

  for (const e of lessons) {
    if (e.confidence < policy.min_confidence) continue;
    const score = scoreCausalLesson(e, query) * policy.weight;
    if (score < minScore) continue;
    const sig =
      e.signatures.find((s) => s.startsWith("tool:")) ??
      e.signatures[0] ??
      e.action;
    scored.push({
      experience: e,
      score,
      selection_reason: `causal:${e.scope};sig=${sig};score=${score.toFixed(2)}`,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export function formatLessonsForPrompt(
  items: Array<{ experience: CausalExperience; selection_reason: string }>,
): string {
  if (items.length === 0) return "";
  return items
    .map((it, i) => {
      const e = it.experience;
      return `${i + 1}. [${e.policy}] ${e.because || `${e.action} → ${e.outcome}`} (${it.selection_reason})`;
    })
    .join("\n");
}

export type { CausalScope };
