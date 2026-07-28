import type Database from "better-sqlite3";
import type { ServiceDecision } from "@xinhuo/contracts";
import { newId, now } from "../kernel/ids.js";
import type { OutboxHandler } from "../kernel/outbox.js";
import type { LedgerStore } from "./ledger-store.js";
import {
  acceptCompletion,
  type CompletionProposal,
} from "./completion.js";

function asProposal(payload: unknown): CompletionProposal | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;

  // DataEnvelope shape from RunExecutor
  if (obj.schema_ref === "completion_proposal" && obj.payload && typeof obj.payload === "object") {
    const body = obj.payload as Record<string, unknown>;
    const producer = obj.producer as { run_id?: string } | undefined;
    const task_id =
      (typeof body.task_id === "string" && body.task_id) ||
      (typeof obj.task_id === "string" && obj.task_id) ||
      "";
    const run_id =
      (typeof body.run_id === "string" && body.run_id) ||
      producer?.run_id ||
      "";
    if (!task_id || !run_id) return null;
    return {
      task_id,
      run_id,
      summary: String(body.summary ?? ""),
      evidence_refs: Array.isArray(body.evidence_refs)
        ? (body.evidence_refs as string[])
        : [],
      open_issues: Array.isArray(body.open_issues)
        ? (body.open_issues as string[])
        : [],
    };
  }

  if (typeof obj.task_id === "string" && typeof obj.run_id === "string") {
    return {
      task_id: obj.task_id,
      run_id: obj.run_id,
      summary: String(obj.summary ?? ""),
      evidence_refs: Array.isArray(obj.evidence_refs)
        ? (obj.evidence_refs as string[])
        : [],
      open_issues: Array.isArray(obj.open_issues)
        ? (obj.open_issues as string[])
        : [],
    };
  }
  return null;
}

function findPriorDecision(
  db: Database.Database,
  idempotencyKey: string,
): ServiceDecision | null {
  const row = db
    .prepare(
      `SELECT payload FROM task_event
       WHERE type = 'decision'
         AND json_extract(payload, '$.idempotency_key') = ?
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get(idempotencyKey) as { payload: string } | undefined;
  if (!row) return null;
  const p = JSON.parse(row.payload) as ServiceDecision & { idempotency_key?: string };
  return {
    proposal_id: p.proposal_id,
    accepted: p.accepted,
    resulting_version: p.resulting_version,
    reason: p.reason,
    decision_event_ref: p.decision_event_ref,
  };
}

export function ledgerProposalHandler(
  db: Database.Database,
  ledger: LedgerStore,
): OutboxHandler {
  return async (payload, idempotencyKey) => {
    const prior = findPriorDecision(db, idempotencyKey);
    if (prior) return prior;

    const proposal = asProposal(payload);
    if (!proposal) {
      const decision: ServiceDecision = {
        proposal_id: newId(),
        accepted: false,
        reason: "invalid ledger proposal payload",
        decision_event_ref: "",
      };
      return decision;
    }

    const decision = acceptCompletion(db, ledger, proposal);

    // Persist idempotency key on the decision event (rewrite/append marker)
    const existing = db
      .prepare(`SELECT payload FROM task_event WHERE event_id = ?`)
      .get(decision.decision_event_ref) as { payload: string } | undefined;
    if (existing && decision.decision_event_ref) {
      const body = JSON.parse(existing.payload) as Record<string, unknown>;
      body.idempotency_key = idempotencyKey;
      body.proposal_id = decision.proposal_id;
      body.accepted = decision.accepted;
      body.resulting_version = decision.resulting_version;
      body.reason = decision.reason;
      body.decision_event_ref = decision.decision_event_ref;
      db.prepare(`UPDATE task_event SET payload = ? WHERE event_id = ?`).run(
        JSON.stringify(body),
        decision.decision_event_ref,
      );
    } else {
      const eventId = decision.decision_event_ref || newId();
      db.prepare(
        `INSERT INTO task_event (event_id, task_id, type, payload, created_at)
         VALUES (?, ?, 'decision', ?, ?)`,
      ).run(
        eventId,
        proposal.task_id,
        JSON.stringify({ ...decision, idempotency_key: idempotencyKey }),
        now(),
      );
      decision.decision_event_ref = eventId;
    }

    const runEventId = newId();
    db.prepare(
      `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
       VALUES (?, ?, 'decision_received', ?, ?)`,
    ).run(
      runEventId,
      proposal.run_id,
      JSON.stringify({
        ...decision,
        idempotency_key: idempotencyKey,
      }),
      now(),
    );

    return decision;
  };
}
