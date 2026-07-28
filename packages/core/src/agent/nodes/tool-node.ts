import type {
  ApprovalEnvelope,
  DataEnvelope,
  EffectIntent,
  NodeResult,
} from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import {
  runEffect,
  type EffectJournal,
} from "../../kernel/effect-journal.js";
import type { ApprovalStore } from "../../kernel/approval-store.js";
import type { EventStore } from "../../kernel/event-store.js";
import type { HookPipeline } from "../hooks.js";
import type { evaluateToolCall } from "../permission.js";
import { summarizeApprovalAsk } from "../approval-summary.js";
import type { XhTool } from "../tools/index.js";
import type { NodeAdapter, NodeExecutionContext } from "../model-node.js";

export interface ToolNodeConfig {
  tool_name: string;
}

interface SuspendedToolNode {
  resume_token: string;
  approval_id: string;
  tool_name: string;
  params: unknown;
  request_hash: string;
  execution_plan_hash: string;
  capability_envelope_hash: string;
  lineage_epoch: number;
  state_version: number;
}

function paramsFromInputs(
  inputs: DataEnvelope[],
  config?: ToolNodeConfig & { default_params?: unknown },
): unknown {
  if (inputs.length === 0) return config?.default_params ?? {};
  const p = inputs[0]!.payload;
  if (p && typeof p === "object" && "params" in (p as object)) {
    return (p as { params: unknown }).params;
  }
  // If payload looks like tool args (has path/command), use it; else prefer default_params
  if (
    p &&
    typeof p === "object" &&
    ("path" in (p as object) ||
      "command" in (p as object) ||
      "pattern" in (p as object))
  ) {
    return p;
  }
  return config?.default_params ?? p ?? {};
}

function observationEnvelope(
  ctx: NodeExecutionContext,
  payload: unknown,
): DataEnvelope {
  return {
    envelope_id: newId(),
    schema_ref: "tool_observation",
    schema_version: "1",
    payload,
    producer: {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
    },
    target_binding_ref: "observation",
    sequence: 0,
    content_hash: contentHash(payload),
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "internal",
  };
}

export function createToolNodeAdapter(deps: {
  tools: Map<string, XhTool>;
  effects: EffectJournal;
  approvals: ApprovalStore;
  events: EventStore;
  hooks: HookPipeline;
  evaluate: typeof evaluateToolCall;
}): NodeAdapter {
  const suspended = new Map<string, SuspendedToolNode>();

  async function runTool(
    ctx: NodeExecutionContext,
    tool: XhTool,
    params: unknown,
  ): Promise<NodeResult> {
    const request_hash = contentHash(params);
    const hookCtx = {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
      tool_name: tool.name,
      request_hash,
      tool_target: `${tool.name}:${JSON.stringify(params)}`,
      budget: ctx.budget,
      task_id: ctx.task_id,
      scope: "task",
    };
    const before = await deps.hooks.dispatch("before_tool", hookCtx);
    if (before.decision === "block") {
      return {
        status: "failed",
        error: {
          code: "HOOK_BLOCKED",
          category: "permission",
          retryable: false,
          message: before.reason ?? "blocked",
          evidence: before.evidence,
        },
      };
    }

    const execCtx = {
      fs: ctx.fs,
      shell: ctx.shell,
      projectRoot: ctx.project_root,
      signal: ctx.abort_signal,
    };

    if (tool.effect_profile === "read_only") {
      const out = await tool.execute(params, execCtx);
      deps.events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "tool_settled",
        payload: {
          tool_name: tool.name,
          request_hash,
          ok: !out.is_error,
          ...(out.detail &&
          typeof out.detail === "object" &&
          "preview_diff" in out.detail &&
          typeof (out.detail as { preview_diff?: unknown }).preview_diff === "string"
            ? { preview_diff: (out.detail as { preview_diff: string }).preview_diff }
            : {}),
        },
      });
      await deps.hooks.dispatch("after_tool", {
        ...hookCtx,
        tool_failed: !!out.is_error,
      });
      if (out.is_error) {
        return {
          status: "failed",
          error: {
            code: "TOOL_FAILED",
            category: "transient",
            retryable: true,
            message: out.content,
            evidence: [],
          },
        };
      }
      return {
        status: "completed",
        outputs: [
          observationEnvelope(ctx, {
            content: out.content,
            detail: out.detail,
          }),
        ],
        state_patch: {},
        evidence: [`tool:${tool.name}:${request_hash}`],
        effect_receipts: [],
      };
    }

    const intent: EffectIntent = {
      effect_id: newId(),
      execution_id: ctx.execution_id,
      tool_call_index: 0,
      request_hash,
      idempotency_key: `${ctx.run_id}:${ctx.execution_id}:0`,
      target: tool.name,
      lineage_epoch: ctx.lineage_epoch,
      fencing_token: ctx.fencing_token,
      attempt: 0,
      status: "pending",
    };

    const effectResult = await runEffect(deps.effects, intent, async () => {
      const r = await tool.execute(params, execCtx);
      return {
        result: r,
        receipt: {
          provider_receipt: { content: r.content },
          outcome: r.is_error ? "failure" : "success",
          response_hash: contentHash(r.content),
          settled_at: now(),
        },
      };
    });

    if (effectResult.status === "unknown") {
      return {
        status: "suspended",
        reason: "effect outcome unknown; awaiting receipt",
        resume_token: newId(),
        wait_ref: intent.effect_id,
      };
    }
    if (effectResult.status === "duplicate") {
      return {
        status: "failed",
        error: {
          code: "EFFECT_DUPLICATE",
          category: "effect",
          retryable: false,
          message: effectResult.existing.effect_id,
          evidence: [],
        },
      };
    }

    const out = effectResult.result;
    deps.events.append({
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
      type: "tool_settled",
      payload: {
        tool_name: tool.name,
        request_hash,
        ok: !out.is_error,
        ...(out.detail &&
        typeof out.detail === "object" &&
        "preview_diff" in out.detail &&
        typeof (out.detail as { preview_diff?: unknown }).preview_diff === "string"
          ? { preview_diff: (out.detail as { preview_diff: string }).preview_diff }
          : {}),
      },
    });
    await deps.hooks.dispatch("after_tool", {
      ...hookCtx,
      tool_failed: !!out.is_error,
    });
    if (out.is_error) {
      return {
        status: "failed",
        error: {
          code: "TOOL_FAILED",
          category: "transient",
          retryable: true,
          message: out.content,
          evidence: [],
        },
      };
    }
    return {
      status: "completed",
      outputs: [
        observationEnvelope(ctx, {
          content: out.content,
          detail: out.detail,
        }),
      ],
      state_patch: {},
      evidence: [`tool:${tool.name}:${request_hash}`],
      effect_receipts: [],
    };
  }

  return {
    async execute(ctx, inputs) {
      const tool_name = String(
        (ctx.node_config as { tool_name?: string } | undefined)?.tool_name ?? "",
      );

      const tool = deps.tools.get(tool_name);
      if (!tool) {
        return {
          status: "failed",
          error: {
            code: "TOOL_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: tool_name || "(empty)",
            evidence: [],
          },
        };
      }

      const params = paramsFromInputs(
        inputs,
        ctx.node_config as unknown as ToolNodeConfig & {
          default_params?: unknown;
        },
      );
      const verdict = deps.evaluate({
        envelope: ctx.capability_envelope,
        tool,
        params,
        project_root: ctx.project_root,
        approval_policy:
          ctx.get_approval_policy?.() ?? ctx.approval_policy,
      });

      if (verdict.decision === "deny") {
        return {
          status: "failed",
          error: {
            code: "PERMISSION_DENIED",
            category: "permission",
            retryable: false,
            message: verdict.reason,
            evidence: [],
          },
        };
      }

      if (verdict.decision === "ask") {
        const approval_id = newId();
        const request_hash = contentHash(params);
        const env: ApprovalEnvelope = {
          ...verdict.approval_draft,
          approval_id,
          proposal_hash: contentHash({ tool_name, params }),
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          execution_plan_hash: ctx.execution_plan_hash,
          run_contract_version: ctx.run_contract_version,
          lineage_epoch: ctx.lineage_epoch,
          fencing_token: ctx.fencing_token,
          state_version: ctx.state_version,
          capability_envelope_hash: ctx.capability_envelope_hash,
          exact_parameters_hash: request_hash,
          expires_at: now() + 3600_000,
          single_use: true,
          decision: "pending",
        };
        deps.approvals.create(env);
        const askSummary = summarizeApprovalAsk(tool_name, params);
        deps.events.append({
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          type: "approval_requested",
          payload: {
            approval_id,
            tool_name,
            params,
            summary: askSummary.summary,
            reason_label: askSummary.reason_label,
          },
        });
        const resume_token = newId();
        suspended.set(resume_token, {
          resume_token,
          approval_id,
          tool_name,
          params,
          request_hash,
          execution_plan_hash: ctx.execution_plan_hash,
          capability_envelope_hash: ctx.capability_envelope_hash,
          lineage_epoch: ctx.lineage_epoch,
          state_version: ctx.state_version,
        });
        return {
          status: "suspended",
          reason: `approval required for ${tool_name}`,
          resume_token,
          wait_ref: approval_id,
        };
      }

      return runTool(ctx, tool, params);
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
        exact_parameters_hash: state.request_hash,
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
            message: "version drift or not approved",
            evidence: [],
          },
        };
      }
      suspended.delete(resumeToken);
      const tool = deps.tools.get(state.tool_name);
      if (!tool) {
        return {
          status: "failed",
          error: {
            code: "TOOL_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: state.tool_name,
            evidence: [],
          },
        };
      }
      return runTool(ctx, tool, state.params);
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
