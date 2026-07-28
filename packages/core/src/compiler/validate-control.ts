import type { LoopSpec } from "@xinhuo/contracts";
import type { ValidationIssue } from "./validate-schema.js";

export interface ControlLimits {
  max_nodes: number;
  max_depth: number;
  require_loop_budget: boolean;
}

const DEFAULTS: ControlLimits = {
  max_nodes: 64,
  max_depth: 16,
  require_loop_budget: true,
};

function hasLoopBudget(spec: LoopSpec): boolean {
  const rb = spec.policy_requirements.resource_budget;
  return rb !== undefined && rb !== null;
}

/** Success-edge adjacency (kind=success|conditional). */
function successAdj(spec: LoopSpec): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const n of spec.nodes) m.set(n.node_id, []);
  for (const e of spec.edges) {
    const t = e.transition;
    if (t.kind === "success" || t.kind === "conditional") {
      const list = m.get(t.source_node) ?? [];
      list.push(t.target_node);
      m.set(t.source_node, list);
    }
  }
  return m;
}

function detectBackEdge(spec: LoopSpec): boolean {
  const adj = successAdj(spec);
  const WHITE = 0,
    GRAY = 1,
    BLACK = 2;
  const color = new Map<string, number>();
  for (const id of adj.keys()) color.set(id, WHITE);
  let found = false;
  function dfs(u: string): void {
    color.set(u, GRAY);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? WHITE;
      if (c === GRAY) found = true;
      else if (c === WHITE) dfs(v);
    }
    color.set(u, BLACK);
  }
  for (const id of adj.keys()) {
    if (color.get(id) === WHITE) dfs(id);
  }
  return found;
}

function longestSuccessPath(spec: LoopSpec): number {
  const adj = successAdj(spec);
  const memo = new Map<string, number>();
  function dfs(u: string, stack: Set<string>): number {
    if (stack.has(u)) return 0;
    const hit = memo.get(u);
    if (hit !== undefined) return hit;
    stack.add(u);
    let best = 1;
    for (const v of adj.get(u) ?? []) {
      best = Math.max(best, 1 + dfs(v, stack));
    }
    stack.delete(u);
    memo.set(u, best);
    return best;
  }
  let max = 0;
  for (const id of adj.keys()) {
    max = Math.max(max, dfs(id, new Set()));
  }
  return max;
}

export function validateControlFlow(
  spec: LoopSpec,
  limits?: Partial<ControlLimits>,
): ValidationIssue[] {
  const lim = { ...DEFAULTS, ...limits };
  const issues: ValidationIssue[] = [];
  const ids = new Set(spec.nodes.map((n) => n.node_id));

  if (spec.nodes.length > lim.max_nodes) {
    issues.push({
      code: "too_many_nodes",
      path: "nodes",
      message: `node count ${spec.nodes.length} > max_nodes ${lim.max_nodes}`,
    });
  }

  const targets = new Set(spec.edges.map((e) => e.transition.target_node));
  const starts = spec.nodes.filter((n) => !targets.has(n.node_id)).map((n) => n.node_id);

  // reachability from starts via any edge kind
  const allAdj = new Map<string, string[]>();
  for (const n of spec.nodes) allAdj.set(n.node_id, []);
  for (const e of spec.edges) {
    const t = e.transition;
    if (!ids.has(t.source_node) || !ids.has(t.target_node)) {
      issues.push({
        code: "unknown_node",
        path: `edges.${e.edge_id}`,
        message: `edge references unknown node`,
      });
      continue;
    }
    const list = allAdj.get(t.source_node);
    if (list) list.push(t.target_node);
  }
  const reachable = new Set<string>();
  const q = [...starts];
  for (const s of starts) reachable.add(s);
  while (q.length) {
    const u = q.pop()!;
    for (const v of allAdj.get(u) ?? []) {
      if (!reachable.has(v)) {
        reachable.add(v);
        q.push(v);
      }
    }
  }
  for (const n of spec.nodes) {
    if (!reachable.has(n.node_id)) {
      issues.push({
        code: "unreachable_node",
        path: `nodes.${n.node_id}`,
        message: `node unreachable from start set`,
      });
    }
  }

  // conditional overlap: same source, kind=conditional, missing distinct priority
  const condBySource = new Map<string, { edge_id: string; priority: number }[]>();
  for (const e of spec.edges) {
    if (e.transition.kind !== "conditional") continue;
    const list = condBySource.get(e.transition.source_node) ?? [];
    list.push({ edge_id: e.edge_id, priority: e.transition.priority });
    condBySource.set(e.transition.source_node, list);
  }
  for (const [src, list] of condBySource) {
    if (list.length < 2) continue;
    const prios = list.map((x) => x.priority);
    if (new Set(prios).size !== prios.length) {
      issues.push({
        code: "conditional_priority_overlap",
        path: `nodes.${src}`,
        message: "conditional edges share priority; use distinct priority",
      });
    }
  }

  // error self-loop without budget
  for (const e of spec.edges) {
    const t = e.transition;
    if (
      t.kind === "error" &&
      t.source_node === t.target_node &&
      !hasLoopBudget(spec)
    ) {
      issues.push({
        code: "error_self_loop_no_budget",
        path: `edges.${e.edge_id}`,
        message: "error self-loop requires resource_budget",
      });
    }
  }

  if (detectBackEdge(spec) && lim.require_loop_budget && !hasLoopBudget(spec)) {
    issues.push({
      code: "loop_without_budget",
      path: "policy_requirements.resource_budget",
      message: "back-edge present but resource_budget missing",
    });
  }

  const depth = longestSuccessPath(spec);
  if (depth > lim.max_depth) {
    issues.push({
      code: "max_depth_exceeded",
      path: "edges",
      message: `longest success path ${depth} > max_depth ${lim.max_depth}`,
    });
  }

  return issues;
}
