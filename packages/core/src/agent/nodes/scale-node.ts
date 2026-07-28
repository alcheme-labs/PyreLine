import type { DataEnvelope, NodeResult } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { NodeAdapter, NodeExecutionContext } from "../model-node.js";

export interface ScaleNodeConfig {
  heuristics?: string[];
  large_threshold?: number;
  on_large?: "plan_then_split" | "plan_only";
}

function goalText(inputs: DataEnvelope[]): string {
  const p = inputs[0]?.payload;
  if (typeof p === "string") return p;
  if (p && typeof p === "object") {
    const o = p as Record<string, unknown>;
    if (typeof o.objective === "string") return o.objective;
    if (typeof o.text === "string") return o.text;
    if (o.goal && typeof o.goal === "object") {
      const g = o.goal as Record<string, unknown>;
      if (typeof g.objective === "string") return g.objective;
      if (typeof g.text === "string") return g.text;
    }
  }
  return "";
}

/** Lightweight heuristic: long goals / multi-step language → large. */
export function scoreTaskScale(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  let score = 0;
  if (t.length > 200) score += 0.35;
  if (t.length > 500) score += 0.2;
  const multi =
    /(然后|其次|步骤|phase|step\s*\d|1[\.\)]|设计|重构|迁移|端到端|多个|子任务)/i;
  if (multi.test(t)) score += 0.55;
  const files = t.match(/\.(ts|tsx|js|py|go|rs|md)\b/g);
  if (files && files.length >= 3) score += 0.25;
  return Math.min(1, score);
}

function branchOut(
  ctx: NodeExecutionContext,
  matched: boolean,
  branch: "large" | "small",
  text: string,
  score: number,
): DataEnvelope[] {
  const payload = { matched, branch, score, text };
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
  const goalEnv: DataEnvelope = {
    envelope_id: newId(),
    schema_ref: "goal_contract",
    schema_version: "1",
    payload: { text, objective: text, scale: branch, score },
    producer: {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
    },
    target_binding_ref: "goal",
    sequence: 1,
    content_hash: contentHash({ text, branch }),
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "internal",
  };
  return [env, goalEnv];
}

export function createScaleNodeAdapter(): NodeAdapter {
  return {
    async execute(ctx, inputs) {
      const config = (ctx.node_config ?? {}) as ScaleNodeConfig;
      const threshold = config.large_threshold ?? 0.6;
      const text = goalText(inputs);
      const score = scoreTaskScale(text);
      const large = score >= threshold;
      const branch = large ? "large" : "small";

      return {
        status: "completed",
        outputs: branchOut(ctx, large, branch, text, score),
        state_patch: {
          "supervisor.scale": { branch, score, threshold },
        },
        evidence: [`scale:${branch}:${score.toFixed(2)}`],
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
          message: "scale node cannot resume",
          evidence: [],
        },
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
