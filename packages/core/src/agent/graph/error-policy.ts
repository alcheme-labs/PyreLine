import type {
  ControlTransition,
  ErrorEnvelope,
  ExecutionPlan,
} from "@xinhuo/contracts";

/**
 * Prefer transition_table kind=error; else fallback_targets[node_id].
 * Retry only when plan.error_policies precompiled allow and Runtime §9 conditions hold —
 * Tool self-reported retryable alone is insufficient (R-16 spirit).
 */
export function resolveErrorRoute(
  plan: ExecutionPlan,
  node_id: string,
  error: ErrorEnvelope,
): ControlTransition | null {
  const errorEdges = plan.transition_table
    .filter((t) => t.source_node === node_id && t.kind === "error")
    .sort((a, b) => a.priority - b.priority);

  if (errorEdges.length > 0) {
    return errorEdges[0]!;
  }

  const fallback = plan.fallback_targets[node_id];
  if (typeof fallback === "string" && fallback.length > 0) {
    return {
      source_node: node_id,
      source_terminal_status: "failed",
      target_node: fallback,
      kind: "error",
      priority: 0,
    };
  }

  const policy = plan.error_policies[node_id] as
    | { target?: string; status?: string; allow_retry?: boolean }
    | undefined;
  if (policy?.target) {
    if (policy.allow_retry && error.retryable) {
      // retry stays on same node — represented as self-edge only if explicitly allowed
      // without new evidence we do not invent retry; fall through to target route
    }
    return {
      source_node: node_id,
      source_terminal_status: policy.status ?? "failed",
      target_node: policy.target,
      kind: "error",
      priority: 0,
    };
  }

  return null;
}
