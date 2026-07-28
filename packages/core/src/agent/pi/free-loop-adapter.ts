import type Database from "better-sqlite3";
import type {
  AssistantMessage,
  Message,
  Model,
  StreamFunction,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import type {
  ApprovalEnvelope,
  CapabilityEnvelope,
  DataEnvelope,
  EffectIntent,
  NodeResult,
  ResourceBudget,
} from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import { runEffect, type EffectJournal } from "../../kernel/effect-journal.js";
import type { ApprovalStore } from "../../kernel/approval-store.js";
import type { EventStore } from "../../kernel/event-store.js";
import type { FsOperations, ShellOperations } from "../operations.js";
import type { XhTool, ToolExecContext } from "../tools/index.js";
import type { HookPipeline } from "../hooks.js";
import { evaluateToolCall } from "../permission.js";
import { summarizeApprovalAsk } from "../approval-summary.js";
import {
  formatCallableAgentsBlock,
  INVOKE_AGENT_TOOL_NAME,
  type InvokeAgentExecContext,
} from "../tools/invoke-agent.js";
import {
  harnessForModelMode,
  parseHarnessConfig,
} from "./harness-config.js";
import { withResolvedToolDescriptions } from "../tools/tool-prompt-resolve.js";
import {
  buildPromptLayers,
  collectDynamicParts,
  stripReminderMessages,
} from "./prompt-layers.js";
import { compactMessages, spillToolResult } from "./compact.js";
import { GOAL_CHECK_TOOL, summarizeToolParams } from "../goal-check.js";
import { createLoadToolTool, LOAD_TOOL_NAME } from "../tools/load-tool.js";

export interface UsageAcc {
  tokens: number;
  cost_usd: number;
  tool_calls: number;
}

export interface SuspendedToolState {
  resume_token: string;
  run_id: string;
  node_id: string;
  execution_id: string;
  execution_plan_hash: string;
  state_version: number;
  lineage_epoch: number;
  fencing_token: string;
  capability_envelope_hash: string;
  approval_id: string;
  tool_name: string;
  params: unknown;
  request_hash: string;
  tool_call_index: number;
  messages: Message[];
  system_prompt: string;
  usage: UsageAcc;
  evidence_refs: string[];
  /** Tools loaded via load_tool during deferred mode (restored on resume). */
  loaded_tool_names?: string[];
}

export interface FreeLoopRunInput {
  ctx: {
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
    node_config?: Record<string, unknown>;
    harness_dynamic?: {
      memory?: () => string | null;
      causal?: () => string | null;
    };
    approval_policy?: "request" | "assist" | "full";
    get_approval_policy?: () => "request" | "assist" | "full";
  };
  system_prompt: string;
  user_text: string;
  tools: XhTool[];
  /** Full allowlisted pool for deferred load_tool expansion. */
  all_tools?: XhTool[];
  model: Model<string>;
  stream_fn: StreamFunction;
  mode: "completion" | "tool_loop";
  hooks: HookPipeline;
  permission: typeof evaluateToolCall;
  effects: EffectJournal;
  approvals: ApprovalStore;
  events: EventStore;
  db: Database.Database;
  steering: string[];
  suspended?: SuspendedToolState;
  /** If set, execute this approved tool first then continue. */
  resume_tool?: {
    tool_name: string;
    params: unknown;
    tool_call_index: number;
  };
  /** If set, fill is_error tool observation and continue (deny path). */
  denied_tool?: {
    tool_name: string;
    tool_call_index: number;
    reason: string;
  };
  /** Progressive disclosure for invoke_agent (Runtime §7.3). */
  callable_agent_catalog?: Array<{
    package_id: string;
    exact_package_version: string;
    package_content_hash: string;
    display_name: string;
    purpose: string;
    default_budget: unknown;
  }>;
  /** Bridge for invoke_agent → ChildRunService. */
  childRunBridge?: {
    svc: import("../../child-run/service.js").ChildRunService;
  };
}

export type FreeLoopResult =
  | {
      kind: "completed";
      result: Extract<NodeResult, { status: "completed" }>;
      usage: UsageAcc;
    }
  | {
      kind: "suspended";
      result: Extract<NodeResult, { status: "suspended" }>;
      state: SuspendedToolState;
    }
  | {
      kind: "cancelled";
      result: Extract<NodeResult, { status: "cancelled" }>;
    }
  | {
      kind: "failed";
      result: Extract<NodeResult, { status: "failed" }>;
    };

function emptyUsage(): UsageAcc {
  return { tokens: 0, cost_usd: 0, tool_calls: 0 };
}

async function readStream(
  stream_fn: StreamFunction,
  model: Model<string>,
  messages: Message[],
  system_prompt: string,
  tools: XhTool[] | undefined,
  signal: AbortSignal,
  onToolCallEnd?: (tc: ToolCall) => void,
): Promise<AssistantMessage> {
  const stream = await stream_fn(
    model,
    {
      systemPrompt: system_prompt,
      messages,
      tools: tools?.map((t) => {
        const schema = z.toJSONSchema(t.params_schema, { io: "input" }) as Record<
          string,
          unknown
        >;
        const { $schema: _schema, ...parameters } = schema;
        return {
          name: t.name,
          description: t.description,
          parameters: parameters as never,
        };
      }),
    },
    { signal },
  );
  let final: AssistantMessage | undefined;
  for await (const ev of stream) {
    if (ev.type === "toolcall_end" && onToolCallEnd) {
      onToolCallEnd(ev.toolCall);
    }
    if (ev.type === "done") final = ev.message;
    if (ev.type === "error") final = ev.error;
  }
  if (!final) {
    throw new Error("stream produced no assistant message");
  }
  if (final.stopReason === "error" || final.stopReason === "aborted") {
    const msg =
      (final as { errorMessage?: string }).errorMessage ||
      textOf(final) ||
      `model stream ${final.stopReason}`;
    throw new Error(msg);
  }
  return final;
}

function toolCallsOf(msg: AssistantMessage) {
  return msg.content.filter((c) => c.type === "toolCall");
}

function textOf(msg: AssistantMessage): string {
  const text = msg.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("");
  if (text.trim()) return text;
  return msg.content
    .filter((c) => c.type === "thinking")
    .map((c) => ("thinking" in c ? String(c.thinking) : ""))
    .join("");
}

function makeProposalEnvelope(
  ctx: FreeLoopRunInput["ctx"],
  summary: string,
  evidence_refs: string[],
  open_issues: string[],
  usage: UsageAcc,
): Extract<NodeResult, { status: "completed" }> {
  const payload = {
    task_id: ctx.task_id ?? "",
    run_id: ctx.run_id,
    summary,
    evidence_refs,
    open_issues,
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
    provenance: [],
    goal_spine_version: ctx.goal_spine_version,
    created_at: now(),
    sensitivity: "internal",
  };
  return {
    status: "completed",
    outputs: [env],
    state_patch: { "control.usage": usage },
    evidence: evidence_refs,
    effect_receipts: [],
  };
}

function findTool(tools: XhTool[], name: string): XhTool | undefined {
  return tools.find((t) => t.name === name);
}

export async function runFreeLoop(input: FreeLoopRunInput): Promise<FreeLoopResult> {
  const {
    ctx,
    system_prompt,
    tools,
    model,
    stream_fn,
    mode,
    hooks,
    permission,
    effects,
    approvals,
    events,
    db,
    steering,
  } = input;

  if (ctx.abort_signal.aborted) {
    return {
      kind: "cancelled",
      result: { status: "cancelled", reason: "aborted", settled_effects: [] },
    };
  }

  const usage = input.suspended?.usage ?? emptyUsage();
  const evidence_refs = [...(input.suspended?.evidence_refs ?? [])];
  const messages: Message[] = input.suspended
    ? [...input.suspended.messages]
    : [{ role: "user", content: input.user_text, timestamp: now() }];

  const harness = parseHarnessConfig(ctx.node_config?.harness);
  const harnessForPrompt = harnessForModelMode(harness, mode);

  // completion mode: single call, no tools (R-2) — still apply prompt layers
  if (mode === "completion") {
    const dynParts = await collectDynamicParts({
      harness: harnessForPrompt,
      fs: ctx.fs,
      shell: ctx.shell,
      project_root: ctx.project_root,
      signal: ctx.abort_signal,
      memory: ctx.harness_dynamic?.memory,
      causal: ctx.harness_dynamic?.causal,
      catalog: null,
    });
    const layers = buildPromptLayers(
      system_prompt,
      harnessForPrompt,
      dynParts,
    );
    if (layers.reminder_message) {
      stripReminderMessages(messages, harness.prompt.reminder_prefix);
      messages.push({
        role: "user",
        content: layers.reminder_message,
        timestamp: now(),
      });
    }
    const msg = await readStream(
      stream_fn,
      model,
      messages,
      layers.system_for_model,
      undefined,
      ctx.abort_signal,
    );
    usage.tokens += msg.usage?.totalTokens ?? 0;
    const summary = textOf(msg) || "(empty)";
    if (summary) {
      const ev = events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "message_delta",
        payload: { text: summary },
      });
      evidence_refs.push(`run_event:${ev.event_id}`);
    }
    return {
      kind: "completed",
      usage,
      result: makeProposalEnvelope(ctx, summary, evidence_refs, [], usage),
    };
  }

  let tool_call_index = input.resume_tool?.tool_call_index ?? 0;
  const toolPool = [...(input.all_tools ?? tools)];
  let activeTools = [...tools];

  function ensureToolLoaded(name: string): boolean {
    if (activeTools.some((t) => t.name === name)) return true;
    const t = toolPool.find((x) => x.name === name);
    if (!t) return false;
    activeTools.push(t);
    return true;
  }

  // Empty allowlist must stay empty — do not inject load_tool when nothing is loadable.
  if (harness.tools.deferred && toolPool.length > 0) {
    const loadTool = createLoadToolTool((names) => {
      const added: string[] = [];
      for (const n of names) {
        if (ensureToolLoaded(n)) added.push(n);
      }
      return added;
    });
    if (!activeTools.some((t) => t.name === LOAD_TOOL_NAME)) {
      activeTools = [loadTool, ...activeTools];
    }
    for (const n of input.suspended?.loaded_tool_names ?? []) {
      ensureToolLoaded(n);
    }
  }

  function snapshotLoadedTools(): string[] | undefined {
    if (!harness.tools.deferred) return undefined;
    const base = new Set(tools.map((t) => t.name));
    base.add(LOAD_TOOL_NAME);
    return activeTools.map((t) => t.name).filter((n) => !base.has(n));
  }

  // Fallback static system (catalog moved to per-turn dynamic layers).
  let effectiveSystemPrompt = system_prompt;


  const execCtx = (tool_call_id?: string): ToolExecContext => {
    const base: ToolExecContext = {
      fs: ctx.fs,
      shell: ctx.shell,
      projectRoot: ctx.project_root,
      signal: ctx.abort_signal,
    };
    if (input.childRunBridge) {
      const ext = base as InvokeAgentExecContext;
      ext.childRun = {
        svc: input.childRunBridge.svc,
        parent_run_id: ctx.run_id,
        parent_node_id: ctx.node_id,
        parent_execution_id: ctx.execution_id,
        fencing_token: ctx.fencing_token,
        lineage_epoch: ctx.lineage_epoch,
        state_version: ctx.state_version,
        tool_call_id: tool_call_id ?? "unknown",
      };
    }
    return base;
  };

  async function executeOneTool(
    tool: XhTool,
    params: unknown,
    index: number,
    tool_call_id?: string,
  ): Promise<{
    content: string;
    is_error: boolean;
    gate?: "executed" | "ask" | "block";
    suspend_await_child?: { invocation_id: string; child_run_id: string };
  }> {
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

    const before = await hooks.dispatch("before_tool", {
      ...hookCtx,
      node_config: ctx.node_config,
    });
    if (before.decision === "block") {
      await hooks.dispatch("on_error", {
        ...hookCtx,
        evidence_refs: before.evidence,
        node_config: ctx.node_config,
      });
      events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "tool_settled",
        payload: {
          tool_name: tool.name,
          request_hash,
          ok: false,
          summary: summarizeToolParams(tool.name, params),
        },
      });
      return {
        content: before.reason ?? "blocked by hook",
        is_error: true,
        gate: "block",
      };
    }
    if (before.decision === "steer" && before.steer_message) {
      steering.push(before.steer_message);
    }
    if (before.decision === "ask") {
      return {
        content: before.reason ?? "ask",
        is_error: true,
        gate: "ask",
      };
    }

    usage.tool_calls += 1;
    let outcome: { content: string; is_error?: boolean; detail?: unknown };

    if (tool.effect_profile === "read_only") {
      outcome = await tool.execute(params, execCtx(tool_call_id));
    } else {
      const intent: EffectIntent = {
        effect_id: newId(),
        execution_id: ctx.execution_id,
        tool_call_index: index,
        request_hash,
        idempotency_key: `${ctx.run_id}:${ctx.execution_id}:${index}`,
        target: tool.name,
        lineage_epoch: ctx.lineage_epoch,
        fencing_token: ctx.fencing_token,
        attempt: 0,
        status: "pending",
      };
      const effectResult = await runEffect(effects, intent, async () => {
        const r = await tool.execute(params, execCtx(tool_call_id));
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
      if (effectResult.status === "settled") {
        outcome = effectResult.result;
      } else if (effectResult.status === "duplicate") {
        outcome = {
          content: `duplicate effect ${effectResult.existing.effect_id}`,
          is_error: true,
        };
      } else {
        outcome = { content: effectResult.error.message, is_error: true };
      }
    }

    const suspendDetail =
      tool.name === INVOKE_AGENT_TOOL_NAME &&
      outcome.detail &&
      typeof outcome.detail === "object" &&
      (outcome.detail as { suspend?: boolean }).suspend === true
        ? (outcome.detail as {
            invocation_id: string;
            child_run_id: string;
            suspend: true;
          })
        : undefined;

    let settledEventId: string | undefined;
    if (!suspendDetail) {
      const previewDiff =
        outcome.detail &&
        typeof outcome.detail === "object" &&
        "preview_diff" in outcome.detail &&
        typeof (outcome.detail as { preview_diff?: unknown }).preview_diff === "string"
          ? (outcome.detail as { preview_diff: string }).preview_diff
          : undefined;
      const settled = events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "tool_settled",
        payload: {
          tool_name: tool.name,
          request_hash,
          ok: !outcome.is_error,
          summary: summarizeToolParams(tool.name, params),
          ...(previewDiff ? { preview_diff: previewDiff } : {}),
        },
      });
      settledEventId = settled.event_id;

      await hooks.dispatch("after_tool", {
        ...hookCtx,
        tool_failed: !!outcome.is_error,
      });
    }

    if (!outcome.is_error && !suspendDetail && settledEventId) {
      evidence_refs.push(`run_event:${settledEventId}`);
    }
    return {
      content: outcome.content,
      is_error: !!outcome.is_error,
      gate: "executed",
      ...(suspendDetail
        ? {
            suspend_await_child: {
              invocation_id: suspendDetail.invocation_id,
              child_run_id: suspendDetail.child_run_id,
            },
          }
        : {}),
    };
  }

  async function maybeSuspendForAsk(
    tool_name: string,
    params: unknown,
    index: number,
  ): Promise<FreeLoopResult> {
    const request_hash = contentHash(params);
    const approval_id = newId();
    const exact_parameters_hash = request_hash;
    const env: ApprovalEnvelope = {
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
      exact_parameters_hash,
      expires_at: now() + 60 * 60 * 1000,
      single_use: true,
      decision: "pending",
    };
    approvals.create(env);
    const askSummary = summarizeApprovalAsk(tool_name, params);
    events.append({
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
    const state: SuspendedToolState = {
      resume_token,
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
      execution_plan_hash: ctx.execution_plan_hash,
      state_version: ctx.state_version,
      lineage_epoch: ctx.lineage_epoch,
      fencing_token: ctx.fencing_token,
      capability_envelope_hash: ctx.capability_envelope_hash,
      approval_id,
      tool_name,
      params,
      request_hash,
      tool_call_index: index,
      messages,
      system_prompt,
      usage,
      evidence_refs,
      loaded_tool_names: snapshotLoadedTools(),
    };
    return {
      kind: "suspended",
      state,
      result: {
        status: "suspended",
        reason: `approval required for ${tool_name}`,
        resume_token,
        wait_ref: approval_id,
      },
    };
  }

  // resume path: run approved tool first, or fill denied observation
  if (input.denied_tool) {
    if (input.denied_tool.tool_name === GOAL_CHECK_TOOL) {
      // Human rejected "confirm drift" → treat as false positive, continue.
      db.prepare(
        `INSERT INTO run_state (run_id, path, value, version, updated_at)
         VALUES (?, 'control.goal_check.ask_payload', 'null', 1, ?)
         ON CONFLICT(run_id, path) DO UPDATE SET value = 'null', updated_at = excluded.updated_at`,
      ).run(ctx.run_id, Date.now());
      events.append({
        run_id: ctx.run_id,
        type: "goal_check_dismissed",
        payload: { reason: input.denied_tool.reason },
      });
      tool_call_index = input.denied_tool.tool_call_index + 1;
    } else {
      const tr: ToolResultMessage = {
        role: "toolResult",
        toolCallId: `deny_${input.denied_tool.tool_call_index}`,
        toolName: input.denied_tool.tool_name,
        content: [{ type: "text", text: input.denied_tool.reason }],
        isError: true,
        timestamp: now(),
      };
      messages.push(tr);
      events.append({
        run_id: ctx.run_id,
        type: "tool_denied",
        payload: {
          tool: input.denied_tool.tool_name,
          reason: input.denied_tool.reason,
        },
      });
      events.append({
        run_id: ctx.run_id,
        type: "tool_settled",
        payload: {
          tool_name: input.denied_tool.tool_name,
          ok: false,
          summary: summarizeToolParams(input.denied_tool.tool_name, {
            reason: input.denied_tool.reason,
          }),
        },
      });
      tool_call_index = input.denied_tool.tool_call_index + 1;
    }
  } else if (input.resume_tool) {
    if (input.resume_tool.tool_name === GOAL_CHECK_TOOL) {
      // Accept = confirm drift → recover steer on next before_turn
      const row = db
        .prepare(
          `SELECT value FROM run_state WHERE run_id = ? AND path = 'control.goal_check.ask_payload'`,
        )
        .get(ctx.run_id) as { value: string } | undefined;
      let payload: {
        objective?: string;
        reason?: string;
        next_milestone?: string | null;
      } = {};
      try {
        const parsed = row ? (JSON.parse(row.value) as unknown) : null;
        if (parsed && typeof parsed === "object") {
          payload = parsed as typeof payload;
        }
      } catch {
        payload = {};
      }
      const p = input.resume_tool.params as {
        reason?: string;
        next_milestone?: string;
      };
      const ts = Date.now();
      db.prepare(
        `INSERT INTO run_state (run_id, path, value, version, updated_at)
         VALUES (?, 'control.goal_check.pending_recover', ?, 1, ?)
         ON CONFLICT(run_id, path) DO UPDATE SET
           value = excluded.value, updated_at = excluded.updated_at`,
      ).run(
        ctx.run_id,
        JSON.stringify({
          objective: payload.objective ?? "current goal",
          reason: payload.reason ?? p.reason ?? "human confirmed drift",
          next_milestone:
            payload.next_milestone ?? p.next_milestone ?? undefined,
        }),
        ts,
      );
      db.prepare(
        `INSERT INTO run_state (run_id, path, value, version, updated_at)
         VALUES (?, 'control.goal_check.ask_payload', 'null', 1, ?)
         ON CONFLICT(run_id, path) DO UPDATE SET value = 'null', updated_at = excluded.updated_at`,
      ).run(ctx.run_id, ts);
      events.append({
        run_id: ctx.run_id,
        type: "goal_check_confirmed",
        payload: { objective: payload.objective, reason: payload.reason },
      });
      tool_call_index = input.resume_tool.tool_call_index + 1;
    } else {
      const tool = findTool(activeTools, input.resume_tool.tool_name);
      if (!tool) {
        return {
          kind: "failed",
          result: {
            status: "failed",
            error: {
              code: "TOOL_NOT_FOUND",
              category: "validation",
              retryable: false,
              message: input.resume_tool.tool_name,
              evidence: [],
            },
          },
        };
      }
      const out = await executeOneTool(
        tool,
        input.resume_tool.params,
        input.resume_tool.tool_call_index,
      );
      const tr: ToolResultMessage = {
        role: "toolResult",
        toolCallId: `resume_${input.resume_tool.tool_call_index}`,
        toolName: tool.name,
        content: [{ type: "text", text: out.content }],
        isError: out.is_error,
        timestamp: now(),
      };
      messages.push(tr);
      tool_call_index = input.resume_tool.tool_call_index + 1;
    }
  }

  const resolveApprovalPolicy = () =>
    ctx.get_approval_policy?.() ?? ctx.approval_policy ?? "assist";

  // main loop
  for (;;) {
    if (ctx.abort_signal.aborted) {
      return {
        kind: "cancelled",
        result: { status: "cancelled", reason: "aborted", settled_effects: [] },
      };
    }

    const approval_policy = resolveApprovalPolicy();

    // 1) Dynamic prompt layers (before supervisor steer)
    const deferredNames = harness.tools.deferred
      ? toolPool
          .map((t) => t.name)
          .filter((n) => !activeTools.some((t) => t.name === n))
      : [];
    const catalogBlock = harness.prompt.dynamic.callable_catalog
      ? formatCallableAgentsBlock(input.callable_agent_catalog ?? [])
      : null;
    const dynParts = await collectDynamicParts({
      harness,
      fs: ctx.fs,
      shell: ctx.shell,
      project_root: ctx.project_root,
      signal: ctx.abort_signal,
      memory: ctx.harness_dynamic?.memory,
      causal: ctx.harness_dynamic?.causal,
      catalog: catalogBlock || null,
      deferred_tools: deferredNames,
    });
    const layers = buildPromptLayers(system_prompt, harness, dynParts);
    effectiveSystemPrompt = layers.system_for_model;
    if (layers.reminder_message) {
      // Replace prior reminders so turns don't accumulate dynamic context.
      stripReminderMessages(messages, harness.prompt.reminder_prefix);
      messages.push({
        role: "user",
        content: layers.reminder_message,
        timestamp: now(),
      });
      events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "harness_reminder",
        payload: { inject_as: harness.prompt.inject_as },
      });
    }

    // 2) Steering queue + supervisor before_turn
    if (steering.length > 0) {
      const text = steering.splice(0).map((m) => `STEER: ${m}`).join("\n");
      messages.push({ role: "user", content: text, timestamp: now() });
      events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "steer_injected",
        payload: { text },
      });
    }

    const turnHook = await hooks.dispatch("before_turn", {
      run_id: ctx.run_id,
      node_id: ctx.node_id,
      execution_id: ctx.execution_id,
      budget: ctx.budget,
      task_id: ctx.task_id,
      node_config: ctx.node_config,
    });
    {
      // Always drop prior supervisor steers (even on noop) so disabled memory
      // cannot leave stale MemoryContext in the transcript.
      const mark = "STEER: [supervisor]\n";
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.startsWith(mark)
        ) {
          messages.splice(i, 1);
        }
      }
      // Inject steer text for steer, ask (+attached supervisor), or warn reason.
      if (turnHook.steer_message) {
        const text = `${mark}${turnHook.steer_message}`;
        messages.push({ role: "user", content: text, timestamp: now() });
        events.append({
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          type: "steer_injected",
          payload: { text, source: "supervisor" },
        });
      } else if (turnHook.decision === "warn" && turnHook.reason) {
        const text = `${mark}WARN: ${turnHook.reason}`;
        messages.push({ role: "user", content: text, timestamp: now() });
        events.append({
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          type: "steer_injected",
          payload: { text, source: "goal_check_warn" },
        });
      }
    }
    if (turnHook.decision === "block") {
      return {
        kind: "failed",
        result: {
          status: "failed",
          error: {
            code: "SUPERVISOR_BLOCK",
            category: "permission",
            retryable: false,
            message: turnHook.reason ?? "blocked by supervisor",
            evidence: turnHook.evidence,
          },
        },
      };
    }
    if (turnHook.decision === "ask") {
      // only goal_check emits before_turn ask today
      const askRow = db
        .prepare(
          `SELECT value FROM run_state WHERE run_id = ? AND path = 'control.goal_check.ask_payload'`,
        )
        .get(ctx.run_id) as { value: string } | undefined;
      let ask: {
        objective?: string;
        reason?: string;
        next_milestone?: string | null;
      } = {};
      try {
        const parsed = askRow ? (JSON.parse(askRow.value) as unknown) : null;
        if (parsed && typeof parsed === "object") ask = parsed as typeof ask;
      } catch {
        ask = {};
      }
      return maybeSuspendForAsk(
        GOAL_CHECK_TOOL,
        {
          kind: "goal_check",
          reason: turnHook.reason ?? "goal_check ask",
          objective: ask.objective ?? null,
          next_milestone: ask.next_milestone ?? null,
          accept_means: "确认偏离并拉回目标",
          deny_means: "误报，继续当前方向",
          evidence: turnHook.evidence,
        },
        tool_call_index,
      );
    }

    // 3) callModel — optional mid-stream readonly pre-exec (permission-gated)
    type EarlyOut = {
      content: string;
      is_error: boolean;
      gate?: "executed" | "ask" | "block";
    };
    const earlyResults = new Map<string, Promise<EarlyOut>>();
    let earlyIndex = tool_call_index;
    const toolsForModel = withResolvedToolDescriptions(activeTools, harness);
    const assistant = await readStream(
      stream_fn,
      model,
      messages,
      effectiveSystemPrompt,
      toolsForModel,
      ctx.abort_signal,
      harness.tools.streaming_execute
        ? (tc) => {
            const tool = findTool(activeTools, tc.name);
            if (!tool || tool.effect_profile !== "read_only") return;
            const parsed = tool.params_schema.safeParse(tc.arguments);
            if (!parsed.success) return;
            const verdict = permission({
              envelope: ctx.capability_envelope,
              tool,
              params: parsed.data,
              project_root: ctx.project_root,
              approval_policy,
            });
            // Never pre-exec ask/deny — only allow.
            if (verdict.decision !== "allow") return;
            const idx = earlyIndex++;
            earlyResults.set(
              tc.id,
              executeOneTool(tool, parsed.data, idx, tc.id).then((o) => ({
                content: o.content,
                is_error: o.is_error,
                gate: o.gate,
              })),
            );
          }
        : undefined,
    );
    messages.push(assistant);
    usage.tokens += assistant.usage?.totalTokens ?? 0;

    const assistantText = textOf(assistant);
    if (assistantText) {
      const ev = events.append({
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        type: "message_delta",
        payload: { text: assistantText },
      });
      evidence_refs.push(`run_event:${ev.event_id}`);
    }

    const calls = toolCallsOf(assistant);

    // CORE-006: length stop → do not start new tools; keep already early-exec results
    if (assistant.stopReason === "length" && calls.length > 0) {
      for (const call of calls) {
        const early = earlyResults.get(call.id);
        if (early) {
          const out = await early;
          const spilled = spillToolResult(
            out.content,
            harness.compact,
            ctx.project_root,
          );
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            toolName: call.name,
            content: [{ type: "text", text: spilled.content }],
            isError: out.is_error,
            timestamp: now(),
          });
          continue;
        }
        messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [
            {
              type: "text",
              text: `Tool call "${call.name}" was not executed: response hit output token limit (CORE-006).`,
            },
          ],
          isError: true,
          timestamp: now(),
        });
      }
      continue;
    }

    if (
      (calls.length === 0 || assistant.stopReason === "stop") &&
      steering.length > 0
    ) {
      continue;
    }

    if (calls.length === 0 || assistant.stopReason === "stop") {
      const summary = textOf(assistant) || "(no text)";
      const completionHook = await hooks.dispatch("before_completion", {
        run_id: ctx.run_id,
        node_id: ctx.node_id,
        execution_id: ctx.execution_id,
        evidence_refs,
        budget: ctx.budget,
      });
      if (completionHook.decision === "ask" || completionHook.decision === "block") {
        // still emit proposal but note open issue
        return {
          kind: "completed",
          usage,
          result: makeProposalEnvelope(
            ctx,
            summary,
            evidence_refs,
            [completionHook.reason ?? "completion hook"],
            usage,
          ),
        };
      }
      return {
        kind: "completed",
        usage,
        result: makeProposalEnvelope(ctx, summary, evidence_refs, [], usage),
      };
    }

    type Prepared = {
      call: (typeof calls)[number];
      tool: XhTool;
      params: unknown;
      index: number;
      readonly: boolean;
    };
    const prepared: Prepared[] = [];
    const permissionAsks: Prepared[] = [];
    for (const call of calls) {
      const tool = findTool(activeTools, call.name);
      const index = tool_call_index++;
      if (!tool) {
        messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: `unknown tool ${call.name}` }],
          isError: true,
          timestamp: now(),
        });
        continue;
      }
      const parsed = tool.params_schema.safeParse(call.arguments);
      if (!parsed.success) {
        messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: parsed.error.message }],
          isError: true,
          timestamp: now(),
        });
        continue;
      }
      const verdict = permission({
        envelope: ctx.capability_envelope,
        tool,
        params: parsed.data,
        project_root: ctx.project_root,
        approval_policy,
      });
      if (verdict.decision === "deny") {
        messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: verdict.reason }],
          isError: true,
          timestamp: now(),
        });
        events.append({
          run_id: ctx.run_id,
          type: "tool_denied",
          payload: { tool: call.name, reason: verdict.reason },
        });
        continue;
      }
      const item: Prepared = {
        call,
        tool,
        params: parsed.data,
        index,
        readonly: tool.effect_profile === "read_only",
      };
      if (verdict.decision === "ask") {
        permissionAsks.push(item);
        continue;
      }
      prepared.push(item);
    }

    const skipMsg =
      "skipped: waiting for approval / suspend on another tool in this turn";

    async function flushEarlyOrSkip(p: Prepared): Promise<void> {
      const early = earlyResults.get(p.call.id);
      if (early) {
        const e = await early;
        if (e.gate === "executed") {
          const spilled = spillToolResult(
            e.content,
            harness.compact,
            ctx.project_root,
          );
          messages.push({
            role: "toolResult",
            toolCallId: p.call.id,
            toolName: p.tool.name,
            content: [{ type: "text", text: spilled.content }],
            isError: e.is_error,
            timestamp: now(),
          });
          return;
        }
      }
      messages.push({
        role: "toolResult",
        toolCallId: p.call.id,
        toolName: p.tool.name,
        content: [{ type: "text", text: skipMsg }],
        isError: true,
        timestamp: now(),
      });
    }

    // Permission ask: settle every other toolCall, then suspend on the first ask.
    if (permissionAsks.length > 0) {
      for (const p of prepared) {
        await flushEarlyOrSkip(p);
      }
      for (let i = 1; i < permissionAsks.length; i++) {
        const p = permissionAsks[i]!;
        messages.push({
          role: "toolResult",
          toolCallId: p.call.id,
          toolName: p.tool.name,
          content: [{ type: "text", text: skipMsg }],
          isError: true,
          timestamp: now(),
        });
      }
      const first = permissionAsks[0]!;
      return maybeSuspendForAsk(first.tool.name, first.params, first.index);
    }

    type SettledOut = {
      content: string;
      is_error: boolean;
      needs_ask?: boolean;
      suspend?: FreeLoopResult;
      spilled_path?: string;
    };

    async function runPrepared(p: Prepared): Promise<SettledOut> {
      let out: {
        content: string;
        is_error: boolean;
        gate?: "executed" | "ask" | "block";
        suspend_await_child?: { invocation_id: string; child_run_id: string };
      };
      const early = earlyResults.get(p.call.id);
      if (early) {
        const e = await early;
        if (e.gate === "ask") {
          return { content: e.content, is_error: true, needs_ask: true };
        }
        if (e.gate === "executed") {
          out = {
            content: e.content,
            is_error: e.is_error,
            gate: "executed",
          };
        } else {
          out = {
            content: e.content,
            is_error: true,
            gate: e.gate ?? "block",
          };
        }
      } else {
        out = await executeOneTool(p.tool, p.params, p.index, p.call.id);
      }
      if (out.gate === "ask") {
        return { content: out.content, is_error: true, needs_ask: true };
      }
      if (out.suspend_await_child) {
        const resume_token = newId();
        const state: SuspendedToolState = {
          resume_token,
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          execution_plan_hash: ctx.execution_plan_hash,
          state_version: ctx.state_version,
          lineage_epoch: ctx.lineage_epoch,
          fencing_token: ctx.fencing_token,
          capability_envelope_hash: ctx.capability_envelope_hash,
          approval_id: out.suspend_await_child.invocation_id,
          tool_name: p.tool.name,
          params: p.params,
          request_hash: contentHash(p.params),
          tool_call_index: p.index,
          messages,
          system_prompt,
          usage,
          evidence_refs,
          loaded_tool_names: snapshotLoadedTools(),
        };
        return {
          content: out.content,
          is_error: out.is_error,
          suspend: {
            kind: "suspended",
            state,
            result: {
              status: "suspended",
              reason: "await_child",
              resume_token,
              wait_ref: out.suspend_await_child.invocation_id,
            },
          },
        };
      }
      const spilled = spillToolResult(
        out.content,
        harness.compact,
        ctx.project_root,
      );
      return {
        content: spilled.content,
        is_error: out.is_error,
        spilled_path: spilled.path,
      };
    }

    function appendSettled(p: Prepared, out: SettledOut): void {
      if (out.spilled_path) {
        events.append({
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          type: "context_compacted",
          payload: { kind: "spill", path: out.spilled_path },
        });
      }
      messages.push({
        role: "toolResult",
        toolCallId: p.call.id,
        toolName: p.tool.name,
        content: [{ type: "text", text: out.content }],
        isError: out.is_error,
        timestamp: now(),
      });
    }

    const settledIds = new Set<string>();
    async function settleRemainderAsSkipped(
      except: Prepared | null,
    ): Promise<void> {
      for (const p of prepared) {
        if (except && p.call.id === except.call.id) continue;
        if (settledIds.has(p.call.id)) continue;
        await flushEarlyOrSkip(p);
        settledIds.add(p.call.id);
      }
    }

    const reads = prepared.filter((p) => p.readonly);
    const writes = prepared.filter((p) => !p.readonly);

    async function consumeBatch(batch: Prepared[]): Promise<FreeLoopResult | null> {
      const outs =
        batch.length > 1 && harness.tools.readonly_parallel
          ? await Promise.all(batch.map((p) => runPrepared(p)))
          : await (async () => {
              const acc: SettledOut[] = [];
              for (const p of batch) acc.push(await runPrepared(p));
              return acc;
            })();

      let askTarget: Prepared | null = null;
      let suspended: FreeLoopResult | null = null;
      let suspendTarget: Prepared | null = null;
      for (let j = 0; j < batch.length; j++) {
        const p = batch[j]!;
        const out = outs[j]!;
        if (out.needs_ask) {
          if (!askTarget) askTarget = p;
          else {
            appendSettled(p, { content: skipMsg, is_error: true });
            settledIds.add(p.call.id);
          }
          continue;
        }
        if (out.suspend) {
          if (!suspended) {
            suspended = out.suspend;
            suspendTarget = p;
          } else {
            appendSettled(p, { content: skipMsg, is_error: true });
            settledIds.add(p.call.id);
          }
          continue;
        }
        appendSettled(p, out);
        settledIds.add(p.call.id);
      }
      if (askTarget) {
        await settleRemainderAsSkipped(askTarget);
        return maybeSuspendForAsk(
          askTarget.tool.name,
          askTarget.params,
          askTarget.index,
        );
      }
      if (suspended) {
        await settleRemainderAsSkipped(suspendTarget);
        return suspended;
      }
      return null;
    }

    if (harness.tools.readonly_parallel && reads.length > 1) {
      const max = harness.tools.max_parallel;
      for (let i = 0; i < reads.length; i += max) {
        const batch = reads.slice(i, i + max);
        const sus = await consumeBatch(batch);
        if (sus) return sus;
      }
    } else {
      const sus = await consumeBatch(reads);
      if (sus) return sus;
    }

    // Writes: always sequential; stop before later side effects on ask/suspend.
    for (const p of writes) {
      const out = await runPrepared(p);
      if (out.needs_ask) {
        await settleRemainderAsSkipped(p);
        return maybeSuspendForAsk(p.tool.name, p.params, p.index);
      }
      if (out.suspend) {
        await settleRemainderAsSkipped(p);
        return out.suspend;
      }
      appendSettled(p, out);
      settledIds.add(p.call.id);
    }

    const compacted = compactMessages(messages, harness.compact);
    if (compacted.events.length > 0) {
      messages.length = 0;
      messages.push(...compacted.messages);
      for (const ev of compacted.events) {
        events.append({
          run_id: ctx.run_id,
          node_id: ctx.node_id,
          execution_id: ctx.execution_id,
          type: "context_compacted",
          payload: ev,
        });
      }
    }
  }
}
