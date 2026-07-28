import type Database from "better-sqlite3";
import type {
  EffectIntent,
  EffectReceipt,
  ErrorEnvelope,
} from "@xinhuo/contracts";
import { crashPoint } from "./crash-point.js";
import { now } from "./ids.js";

export class EffectOutcomeUnknown extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EffectOutcomeUnknown";
  }
}

export class EffectJournal {
  constructor(private readonly db: Database.Database) {}

  persistIntentCas(
    intent: EffectIntent,
  ): { ok: boolean; existing?: EffectIntent } {
    const existing = this.db
      .prepare(`SELECT * FROM effect_journal WHERE idempotency_key = ?`)
      .get(intent.idempotency_key) as Record<string, unknown> | undefined;
    if (existing) {
      return { ok: false, existing: rowToIntent(existing) };
    }
    const ts = now();
    try {
      this.db
        .prepare(
          `INSERT INTO effect_journal (
            effect_id, execution_id, tool_call_index, request_hash, idempotency_key,
            target, lineage_epoch, fencing_token, owner_worker_id, lease_expires_at,
            attempt, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(
          intent.effect_id,
          intent.execution_id,
          intent.tool_call_index,
          intent.request_hash,
          intent.idempotency_key,
          intent.target,
          intent.lineage_epoch,
          intent.fencing_token,
          intent.owner_worker_id ?? null,
          intent.lease_expires_at ?? null,
          intent.attempt,
          ts,
          ts,
        );
      return { ok: true };
    } catch (err) {
      if (isUnique(err)) {
        const again = this.db
          .prepare(`SELECT * FROM effect_journal WHERE idempotency_key = ?`)
          .get(intent.idempotency_key) as Record<string, unknown>;
        return { ok: false, existing: rowToIntent(again) };
      }
      throw err;
    }
  }

  claimIntentCas(effectId: string, workerId: string, leaseMs: number): boolean {
    const ts = now();
    const result = this.db
      .prepare(
        `UPDATE effect_journal
         SET status = 'executing', owner_worker_id = ?, lease_expires_at = ?, updated_at = ?
         WHERE effect_id = ? AND status = 'pending'`,
      )
      .run(workerId, ts + leaseMs, ts, effectId);
    return result.changes === 1;
  }

  settleIntentCas(effectId: string, receipt: EffectReceipt): boolean {
    const ts = now();
    const result = this.db
      .prepare(
        `UPDATE effect_journal
         SET status = 'settled', receipt = ?, updated_at = ?
         WHERE effect_id = ? AND status = 'executing'`,
      )
      .run(JSON.stringify(receipt), ts, effectId);
    return result.changes === 1;
  }

  markUnknownCas(effectId: string, _reason: string): boolean {
    const ts = now();
    const result = this.db
      .prepare(
        `UPDATE effect_journal
         SET status = 'unknown', updated_at = ?
         WHERE effect_id = ? AND status IN ('pending', 'executing')`,
      )
      .run(ts, effectId);
    return result.changes === 1;
  }

  findUnsettled(_runId?: string): EffectIntent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM effect_journal
         WHERE status IN ('pending', 'executing', 'unknown')
         ORDER BY created_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToIntent);
  }

  get(effectId: string): EffectIntent | null {
    const row = this.db
      .prepare(`SELECT * FROM effect_journal WHERE effect_id = ?`)
      .get(effectId) as Record<string, unknown> | undefined;
    return row ? rowToIntent(row) : null;
  }
}

export async function runEffect<T>(
  journal: EffectJournal,
  intent: EffectIntent,
  exec: (
    idempotencyKey: string,
  ) => Promise<{ result: T; receipt: Omit<EffectReceipt, "effect_id"> }>,
): Promise<
  | { status: "settled"; result: T }
  | { status: "unknown"; error: ErrorEnvelope }
  | { status: "duplicate"; existing: EffectIntent }
> {
  const persisted = journal.persistIntentCas(intent);
  if (!persisted.ok) {
    return { status: "duplicate", existing: persisted.existing! };
  }
  crashPoint("after_intent_persist");
  if (!journal.claimIntentCas(intent.effect_id, "local", 60_000)) {
    const existing = journal.get(intent.effect_id);
    return { status: "duplicate", existing: existing! };
  }
  try {
    const { result, receipt } = await exec(intent.idempotency_key);
    crashPoint("after_effect_exec_before_settle");
    const settled = journal.settleIntentCas(intent.effect_id, {
      ...receipt,
      effect_id: intent.effect_id,
    });
    if (!settled) {
      journal.markUnknownCas(intent.effect_id, "settle_failed");
      return {
        status: "unknown",
        error: {
          code: "EFFECT_SETTLE_FAILED",
          category: "effect",
          retryable: false,
          message: "failed to settle effect",
          evidence: [],
        },
      };
    }
    return { status: "settled", result };
  } catch (err) {
    if (err instanceof EffectOutcomeUnknown) {
      journal.markUnknownCas(intent.effect_id, err.message);
      return {
        status: "unknown",
        error: {
          code: "EFFECT_OUTCOME_UNKNOWN",
          category: "effect",
          retryable: false,
          message: err.message,
          evidence: [],
        },
      };
    }
    throw err;
  }
}

function rowToIntent(row: Record<string, unknown>): EffectIntent {
  return {
    effect_id: String(row.effect_id),
    execution_id: String(row.execution_id),
    tool_call_index: Number(row.tool_call_index),
    request_hash: String(row.request_hash),
    idempotency_key: String(row.idempotency_key),
    target: String(row.target),
    lineage_epoch: Number(row.lineage_epoch),
    fencing_token: String(row.fencing_token),
    owner_worker_id: row.owner_worker_id
      ? String(row.owner_worker_id)
      : undefined,
    lease_expires_at:
      row.lease_expires_at == null ? undefined : Number(row.lease_expires_at),
    attempt: Number(row.attempt),
    status: row.status as EffectIntent["status"],
  };
}

function isUnique(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code: string }).code;
  return (
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT_PRIMARYKEY"
  );
}
