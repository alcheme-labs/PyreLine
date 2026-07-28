import { z } from "zod";
import type { ChildRunService } from "../../child-run/service.js";
import type { ChildRunRequest } from "../../child-run/normalize.js";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { resolveInvokeAgentToolDescription } from "./invoke-agent-prompt.js";

export const INVOKE_AGENT_TOOL_NAME = "invoke_agent";

const params_schema = z.object({
  child_agent_package_ref: z.object({
    package_id: z.string(),
    exact_version: z.string(),
    content_hash: z.string(),
  }),
  goal: z.object({
    goal_id: z.string(),
    task_id: z.string(),
    goal_spine_version: z.number().int(),
    objective: z.string(),
    constraints: z.array(z.string()),
    definition_of_done: z.array(z.string()),
  }),
  inputs: z.array(z.unknown()).optional(),
  budget: z
    .object({
      max_tokens: z.number().int().positive().optional(),
      max_cost_usd: z.number().positive().optional(),
      max_wall_ms: z.number().int().positive().optional(),
      max_tool_calls: z.number().int().positive().optional(),
      max_no_progress_turns: z.number().int().positive().optional(),
    })
    .optional(),
  scope: z.record(z.string(), z.unknown()).optional(),
  tool_call_id: z.string().optional(),
});

export interface InvokeAgentExecContext extends ToolExecContext {
  childRun?: {
    svc: ChildRunService;
    parent_run_id: string;
    parent_node_id: string;
    parent_execution_id: string;
    fencing_token: string;
    lineage_epoch: number;
    state_version: number;
    tool_call_id: string;
  };
}

export function createInvokeAgentTool(svc: ChildRunService): XhTool {
  return {
    name: INVOKE_AGENT_TOOL_NAME,
    // Default full; free-loop re-resolves from harness.tools.invoke_agent_prompt.
    description: resolveInvokeAgentToolDescription("full"),
    params_schema,
    effect_profile: "non_idempotent",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const ext = ctx as InvokeAgentExecContext;
      const bridge = ext.childRun;
      if (!bridge) {
        return {
          content: "invoke_agent requires ChildRunService bridge context",
          is_error: true,
        };
      }

      const tool_call_id =
        parsed.data.tool_call_id ?? bridge.tool_call_id ?? "unknown";
      const req: ChildRunRequest = {
        source: "dynamic_tool",
        parent_run_id: bridge.parent_run_id,
        parent_node_id: bridge.parent_node_id,
        parent_execution_id: bridge.parent_execution_id,
        source_key: `tool_call:${tool_call_id}`,
        child_agent_package_ref: parsed.data.child_agent_package_ref,
        goal: parsed.data.goal,
        input_envelopes: [],
        artifact_refs: [],
        delegated_scope_request: parsed.data.scope ?? {},
        budget_request: parsed.data.budget ?? {},
        mode: "await",
      };

      try {
        const out = await svc.invoke(req, {
          run_id: bridge.parent_run_id,
          fencing_token: bridge.fencing_token,
          lineage_epoch: bridge.lineage_epoch,
          state_version: bridge.state_version,
        });
        return {
          content: JSON.stringify({
            status: "await_child",
            invocation_id: out.invocation_id,
            child_run_id: out.child_run_id,
          }),
          detail: { ...out, suspend: true },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code =
          err && typeof err === "object" && "code" in err
            ? String((err as { code: string }).code)
            : "INVOKE_AGENT_FAILED";
        return {
          content: `${code}: ${message}`,
          is_error: true,
          detail: { code },
        };
      }
    },
  };
}

/** Progressive disclosure block for FreeLoop system context (Runtime §7.3). */
export function formatCallableAgentsBlock(
  catalog: Array<{
    package_id: string;
    exact_package_version: string;
    package_content_hash: string;
    display_name: string;
    purpose: string;
    default_budget: unknown;
  }>,
): string {
  if (catalog.length === 0) return "";
  const lines = catalog.map((e) => {
    const ref = {
      package_id: e.package_id,
      exact_version: e.exact_package_version,
      content_hash: e.package_content_hash,
    };
    return `- ${e.display_name}: ${e.purpose}\n  ref: ${JSON.stringify(ref)}\n  default_budget: ${JSON.stringify(e.default_budget)}`;
  });
  return [
    "<callable_agents>",
    "Read-only catalog. Pass exact child_agent_package_ref to invoke_agent.",
    ...lines,
    "</callable_agents>",
  ].join("\n");
}
