import type { LoopSpec } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "../compiler/node-type-registry.js";
import {
  DefaultPackageTestRunner,
  type PackageTestReport,
} from "./package-test-runner.js";

export interface LoopHeuristic {
  code: string;
  node_id?: string;
  severity: "critical" | "warning";
  message: string;
}

export interface SelfCheckReport {
  test_cases: PackageTestReport;
  budget_simulation: {
    max_tool_calls_est: number;
    ceiling: number;
    over_ceiling: boolean;
  };
  loop_heuristics: LoopHeuristic[];
  passed: boolean;
}

function backEdges(spec: LoopSpec): LoopSpec["edges"] {
  // topological index by first-seen order; edge to an earlier node = back-edge
  const order = new Map<string, number>();
  spec.nodes.forEach((n, i) => order.set(n.node_id, i));
  return spec.edges.filter((e) => {
    const s = order.get(e.transition.source_node);
    const t = order.get(e.transition.target_node);
    return s !== undefined && t !== undefined && t <= s;
  });
}

/** Pre-publish loop self-check: tests + budget sim + dead-loop heuristics (D1). */
export function runSelfCheck(
  spec: LoopSpec,
  types: NodeTypeRegistry,
  opts: { suite_ref?: string; ceiling_tool_calls?: number } = {},
): SelfCheckReport {
  const runner = new DefaultPackageTestRunner(types);
  const test_cases = runner.run(spec, opts.suite_ref ?? "suite_ok");

  const ceiling = opts.ceiling_tool_calls ?? 50;
  const budget =
    (spec.policy_requirements.resource_budget as
      | { max_tool_calls?: number }
      | undefined) ?? {};
  const declared = typeof budget.max_tool_calls === "number"
    ? budget.max_tool_calls
    : undefined;
  // Estimate: each tool/model node may loop; without loop budget assume ceiling.
  const toolish = spec.nodes.filter(
    (n) =>
      n.type_ref.type_id === "tool" ||
      n.type_ref.type_id.startsWith("model."),
  ).length;
  const max_tool_calls_est = declared ?? Math.max(toolish * 10, toolish);
  const over_ceiling = max_tool_calls_est > ceiling;

  const heuristics: LoopHeuristic[] = [];

  // back-edges without a declared loop budget → potential non-terminating loop
  const backs = backEdges(spec);
  if (backs.length > 0 && declared === undefined) {
    for (const e of backs) {
      heuristics.push({
        code: "loop_without_budget",
        node_id: e.transition.source_node,
        severity: "critical",
        message: `back-edge ${e.edge_id} without resource_budget.max_tool_calls`,
      });
    }
  }

  // condition self-loop that can never change (eq with constant on same path)
  for (const e of spec.edges) {
    if (e.transition.source_node === e.transition.target_node) {
      heuristics.push({
        code: "self_loop",
        node_id: e.transition.source_node,
        severity: "critical",
        message: `node ${e.transition.source_node} routes to itself`,
      });
    }
  }

  // unreachable terminal: no node without outgoing success/conditional edge
  const sources = new Set(spec.edges.map((e) => e.transition.source_node));
  const hasTerminal =
    spec.nodes.length === 0 ||
    spec.nodes.some((n) => !sources.has(n.node_id));
  if (!hasTerminal) {
    heuristics.push({
      code: "no_terminal",
      severity: "critical",
      message: "no terminal node reachable (every node has an outgoing edge)",
    });
  }

  const passed =
    test_cases.passed &&
    !over_ceiling &&
    !heuristics.some((h) => h.severity === "critical");

  return {
    test_cases,
    budget_simulation: { max_tool_calls_est, ceiling, over_ceiling },
    loop_heuristics: heuristics,
    passed,
  };
}
