import type { HookDecision } from "@xinhuo/contracts";
import type { Hook, HookContext, HookPoint } from "./hooks.js";
import type { MemoryWhen } from "../memory/memory-policy.js";

import type { GoalCheckConfig } from "./goal-check.js";

export type SupervisorAttachConfig = {
  deviation?: { enabled?: boolean; on_hit?: "steer" | "ask" | "block" | "warn" };
  memory_refresh?: boolean;
  causal_recall?: boolean;
  steer_prefix?: string;
  goal_check?: GoalCheckConfig;
};

export function readSupervisorConfig(
  node_config: Record<string, unknown> | undefined,
): SupervisorAttachConfig | null {
  const raw = node_config?.supervisor;
  if (!raw || typeof raw !== "object") return null;
  return raw as SupervisorAttachConfig;
}

/**
 * Turn-boundary supervisor: injects guard steer from causal/memory flags on tool_loop.config.supervisor.
 * Also injects MemoryContext when task memory_policy.when === "supervisor_only".
 */
export function supervisorAttachHook(deps: {
  recallCausal?: (taskId: string) => Array<{
    action: string;
    outcome: string;
    confidence: number;
    because?: string;
    policy?: string;
  }>;
  recallMemory?: (taskId: string) => string | null;
  memoryWhen?: (taskId: string) => MemoryWhen;
}): Hook {
  return {
    name: "supervisor_attach",
    points: ["before_turn"],
    mandatory: false,
    timeout_ms: 3_000,
    async run(_point: HookPoint, ctx: HookContext): Promise<HookDecision> {
      const sup = readSupervisorConfig(ctx.node_config);
      const when =
        ctx.task_id && deps.memoryWhen
          ? deps.memoryWhen(ctx.task_id)
          : null;

      if (!sup && when !== "supervisor_only") {
        return { decision: "allow", evidence: [] };
      }

      const prefix = sup?.steer_prefix ?? "GUARD:";
      const parts: string[] = [];

      if (sup?.causal_recall && deps.recallCausal && ctx.task_id) {
        try {
          const rows = deps.recallCausal(ctx.task_id).slice(0, 5);
          if (rows.length > 0) {
            parts.push(
              "Causal lessons:",
              ...rows.map((r) => {
                const body =
                  r.because?.trim() ||
                  `${r.action} → ${r.outcome}`;
                const pol = r.policy ? `[${r.policy}] ` : "";
                return `- ${pol}${body} (c=${r.confidence.toFixed(2)})`;
              }),
            );
          }
        } catch {
          /* ignore */
        }
      }

      const injectMemory =
        Boolean(sup?.memory_refresh) || when === "supervisor_only";

      if (injectMemory && deps.recallMemory && ctx.task_id) {
        try {
          const mem = deps.recallMemory(ctx.task_id);
          if (mem && mem.trim()) {
            parts.push("MemoryContext:", mem);
          } else if (sup?.memory_refresh) {
            parts.push(
              "Refresh working memory against Goal Spine before acting.",
            );
          }
        } catch {
          if (sup?.memory_refresh) {
            parts.push(
              "Refresh working memory against Goal Spine before acting.",
            );
          }
        }
      }

      if (parts.length === 0) {
        return { decision: "allow", evidence: ["supervisor:noop"] };
      }

      return {
        decision: "steer",
        reason: "supervisor attach",
        steer_message: `${prefix}\n${parts.join("\n")}`,
        evidence: ["supervisor:steer"],
      };
    },
  };
}
