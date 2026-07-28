import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import { contentHash } from "../kernel/canonical.js";

export type CausalScope = "task" | "project" | "user";
export type CausalPolicy = "avoid" | "prefer" | "retry_with";
export type MemoryTier = "short" | "long" | "archived";

export interface CausalRecallPolicy {
  enabled: boolean;
  weight: number;
  min_confidence: number;
  min_score?: number;
  top_k?: number;
  scopes: CausalScope[];
}

export const DEFAULT_CAUSAL_RECALL_POLICY: CausalRecallPolicy = {
  enabled: false,
  weight: 1,
  min_confidence: 0.5,
  min_score: 0.35,
  top_k: 5,
  scopes: ["task", "project", "user"],
};

export type CausalEvidence = {
  episode_ids: string[];
  edge_ids: string[];
};

export interface CausalExperience {
  experience_id: string;
  scope: CausalScope;
  scope_ref: string;
  state_digest: string;
  action: string;
  outcome: string;
  confidence: number;
  confirmed: boolean;
  source_run_id: string;
  content_hash: string;
  created_at: number;
  policy: CausalPolicy;
  because: string;
  signatures: string[];
  hit_count: number;
  last_hit_at: number | null;
  harm_score: number;
  heat: number;
  tier: MemoryTier;
  recall_count: number;
  evidence: CausalEvidence;
}

type Row = {
  experience_id: string;
  scope: CausalScope;
  scope_ref: string;
  state_digest: string;
  action: string;
  outcome: string;
  confidence: number;
  confirmed: number;
  source_run_id: string;
  content_hash: string;
  created_at: number;
  policy: string;
  because: string;
  signatures_json: string;
  hit_count: number;
  last_hit_at: number | null;
  harm_score: number;
  heat: number;
  tier: string;
  recall_count: number;
  evidence_json?: string | null;
};

function parseEvidence(raw: string | null | undefined): CausalEvidence {
  try {
    const o = JSON.parse(raw || "{}") as Partial<CausalEvidence>;
    return {
      episode_ids: Array.isArray(o.episode_ids) ? o.episode_ids : [],
      edge_ids: Array.isArray(o.edge_ids) ? o.edge_ids : [],
    };
  } catch {
    return { episode_ids: [], edge_ids: [] };
  }
}

function unionEvidence(a: CausalEvidence, b?: CausalEvidence): CausalEvidence {
  return {
    episode_ids: Array.from(
      new Set([...a.episode_ids, ...(b?.episode_ids ?? [])]),
    ),
    edge_ids: Array.from(new Set([...a.edge_ids, ...(b?.edge_ids ?? [])])),
  };
}

function toRecord(r: Row): CausalExperience {
  let signatures: string[] = [];
  try {
    signatures = JSON.parse(r.signatures_json) as string[];
  } catch {
    signatures = [];
  }
  const policy =
    r.policy === "prefer" || r.policy === "retry_with" || r.policy === "avoid"
      ? r.policy
      : "avoid";
  const tier =
    r.tier === "long" || r.tier === "archived" || r.tier === "short"
      ? r.tier
      : "short";
  return {
    experience_id: r.experience_id,
    scope: r.scope,
    scope_ref: r.scope_ref,
    state_digest: r.state_digest,
    action: r.action,
    outcome: r.outcome,
    confidence: r.confidence,
    confirmed: r.confirmed === 1,
    source_run_id: r.source_run_id,
    content_hash: r.content_hash,
    created_at: r.created_at,
    policy,
    because: r.because ?? "",
    signatures,
    hit_count: r.hit_count ?? 0,
    last_hit_at: r.last_hit_at,
    harm_score: r.harm_score ?? 0.5,
    heat: r.heat ?? 0,
    tier,
    recall_count: r.recall_count ?? 0,
    evidence: parseEvidence(r.evidence_json),
  };
}

export type NewCausalExperience = Omit<
  CausalExperience,
  "experience_id" | "content_hash" | "created_at" | "evidence"
> & { evidence?: CausalEvidence };

export class CausalExperienceStore {
  constructor(private readonly db: Database.Database) {}

  put(
    e: NewCausalExperience,
    opts?: { countOccurrence?: boolean },
  ): CausalExperience {
    const countOccurrence = opts?.countOccurrence !== false;
    const content_hash = contentHash({
      scope: e.scope,
      scope_ref: e.scope_ref,
      state_digest: e.state_digest,
      action: e.action,
      outcome: e.outcome,
    });
    const existing = this.db
      .prepare(
        `SELECT * FROM causal_experience
         WHERE scope = ? AND scope_ref = ? AND content_hash = ?`,
      )
      .get(e.scope, e.scope_ref, content_hash) as Row | undefined;

    if (existing) {
      if (!countOccurrence) {
        // Idempotent upsert for list/refresh — do not inflate hit/confidence.
        return toRecord(existing);
      }
      const conf = Math.min(0.95, existing.confidence + 0.05);
      const hits = (existing.hit_count ?? 0) + 1;
      const harm = Math.max(existing.harm_score ?? 0.5, e.harm_score ?? 0.5);
      const ev = unionEvidence(parseEvidence(existing.evidence_json), e.evidence);
      this.db
        .prepare(
          `UPDATE causal_experience
           SET confidence = ?, hit_count = ?, harm_score = ?,
               because = CASE WHEN length(?) > length(because) THEN ? ELSE because END,
               signatures_json = ?,
               confirmed = CASE WHEN ? >= 0.75 OR confirmed = 1 THEN 1 ELSE confirmed END,
               evidence_json = ?
           WHERE experience_id = ?`,
        )
        .run(
          conf,
          hits,
          harm,
          e.because ?? "",
          e.because ?? "",
          JSON.stringify(e.signatures ?? []),
          e.confidence,
          JSON.stringify(ev),
          existing.experience_id,
        );
      return this.get(existing.experience_id)!;
    }

    const autoConfirm = e.confirmed || e.confidence >= 0.75;
    const evidence = e.evidence ?? { episode_ids: [], edge_ids: [] };
    const rec: CausalExperience = {
      experience_id: newId(),
      content_hash,
      created_at: now(),
      ...e,
      confirmed: autoConfirm,
      policy: e.policy ?? "avoid",
      because: e.because ?? "",
      signatures: e.signatures ?? [],
      hit_count: e.hit_count ?? 0,
      last_hit_at: e.last_hit_at ?? null,
      harm_score: e.harm_score ?? 0.5,
      heat: e.heat ?? 0,
      tier: e.tier ?? "short",
      recall_count: e.recall_count ?? 0,
      evidence,
    };
    this.db
      .prepare(
        `INSERT INTO causal_experience (
          experience_id, scope, scope_ref, state_digest, action, outcome,
          confidence, confirmed, source_run_id, content_hash, created_at,
          policy, because, signatures_json, hit_count, last_hit_at,
          harm_score, heat, tier, recall_count, evidence_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.experience_id,
        rec.scope,
        rec.scope_ref,
        rec.state_digest,
        rec.action,
        rec.outcome,
        rec.confidence,
        rec.confirmed ? 1 : 0,
        rec.source_run_id,
        rec.content_hash,
        rec.created_at,
        rec.policy,
        rec.because,
        JSON.stringify(rec.signatures),
        rec.hit_count,
        rec.last_hit_at,
        rec.harm_score,
        rec.heat,
        rec.tier,
        rec.recall_count,
        JSON.stringify(evidence),
      );
    return rec;
  }

  setEvidence(experienceId: string, evidence: CausalEvidence): void {
    this.db
      .prepare(
        `UPDATE causal_experience SET evidence_json = ? WHERE experience_id = ?`,
      )
      .run(JSON.stringify(evidence), experienceId);
  }

  get(experienceId: string): CausalExperience | null {
    const row = this.db
      .prepare(`SELECT * FROM causal_experience WHERE experience_id = ?`)
      .get(experienceId) as Row | undefined;
    return row ? toRecord(row) : null;
  }

  listCandidates(scope: CausalScope, scopeRef: string): CausalExperience[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM causal_experience
           WHERE scope = ? AND scope_ref = ? AND confirmed = 0 AND tier != 'archived'
           ORDER BY created_at ASC`,
        )
        .all(scope, scopeRef) as Row[]
    ).map(toRecord);
  }

  listConfirmed(
    scope: CausalScope,
    scopeRef: string,
    minConfidence = 0,
  ): CausalExperience[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM causal_experience
           WHERE scope = ? AND scope_ref = ? AND confirmed = 1
             AND confidence >= ? AND tier != 'archived'
           ORDER BY confidence DESC, created_at ASC`,
        )
        .all(scope, scopeRef, minConfidence) as Row[]
    ).map(toRecord);
  }

  listForEval(afterId: string | null, limit: number): CausalExperience[] {
    if (afterId) {
      return (
        this.db
          .prepare(
            `SELECT * FROM causal_experience
             WHERE experience_id > ? AND tier != 'archived'
             ORDER BY experience_id ASC LIMIT ?`,
          )
          .all(afterId, limit) as Row[]
      ).map(toRecord);
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM causal_experience
           WHERE tier != 'archived'
           ORDER BY experience_id ASC LIMIT ?`,
        )
        .all(limit) as Row[]
    ).map(toRecord);
  }

  confirm(experienceId: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE causal_experience SET confirmed = 1 WHERE experience_id = ?`,
      )
      .run(experienceId);
    return r.changes > 0;
  }

  /**
   * Promote scope and rewrite scope_ref + content_hash so recall pools can find
   * the row (project → project_id, user → "user"). Merges into an existing
   * target-scope duplicate instead of failing the unique index.
   */
  promoteScope(
    experienceId: string,
    to: "project" | "user",
    scopeRef: string,
  ): boolean {
    const cur = this.get(experienceId);
    if (!cur) return false;
    const nextHash = contentHash({
      scope: to,
      scope_ref: scopeRef,
      state_digest: cur.state_digest,
      action: cur.action,
      outcome: cur.outcome,
    });
    const dup = this.db
      .prepare(
        `SELECT * FROM causal_experience
         WHERE scope = ? AND scope_ref = ? AND content_hash = ?
           AND experience_id != ?`,
      )
      .get(to, scopeRef, nextHash, experienceId) as Row | undefined;

    if (dup) {
      const existing = toRecord(dup);
      const conf = Math.min(
        0.95,
        Math.max(existing.confidence, cur.confidence) + 0.05,
      );
      const because =
        cur.because.length > existing.because.length
          ? cur.because
          : existing.because;
      const sigs = Array.from(
        new Set([...existing.signatures, ...cur.signatures]),
      );
      // Promote is an explicit endorse — confirm the merged target.
      this.db
        .prepare(
          `UPDATE causal_experience
           SET confidence = ?, hit_count = hit_count + ?,
               harm_score = MAX(harm_score, ?),
               because = ?, confirmed = 1,
               signatures_json = ?
           WHERE experience_id = ?`,
        )
        .run(
          conf,
          cur.hit_count,
          cur.harm_score,
          because,
          JSON.stringify(sigs),
          existing.experience_id,
        );
      this.db
        .prepare(`DELETE FROM causal_experience WHERE experience_id = ?`)
        .run(experienceId);
      return true;
    }

    const r = this.db
      .prepare(
        `UPDATE causal_experience
         SET scope = ?, scope_ref = ?, content_hash = ?, confirmed = 1
         WHERE experience_id = ?`,
      )
      .run(to, scopeRef, nextHash, experienceId);
    return r.changes > 0;
  }

  bumpHit(experienceId: string): void {
    const t = now();
    this.db
      .prepare(
        `UPDATE causal_experience
         SET hit_count = hit_count + 1, last_hit_at = ?,
             recall_count = recall_count + 1,
             heat = MIN(1.0, heat + 0.15)
         WHERE experience_id = ?`,
      )
      .run(t, experienceId);
  }

  setTier(experienceId: string, tier: MemoryTier): void {
    this.db
      .prepare(`UPDATE causal_experience SET tier = ? WHERE experience_id = ?`)
      .run(tier, experienceId);
  }

  updateScores(
    experienceId: string,
    scores: { harm_score?: number; heat?: number; tier?: MemoryTier },
  ): void {
    const cur = this.get(experienceId);
    if (!cur) return;
    this.db
      .prepare(
        `UPDATE causal_experience
         SET harm_score = ?, heat = ?, tier = ?
         WHERE experience_id = ?`,
      )
      .run(
        scores.harm_score ?? cur.harm_score,
        scores.heat ?? cur.heat,
        scores.tier ?? cur.tier,
        experienceId,
      );
  }
}
