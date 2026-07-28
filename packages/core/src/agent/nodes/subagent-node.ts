import type { DataEnvelope, SubagentNodeConfig } from "@xinhuo/contracts";
import { SubagentNodeConfigSchema } from "@xinhuo/contracts";
import type { ChildRunService } from "../../child-run/service.js";
import type { ChildRunRequest } from "../../child-run/normalize.js";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { NodeAdapter } from "../model-node.js";

export function createSubagentNodeAdapter(svc: ChildRunService): NodeAdapter {
  const suspended = new Map<
    string,
    { invocation_id: string; child_run_id: string }
  >();

  return {
    async execute(ctx, inputs) {
      const raw = ctx.node_config ?? {};
      const parsed = SubagentNodeConfigSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          status: "failed",
          error: {
            code: "subagent_config_invalid",
            category: "validation",
            retryable: false,
            message: parsed.error.message,
            evidence: [],
          },
        };
      }
      const config: SubagentNodeConfig = parsed.data;

      const byPort = new Map<string, DataEnvelope>();
      for (const env of inputs) {
        byPort.set(env.target_binding_ref, env);
      }

      const goalEnv = byPort.get(config.goal_input_port);
      const goalPayload = (goalEnv?.payload ?? {}) as Record<string, unknown>;
      const goal = {
        goal_id: String(goalPayload.goal_id ?? `g-${ctx.execution_id}`),
        task_id: String(goalPayload.task_id ?? ctx.task_id ?? ""),
        goal_spine_version: Number(goalPayload.goal_spine_version ?? ctx.goal_spine_version),
        objective: String(goalPayload.objective ?? "subagent"),
        constraints: Array.isArray(goalPayload.constraints)
          ? (goalPayload.constraints as string[])
          : [],
        definition_of_done: Array.isArray(goalPayload.definition_of_done)
          ? (goalPayload.definition_of_done as string[])
          : ["done"],
      };

      const payloadInputs = config.payload_input_ports
        .map((p) => byPort.get(p))
        .filter((e): e is DataEnvelope => !!e);
      const artifact_refs = config.artifact_input_ports.flatMap((p) => {
        const env = byPort.get(p);
        if (!env) return [];
        const refs = (env.payload as { artifact_refs?: string[] })?.artifact_refs;
        return Array.isArray(refs) ? refs : [env.envelope_id];
      });

      const req: ChildRunRequest = {
        source: "explicit_node",
        parent_run_id: ctx.run_id,
        parent_node_id: ctx.node_id,
        parent_execution_id: ctx.execution_id,
        source_key: `node_execution:${ctx.execution_id}`,
        child_agent_package_ref: config.child_agent_package_ref,
        goal,
        input_envelopes: payloadInputs,
        artifact_refs,
        delegated_scope_request: config.delegated_scope_request,
        budget_request: config.budget_request,
        mode: "await",
      };

      try {
        const out = await svc.invoke(req, {
          run_id: ctx.run_id,
          fencing_token: ctx.fencing_token,
          lineage_epoch: ctx.lineage_epoch,
          state_version: ctx.state_version,
        });
        const resume_token = `child:${out.invocation_id}`;
        suspended.set(resume_token, out);
        return {
          status: "suspended",
          reason: "await_child",
          resume_token,
          wait_ref: out.invocation_id,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code =
          err && typeof err === "object" && "code" in err
            ? String((err as { code: string }).code)
            : "SUBAGENT_INVOKE_FAILED";
        return {
          status: "failed",
          error: {
            code,
            category: "permission",
            retryable: false,
            message,
            evidence: [],
          },
        };
      }
    },

    async resume(ctx, resumeToken) {
      const state = suspended.get(resumeToken);
      const invocation_id =
        state?.invocation_id ?? resumeToken.replace(/^child:/, "");
      const result = svc.store.getResult(invocation_id);
      if (!result) {
        return {
          status: "suspended",
          reason: "await_child",
          resume_token: resumeToken,
          wait_ref: invocation_id,
        };
      }

      if (result.terminal_status === "completed") {
        const payload = {
          invocation_id,
          child_run_id: result.child_run_id,
          terminal_status: result.terminal_status,
        };
        const out: DataEnvelope = {
          envelope_id: newId(),
          schema_ref: "subagent.result",
          schema_version: "1",
          payload,
          producer: {
            run_id: ctx.run_id,
            node_id: ctx.node_id,
            execution_id: ctx.execution_id,
          },
          target_binding_ref: "result",
          sequence: 0,
          content_hash: contentHash(payload),
          provenance: [],
          goal_spine_version: ctx.goal_spine_version,
          created_at: now(),
          sensitivity: "internal",
        };
        suspended.delete(resumeToken);
        return {
          status: "completed",
          outputs: [out],
          state_patch: {},
          evidence: [result.result_envelope_ref],
          effect_receipts: [],
        };
      }

      suspended.delete(resumeToken);
      if (result.terminal_status === "cancelled") {
        return {
          status: "cancelled",
          reason: "child cancelled",
          settled_effects: [],
        };
      }
      return {
        status: "failed",
        error: {
          code: "CHILD_FAILED",
          category: "effect",
          retryable: false,
          message: `child ${result.terminal_status}`,
          evidence: [result.result_envelope_ref],
        },
      };
    },

    async cancel(_ctx, reason) {
      return {
        status: "cancelled",
        reason,
        settled_effects: [],
      };
    },
  };
}
