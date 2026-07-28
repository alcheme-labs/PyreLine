import type { CausalExperience } from "./causal-experience.js";
import {
  heuristicCausalPrune,
  type PruneLlm,
  type PruneProposal,
} from "./memory-prune.js";

export type PruneCompleteFn = (input: {
  system: string;
  user: string;
}) => Promise<string>;

/**
 * LLM prune via injected completer. Falls back to heuristic on parse/call failure.
 */
export function createPruneLlm(complete?: PruneCompleteFn): PruneLlm {
  if (!complete) {
    return async (group) => heuristicCausalPrune(group);
  }
  return async (group: CausalExperience[]) => {
    const fallback = heuristicCausalPrune(group);
    try {
      const user = JSON.stringify(
        group.map((g) => ({
          id: g.experience_id,
          action: g.action,
          outcome: g.outcome,
          because: g.because,
          signatures: g.signatures,
          confidence: g.confidence,
        })),
      );
      const raw = await complete({
        system: `You prune causal lessons. Reply JSON only:
{"action":"merge"|"keep"|"split_conditional","survivor_id":"...","archive_ids":["..."],"confidence":0-1,"merged":{"because":"...","signatures":[],"policy":"avoid|prefer|retry_with","action":"...","outcome":"...","confidence":0-1}}
Merge near-duplicates; use split_conditional when same cause has different outcomes by condition. Prefer keep when unsure.`,
        user,
      });
      const jsonStart = raw.indexOf("{");
      const jsonEnd = raw.lastIndexOf("}");
      if (jsonStart < 0 || jsonEnd <= jsonStart) return fallback;
      const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as PruneProposal;
      if (
        parsed.action !== "merge" &&
        parsed.action !== "keep" &&
        parsed.action !== "split_conditional"
      ) {
        return fallback;
      }
      if (!Array.isArray(parsed.archive_ids)) parsed.archive_ids = [];
      if (typeof parsed.confidence !== "number") {
        parsed.confidence = fallback.confidence;
      }
      return parsed;
    } catch {
      return fallback;
    }
  };
}
