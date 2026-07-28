import type Database from "better-sqlite3";
import type { Model, StreamFunction } from "@earendil-works/pi-ai";
import type {
  DataEnvelope,
  NodeResult,
  CapabilityEnvelope,
  ResourceBudget,
} from "@xinhuo/contracts";
import type { z } from "zod";
import type { ProviderRegistry, ModelHandle } from "./pi/provider-registry.js";
import type { XhTool } from "./tools/index.js";
import type { HookPipeline } from "./hooks.js";
import type { evaluateToolCall } from "./permission.js";
import type { EffectJournal } from "../kernel/effect-journal.js";
import type { ApprovalStore } from "../kernel/approval-store.js";
import type { EventStore } from "../kernel/event-store.js";
import type { FsOperations, ShellOperations } from "./operations.js";
import {
  runFreeLoop,
  type SuspendedToolState,
} from "./pi/free-loop-adapter.js";
import { contentHash } from "../kernel/canonical.js";
import { parseHarnessConfig } from "./pi/harness-config.js";
import { summarizeApprovalAsk } from "./approval-summary.js";

export interface NodeExecutionContext {
  run_id: string;
  node_id: string;
  execution_id: string;
  execution_plan_hash: string;
  run_contract_version: string;
  state_version: number;
  lineage_epoch: number;
  fencing_token: string;
  capability_envelope: CapabilityEnvelope;
  capability_envelope_hash: string;
  budget: ResourceBudget;
  project_root: string;
  abort_signal: AbortSignal;
  goal_spine_version: number;
  task_id?: string;
  fs: FsOperations;
  shell: ShellOperations;
  /** Offline / test injection */
  stream_fn?: StreamFunction;
  model?: Model<string>;
  model_config?: ModelNodeConfig;
  /** Graph node instance config (tool_name, expression, …) */
  node_config?: Record<string, unknown>;
  /** Per-turn harness dynamic providers (memory/causal). */
  harness_dynamic?: {
    memory?: () => string | null;
    causal?: () => string | null;
  };
  /** Workbench approval rule for tool permission (snapshot; prefer getter). */
  approval_policy?: "request" | "assist" | "full";
  /** Fresh read of per-task approval policy (mid-run updates). */
  get_approval_policy?: () => "request" | "assist" | "full";
  /** Run-scoped child catalog (from RunContract snapshot). */
  callable_agent_catalog?: import("@xinhuo/contracts").CallableAgentEntry[];
}

export interface ModelNodeConfig {
  mode: "completion" | "tool_loop";
  model: ModelHandle;
  system_prompt: string;
  output_schema?: z.ZodType;
}

export interface NodeAdapter {
  execute(
    ctx: NodeExecutionContext,
    inputs: DataEnvelope[],
  ): Promise<NodeResult>;
  resume(
    ctx: NodeExecutionContext,
    resumeToken: string,
    input?: unknown,
  ): Promise<NodeResult>;
  cancel(ctx: NodeExecutionContext, reason: string): Promise<NodeResult>;
}

export interface ModelNodeAdapter extends NodeAdapter {
  steer(runId: string, message: string): void;
  /** Test helper: bind config for subsequent execute/resume */
  setConfig(config: ModelNodeConfig): void;
}

function userTextFromInputs(inputs: DataEnvelope[]): string {
  const parts: string[] = [];
  for (const env of inputs) {
    const p = env.payload;
    if (p && typeof p === "object" && "text" in p) {
      parts.push(String((p as { text: unknown }).text));
    } else if (typeof p === "string") {
      parts.push(p);
    }
  }
  return parts.join("\n") || "(empty)";
}

  /** Filter by allow_tools; explicit `[]` = deny all. Missing = all tools. */
export function toolsForNodeConfig(
  node_config: Record<string, unknown> | undefined,
  all: XhTool[],
): XhTool[] {
  const raw = node_config?.allow_tools;
  let filtered = all;
  if (Array.isArray(raw)) {
    const allow = new Set(
      raw.filter((x): x is string => typeof x === "string" && x.length > 0),
    );
    filtered = all.filter((t) => allow.has(t.name));
  }
  const harness = parseHarnessConfig(node_config?.harness);
  if (harness.tools.deferred) {
    // Only apply deferred filter when harness is explicitly present,
    // or when deferred was set — parseHarness defaults deferred=false.
    const explicit =
      node_config?.harness &&
      typeof node_config.harness === "object" &&
      (node_config.harness as { tools?: { deferred?: boolean } }).tools
        ?.deferred === true;
    if (explicit) {
      const always = new Set(harness.tools.always_load);
      always.add("load_tool");
      filtered = filtered.filter((t) => always.has(t.name));
    }
  }
  return filtered;
}

/** Allowlisted tools before deferred filtering (for load_tool expansion). */
export function allowlistedTools(
  node_config: Record<string, unknown> | undefined,
  all: XhTool[],
): XhTool[] {
  const raw = node_config?.allow_tools;
  if (!Array.isArray(raw)) return all;
  const allow = new Set(
    raw.filter((x): x is string => typeof x === "string" && x.length > 0),
  );
  return all.filter((t) => allow.has(t.name));
}

export function createModelNode(deps: {
  providers: ProviderRegistry;
  tools: XhTool[];
  hooks: HookPipeline;
  permission: typeof evaluateToolCall;
  effects: EffectJournal;
  approvals: ApprovalStore;
  events: EventStore;
  db: Database.Database;
  /** Optional Child Run wiring for invoke_agent */
  childRun?: {
    svc: import("../child-run/service.js").ChildRunService;
    catalog?: import("@xinhuo/contracts").CallableAgentEntry[];
  };
}): ModelNodeAdapter {
  const steering = new Map<string, string[]>();
  const suspended = new Map<string, SuspendedToolState>();
  let boundConfig: ModelNodeConfig | undefined;

  function resolveModel(ctx: NodeExecutionContext, config: ModelNodeConfig): {
    model: Model<string>;
    stream_fn: StreamFunction;
  } {
    if (ctx.stream_fn && ctx.model) {
      return { model: ctx.model, stream_fn: ctx.stream_fn };
    }
    const ref = deps.providers.resolve(config.model);
    const stream_fn: StreamFunction = (model, context, options) => {
      const merged: Record<string, string | null> = {
        ...(ref.headers ?? {}),
      };
      if (options?.headers) {
        for (const [k, v] of Object.entries(options.headers)) {
          if (v !== undefined) merged[k] = v;
        }
      }
      // Endpoint/defaultHeaders must not override bearer/apiKey auth.
      delete merged.authorization;
      delete merged.Authorization;
      return ref.provider.streamSimple(model, context, {
        ...options,
        apiKey: ref.apiKey,
        headers: merged,
      });
    };
    return { model: ref.model, stream_fn };
  }

  function requireConfig(ctx: NodeExecutionContext): ModelNodeConfig {
    const c = ctx.model_config ?? boundConfig;
    if (!c) throw new Error("ModelNodeConfig required on context or setConfig");
    return c;
  }

  function steeringQueue(runId: string): string[] {
    let q = steering.get(runId);
    if (!q) {
      q = [];
      steering.set(runId, q);
    }
    return q;
  }

  function continuationContext(ctx: NodeExecutionContext): NodeExecutionContext {
    const row = deps.db
      .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
      .get(ctx.run_id) as { state_version: number } | undefined;
    return row ? { ...ctx, state_version: row.state_version } : ctx;
  }

  const adapter: ModelNodeAdapter = {
    setConfig(config) {
      boundConfig = config;
    },
    steer(runId, message) {
      steeringQueue(runId).push(message);
    },
    async execute(ctx, inputs) {
      const config = requireConfig(ctx);
      const { model, stream_fn } = resolveModel(ctx, config);
      const queue = steeringQueue(ctx.run_id);

      if (config.mode === "completion" && config.output_schema) {
        // run free loop then validate
        const out = await runFreeLoop({
          ctx,
          system_prompt: config.system_prompt,
          user_text: userTextFromInputs(inputs),
          tools: [],
          model,
          stream_fn,
          mode: "completion",
          hooks: deps.hooks,
          permission: deps.permission,
          effects: deps.effects,
          approvals: deps.approvals,
          events: deps.events,
          db: deps.db,
          steering: queue,
        });
        queue.length = 0;
        if (out.kind !== "completed") return out.result;
        const text =
          typeof out.result.outputs[0]?.payload === "object" &&
          out.result.outputs[0]?.payload &&
          "summary" in (out.result.outputs[0].payload as object)
            ? String(
                (out.result.outputs[0].payload as { summary: string }).summary,
              )
            : "";
        const parsed = config.output_schema.safeParse(
          (() => {
            try {
              return JSON.parse(text);
            } catch {
              return text;
            }
          })(),
        );
        if (!parsed.success) {
          return {
            status: "failed",
            error: {
              code: "OUTPUT_SCHEMA",
              category: "validation",
              retryable: false,
              message: parsed.error.message,
              evidence: [],
            },
          };
        }
        return out.result;
      }

      const allowlisted =
        config.mode === "completion"
          ? []
          : allowlistedTools(ctx.node_config, deps.tools);
      const active = toolsForNodeConfig(ctx.node_config, deps.tools);
      const out = await runFreeLoop({
        ctx,
        system_prompt: config.system_prompt,
        user_text: userTextFromInputs(inputs),
        tools: active,
        all_tools: allowlisted,
        model,
        stream_fn,
        mode: config.mode,
        hooks: deps.hooks,
        permission: deps.permission,
        effects: deps.effects,
        approvals: deps.approvals,
        events: deps.events,
        db: deps.db,
        steering: queue,
        callable_agent_catalog:
          ctx.callable_agent_catalog ?? deps.childRun?.catalog ?? [],
        childRunBridge: deps.childRun
          ? { svc: deps.childRun.svc }
          : undefined,
      });
      queue.length = 0;
      if (out.kind === "suspended") {
        suspended.set(out.state.resume_token, out.state);
      }
      return out.result;
    },

    async resume(ctx, resumeToken, _input) {
      const config = requireConfig(ctx);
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

      // await_child: resume when ChildResult delivered (approval_id holds invocation_id)
      if (state.tool_name === "invoke_agent" && deps.childRun) {
        const result = deps.childRun.svc.store.getResult(state.approval_id);
        if (!result || result.parent_delivery_status === "pending") {
          return {
            status: "suspended",
            reason: "await_child",
            resume_token: resumeToken,
            wait_ref: state.approval_id,
          };
        }
        suspended.delete(resumeToken);
        const { model, stream_fn } = resolveModel(ctx, config);
        const queue = steeringQueue(ctx.run_id);
        const nextCtx = continuationContext(ctx);
        const observation = JSON.stringify({
          invocation_id: result.invocation_id,
          terminal_status: result.terminal_status,
          result_envelope_ref: result.result_envelope_ref,
        });
        const out = await runFreeLoop({
          ctx: nextCtx,
          system_prompt: state.system_prompt,
          user_text: "",
          tools: toolsForNodeConfig(ctx.node_config, deps.tools),
          all_tools: allowlistedTools(ctx.node_config, deps.tools),
          model,
          stream_fn,
          mode: "tool_loop",
          hooks: deps.hooks,
          permission: deps.permission,
          effects: deps.effects,
          approvals: deps.approvals,
          events: deps.events,
          db: deps.db,
          steering: queue,
          suspended: {
            ...state,
            messages: [
              ...state.messages,
              {
                role: "toolResult",
                toolCallId: `child_${state.tool_call_index}`,
                toolName: "invoke_agent",
                content: [{ type: "text", text: observation }],
                isError: result.terminal_status !== "completed",
                timestamp: Date.now(),
              },
            ],
          },
          callable_agent_catalog:
            nextCtx.callable_agent_catalog ?? deps.childRun.catalog ?? [],
          childRunBridge: { svc: deps.childRun.svc },
        });
        queue.length = 0;
        if (out.kind === "suspended") {
          suspended.set(out.state.resume_token, out.state);
        }
        return out.result;
      }

      const ok = deps.approvals.consumeCas(state.approval_id, {
        exact_parameters_hash: state.request_hash,
        execution_plan_hash: state.execution_plan_hash,
        state_version: ctx.state_version,
        capability_envelope_hash: state.capability_envelope_hash,
        lineage_epoch: state.lineage_epoch,
      });

      if (!ok) {
        const row = deps.db
          .prepare(`SELECT decision FROM approval WHERE approval_id = ?`)
          .get(state.approval_id) as { decision: string } | undefined;

        if (row?.decision === "denied") {
          suspended.delete(resumeToken);
          const { model, stream_fn } = resolveModel(ctx, config);
          const queue = steeringQueue(ctx.run_id);
          const nextCtx = continuationContext(ctx);
          const out = await runFreeLoop({
            ctx: nextCtx,
            system_prompt: state.system_prompt,
            user_text: "",
            tools: toolsForNodeConfig(ctx.node_config, deps.tools),
            all_tools: allowlistedTools(ctx.node_config, deps.tools),
            model,
            stream_fn,
            mode: "tool_loop",
            hooks: deps.hooks,
            permission: deps.permission,
            effects: deps.effects,
            approvals: deps.approvals,
            events: deps.events,
            db: deps.db,
            steering: queue,
            suspended: state,
            denied_tool: {
              tool_name: state.tool_name,
              tool_call_index: state.tool_call_index,
              reason: "denied by user",
            },
          });
          queue.length = 0;
          if (out.kind === "suspended") {
            suspended.set(out.state.resume_token, out.state);
          }
          return out.result;
        }

        const { newId, now } = await import("../kernel/ids.js");
        const approval_id = newId();
        const nextCtx = continuationContext(ctx);
        deps.approvals.create({
          approval_id,
          proposal_hash: contentHash({
            tool_name: state.tool_name,
            params: state.params,
          }),
          run_id: nextCtx.run_id,
          node_id: nextCtx.node_id,
          execution_id: nextCtx.execution_id,
          execution_plan_hash: nextCtx.execution_plan_hash,
          run_contract_version: nextCtx.run_contract_version,
          lineage_epoch: nextCtx.lineage_epoch,
          fencing_token: nextCtx.fencing_token,
          state_version: nextCtx.state_version,
          capability_envelope_hash: nextCtx.capability_envelope_hash,
          exact_parameters_hash: state.request_hash,
          expires_at: now() + 3600_000,
          single_use: true,
          decision: "pending",
        });
        const askSummary = summarizeApprovalAsk(
          state.tool_name,
          state.params,
        );
        deps.events.append({
          run_id: nextCtx.run_id,
          node_id: nextCtx.node_id,
          execution_id: nextCtx.execution_id,
          type: "approval_requested",
          payload: {
            approval_id,
            tool_name: state.tool_name,
            params: state.params,
            summary: askSummary.summary,
            reason_label: askSummary.reason_label,
          },
        });
        const newToken = newId();
        const newState: SuspendedToolState = {
          ...state,
          resume_token: newToken,
          approval_id,
          state_version: nextCtx.state_version,
        };
        suspended.delete(resumeToken);
        suspended.set(newToken, newState);
        return {
          status: "suspended",
          reason: "approval consume failed; re-ask",
          resume_token: newToken,
          wait_ref: approval_id,
        };
      }

      suspended.delete(resumeToken);
      const { model, stream_fn } = resolveModel(ctx, config);
      const queue = steeringQueue(ctx.run_id);
      const nextCtx = continuationContext(ctx);
      const out = await runFreeLoop({
        ctx: nextCtx,
        system_prompt: state.system_prompt,
        user_text: "",
        tools: toolsForNodeConfig(ctx.node_config, deps.tools),
        all_tools: allowlistedTools(ctx.node_config, deps.tools),
        model,
        stream_fn,
        mode: "tool_loop",
        hooks: deps.hooks,
        permission: deps.permission,
        effects: deps.effects,
        approvals: deps.approvals,
        events: deps.events,
        db: deps.db,
        steering: queue,
        suspended: state,
        resume_tool: {
          tool_name: state.tool_name,
          params: state.params,
          tool_call_index: state.tool_call_index,
        },
      });
      queue.length = 0;
      if (out.kind === "suspended") {
        suspended.set(out.state.resume_token, out.state);
      }
      return out.result;
    },

    async cancel(_ctx, reason) {
      return {
        status: "cancelled",
        reason,
        settled_effects: [],
      };
    },
  };

  return adapter;
}
