import type Database from "better-sqlite3";
import type { ChildResultRecord, ResourceBudget } from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { crashPoint } from "../kernel/crash-point.js";
import { newId, now } from "../kernel/ids.js";
import { ChildBudgetGuard } from "./budget.js";
import { ChildRunStore } from "./store.js";
import { assertSettlementToken } from "./supersede.js";

export function settleChildResultCas(
  db: Database.Database,
  input: {
    invocation_id: string;
    terminal_status: "completed" | "failed" | "cancelled";
    result_envelope_ref: string;
    usage: ResourceBudget;
    owner_run_id: string;
  },
): boolean {
  const store = new ChildRunStore(db);
  const budget = new ChildBudgetGuard(db);
  const intent = store.getByInvocation(input.invocation_id);
  if (!intent) return false;
  if (intent.status === "settled" || intent.status === "cancelled") {
    return store.getResult(input.invocation_id) !== null;
  }

  // Only Child Lineage final owner may settle (R-30/R-33)
  if (intent.child_owner_run_id !== input.owner_run_id) {
    return false;
  }

  assertSettlementToken(intent.invocation_settlement_token_ref, "settle", db);

  const result_hash = contentHash({
    invocation_id: input.invocation_id,
    terminal_status: input.terminal_status,
    result_envelope_ref: input.result_envelope_ref,
    usage: input.usage,
  });

  const record: ChildResultRecord = {
    invocation_id: input.invocation_id,
    child_run_id: intent.preallocated_child_run_id,
    child_lineage_owner_run_id: input.owner_run_id,
    terminal_status: input.terminal_status,
    result_envelope_ref: input.result_envelope_ref,
    usage_settlement: input.usage as Record<string, unknown>,
    parent_delivery_status: "pending",
    result_hash,
  };

  try {
    return db
      .transaction(() => {
        if (store.getResult(input.invocation_id)) return true;
        store.putResult(record);
        const ok = store.casStatus(input.invocation_id, intent.status, "settled");
        if (!ok) {
          // allow running→settled or dispatchable→settled
          const again =
            store.casStatus(input.invocation_id, "running", "settled") ||
            store.casStatus(input.invocation_id, "dispatchable", "settled") ||
            store.casStatus(input.invocation_id, "prepared", "settled");
          if (!again && !store.getResult(input.invocation_id)) {
            throw new SettleAbort();
          }
        }
        budget.settleUsage(input.invocation_id, input.usage);

        const source = intent.source_key.startsWith("tool_call:")
          ? "dynamic_tool"
          : "explicit_node";

        try {
          db.prepare(
            `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
             VALUES (?, 'parent_wake', ?, ?, 'pending', ?)`,
          ).run(
            newId(),
            `parent_wake:${input.invocation_id}`,
            JSON.stringify({
              invocation_id: input.invocation_id,
              source,
              parent_run_id: intent.parent_run_id,
              terminal_status: input.terminal_status,
            }),
            now(),
          );
        } catch {
          // duplicate wake idempotency — ok
        }

        crashPoint("after_child_result_before_parent_wake");
        return true;
      })
      .immediate();
  } catch (err) {
    if (err instanceof SettleAbort) return false;
    throw err;
  }
}

export function settleDispatchFailureCas(
  db: Database.Database,
  input: {
    invocation_id: string;
    error_code: string;
    message: string;
  },
): boolean {
  const store = new ChildRunStore(db);
  const budget = new ChildBudgetGuard(db);
  const intent = store.getByInvocation(input.invocation_id);
  if (!intent) return false;
  if (store.getResult(input.invocation_id)) return true;

  const result_envelope_ref = `error:${input.error_code}`;
  const usage = {} as ResourceBudget;
  const record: ChildResultRecord = {
    invocation_id: input.invocation_id,
    child_run_id: intent.preallocated_child_run_id,
    child_lineage_owner_run_id: intent.child_owner_run_id,
    terminal_status: "failed",
    result_envelope_ref,
    usage_settlement: {
      error_code: input.error_code,
      message: input.message,
    },
    parent_delivery_status: "pending",
    result_hash: contentHash({
      invocation_id: input.invocation_id,
      error: input.error_code,
    }),
  };

  return db
    .transaction(() => {
      store.putResult(record);
      store.casStatus(input.invocation_id, intent.status, "settled");
      budget.releaseOnFailure(input.invocation_id);
      const source = intent.source_key.startsWith("tool_call:")
        ? "dynamic_tool"
        : "explicit_node";
      try {
        db.prepare(
          `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
           VALUES (?, 'parent_wake', ?, ?, 'pending', ?)`,
        ).run(
          newId(),
          `parent_wake:${input.invocation_id}`,
          JSON.stringify({
            invocation_id: input.invocation_id,
            source,
            parent_run_id: intent.parent_run_id,
            terminal_status: "failed",
          }),
          now(),
        );
      } catch {
        /* dup */
      }
      return true;
    })
    .immediate();
}

class SettleAbort extends Error {
  constructor() {
    super("settle_abort");
  }
}
