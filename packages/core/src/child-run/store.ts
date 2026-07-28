import type Database from "better-sqlite3";
import type {
  ChildInvocationIntent,
  ChildResultRecord,
} from "@xinhuo/contracts";
import { now } from "../kernel/ids.js";

export class ChildRunStore {
  constructor(private readonly db: Database.Database) {}

  insertIntent(intent: ChildInvocationIntent): void {
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO child_invocation (
          invocation_id, request_hash, source_key,
          parent_run_id, parent_node_id, parent_execution_id,
          preallocated_child_run_id, child_lineage_id, child_owner_run_id,
          child_agent_package_ref, normalized_handoff_draft_ref,
          reserved_budget, reserved_slot, lineage_epoch, fencing_token,
          child_effect_fence_epoch, invocation_settlement_token_ref,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        intent.invocation_id,
        intent.request_hash,
        intent.source_key,
        intent.parent_run_id,
        intent.parent_node_id,
        intent.parent_execution_id,
        intent.preallocated_child_run_id,
        intent.child_lineage_id,
        intent.child_owner_run_id,
        JSON.stringify(intent.child_agent_package_ref),
        intent.normalized_handoff_draft_ref,
        JSON.stringify(intent.reserved_budget),
        intent.reserved_slot,
        intent.lineage_epoch,
        intent.fencing_token,
        intent.child_effect_fence_epoch,
        intent.invocation_settlement_token_ref,
        intent.status,
        ts,
        ts,
      );
  }

  casStatus(id: string, from: string, to: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE child_invocation SET status = ?, updated_at = ?
         WHERE invocation_id = ? AND status = ?`,
      )
      .run(to, now(), id, from);
    return r.changes === 1;
  }

  getByInvocation(id: string): ChildInvocationIntent | null {
    const row = this.db
      .prepare(`SELECT * FROM child_invocation WHERE invocation_id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return rowToIntent(row);
  }

  /** Bind preallocated child_run_id; CAS unique — returns false if already bound differently. */
  bindPreallocated(invocation_id: string, child_run_id: string): boolean {
    const existing = this.getByInvocation(invocation_id);
    if (!existing) return false;
    if (existing.preallocated_child_run_id === child_run_id) {
      if (!existing.child_owner_run_id || existing.child_owner_run_id === child_run_id) {
        this.db
          .prepare(
            `UPDATE child_invocation
             SET child_owner_run_id = ?, updated_at = ?
             WHERE invocation_id = ?`,
          )
          .run(child_run_id, now(), invocation_id);
        return true;
      }
      return existing.child_owner_run_id === child_run_id;
    }
    // preallocated id is the canonical child_run_id; reject mismatch
    return false;
  }

  putResult(r: ChildResultRecord): void {
    this.db
      .prepare(
        `INSERT INTO child_result (
          invocation_id, child_run_id, child_lineage_owner_run_id,
          terminal_status, result_envelope_ref, usage_settlement,
          parent_delivery_status, result_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.invocation_id,
        r.child_run_id,
        r.child_lineage_owner_run_id,
        r.terminal_status,
        r.result_envelope_ref,
        JSON.stringify(r.usage_settlement),
        r.parent_delivery_status,
        r.result_hash,
        now(),
      );
  }

  getResult(invocation_id: string): ChildResultRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM child_result WHERE invocation_id = ?`)
      .get(invocation_id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      invocation_id: String(row.invocation_id),
      child_run_id: String(row.child_run_id),
      child_lineage_owner_run_id: String(row.child_lineage_owner_run_id),
      terminal_status: row.terminal_status as ChildResultRecord["terminal_status"],
      result_envelope_ref: String(row.result_envelope_ref),
      usage_settlement: JSON.parse(String(row.usage_settlement)) as Record<
        string,
        unknown
      >,
      parent_delivery_status:
        row.parent_delivery_status as ChildResultRecord["parent_delivery_status"],
      result_hash: String(row.result_hash),
    };
  }

  updateDeliveryStatus(
    invocation_id: string,
    status: ChildResultRecord["parent_delivery_status"],
  ): boolean {
    const r = this.db
      .prepare(
        `UPDATE child_result SET parent_delivery_status = ?
         WHERE invocation_id = ? AND parent_delivery_status = 'pending'`,
      )
      .run(status, invocation_id);
    return r.changes === 1;
  }

  listActiveByParent(parent_run_id: string): ChildInvocationIntent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM child_invocation
         WHERE parent_run_id = ?
           AND status IN ('prepared', 'dispatchable', 'running')`,
      )
      .all(parent_run_id) as Record<string, unknown>[];
    return rows.map(rowToIntent);
  }

  bumpFenceEpoch(invocation_id: string): number {
    const row = this.getByInvocation(invocation_id);
    if (!row) throw new Error(`invocation not found: ${invocation_id}`);
    const next = row.child_effect_fence_epoch + 1;
    this.db
      .prepare(
        `UPDATE child_invocation
         SET child_effect_fence_epoch = ?, updated_at = ?
         WHERE invocation_id = ?`,
      )
      .run(next, now(), invocation_id);
    return next;
  }

  putHandoffDraft(draft_ref: string, draft: unknown): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO child_handoff_draft (draft_ref, draft_json, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(draft_ref, JSON.stringify(draft), now());
  }

  getHandoffDraft(draft_ref: string): unknown | null {
    const row = this.db
      .prepare(`SELECT draft_json FROM child_handoff_draft WHERE draft_ref = ?`)
      .get(draft_ref) as { draft_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.draft_json);
  }

  putSettlementToken(token_ref: string, invocation_id: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO child_settlement_token
         (token_ref, invocation_id, allowed_ops, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        token_ref,
        invocation_id,
        JSON.stringify(["cancel", "settle", "wake", "owner_update"]),
        now(),
      );
  }

  getSettlementToken(token_ref: string): {
    invocation_id: string;
    allowed_ops: string[];
  } | null {
    const row = this.db
      .prepare(
        `SELECT invocation_id, allowed_ops FROM child_settlement_token WHERE token_ref = ?`,
      )
      .get(token_ref) as
      | { invocation_id: string; allowed_ops: string }
      | undefined;
    if (!row) return null;
    return {
      invocation_id: row.invocation_id,
      allowed_ops: JSON.parse(row.allowed_ops) as string[],
    };
  }
}

function rowToIntent(row: Record<string, unknown>): ChildInvocationIntent {
  return {
    invocation_id: String(row.invocation_id),
    request_hash: String(row.request_hash),
    source_key: String(row.source_key),
    parent_run_id: String(row.parent_run_id),
    parent_node_id: String(row.parent_node_id),
    parent_execution_id: String(row.parent_execution_id),
    preallocated_child_run_id: String(row.preallocated_child_run_id),
    child_lineage_id: String(row.child_lineage_id),
    child_owner_run_id: String(row.child_owner_run_id),
    child_agent_package_ref: JSON.parse(
      String(row.child_agent_package_ref),
    ) as ChildInvocationIntent["child_agent_package_ref"],
    normalized_handoff_draft_ref: String(row.normalized_handoff_draft_ref),
    reserved_budget: JSON.parse(
      String(row.reserved_budget),
    ) as ChildInvocationIntent["reserved_budget"],
    reserved_slot: Number(row.reserved_slot),
    lineage_epoch: Number(row.lineage_epoch),
    fencing_token: String(row.fencing_token),
    child_effect_fence_epoch: Number(row.child_effect_fence_epoch),
    invocation_settlement_token_ref: String(
      row.invocation_settlement_token_ref,
    ),
    status: row.status as ChildInvocationIntent["status"],
  };
}
