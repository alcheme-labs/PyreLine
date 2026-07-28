import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import type {
  CausalExperience,
  CausalExperienceStore,
  CausalPolicy,
} from "./causal-experience.js";

export type PruneMode = "manual" | "auto";

export interface MemoryPruneSettings {
  mode: PruneMode;
  min_apply_confidence: number;
  scopes: Array<"causal" | "semantic">;
}

export const DEFAULT_PRUNE_SETTINGS: MemoryPruneSettings = {
  mode: "manual",
  min_apply_confidence: 0.85,
  scopes: ["causal"],
};

export type PruneProposal = {
  action: "merge" | "split_conditional" | "keep";
  survivor_id?: string;
  merged?: {
    state_digest?: string;
    action?: string;
    outcome?: string;
    policy?: CausalPolicy;
    because?: string;
    signatures?: string[];
    confidence?: number;
  };
  archive_ids: string[];
  confidence: number;
};

export type PruneCandidate = {
  candidate_id: string;
  kind: "causal" | "semantic";
  source_ids: string[];
  proposal: PruneProposal;
  confidence: number;
  status: "pending_human" | "applied" | "rejected";
};

export type PruneLlm = (
  group: CausalExperience[],
) => Promise<PruneProposal>;

const SETTING_KEY = "memory_prune";

function jaccard(a: string[], b: string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Heuristic merge when no LLM injected. */
export function heuristicCausalPrune(group: CausalExperience[]): PruneProposal {
  if (group.length < 2) {
    return { action: "keep", archive_ids: [], confidence: 0 };
  }
  const sorted = [...group].sort((a, b) => b.confidence - a.confidence);
  const survivor = sorted[0]!;
  let best = 0;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      best = Math.max(
        best,
        jaccard(sorted[i]!.signatures, sorted[j]!.signatures),
      );
    }
  }
  if (best < 0.35) {
    return { action: "keep", archive_ids: [], confidence: best };
  }
  const sigs = Array.from(
    new Set(sorted.flatMap((g) => g.signatures)),
  );
  const because = sorted
    .map((g) => g.because)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)[0]!;
  return {
    action: "merge",
    survivor_id: survivor.experience_id,
    merged: {
      state_digest: survivor.state_digest,
      action: survivor.action,
      outcome: survivor.outcome,
      policy: survivor.policy,
      because,
      signatures: sigs,
      confidence: Math.min(
        0.95,
        survivor.confidence + 0.05 * (sorted.length - 1),
      ),
    },
    archive_ids: sorted.slice(1).map((g) => g.experience_id),
    confidence: Math.min(0.95, 0.5 + best * 0.5),
  };
}

function groupBySignatureOverlap(
  items: CausalExperience[],
  minJ = 0.4,
): CausalExperience[][] {
  const used = new Set<string>();
  const groups: CausalExperience[][] = [];
  for (const a of items) {
    if (used.has(a.experience_id)) continue;
    const g = [a];
    used.add(a.experience_id);
    for (const b of items) {
      if (used.has(b.experience_id)) continue;
      if (jaccard(a.signatures, b.signatures) >= minJ) {
        g.push(b);
        used.add(b.experience_id);
      }
    }
    if (g.length >= 2) groups.push(g.slice(0, 6));
  }
  return groups;
}

export class MemoryPruneService {
  constructor(
    private readonly db: Database.Database,
    private readonly causal: CausalExperienceStore,
    private readonly llm?: PruneLlm,
  ) {}

  getSettings(): MemoryPruneSettings {
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(SETTING_KEY) as { value_json: string } | undefined;
    if (!row) return { ...DEFAULT_PRUNE_SETTINGS };
    try {
      const o = JSON.parse(row.value_json) as Partial<MemoryPruneSettings>;
      return {
        mode: o.mode === "auto" ? "auto" : "manual",
        min_apply_confidence:
          typeof o.min_apply_confidence === "number"
            ? Math.min(1, Math.max(0, o.min_apply_confidence))
            : DEFAULT_PRUNE_SETTINGS.min_apply_confidence,
        scopes: Array.isArray(o.scopes)
          ? o.scopes.filter((s): s is "causal" | "semantic" =>
              s === "causal" || s === "semantic",
            )
          : [...DEFAULT_PRUNE_SETTINGS.scopes],
      };
    } catch {
      return { ...DEFAULT_PRUNE_SETTINGS };
    }
  }

  setSettings(raw: unknown): MemoryPruneSettings {
    const cur = this.getSettings();
    const o = (raw && typeof raw === "object" ? raw : {}) as Partial<
      MemoryPruneSettings
    >;
    const next: MemoryPruneSettings = {
      mode: o.mode === "auto" ? "auto" : o.mode === "manual" ? "manual" : cur.mode,
      min_apply_confidence:
        typeof o.min_apply_confidence === "number"
          ? Math.min(1, Math.max(0, o.min_apply_confidence))
          : cur.min_apply_confidence,
      scopes: Array.isArray(o.scopes)
        ? o.scopes.filter((s): s is "causal" | "semantic" =>
            s === "causal" || s === "semantic",
          )
        : cur.scopes,
    };
    this.db
      .prepare(
        `INSERT INTO system_setting (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(SETTING_KEY, JSON.stringify(next), now());
    return next;
  }

  listCandidates(status: "pending_human" | "all" = "pending_human"): PruneCandidate[] {
    const rows = (
      status === "all"
        ? this.db.prepare(`SELECT * FROM memory_prune_candidate ORDER BY created_at DESC`).all()
        : this.db
            .prepare(
              `SELECT * FROM memory_prune_candidate WHERE status = ? ORDER BY created_at DESC`,
            )
            .all(status)
    ) as Array<{
      candidate_id: string;
      kind: string;
      source_ids_json: string;
      proposal_json: string;
      confidence: number;
      status: string;
    }>;
    return rows.map((r) => ({
      candidate_id: r.candidate_id,
      kind: r.kind as "causal" | "semantic",
      source_ids: JSON.parse(r.source_ids_json) as string[],
      proposal: JSON.parse(r.proposal_json) as PruneProposal,
      confidence: r.confidence,
      status: r.status as PruneCandidate["status"],
    }));
  }

  /**
   * Run one prune pass for a task. Always proposes; auto-applies only when
   * settings.mode=auto AND confidence >= min_apply_confidence.
   */
  async runPrune(
    taskId: string,
    opts?: { force?: boolean },
  ): Promise<{ proposed: number; applied: number; queued: number }> {
    const settings = this.getSettings();
    if (settings.mode === "manual" && !opts?.force) {
      return { proposed: 0, applied: 0, queued: 0 };
    }
    if (!settings.scopes.includes("causal")) {
      return { proposed: 0, applied: 0, queued: 0 };
    }

    const pool = [
      ...this.causal.listConfirmed("task", taskId, 0),
      ...this.causal.listCandidates("task", taskId),
    ];
    const groups = groupBySignatureOverlap(pool);
    let proposed = 0;
    let applied = 0;
    let queued = 0;

    for (const g of groups) {
      const proposal = this.llm
        ? await this.llm(g)
        : heuristicCausalPrune(g);
      proposed += 1;
      if (proposal.action === "keep" || proposal.archive_ids.length === 0) {
        continue;
      }
      // Auto mode may apply high-confidence merges; manual/force always queues for Apply.
      const canAuto =
        settings.mode === "auto" &&
        !opts?.force &&
        proposal.confidence >= settings.min_apply_confidence;
      if (canAuto) {
        this.applyProposal(g, proposal);
        applied += 1;
      } else {
        this.enqueue("causal", g.map((x) => x.experience_id), proposal);
        queued += 1;
      }
    }
    return { proposed, applied, queued };
  }

  /** Manual trigger: propose + queue for human Apply (never silent write). */
  async runPruneManual(taskId: string): Promise<{
    proposed: number;
    applied: number;
    queued: number;
  }> {
    return this.runPrune(taskId, { force: true });
  }

  applyCandidate(candidateId: string): boolean {
    const row = this.db
      .prepare(`SELECT * FROM memory_prune_candidate WHERE candidate_id = ?`)
      .get(candidateId) as
      | {
          kind: string;
          source_ids_json: string;
          proposal_json: string;
          status: string;
        }
      | undefined;
    if (!row || row.status !== "pending_human") return false;
    const ids = JSON.parse(row.source_ids_json) as string[];
    const proposal = JSON.parse(row.proposal_json) as PruneProposal;
    const group = ids
      .map((id) => this.causal.get(id))
      .filter((x): x is CausalExperience => x != null);
    if (group.length === 0) return false;
    this.applyProposal(group, proposal);
    this.db
      .prepare(
        `UPDATE memory_prune_candidate SET status = 'applied', updated_at = ? WHERE candidate_id = ?`,
      )
      .run(now(), candidateId);
    return true;
  }

  rejectCandidate(candidateId: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE memory_prune_candidate SET status = 'rejected', updated_at = ?
         WHERE candidate_id = ? AND status = 'pending_human'`,
      )
      .run(now(), candidateId);
    return r.changes > 0;
  }

  private enqueue(
    kind: "causal" | "semantic",
    sourceIds: string[],
    proposal: PruneProposal,
  ): void {
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO memory_prune_candidate (
           candidate_id, kind, source_ids_json, proposal_json, confidence, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending_human', ?, ?)`,
      )
      .run(
        newId(),
        kind,
        JSON.stringify(sourceIds),
        JSON.stringify(proposal),
        proposal.confidence,
        ts,
        ts,
      );
  }

  private applyProposal(
    group: CausalExperience[],
    proposal: PruneProposal,
  ): void {
    // split_conditional currently materializes as merge of survivor + archive others
    // (conditional when text lives in merged.because); keep is a no-op upstream.
    if (
      (proposal.action !== "merge" &&
        proposal.action !== "split_conditional") ||
      !proposal.merged
    ) {
      return;
    }
    const allowed = new Set(group.map((g) => g.experience_id));
    const survivorId = allowed.has(proposal.survivor_id ?? "")
      ? proposal.survivor_id!
      : [...group].sort((a, b) => b.confidence - a.confidence)[0]
          ?.experience_id;
    if (!survivorId || !allowed.has(survivorId)) return;
    const survivor = this.causal.get(survivorId);
    if (!survivor) return;
    const m = proposal.merged;
    this.db
      .prepare(
        `UPDATE causal_experience
         SET state_digest = ?, action = ?, outcome = ?, policy = ?, because = ?,
             signatures_json = ?, confidence = ?, confirmed = 1
         WHERE experience_id = ?`,
      )
      .run(
        m.state_digest ?? survivor.state_digest,
        m.action ?? survivor.action,
        m.outcome ?? survivor.outcome,
        m.policy ?? survivor.policy,
        m.because ?? survivor.because,
        JSON.stringify(m.signatures ?? survivor.signatures),
        m.confidence ?? survivor.confidence,
        survivorId,
      );
    for (const id of proposal.archive_ids) {
      if (id === survivorId || !allowed.has(id)) continue;
      this.causal.setTier(id, "archived");
    }
  }
}
