import type { ApprovalEnvelope, DataEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { ApprovalStore } from "../../kernel/approval-store.js";
import type { EventStore } from "../../kernel/event-store.js";
import { summarizeApprovalAsk } from "../approval-summary.js";
import type { NodeAdapter } from "../model-node.js";

interface SuspendedApproval {
  resume_token: string;
  approval_id: string;
  exact_parameters_hash: string;
  execution_plan_hash: string;
  capability_envelope_hash: string;
  lineage_epoch: number;
  state_version: number;
  payload: unknown;
}

export function createHumanApprovalNodeAdapter(deps: {
  approvals: ApprovalStore;
  events?: EventStore;
}): NodeAdapter {
  const suspended = new Map<string, SuspendedApproval>();

  return {
    async execute(ctx, inputs) {
      const payload = inputs[0]?.payload ?? {};
      const exact_parameters_hash = contentHash(payload);
      const approval_id = newId();
      const env: ApprovalEnvelope = {
        approval_id,
        proposal_hash: contentHash({ kind: "human_approval", payload }),
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        execution_plan_hash: ctx.execution_plan_hash,
        run_contract_version: ctx.run_contract_version,
        lineage_epoch: ctx.lineage_epoch,
        fencing_token: ctx.fencing_token,
        state_version: ctx.state_version,
        capability_envelope_hash: ctx.capability_envelope_hash,
        exact_parameters_hash,
        expires_at: now() + 3600_000,
        single_use: true,
        decision: "pending",
      };
      deps.approvals.create(env);
      const askSummary = summarizeApprovalAsk("ask_user", payload);
      deps.events?.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "approval_requested",
        payload: {
          approval_id,
          tool_name: "ask_user",
          params: payload,
          summary: askSummary.summary,
          reason_label: askSummary.reason_label,
        },
      });
      const resume_token = newId();
      suspended.set(resume_token, {
        resume_token,
        approval_id,
        exact_parameters_hash,
        execution_plan_hash: ctx.execution_plan_hash,
        capability_envelope_hash: ctx.capability_envelope_hash,
        lineage_epoch: ctx.lineage_epoch,
        state_version: ctx.state_version,
        payload,
      });
      return {
        status: "suspended",
        reason: "human approval required",
        resume_token,
        wait_ref: approval_id,
      };
    },

    async resume(ctx, resumeToken) {
      const state = suspended.get(resumeToken);
      if (!state) {
        return {
          status: "failed",
          error: {
            code: "UNKNOWN_RESUME_TOKEN",
            category: "validation",
            retryable: false,
            message: resumeToken,
            evidence: [],
          },
        };
      }

      const ok = deps.approvals.consumeCas(state.approval_id, {
        exact_parameters_hash: state.exact_parameters_hash,
        execution_plan_hash: state.execution_plan_hash,
        state_version: ctx.state_version,
        capability_envelope_hash: state.capability_envelope_hash,
        lineage_epoch: state.lineage_epoch,
      });

      if (!ok) {
        return {
          status: "failed",
          error: {
            code: "APPROVAL_CONSUME_FAILED",
            category: "permission",
            retryable: false,
            message: "version drift or not approved (R-10)",
            evidence: [],
          },
        };
      }

      suspended.delete(resumeToken);
      const decisionPayload = { decision: "approved" as const };
      const out: DataEnvelope = {
        envelope_id: newId(),
        schema_ref: "approval_decision",
        schema_version: "1",
        payload: decisionPayload,
        producer: {
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
        },
        target_binding_ref: "decision",
        sequence: 0,
        content_hash: contentHash(decisionPayload),
        provenance: [],
        goal_spine_version: ctx.goal_spine_version,
        created_at: now(),
        sensitivity: "internal",
      };
      return {
        status: "completed",
        outputs: [out],
        state_patch: {},
        evidence: [`approval:${state.approval_id}`],
        effect_receipts: [],
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
