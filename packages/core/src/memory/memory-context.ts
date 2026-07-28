import type { Episode, MemoryContext, RunEvent } from "@xinhuo/contracts";
import type { GoalSpineProjector } from "./goal-spine.js";
import type { EpisodicStore } from "./episodic-store.js";
import type { SemanticStore, SemanticRecord } from "./semantic-store.js";
import { statementKey } from "./semantic-store.js";
import type { MemoryGraph } from "./memory-graph.js";
import type { VectorIndex } from "./vector-index.js";

function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

/** Bypass DTO — Semantic not in frozen MemoryContextSchema (DEVIATIONS M1-WP0). */
export interface MemorySemanticBypass {
  semantics: SemanticRecord[];
  contested: SemanticRecord[];
}

export class MemoryContextBuilder {
  private readonly semantic?: SemanticStore;
  private readonly graph?: MemoryGraph;
  private readonly vectors?: VectorIndex;
  private readonly embed?: (text: string) => Float32Array;

  constructor(
    private readonly spine: GoalSpineProjector,
    private readonly episodic: EpisodicStore,
    opts?: {
      semantic?: SemanticStore;
      graph?: MemoryGraph;
      vectors?: VectorIndex;
      embed?: (text: string) => Float32Array;
    },
  ) {
    this.semantic = opts?.semantic;
    this.graph = opts?.graph;
    this.vectors = opts?.vectors;
    this.embed = opts?.embed;
  }

  /** Facade bypass for Semantic recall without unfreezing MemoryContextSchema. */
  listSemanticsBypass(task_id: string): MemorySemanticBypass {
    if (!this.semantic) return { semantics: [], contested: [] };
    const semantics = this.semantic.listByTask(task_id);
    const contested = this.semantic.listContested({ task_id });
    return { semantics, contested };
  }

  build(input: {
    task_id: string;
    token_budget: number;
    top_k?: number;
    min_score?: number;
    intensity?: "off" | "light" | "full";
  }): MemoryContext {
    const intensity = input.intensity ?? "full";
    const goal_spine = this.spine.project(input.task_id);
    const spineTokens = estimateTokens(goal_spine);
    if (intensity === "off") {
      return {
        built_at: Date.now(),
        goal_spine,
        episodes: [],
        token_estimate: spineTokens,
      };
    }
    const topK =
      intensity === "light"
        ? Math.min(3, input.top_k ?? 3)
        : (input.top_k ?? 12);
    const budget =
      intensity === "light"
        ? Math.max(200, Math.floor(input.token_budget / 2))
        : input.token_budget;
    const minScore = input.min_score ?? 0;
    const remaining = Math.max(0, budget - spineTokens);

    const base = this.episodic.recall({
      task_id: input.task_id,
      goal_spine_version: goal_spine.goal_spine_version,
      k: Math.max(topK * 2, 50),
    });

    const byId = new Map<
      string,
      { episode: Episode; selection_reason: string; rank: number }
    >();

    for (const item of base) {
      const rank = parseRank(item.selection_reason) + item.episode.goal_relevance;
      byId.set(item.episode.episode_id, {
        episode: item.episode,
        selection_reason: item.selection_reason,
        rank,
      });
    }

    // Graph candidates (topology proximity)
    if (this.graph) {
      const neigh = this.graph.neighborhood(input.task_id, { depth: 1 });
      const along = this.graph.alongSpine(input.task_id);
      const spineSet = new Set(along.flatMap((a) => a.subject_ids));
      for (const eid of neigh.episodes) {
        const existing = byId.get(eid);
        if (existing) {
          const topo = spineSet.has(eid) ? 0.3 : 0.15;
          existing.rank += topo;
          existing.selection_reason = `topology;${existing.selection_reason}`;
        }
      }
    }

    // Vector补召
    if (this.vectors && this.embed) {
      const q = this.embed(goal_spine.current_focus + " " + goal_spine.top_goal);
      const hits = this.vectors.search(q, { k: 10, kind: "episode" });
      for (const h of hits) {
        const existing = byId.get(h.id);
        if (existing) {
          existing.rank += h.score * 0.2;
          existing.selection_reason = `vector=${h.score.toFixed(3)};${existing.selection_reason}`;
        }
      }
    }

    // Contested / semantic tagging via selection_reason prefix (no schema change)
    if (this.semantic) {
      const contested = this.semantic.listContested({ task_id: input.task_id });
      const groups = new Map<string, SemanticRecord[]>();
      for (const s of contested) {
        const k = statementKey(s.statement);
        const g = groups.get(k) ?? [];
        g.push(s);
        groups.set(k, g);
      }
      for (const [key, group] of groups) {
        const refs = new Set(
          group.flatMap((s) => [
            s.origin_ref,
            ...s.provenance.map((p) => p.origin_ref),
          ]),
        );
        for (const [eid, item] of byId) {
          if (refs.has(eid) || refs.has(item.episode.summary)) {
            item.selection_reason = `contested_group:${key};${item.selection_reason}`;
            item.rank -= 0.05; // conflict_risk but keep (do not drop)
          }
        }
      }

      // Promote active semantics as synthetic episode-like slots when budget allows
      for (const s of this.semantic.listByTask(input.task_id)) {
        const synId = `semantic:${s.semantic_id}`;
        if (byId.has(synId)) continue;
        const syn: Episode = {
          episode_id: synId,
          scope: s.scope,
          kind: "observation",
          summary: `[semantic:${s.status}] ${s.statement}`,
          salience: Math.min(1, s.confidence),
          goal_relevance: Math.min(1, s.confidence),
          goal_spine_version: s.goal_spine_version ?? goal_spine.goal_spine_version,
          provenance: s.provenance,
          created_at: s.created_at,
        };
        if (s.task_id) syn.task_id = s.task_id;
        let reason = `semantic;status=${s.status};origin=${s.origin_type}:${s.origin_ref}`;
        if (s.status === "contested") {
          reason = `contested_group:${statementKey(s.statement)};${reason}`;
        }
        byId.set(synId, {
          episode: syn,
          selection_reason: reason,
          rank:
            s.confidence +
            (s.status === "contested" ? 0.1 : 0.2) -
            (s.status === "contested" ? 0.05 : 0),
        });
      }
    }

    const scored = [...byId.values()].filter(
      (item) => relevanceScore(item) >= minScore,
    );
    scored.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.episode.episode_id < b.episode.episode_id ? -1 : 1;
    });

    const episodes: MemoryContext["episodes"] = [];
    let used = 0;
    for (const item of scored) {
      if (episodes.length >= topK) break;
      const cost = estimateTokens({
        episode: item.episode,
        selection_reason: item.selection_reason,
      });
      if (used + cost > remaining) break;
      episodes.push({
        episode: item.episode,
        selection_reason: item.selection_reason,
      });
      used += cost;
    }

    const ctx: MemoryContext = {
      built_at: Date.now(),
      goal_spine,
      episodes,
      token_estimate: spineTokens + used,
    };
    if (ctx.token_estimate > budget && episodes.length === 0) {
      ctx.token_estimate = Math.min(
        ctx.token_estimate,
        Math.max(spineTokens, budget),
      );
    }
    return ctx;
  }
}

function parseRank(selection_reason: string): number {
  const m = /rank=([0-9.]+)/.exec(selection_reason);
  return m ? Number(m[1]) : 0;
}

/** Similarity-ish score for min_score filter (vector hit or salience/relevance). */
function relevanceScore(item: {
  episode: Episode;
  selection_reason: string;
}): number {
  const m = /vector=([0-9.]+)/.exec(item.selection_reason);
  if (m) return Number(m[1]);
  return item.episode.salience * 0.5 + item.episode.goal_relevance * 0.5;
}

/** Runtime §6.1 / 产品 §6.5：给定最近事件窗口，是否应刷新 MemoryContext。 */
export function shouldRefreshMemory(recentEvents: RunEvent[]): boolean {
  if (recentEvents.length === 0) return true;
  // Fresh start only: newest event is still run_started (not historical start in window).
  const newest = recentEvents[recentEvents.length - 1];
  if (newest?.type === "run_started") return true;

  let noProgressStreak = 0;
  for (const e of recentEvents) {
    if (e.type === "proposal_submitted") return true;
    if (e.type === "tool_settled") {
      const p = e.payload;
      if (
        p.outcome === "failure" ||
        p.ok === false ||
        p.unexpected === true ||
        p.error != null
      ) {
        return true;
      }
    }
    if (e.type === "deviation_flagged") return true;
    if (e.type === "turn_completed") {
      if (e.payload.progress === false || e.payload.no_progress === true) {
        noProgressStreak += 1;
        if (noProgressStreak >= 3) return true;
      } else {
        noProgressStreak = 0;
      }
    }
  }
  return false;
}
