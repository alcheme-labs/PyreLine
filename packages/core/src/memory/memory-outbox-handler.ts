import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import type { OutboxHandler } from "../kernel/outbox.js";
import {
  EpisodicStore,
  type NewEpisode,
} from "./episodic-store.js";

export type MemoryProposalResult = {
  written: boolean;
  episode_id: string | null;
  reason?: string;
};

function asNewEpisode(payload: unknown): NewEpisode | null {
  if (!payload || typeof payload !== "object") return null;
  const o = payload as Record<string, unknown>;
  if (typeof o.summary !== "string" || typeof o.kind !== "string") return null;
  if (typeof o.scope !== "string") return null;
  return {
    scope: o.scope as NewEpisode["scope"],
    task_id: typeof o.task_id === "string" ? o.task_id : undefined,
    run_id: typeof o.run_id === "string" ? o.run_id : undefined,
    kind: o.kind as NewEpisode["kind"],
    summary: o.summary,
    detail_ref: typeof o.detail_ref === "string" ? o.detail_ref : undefined,
    salience: typeof o.salience === "number" ? o.salience : 0.5,
    goal_relevance: typeof o.goal_relevance === "number" ? o.goal_relevance : 0.5,
    goal_spine_version:
      typeof o.goal_spine_version === "number" ? o.goal_spine_version : 0,
    provenance: Array.isArray(o.provenance)
      ? (o.provenance as NewEpisode["provenance"])
      : [],
    pinned: o.pinned === true,
  };
}

function findPrior(
  db: Database.Database,
  idempotencyKey: string,
): MemoryProposalResult | null {
  const row = db
    .prepare(
      `SELECT result FROM outbox
       WHERE idempotency_key = ? AND result IS NOT NULL
       ORDER BY created_at ASC LIMIT 1`,
    )
    .get(idempotencyKey) as { result: string } | undefined;
  if (row?.result) {
    return JSON.parse(row.result) as MemoryProposalResult;
  }
  const marker = db
    .prepare(
      `SELECT payload FROM run_event
       WHERE type = 'decision_received'
         AND json_extract(payload, '$.idempotency_key') = ?
         AND json_extract(payload, '$.service') = 'memory'
       ORDER BY created_at ASC LIMIT 1`,
    )
    .get(idempotencyKey) as { payload: string } | undefined;
  if (!marker) return null;
  const p = JSON.parse(marker.payload) as MemoryProposalResult;
  return {
    written: p.written,
    episode_id: p.episode_id,
    reason: p.reason,
  };
}

/**
 * Outbox handler for episodic memory_proposal only.
 * Semantic writes require ConsolidationService.accept (human confirm gate).
 */
export function memoryProposalHandler(
  db: Database.Database,
  episodic: EpisodicStore,
): OutboxHandler {
  return async (payload, idempotencyKey) => {
    const prior = findPrior(db, idempotencyKey);
    if (prior) return prior;

    // Reject auto-semantic payloads — never write Semantic without human accept.
    if (
      payload &&
      typeof payload === "object" &&
      (payload as { layer?: string }).layer === "semantic"
    ) {
      const result: MemoryProposalResult = {
        written: false,
        episode_id: null,
        reason: "semantic requires ConsolidationService.accept",
      };
      persistMarker(db, idempotencyKey, result);
      return result;
    }

    const episode = asNewEpisode(payload);
    if (!episode) {
      const result: MemoryProposalResult = {
        written: false,
        episode_id: null,
        reason: "invalid memory proposal payload",
      };
      persistMarker(db, idempotencyKey, result);
      return result;
    }

    const written = episodic.write(episode);
    const result: MemoryProposalResult = written
      ? { written: true, episode_id: written.episode_id }
      : { written: false, episode_id: null, reason: "gate_rejected" };

    persistMarker(db, idempotencyKey, result);
    return result;
  };
}

function persistMarker(
  db: Database.Database,
  idempotencyKey: string,
  result: MemoryProposalResult,
): void {
  db.prepare(
    `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
     VALUES (?, 'system', 'decision_received', ?, ?)`,
  ).run(
    newId(),
    JSON.stringify({
      service: "memory",
      idempotency_key: idempotencyKey,
      ...result,
    }),
    now(),
  );
}
