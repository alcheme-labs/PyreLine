import type Database from "better-sqlite3";
import type { DataEnvelope, HookDecision } from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { newId, now } from "../kernel/ids.js";
import { StateTransaction } from "../kernel/state-transaction.js";
import type { HookPipeline } from "../agent/hooks.js";
import type { ChildRunSource } from "./normalize.js";
import { ChildRunStore } from "./store.js";
import { assertSettlementToken } from "./supersede.js";

export interface DeliverDeps {
  db: Database.Database;
  store: ChildRunStore;
  hooks: HookPipeline;
  /** Resume parent after delivery (status flipped to running). */
  resumeParent?: (parentRunId: string) => Promise<void>;
}

export async function deliverToParent(
  deps: DeliverDeps,
  wake: {
    invocation_id: string;
    source: ChildRunSource;
  },
): Promise<void> {
  const intent = deps.store.getByInvocation(wake.invocation_id);
  const result = deps.store.getResult(wake.invocation_id);
  if (!intent || !result) return;
  if (result.parent_delivery_status === "delivered") return;
  if (result.parent_delivery_status === "late_archived") return;

  assertSettlementToken(intent.invocation_settlement_token_ref, "wake", deps.db);

  const after: HookDecision = await deps.hooks.dispatch("after_child_result", {
    run_id: intent.parent_run_id,
    node_id: intent.parent_node_id,
    execution_id: intent.parent_execution_id,
    evidence_refs: [result.result_envelope_ref],
    scope: wake.source,
  });

  if (wake.source === "dynamic_tool") {
    await deps.hooks.dispatch("after_tool", {
      run_id: intent.parent_run_id,
      node_id: intent.parent_node_id,
      execution_id: intent.parent_execution_id,
      tool_name: "invoke_agent",
      tool_failed: result.terminal_status !== "completed",
    });
  }

  // Persist hook decision before delivery (R-37)
  deps.db
    .prepare(
      `INSERT INTO run_event (event_id, run_id, node_id, execution_id, type, payload, created_at)
       VALUES (?, ?, ?, ?, 'child_result_hook', ?, ?)`,
    )
    .run(
      newId(),
      intent.parent_run_id,
      intent.parent_node_id,
      intent.parent_execution_id,
      JSON.stringify({
        invocation_id: wake.invocation_id,
        decision: after.decision,
        terminal_status: result.terminal_status,
      }),
      now(),
    );

  if (after.decision === "ask" || after.decision === "block") {
    // do not resume model / activate Success Edge
    deps.db
      .prepare(
        `INSERT INTO run_event (event_id, run_id, node_id, execution_id, type, payload, created_at)
         VALUES (?, ?, ?, ?, 'child_delivery_held', ?, ?)`,
      )
      .run(
        newId(),
        intent.parent_run_id,
        intent.parent_node_id,
        intent.parent_execution_id,
        JSON.stringify({
          invocation_id: wake.invocation_id,
          decision: after.decision,
          reason: after.reason,
        }),
        now(),
      );
    return;
  }

  const parentMeta = deps.db
    .prepare(
      `SELECT state_version, lineage_id, status FROM run_meta WHERE run_id = ?`,
    )
    .get(intent.parent_run_id) as
    | { state_version: number; lineage_id: string; status: string }
    | undefined;
  if (!parentMeta) return;

  const lineage = deps.db
    .prepare(
      `SELECT epoch, fencing_token, owner_run_id FROM lineage_control WHERE lineage_id = ?`,
    )
    .get(parentMeta.lineage_id) as
    | { epoch: number; fencing_token: string; owner_run_id: string }
    | undefined;
  if (!lineage || lineage.owner_run_id !== intent.parent_run_id) {
    // parent superseded — late archive (R-34)
    deps.store.updateDeliveryStatus(wake.invocation_id, "late_archived");
    return;
  }

  const observationPayload = {
    invocation_id: wake.invocation_id,
    child_run_id: result.child_run_id,
    terminal_status: result.terminal_status,
    result_envelope_ref: result.result_envelope_ref,
    usage: result.usage_settlement,
  };
  const env: DataEnvelope = {
    envelope_id: newId(),
    schema_ref:
      wake.source === "dynamic_tool"
        ? "tool_observation.invoke_agent"
        : "subagent.result",
    schema_version: "1",
    payload: observationPayload,
    producer: {
      run_id: intent.parent_run_id,
      node_id: intent.parent_node_id,
      execution_id: intent.parent_execution_id,
    },
    target_binding_ref:
      wake.source === "dynamic_tool" ? "tool_observation" : "result",
    sequence: 0,
    content_hash: contentHash(observationPayload),
    provenance: [],
    goal_spine_version: 0,
    created_at: now(),
    sensitivity: "internal",
  };

  const tx = new StateTransaction(deps.db, {
    run_id: intent.parent_run_id,
    expected_state_version: parentMeta.state_version,
    expected_lineage_epoch: lineage.epoch,
    fencing_token: lineage.fencing_token,
  });

  tx.stageEnvelope(env);
  tx.stageEvent({
    run_id: intent.parent_run_id,
    node_id: intent.parent_node_id,
    execution_id: intent.parent_execution_id,
    type:
      wake.source === "dynamic_tool"
        ? "tool_observation"
        : "subagent_node_result",
    payload: {
      invocation_id: wake.invocation_id,
      terminal_status: result.terminal_status,
      envelope_id: env.envelope_id,
      source: wake.source,
    },
  });

  if (wake.source === "dynamic_tool") {
    // ModelNode suspended→running; do NOT settle ModelNode execution (R-27)
    tx.stageStatePatch(`child.await.${wake.invocation_id}`, {
      status: "delivered",
      observation_envelope_id: env.envelope_id,
    });
    if (parentMeta.status === "suspended") {
      tx.stageRunStatus("running");
    }
  } else {
    // Explicit: NodeResult + settle SubagentNode
    const settleOutcome =
      result.terminal_status === "completed"
        ? "completed"
        : result.terminal_status === "cancelled"
          ? "cancelled"
          : "failed";
    tx.stageExecutionSettlement({
      execution_id: intent.parent_execution_id,
      node_id: intent.parent_node_id,
      outcome: settleOutcome,
    });
    tx.stageStatePatch(`child.await.${wake.invocation_id}`, {
      status: "delivered",
      node_result: settleOutcome,
      activate_success_edge: result.terminal_status === "completed",
    });
    if (parentMeta.status === "suspended") {
      tx.stageRunStatus("running");
    }
  }

  const cas = tx.commitCas();
  if (cas.ok) {
    deps.store.updateDeliveryStatus(wake.invocation_id, "delivered");
    if (deps.resumeParent) {
      try {
        await deps.resumeParent(intent.parent_run_id);
      } catch {
        /* parent may already be running / resumed */
      }
    }
  }
}

export function parentWakeHandler(deps: DeliverDeps) {
  return async (payload: unknown) => {
    const p = payload as {
      invocation_id: string;
      source: ChildRunSource;
    };
    await deliverToParent(deps, {
      invocation_id: p.invocation_id,
      source: p.source,
    });
    return { delivered: true, invocation_id: p.invocation_id };
  };
}
