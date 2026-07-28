import type { DataEnvelope, NodeResult } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { NodeAdapter, NodeExecutionContext } from "../model-node.js";

export interface ConditionNodeConfig {
  expression: {
    op: "eq" | "neq" | "gt" | "lt" | "in" | "exists";
    path: string;
    value?: unknown;
  };
}

function getByPath(root: unknown, path: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!path || path === "$" || path === ".") {
    return { ok: true, value: root };
  }
  const cleaned = path.replace(/^\$\.?/, "").replace(/^\./, "");
  if (!cleaned) return { ok: true, value: root };
  // reject unsafe path tokens
  if (/[^a-zA-Z0-9_.\[\]]/.test(cleaned) || cleaned.includes("..")) {
    return { ok: false, error: `illegal path: ${path}` };
  }
  const parts = cleaned.split(".").flatMap((p) => {
    const m = p.match(/^([^\[\]]+)(?:\[(\d+)\])?$/);
    if (!m) return [p];
    return m[2] !== undefined ? [m[1]!, m[2]!] : [m[1]!];
  });
  let cur: unknown = root;
  for (const part of parts) {
    if (cur == null || typeof cur !== "object") {
      return { ok: false, error: `path miss at ${part}` };
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return { ok: true, value: cur };
}

function evalExpr(
  payload: unknown,
  expr: ConditionNodeConfig["expression"],
): { ok: true; matched: boolean } | { ok: false; error: string } {
  const got = getByPath(payload, expr.path);
  if (!got.ok) return got;

  switch (expr.op) {
    case "exists":
      return { ok: true, matched: got.value !== undefined && got.value !== null };
    case "eq":
      return { ok: true, matched: got.value === expr.value };
    case "neq":
      return { ok: true, matched: got.value !== expr.value };
    case "gt":
      return {
        ok: true,
        matched:
          typeof got.value === "number" &&
          typeof expr.value === "number" &&
          got.value > expr.value,
      };
    case "lt":
      return {
        ok: true,
        matched:
          typeof got.value === "number" &&
          typeof expr.value === "number" &&
          got.value < expr.value,
      };
    case "in":
      return {
        ok: true,
        matched: Array.isArray(expr.value) && expr.value.includes(got.value),
      };
    default:
      return { ok: false, error: `unknown op` };
  }
}

function branchEnvelope(
  ctx: NodeExecutionContext,
  matched: boolean,
): DataEnvelope {
  const payload = { matched };
  return {
    envelope_id: newId(),
    schema_ref: "json",
    schema_version: "1",
    payload,
    producer: {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
    },
    target_binding_ref: "branch",
    sequence: 0,
    content_hash: contentHash(payload),
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "public",
  };
}

export function createConditionNodeAdapter(): NodeAdapter {
  return {
    async execute(ctx, inputs) {
      const config = ctx.node_config as ConditionNodeConfig | undefined;
      if (!config?.expression) {
        return {
          status: "failed",
          error: {
            code: "CONDITION_CONFIG",
            category: "validation",
            retryable: false,
            message: "expression required",
            evidence: [],
          },
        };
      }

      const payload =
        inputs.length === 1
          ? inputs[0]!.payload
          : inputs.map((i) => i.payload);

      const result = evalExpr(payload, config.expression);
      if (!result.ok) {
        return {
          status: "failed",
          error: {
            code: "CONDITION_PATH",
            category: "validation",
            retryable: false,
            message: result.error,
            evidence: [],
          },
        } satisfies NodeResult;
      }

      return {
        status: "completed",
        outputs: [branchEnvelope(ctx, result.matched)],
        state_patch: {},
        evidence: [],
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
          message: "condition node cannot resume",
          evidence: [],
        },
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
