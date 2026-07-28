import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import { clusterByCosine } from "./cluster-embed.js";
import type { EpisodicStore } from "./episodic-store.js";
import { LOCAL_EMBED_REF } from "./local-embedder.js";
import { SemanticStore } from "./semantic-store.js";
import type { BruteCosineVectorIndex } from "./vector-brute.js";

export interface ConsolidationCandidate {
  candidate_id: string;
  episode_ids: string[];
  proposed_statement: string;
  confidence: number;
  status: "pending_human" | "accepted" | "rejected";
}

type CandidateRow = {
  candidate_id: string;
  task_id: string;
  episode_ids: string;
  proposed_statement: string;
  confidence: number;
  status: ConsolidationCandidate["status"];
  semantic_id: string | null;
  decided_by: string | null;
  created_at: number;
  updated_at: number;
};

type EpisodeRow = {
  episode_id: string;
  summary: string;
  goal_relevance: number;
  salience: number;
  kind: string;
};

export type ConsolidateEmbed = {
  embed: (text: string) => Promise<Float32Array>;
  model_ref?: string;
  ready?: () => Promise<boolean>;
};

function normalizePrefix(summary: string, n = 24): string {
  return summary.trim().toLowerCase().replace(/\s+/g, " ").slice(0, n);
}

function rowToCandidate(row: CandidateRow): ConsolidationCandidate {
  return {
    candidate_id: row.candidate_id,
    episode_ids: JSON.parse(row.episode_ids) as string[],
    proposed_statement: row.proposed_statement,
    confidence: row.confidence,
    status: row.status,
  };
}

const DEFAULT_THRESHOLD = 0.82;

export class ConsolidationService {
  private embedder?: ConsolidateEmbed;
  private vectors?: BruteCosineVectorIndex;
  private threshold = DEFAULT_THRESHOLD;

  constructor(
    private readonly db: Database.Database,
    private readonly episodic: EpisodicStore,
    private readonly semantic: SemanticStore,
    opts?: {
      vectors?: BruteCosineVectorIndex;
      embedder?: ConsolidateEmbed;
      cosine_threshold?: number;
    },
  ) {
    void this.episodic;
    this.vectors = opts?.vectors;
    this.embedder = opts?.embedder;
    if (opts?.cosine_threshold != null) this.threshold = opts.cosine_threshold;
  }

  setEmbedder(embedder: ConsolidateEmbed | undefined): void {
    this.embedder = embedder;
  }

  /** Sync wrapper for callers that cannot await (uses prefix-only). */
  proposeFromEpisodes(task_id: string): ConsolidationCandidate[] {
    return this.persistGroups(task_id, this.groupByPrefix(task_id));
  }

  async proposeFromEpisodesAsync(
    task_id: string,
  ): Promise<ConsolidationCandidate[]> {
    const groups = await this.groupEpisodes(task_id);
    return this.persistGroups(task_id, groups);
  }

  private groupByPrefix(task_id: string): EpisodeRow[][] {
    const rows = this.loadEpisodes(task_id);
    const groups = new Map<string, EpisodeRow[]>();
    for (const row of rows) {
      const key = normalizePrefix(row.summary);
      if (!key) continue;
      const g = groups.get(key) ?? [];
      g.push(row);
      groups.set(key, g);
    }
    return [...groups.values()].filter((g) => g.length >= 2);
  }

  private async groupEpisodes(task_id: string): Promise<EpisodeRow[][]> {
    const rows = this.loadEpisodes(task_id);
    if (rows.length === 0) return [];

    const byId = new Map(rows.map((r) => [r.episode_id, r]));
    const embedOk =
      this.embedder &&
      this.vectors &&
      (this.embedder.ready ? await this.embedder.ready() : true);

    if (!embedOk || !this.embedder || !this.vectors) {
      return this.groupByPrefix(task_id);
    }

    const withVec: Array<{ id: string; vector: Float32Array }> = [];
    const fallbackIds: string[] = [];
    const modelRef = this.embedder.model_ref ?? LOCAL_EMBED_REF;

    for (const row of rows) {
      const existing = this.getStoredVector(row.episode_id);
      if (existing) {
        withVec.push({ id: row.episode_id, vector: existing });
        continue;
      }
      try {
        const v = await this.embedder.embed(row.summary);
        this.vectors.upsert("episode", row.episode_id, v, modelRef);
        withVec.push({ id: row.episode_id, vector: v });
      } catch {
        fallbackIds.push(row.episode_id);
      }
    }

    const embClusters = clusterByCosine(withVec, this.threshold);
    const used = new Set<string>();
    const out: EpisodeRow[][] = [];
    for (const ids of embClusters) {
      const members = ids
        .map((id) => byId.get(id))
        .filter((x): x is EpisodeRow => !!x);
      if (members.length >= 2) {
        out.push(members);
        for (const m of members) used.add(m.episode_id);
      }
    }

    const prefixGroups = new Map<string, EpisodeRow[]>();
    for (const id of fallbackIds) {
      if (used.has(id)) continue;
      const row = byId.get(id);
      if (!row) continue;
      const key = normalizePrefix(row.summary);
      if (!key) continue;
      const g = prefixGroups.get(key) ?? [];
      g.push(row);
      prefixGroups.set(key, g);
    }
    for (const [, members] of prefixGroups) {
      if (members.length < 2) continue;
      if (members.every((m) => used.has(m.episode_id))) continue;
      out.push(members);
    }
    return out;
  }

  private loadEpisodes(task_id: string): EpisodeRow[] {
    return this.db
      .prepare(
        `SELECT episode_id, summary, goal_relevance, salience, kind
         FROM episode WHERE task_id = ? AND goal_relevance >= 0.7
         ORDER BY created_at ASC`,
      )
      .all(task_id) as EpisodeRow[];
  }

  private getStoredVector(episodeId: string): Float32Array | null {
    if (!this.vectors) return null;
    const row = this.db
      .prepare(
        `SELECT vector FROM memory_embedding
         WHERE subject_kind = 'episode' AND subject_id = ?`,
      )
      .get(episodeId) as { vector: Buffer } | undefined;
    if (!row) return null;
    return new Float32Array(
      row.vector.buffer,
      row.vector.byteOffset,
      row.vector.byteLength / Float32Array.BYTES_PER_ELEMENT,
    );
  }

  private persistGroups(
    task_id: string,
    groups: EpisodeRow[][],
  ): ConsolidationCandidate[] {
    const out: ConsolidationCandidate[] = [];
    const ts = now();
    for (const members of groups) {
      if (members.length < 2) continue;
      const best = [...members].sort(
        (a, b) => b.goal_relevance - a.goal_relevance,
      )[0]!;
      const episode_ids = members.map((m) => m.episode_id);
      const proposed_statement = best.summary.trim();
      const confidence =
        members.reduce((s, m) => s + m.goal_relevance, 0) / members.length;

      const existing = this.db
        .prepare(
          `SELECT candidate_id FROM memory_consolidation_candidate
           WHERE task_id = ? AND proposed_statement = ? AND status = 'pending_human'`,
        )
        .get(task_id, proposed_statement) as
        | { candidate_id: string }
        | undefined;
      if (existing) {
        const row = this.db
          .prepare(
            `SELECT * FROM memory_consolidation_candidate WHERE candidate_id = ?`,
          )
          .get(existing.candidate_id) as CandidateRow;
        out.push(rowToCandidate(row));
        continue;
      }

      const candidate_id = newId();
      this.db
        .prepare(
          `INSERT INTO memory_consolidation_candidate (
             candidate_id, task_id, episode_ids, proposed_statement, confidence,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'pending_human', ?, ?)`,
        )
        .run(
          candidate_id,
          task_id,
          JSON.stringify(episode_ids),
          proposed_statement,
          confidence,
          ts,
          ts,
        );
      out.push({
        candidate_id,
        episode_ids,
        proposed_statement,
        confidence,
        status: "pending_human",
      });
    }
    return out;
  }

  listCandidates(task_id: string): ConsolidationCandidate[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_consolidation_candidate WHERE task_id = ? ORDER BY created_at ASC`,
      )
      .all(task_id) as CandidateRow[];
    return rows.map(rowToCandidate);
  }

  accept(candidate_id: string, actor: string): string {
    const row = this.db
      .prepare(
        `SELECT * FROM memory_consolidation_candidate WHERE candidate_id = ?`,
      )
      .get(candidate_id) as CandidateRow | undefined;
    if (!row) {
      throw Object.assign(new Error(`candidate not found: ${candidate_id}`), {
        code: "CANDIDATE_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `candidate not found: ${candidate_id}`,
        evidence: [],
      });
    }
    if (row.status !== "pending_human") {
      if (row.semantic_id) return row.semantic_id;
      throw Object.assign(new Error(`candidate not pending: ${row.status}`), {
        code: "CANDIDATE_NOT_PENDING",
        category: "validation",
        retryable: false,
        message: `candidate not pending: ${row.status}`,
        evidence: [],
      });
    }

    const episode_ids = JSON.parse(row.episode_ids) as string[];
    const inserted = this.semantic.insert({
      scope: "task",
      task_id: row.task_id,
      statement: row.proposed_statement,
      confidence: row.confidence,
      origin_type: "episode",
      origin_ref: episode_ids[0]!,
      provenance: episode_ids.map((id) => ({
        origin_type: "memory" as const,
        origin_ref: id,
        produced_at: now(),
      })),
    });

    const ts = now();
    for (const eid of episode_ids) {
      this.db
        .prepare(
          `INSERT INTO memory_edge (edge_id, from_id, from_kind, to_id, to_kind, rel, created_at)
           VALUES (?, ?, 'episode', ?, 'semantic', 'evidence_for', ?)`,
        )
        .run(newId(), eid, inserted.semantic_id, ts);
      this.db
        .prepare(
          `INSERT INTO memory_evidence (evidence_id, semantic_id, origin_type, origin_ref, created_at)
           VALUES (?, ?, 'episode', ?, ?)`,
        )
        .run(newId(), inserted.semantic_id, eid, ts);
    }

    this.db
      .prepare(
        `UPDATE memory_consolidation_candidate
         SET status = 'accepted', semantic_id = ?, decided_by = ?, updated_at = ?
         WHERE candidate_id = ?`,
      )
      .run(inserted.semantic_id, actor, ts, candidate_id);

    return inserted.semantic_id;
  }

  reject(candidate_id: string, actor: string): void {
    const row = this.db
      .prepare(
        `SELECT * FROM memory_consolidation_candidate WHERE candidate_id = ?`,
      )
      .get(candidate_id) as CandidateRow | undefined;
    if (!row) return;
    if (row.status !== "pending_human") return;
    this.db
      .prepare(
        `UPDATE memory_consolidation_candidate
         SET status = 'rejected', decided_by = ?, updated_at = ?
         WHERE candidate_id = ?`,
      )
      .run(actor, now(), candidate_id);
  }
}
