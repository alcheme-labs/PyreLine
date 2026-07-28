import type { ExecutionPlan } from "@xinhuo/contracts";
import type { GraphRuntimeState } from "./types.js";

function successors(plan: ExecutionPlan, nodeId: string): string[] {
  const out = new Set<string>();
  for (const t of plan.transition_table) {
    if (t.source_node === nodeId) out.add(t.target_node);
  }
  return [...out];
}

function predecessors(plan: ExecutionPlan, nodeId: string): string[] {
  const preds = new Set<string>();
  for (const t of plan.transition_table) {
    if (t.target_node === nodeId) preds.add(t.source_node);
  }
  return [...preds];
}

function reachableWithout(
  plan: ExecutionPlan,
  starts: Set<string>,
  target: string,
  blocked: Set<string>,
): boolean {
  const seen = new Set<string>();
  const q = [...starts];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur === target) return true;
    if (seen.has(cur) || blocked.has(cur)) continue;
    seen.add(cur);
    for (const n of successors(plan, cur)) {
      if (!seen.has(n) && !blocked.has(n)) q.push(n);
    }
  }
  return false;
}

/**
 * Nodes that must be marked skipped after a branch decision at `decided_source`
 * activating only `activated_targets` (R-22).
 */
export function computeBranchClosure(
  plan: ExecutionPlan,
  decided_source: string,
  activated_targets: string[],
): string[] {
  const compiled = plan.concurrency_plan?.branch_closure as
    | Record<string, string[]>
    | undefined;
  if (compiled?.[decided_source]) {
    const activated = new Set(activated_targets);
    return compiled[decided_source]
      .filter((id) => !activated.has(id))
      .sort();
  }

  const activated = new Set(activated_targets);
  const skip = new Set<string>();

  for (const t of plan.transition_table) {
    if (
      t.source_node === decided_source &&
      (t.kind === "conditional" || t.kind === "success") &&
      !activated.has(t.target_node)
    ) {
      skip.add(t.target_node);
    }
  }

  // Transitive: anything only reachable via skipped branches
  let changed = true;
  while (changed) {
    changed = false;
    const all = new Set<string>();
    for (const t of plan.transition_table) {
      all.add(t.source_node);
      all.add(t.target_node);
    }
    for (const id of all) {
      if (activated.has(id) || skip.has(id) || id === decided_source) continue;
      const preds = predecessors(plan, id);
      if (preds.length === 0) continue;
      const allPredsSkippedOrDecided = preds.every(
        (p) =>
          skip.has(p) ||
          (p === decided_source && !activated.has(id)),
      );
      const viaActive = reachableWithout(plan, activated, id, skip);
      if (allPredsSkippedOrDecided && !viaActive) {
        skip.add(id);
        changed = true;
      }
    }
  }

  return [...skip].sort();
}

/** Only wait for producers that may still activate; skipped producers do not block (R-22). */
export function readyWhenProducersSettled(
  plan: ExecutionPlan,
  target: string,
  runtime: GraphRuntimeState,
): boolean {
  const preds = predecessors(plan, target);
  if (preds.length === 0) {
    return plan.entry_nodes.includes(target);
  }
  for (const p of preds) {
    if (runtime.producer_skipped.includes(p)) continue;
    const status = runtime.node_status[p];
    if (status === "skipped") continue;
    if (
      status === "completed" ||
      status === "failed" ||
      status === "cancelled"
    ) {
      continue;
    }
    return false;
  }
  return true;
}
