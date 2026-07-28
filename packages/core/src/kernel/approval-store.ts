import type Database from "better-sqlite3";
import type { ApprovalEnvelope } from "@xinhuo/contracts";
import { now } from "./ids.js";

export class ApprovalStore {
  constructor(private readonly db: Database.Database) {}

  create(env: ApprovalEnvelope): void {
    this.db
      .prepare(
        `INSERT INTO approval (approval_id, body, decision, consumed, created_at)
         VALUES (?, ?, 'pending', 0, ?)`,
      )
      .run(env.approval_id, JSON.stringify(env), now());
  }

  listPending(): ApprovalEnvelope[] {
    const rows = this.db
      .prepare(`SELECT body FROM approval WHERE decision = 'pending' ORDER BY created_at ASC`)
      .all() as Array<{ body: string }>;
    return rows.map((r) => JSON.parse(r.body) as ApprovalEnvelope);
  }

  decide(
    approvalId: string,
    decision: "approved" | "denied",
    decidedBy: string,
  ): boolean {
    const row = this.db
      .prepare(`SELECT body, decision FROM approval WHERE approval_id = ?`)
      .get(approvalId) as { body: string; decision: string } | undefined;
    if (!row || row.decision !== "pending") return false;
    const body = JSON.parse(row.body) as ApprovalEnvelope;
    const decidedAt = now();
    const updated: ApprovalEnvelope = {
      ...body,
      decision,
      decided_by: decidedBy,
      decided_at: decidedAt,
    };
    const result = this.db
      .prepare(
        `UPDATE approval SET body = ?, decision = ?, decided_at = ?
         WHERE approval_id = ? AND decision = 'pending'`,
      )
      .run(JSON.stringify(updated), decision, decidedAt, approvalId);
    return result.changes === 1;
  }

  consumeCas(
    approvalId: string,
    check: {
      exact_parameters_hash: string;
      execution_plan_hash: string;
      state_version: number;
      capability_envelope_hash: string;
      lineage_epoch: number;
    },
  ): boolean {
    return this.db
      .transaction(() => {
        const row = this.db
          .prepare(
            `SELECT body, decision, consumed FROM approval WHERE approval_id = ?`,
          )
          .get(approvalId) as
          | { body: string; decision: string; consumed: number }
          | undefined;
        if (!row || row.decision !== "approved" || row.consumed !== 0) {
          return false;
        }
        const body = JSON.parse(row.body) as ApprovalEnvelope;
        if (body.expires_at < now()) return false;
        if (
          body.exact_parameters_hash !== check.exact_parameters_hash ||
          body.execution_plan_hash !== check.execution_plan_hash ||
          body.state_version !== check.state_version ||
          body.capability_envelope_hash !== check.capability_envelope_hash ||
          body.lineage_epoch !== check.lineage_epoch
        ) {
          return false;
        }
        const result = this.db
          .prepare(
            `UPDATE approval SET consumed = 1 WHERE approval_id = ? AND consumed = 0 AND decision = 'approved'`,
          )
          .run(approvalId);
        return result.changes === 1;
      })
      .immediate();
  }
}
