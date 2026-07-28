import type Database from "better-sqlite3";
import { contentHash } from "../kernel/canonical.js";
import { newId, now } from "../kernel/ids.js";
import { PrincipalIssuer } from "./principal.js";
import { ChildRunStore } from "./store.js";
import { ChildBudgetGuard } from "./budget.js";

const ALLOWED_SETTLEMENT_OPS = new Set([
  "cancel",
  "settle",
  "wake",
  "owner_update",
]);

export function assertSettlementToken(
  token_ref: string,
  op: string,
  db?: Database.Database,
): void {
  if (!ALLOWED_SETTLEMENT_OPS.has(op)) {
    throw Object.assign(
      new Error(`settlement token forbids op=${op} (R-38)`),
      {
        code: "SETTLEMENT_TOKEN_FORBIDDEN",
        category: "permission",
        retryable: false,
        message: `op ${op} not allowed on settlement token`,
        evidence: [token_ref],
      },
    );
  }
  if (db) {
    const store = new ChildRunStore(db);
    const tok = store.getSettlementToken(token_ref);
    if (!tok) {
      throw Object.assign(new Error(`unknown settlement token`), {
        code: "SETTLEMENT_TOKEN_UNKNOWN",
        category: "validation",
        retryable: false,
        message: token_ref,
        evidence: [],
      });
    }
    if (!tok.allowed_ops.includes(op)) {
      throw Object.assign(new Error(`op not in token allowlist`), {
        code: "SETTLEMENT_TOKEN_FORBIDDEN",
        category: "permission",
        retryable: false,
        message: op,
        evidence: [token_ref],
      });
    }
  }
}

export function onParentSupersede(
  db: Database.Database,
  input: {
    old_run_id: string;
    new_owner_run_id: string;
  },
): void {
  const store = new ChildRunStore(db);
  const principals = new PrincipalIssuer(db);
  const active = store.listActiveByParent(input.old_run_id);

  db.transaction(() => {
    for (const inv of active) {
      // R-42: bump child_effect_fence_epoch; revoke old credentials
      store.bumpFenceEpoch(inv.invocation_id);
      principals.revoke(inv.preallocated_child_run_id);

      assertSettlementToken(
        inv.invocation_settlement_token_ref,
        "cancel",
        db,
      );

      // Cancel child via settlement token (R-34)
      store.casStatus(inv.invocation_id, inv.status, "cancelled");

      const existing = store.getResult(inv.invocation_id);
      if (existing) {
        store.updateDeliveryStatus(inv.invocation_id, "late_archived");
      } else {
        store.putResult({
          invocation_id: inv.invocation_id,
          child_run_id: inv.preallocated_child_run_id,
          child_lineage_owner_run_id: inv.child_owner_run_id,
          terminal_status: "cancelled",
          result_envelope_ref: `late:parent_supersede:${input.new_owner_run_id}`,
          usage_settlement: { reason: "parent_supersede" },
          parent_delivery_status: "late_archived",
          result_hash: contentHash({
            invocation_id: inv.invocation_id,
            late: true,
          }),
        });
        // Do not release budget until cancel confirmed — mark released for M1 simplicity
        new ChildBudgetGuard(db).releaseOnFailure(inv.invocation_id);
      }

      // Mark child run cancelled if exists
      db.prepare(
        `UPDATE run_meta SET status = 'cancelled', updated_at = ?
         WHERE run_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
      ).run(now(), inv.preallocated_child_run_id);

      db.prepare(
        `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
         VALUES (?, ?, 'child_fenced_on_parent_supersede', ?, ?)`,
      ).run(
        newId(),
        input.new_owner_run_id,
        JSON.stringify({
          invocation_id: inv.invocation_id,
          old_run_id: input.old_run_id,
          fence_epoch: inv.child_effect_fence_epoch + 1,
        }),
        now(),
      );
    }
  }).immediate();
}

export function onChildSupersede(
  db: Database.Database,
  input: {
    invocation_id: string;
    old_child_run_id: string;
    new_child_run_id: string;
    new_fencing_token: string;
  },
): void {
  const store = new ChildRunStore(db);
  const principals = new PrincipalIssuer(db);
  const intent = store.getByInvocation(input.invocation_id);
  if (!intent) return;

  // R-33: do not wake parent, do not release reservation
  // R-39: rotate credentials
  // R-35: depth unchanged (successor keeps same depth — enforced in contract copy)

  db.transaction(() => {
    principals.revoke(input.old_child_run_id);
    const parentMeta = db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(intent.parent_run_id) as { run_contract: string } | undefined;
    const parentCap = parentMeta
      ? (
          JSON.parse(parentMeta.run_contract) as {
            capability_envelope: import("@xinhuo/contracts").CapabilityEnvelope;
          }
        ).capability_envelope
      : {
          version: 1,
          allow_tools: [],
          deny_tools: [],
          fs_read: [],
          fs_write: [],
          shell: "deny" as const,
          network: "deny" as const,
          secrets_access: "deny" as const,
        };

    const draft = store.getHandoffDraft(intent.normalized_handoff_draft_ref) as
      | { delegated_scope?: Record<string, unknown> }
      | null;

    principals.issueIdempotent({
      child_run_id: input.new_child_run_id,
      capability_hash: contentHash({
        child: input.new_child_run_id,
        fencing: input.new_fencing_token,
      }),
      parent_envelope: parentCap,
      delegated_scope: draft?.delegated_scope ?? {},
      mode: "trusted_local",
      fencing_token: input.new_fencing_token,
      child_effect_fence_epoch: intent.child_effect_fence_epoch,
    });

    assertSettlementToken(
      intent.invocation_settlement_token_ref,
      "owner_update",
      db,
    );

    db.prepare(
      `UPDATE child_invocation
       SET child_owner_run_id = ?, fencing_token = ?, updated_at = ?
       WHERE invocation_id = ?`,
    ).run(
      input.new_child_run_id,
      input.new_fencing_token,
      now(),
      input.invocation_id,
    );
  }).immediate();
}
