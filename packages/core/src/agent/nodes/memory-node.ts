import type { DataEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../../kernel/canonical.js";
import { newId, now } from "../../kernel/ids.js";
import type { MemoryContextBuilder } from "../../memory/memory-context.js";
import type { NodeAdapter } from "../model-node.js";

/**
 * MemoryNode: recall via MemoryContextBuilder or emit memory_proposal.
 * Must not mutate Ledger goal. Failure memories surface via selection_reason /
 * known_failures for Hook parity (AC-015).
 */
export function createMemoryNodeAdapter(deps: {
  builder: MemoryContextBuilder;
}): NodeAdapter {
  return {
    async execute(ctx, inputs) {
      const taskId = ctx.task_id ?? "";
      let summary: unknown;
      let provenance: DataEnvelope["provenance"] = [];

      try {
        const mc = deps.builder.build({
          task_id: taskId,
          token_budget: 800,
        });
        const known_failures = mc.episodes
          .filter((e) => e.episode.kind === "failure")
          .map((e) => ({
            episode_id: e.episode.episode_id,
            summary: e.episode.summary,
            selection_reason: e.selection_reason,
          }));
        const bypass =
          typeof deps.builder.listSemanticsBypass === "function"
            ? deps.builder.listSemanticsBypass(taskId)
            : { semantics: [], contested: [] };
        summary = {
          token_estimate: mc.token_estimate,
          episode_count: mc.episodes.length,
          goal_spine_version: mc.goal_spine.goal_spine_version,
          built_at: mc.built_at,
          known_failures,
          contested_count: bypass.contested.length,
        };
        provenance = [
          {
            origin_type: "memory",
            origin_ref: `task:${taskId}`,
            produced_at: now(),
          },
        ];
      } catch {
        summary = {
          token_estimate: 0,
          episode_count: 0,
          note: "memory unavailable",
          known_failures: [],
        };
        provenance = [
          {
            origin_type: "memory",
            origin_ref: `task:${taskId}`,
            produced_at: now(),
          },
        ];
      }

      // Optional inbound memory_proposal — forward to outbox via schema
      const inbound = inputs.find((e) => e.schema_ref === "memory_proposal");
      const outputs: DataEnvelope[] = [
        {
          envelope_id: newId(),
          schema_ref: "context_slice",
          schema_version: "1",
          payload: summary,
          producer: {
            run_id: ctx.run_id,
            node_id: ctx.node_id,
            execution_id: ctx.execution_id,
          },
          target_binding_ref: "episode",
          sequence: 0,
          content_hash: contentHash(summary),
          provenance,
          goal_spine_version: ctx.goal_spine_version,
          created_at: now(),
          sensitivity: "internal",
        },
      ];

      if (inbound) {
        outputs.push({
          ...inbound,
          envelope_id: newId(),
          schema_ref: "memory_proposal",
          producer: {
            run_id: ctx.run_id,
            node_id: ctx.node_id,
            execution_id: ctx.execution_id,
          },
          target_binding_ref: "memory.proposal",
          content_hash: contentHash(inbound.payload),
          created_at: now(),
        });
      }

      return {
        status: "completed",
        outputs,
        state_patch: {},
        evidence: provenance.map((p) => `${p.origin_type}:${p.origin_ref}`),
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
          message: "memory node cannot resume",
          evidence: [],
        },
      };
    },

    async cancel(_ctx, reason) {
      return { status: "cancelled", reason, settled_effects: [] };
    },
  };
}
