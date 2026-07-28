import type Database from "better-sqlite3";
import type { DataEnvelope, RunEvent } from "@xinhuo/contracts";
import { newId, now } from "./ids.js";

export type OutboxKind =
  | "ledger_proposal"
  | "memory_proposal"
  | "dispatch_child"
  | "parent_wake";

export type RunStatus =
  | "created"
  | "running"
  | "suspended"
  | "completed"
  | "failed"
  | "cancelled"
  | "contract_stale"
  | "superseded";

export interface TxInput {
  run_id: string;
  expected_state_version: number;
  expected_lineage_epoch: number;
  fencing_token: string;
}

export type CommitCasResult =
  | { ok: true; new_version: number }
  | {
      ok: false;
      reason:
        | "version_conflict"
        | "fenced"
        | "duplicate_settlement"
        | "duplicate_envelope"
        | "effect_not_settled";
    };

class CommitAbort extends Error {
  constructor(readonly reason: Exclude<CommitCasResult, { ok: true }>["reason"]) {
    super(reason);
  }
}

export class StateTransaction {
  private statePatches: Array<{ path: string; value: unknown }> = [];
  private envelopes: DataEnvelope[] = [];
  private events: Array<Omit<RunEvent, "event_id" | "created_at">> = [];
  private settlements: Array<{
    execution_id: string;
    node_id: string;
    outcome: string;
  }> = [];
  private effectReceiptRefs: string[] = [];
  private outbox: Array<{
    kind: OutboxKind;
    idempotencyKey: string;
    payload: unknown;
  }> = [];
  private runStatus: RunStatus | undefined;

  constructor(
    private readonly db: Database.Database,
    private readonly input: TxInput,
  ) {}

  stageStatePatch(path: string, value: unknown): this {
    this.statePatches.push({ path, value });
    return this;
  }

  stageEnvelope(env: DataEnvelope): this {
    this.envelopes.push(env);
    return this;
  }

  stageEvent(e: Omit<RunEvent, "event_id" | "created_at">): this {
    this.events.push(e);
    return this;
  }

  stageExecutionSettlement(s: {
    execution_id: string;
    node_id: string;
    outcome: string;
  }): this {
    this.settlements.push(s);
    return this;
  }

  stageEffectReceiptRef(effectId: string): this {
    this.effectReceiptRefs.push(effectId);
    return this;
  }

  stageOutboxProposal(
    kind: OutboxKind,
    idempotencyKey: string,
    payload: unknown,
  ): this {
    this.outbox.push({ kind, idempotencyKey, payload });
    return this;
  }

  stageRunStatus(status: RunStatus): this {
    this.runStatus = status;
    return this;
  }

  commitCas(): CommitCasResult {
    try {
      return this.db.transaction(() => this.commitBody()).immediate();
    } catch (err) {
      if (err instanceof CommitAbort) {
        return { ok: false, reason: err.reason };
      }
      throw err;
    }
  }

  private commitBody(): { ok: true; new_version: number } {
    const { run_id, expected_state_version, expected_lineage_epoch, fencing_token } =
      this.input;

    const meta = this.db
      .prepare(
        `SELECT state_version, lineage_id FROM run_meta WHERE run_id = ?`,
      )
      .get(run_id) as { state_version: number; lineage_id: string } | undefined;
    if (!meta || meta.state_version !== expected_state_version) {
      throw new CommitAbort("version_conflict");
    }

    const lineage = this.db
      .prepare(
        `SELECT epoch, owner_run_id, fencing_token FROM lineage_control WHERE lineage_id = ?`,
      )
      .get(meta.lineage_id) as
      | { epoch: number; owner_run_id: string; fencing_token: string }
      | undefined;
    if (
      !lineage ||
      lineage.epoch !== expected_lineage_epoch ||
      lineage.fencing_token !== fencing_token ||
      lineage.owner_run_id !== run_id
    ) {
      throw new CommitAbort("fenced");
    }

    const newVersion = expected_state_version + 1;
    const ts = now();

    const upsertState = this.db.prepare(
      `INSERT INTO run_state (run_id, path, value, version, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(run_id, path) DO UPDATE SET
         value = excluded.value,
         version = excluded.version,
         updated_at = excluded.updated_at`,
    );
    for (const patch of this.statePatches) {
      upsertState.run(
        run_id,
        patch.path,
        JSON.stringify(patch.value),
        newVersion,
        ts,
      );
    }

    const insertEnvelope = this.db.prepare(
      `INSERT INTO data_envelope (envelope_id, run_id, body, created_at)
       VALUES (?, ?, ?, ?)`,
    );
    for (const env of this.envelopes) {
      try {
        insertEnvelope.run(env.envelope_id, run_id, JSON.stringify(env), ts);
      } catch (err) {
        if (isUniqueViolation(err)) throw new CommitAbort("duplicate_envelope");
        throw err;
      }
    }

    const insertEvent = this.db.prepare(
      `INSERT INTO run_event (event_id, run_id, node_id, execution_id, type, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of this.events) {
      insertEvent.run(
        newId(),
        e.run_id,
        e.node_id ?? null,
        e.execution_id ?? null,
        e.type,
        JSON.stringify(e.payload),
        ts,
      );
    }

    const insertSettlement = this.db.prepare(
      `INSERT INTO execution_settlement (execution_id, run_id, node_id, outcome, settled_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const s of this.settlements) {
      try {
        insertSettlement.run(s.execution_id, run_id, s.node_id, s.outcome, ts);
      } catch (err) {
        if (isUniqueViolation(err)) throw new CommitAbort("duplicate_settlement");
        throw err;
      }
    }

    const getEffect = this.db.prepare(
      `SELECT status FROM effect_journal WHERE effect_id = ?`,
    );
    for (const effectId of this.effectReceiptRefs) {
      const row = getEffect.get(effectId) as { status: string } | undefined;
      if (!row || row.status !== "settled") {
        throw new CommitAbort("effect_not_settled");
      }
    }

    const insertOutbox = this.db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
    );
    for (const item of this.outbox) {
      try {
        insertOutbox.run(
          newId(),
          item.kind,
          item.idempotencyKey,
          JSON.stringify(item.payload),
          ts,
        );
      } catch (err) {
        if (isUniqueViolation(err)) continue;
        throw err;
      }
    }

    if (this.runStatus !== undefined) {
      this.db
        .prepare(
          `UPDATE run_meta SET status = ?, state_version = ?, updated_at = ? WHERE run_id = ?`,
        )
        .run(this.runStatus, newVersion, ts, run_id);
    } else {
      this.db
        .prepare(
          `UPDATE run_meta SET state_version = ?, updated_at = ? WHERE run_id = ?`,
        )
        .run(newVersion, ts, run_id);
    }

    return { ok: true, new_version: newVersion };
  }
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code: string }).code;
  return (
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT_PRIMARYKEY"
  );
}
