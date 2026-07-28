import type { DataEnvelope, NodeResult } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { NodeAdapter, NodeExecutionContext } from "../model-node.js";

export interface ClarifySlot {
  key: string;
  required?: boolean;
}

export interface ClarifyNodeConfig {
  slots?: ClarifySlot[];
  on_missing?: "ask" | "skip";
  /** Guidance shown by the ask_user / approval UI. */
  ask_hint?: string;
}

function goalPayload(inputs: DataEnvelope[]): Record<string, unknown> {
  const first = inputs[0]?.payload;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return first as Record<string, unknown>;
  }
  if (typeof first === "string") {
    return { objective: first, text: first };
  }
  return {};
}

function missingSlots(
  goal: Record<string, unknown>,
  slots: ClarifySlot[],
): string[] {
  const missing: string[] = [];
  for (const s of slots) {
    if (s.required === false) continue;
    const v = goal[s.key];
    if (v === undefined || v === null || v === "") missing.push(s.key);
  }
  return missing;
}

function branchOut(
  ctx: NodeExecutionContext,
  matched: boolean,
  branch: "ready" | "need_input",
  goal: Record<string, unknown>,
  missing: string[],
  ask_hint?: string,
): DataEnvelope[] {
  const payload = {
    matched,
    branch,
    goal,
    missing_slots: missing,
    ...(ask_hint ? { ask_hint } : {}),
  };
  const env: DataEnvelope = {
    envelope_id: newId(),
    schema_ref: "json",
    schema_version: "1",
    payload,
    producer: {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
    },
    target_binding_ref: branch,
    sequence: 0,
    content_hash: contentHash(payload),
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "internal",
  };
  // Also emit goal-shaped envelope for downstream tool_loop / ask_user
  const goalPayloadOut = {
    text:
      typeof goal.objective === "string"
        ? goal.objective
        : typeof goal.text === "string"
          ? goal.text
          : JSON.stringify(goal),
    ...goal,
    missing_slots: missing,
    clarify_branch: branch,
    ...(ask_hint ? { ask_hint } : {}),
  };
  const goalEnv: DataEnvelope = {
    envelope_id: newId(),
    schema_ref: "goal_contract",
    schema_version: "1",
    payload: goalPayloadOut,
    producer: {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
    },
    target_binding_ref: "goal",
    sequence: 1,
    content_hash: contentHash(goalPayloadOut),
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "internal",
  };
  return [env, goalEnv];
}

export function createClarifyNodeAdapter(): NodeAdapter {
  return {
    async execute(ctx, inputs) {
      const config = (ctx.node_config ?? {}) as ClarifyNodeConfig;
      const slots = config.slots?.length
        ? config.slots
        : [{ key: "objective", required: true }];
      const onMissing = config.on_missing ?? "ask";
      const goal = goalPayload(inputs);
      // objective often lives only as contract text — treat non-empty text as objective
      if (!goal.objective && typeof goal.text === "string" && goal.text.trim()) {
        goal.objective = goal.text;
      }
      const missing = missingSlots(goal, slots);
      const needInput = missing.length > 0 && onMissing === "ask";
      const branch = needInput ? "need_input" : "ready";
      const matched = branch === "ready";

      return {
        status: "completed",
        outputs: branchOut(
          ctx,
          matched,
          branch,
          goal,
          missing,
          config.ask_hint,
        ),
        state_patch: {
          "supervisor.clarify": {
            branch,
            missing,
            ask_hint: config.ask_hint ?? null,
          },
        },
        evidence: missing.map((k) => `missing_slot:${k}`),
        effect_receipts: [],
      } satisfies NodeResult;
    },

    async resume() {
      return {
        status: "failed",
        error: {
          code: "NOT_SUSPENDABLE",
          category: "validation",
          retryable: false,
          message: "clarify node cannot resume",
          evidence: [],
        },
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
