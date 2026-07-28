import type Database from "better-sqlite3";
import type { DataEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { NodeAdapter } from "../model-node.js";

/**
 * LedgerNode: read projection or emit ServiceProposal via outbox (ledger_proposal).
 * Must not mark task done directly.
 */
export function createLedgerNodeAdapter(deps: {
  db: Database.Database;
}): NodeAdapter {
  void deps;
  return {
    async execute(ctx, inputs) {
      const proposal = inputs.find(
        (e) =>
          e.schema_ref === "completion_proposal" ||
          e.schema_ref === "ledger_proposal",
      );
      const payload =
        proposal?.payload ??
        inputs[0]?.payload ?? {
          task_id: ctx.task_id ?? "",
          run_id: ctx.run_id,
          summary: "ledger proposal",
          evidence_refs: [],
          open_issues: [],
        };

      const env: DataEnvelope = {
        envelope_id: newId(),
        schema_ref: "completion_proposal",
        schema_version: "1",
        payload,
        producer: {
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
        },
        target_binding_ref: "ledger.completion_proposal",
        sequence: 0,
        content_hash: contentHash(payload),
        provenance: proposal?.provenance ?? [],
        goal_spine_version: ctx.goal_spine_version,
        created_at: now(),
        sensitivity: "internal",
      };

      // Signal executor to stage outbox; also expose task_update stub
      const updatePayload = {
        kind: "ledger_proposal",
        status: "proposed",
        task_id:
          typeof payload === "object" &&
          payload &&
          "task_id" in payload
            ? String((payload as { task_id: unknown }).task_id)
            : ctx.task_id ?? "",
      };
      const updateEnv: DataEnvelope = {
        envelope_id: newId(),
        schema_ref: "ledger_task",
        schema_version: "1",
        payload: updatePayload,
        producer: {
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
        },
        target_binding_ref: "task_update",
        sequence: 1,
        content_hash: contentHash(updatePayload),
        provenance: [],
        goal_spine_version: ctx.goal_spine_version,
        created_at: now(),
        sensitivity: "internal",
      };

      return {
        status: "completed",
        outputs: [env, updateEnv],
        state_patch: {
          "control.ledger_proposal_pending": true,
        },
        evidence: [`ledger_proposal:${env.envelope_id}`],
        effect_receipts: [],
      };
    },

    async resume() {
      return {
        status: "failed",
        error: {
          code: "NOT_SUSPENDABLE",
          category: "validation",
          retryable: false,
          message: "ledger node cannot resume",
          evidence: [],
        },
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
