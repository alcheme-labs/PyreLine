import type {
  ControlTransition,
  ExecutionPlan,
  NodeResult,
} from "@xinhuo/contracts";
import {
  computeBranchClosure,
  readyWhenProducersSettled,
} from "./branch-closure.js";
import { resolveErrorRoute } from "./error-policy.js";
import type { GraphRuntimeState, NodeStatus } from "./types.js";

export type { GraphRuntimeState, NodeStatus } from "./types.js";

function allNodeIds(plan: ExecutionPlan): string[] {
  const ids = new Set<string>();
  for (const n of plan.resolved_node_instances) ids.add(n.node_id);
  for (const t of plan.transition_table) {
    ids.add(t.source_node);
    ids.add(t.target_node);
  }
  for (const id of plan.entry_nodes) ids.add(id);
  for (const id of plan.terminal_nodes) ids.add(id);
  return [...ids].sort();
}

function predecessors(plan: ExecutionPlan, nodeId: string): string[] {
  const preds = new Set<string>();
  for (const t of plan.transition_table) {
    if (t.target_node === nodeId) preds.add(t.source_node);
  }
  return [...preds];
}

function matchCondition(
  condition: Record<string, unknown> | undefined,
  result: NodeResult,
): boolean {
  if (!condition) return true;
  if (result.status !== "completed") return false;
  if (typeof condition.matched === "boolean") {
    for (const env of result.outputs) {
      const p = env.payload;
      if (
        p &&
        typeof p === "object" &&
        "matched" in p &&
        (p as { matched: unknown }).matched === condition.matched
      ) {
        return true;
      }
    }
    return false;
  }
  const payload = result.outputs[0]?.payload;
  if (!payload || typeof payload !== "object") return false;
  for (const [k, v] of Object.entries(condition)) {
    if ((payload as Record<string, unknown>)[k] !== v) return false;
  }
  return true;
}

export function createInitialGraphState(plan: ExecutionPlan): GraphRuntimeState {
  const node_status: Record<string, NodeStatus> = {};
  for (const id of allNodeIds(plan)) {
    node_status[id] = "pending";
  }
  return {
    node_status,
    active_executions: {},
    producer_skipped: [],
  };
}

export class GraphScheduler {
  constructor(private readonly plan: ExecutionPlan) {}

  initialReady(): string[] {
    const state = createInitialGraphState(this.plan);
    return this.plan.entry_nodes
      .filter((id) => readyWhenProducersSettled(this.plan, id, state))
      .sort();
  }

  seedReady(state: GraphRuntimeState): string[] {
    const ready = this.initialReady();
    for (const id of ready) {
      state.node_status[id] = "ready";
    }
    return ready;
  }

  onNodeTerminal(
    node_id: string,
    result: NodeResult,
    state: GraphRuntimeState,
  ): { activate: string[]; skip: string[] } {
    delete state.active_executions[node_id];

    if (result.status === "suspended") {
      state.node_status[node_id] = "suspended";
      return { activate: [], skip: [] };
    }

    if (result.status === "cancelled") {
      state.node_status[node_id] = "cancelled";
      return { activate: [], skip: [] };
    }

    if (result.status === "failed") {
      state.node_status[node_id] = "failed";
      const route = resolveErrorRoute(this.plan, node_id, result.error);
      if (!route) return { activate: [], skip: [] };
      return this.applyActivateSkip([route.target_node], [], state);
    }

    state.node_status[node_id] = "completed";

    const outgoing = this.plan.transition_table
      .filter(
        (t) =>
          t.source_node === node_id &&
          (t.kind === "success" || t.kind === "conditional") &&
          (t.source_terminal_status === "completed" ||
            t.source_terminal_status === "*"),
      )
      .sort((a, b) => a.priority - b.priority);

    const conditional = outgoing.filter((t) => t.kind === "conditional");
    const plain = outgoing.filter((t) => t.kind === "success");

    if (conditional.length > 0) {
      let chosen: ControlTransition | undefined;
      for (const t of conditional) {
        if (matchCondition(t.condition, result)) {
          chosen = t;
          break;
        }
      }
      if (chosen) {
        const activate = [chosen.target_node];
        const skip = computeBranchClosure(this.plan, node_id, activate);
        return this.applyActivateSkip(activate, skip, state);
      }
      if (plain.length === 0) {
        // no match: skip all conditional targets
        const skip = computeBranchClosure(
          this.plan,
          node_id,
          [],
        );
        return this.applyActivateSkip([], skip, state);
      }
    }

    return this.applyActivateSkip(
      plain.map((t) => t.target_node),
      [],
      state,
    );
  }

  private applyActivateSkip(
    activate: string[],
    skip: string[],
    state: GraphRuntimeState,
  ): { activate: string[]; skip: string[] } {
    const skipUnique = [...new Set(skip)].filter((id) => !activate.includes(id));
    for (const id of skipUnique) {
      const cur = state.node_status[id];
      if (cur === "pending" || cur === "ready" || cur === undefined) {
        state.node_status[id] = "skipped";
      }
      if (!state.producer_skipped.includes(id)) {
        state.producer_skipped.push(id);
      }
    }

    const activated: string[] = [];
    for (const id of activate) {
      if (
        state.node_status[id] === "skipped" ||
        state.node_status[id] === "completed" ||
        state.node_status[id] === "failed" ||
        state.node_status[id] === "cancelled"
      ) {
        continue;
      }
      if (readyWhenProducersSettled(this.plan, id, state)) {
        state.node_status[id] = "ready";
        activated.push(id);
      } else {
        state.node_status[id] = "pending";
      }
    }

    for (const id of allNodeIds(this.plan)) {
      if (state.node_status[id] !== "pending") continue;
      if (!readyWhenProducersSettled(this.plan, id, state)) continue;
      const preds = predecessors(this.plan, id);
      if (
        preds.length === 0 ||
        preds.some((p) => {
          const s = state.node_status[p];
          return (
            s === "completed" ||
            s === "failed" ||
            s === "skipped" ||
            s === "cancelled"
          );
        })
      ) {
        state.node_status[id] = "ready";
        if (!activated.includes(id)) activated.push(id);
      }
    }

    return { activate: activated.sort(), skip: skipUnique.sort() };
  }

  currentReady(state: GraphRuntimeState): string[] {
    return Object.entries(state.node_status)
      .filter(([, s]) => s === "ready")
      .map(([id]) => id)
      .sort();
  }

  markRunning(
    state: GraphRuntimeState,
    node_id: string,
    execution_id: string,
  ): void {
    state.node_status[node_id] = "running";
    state.active_executions[node_id] = execution_id;
  }

  isTerminal(state: GraphRuntimeState): boolean {
    const statuses = Object.values(state.node_status);
    if (statuses.length === 0) return true;
    if (
      statuses.some(
        (s) => s === "ready" || s === "running" || s === "suspended",
      )
    ) {
      return false;
    }
    for (const [id, s] of Object.entries(state.node_status)) {
      if (s !== "pending") continue;
      if (readyWhenProducersSettled(this.plan, id, state)) return false;
      const preds = predecessors(this.plan, id);
      const unsettled = preds.some((p) => {
        const ps = state.node_status[p];
        return (
          ps === "pending" ||
          ps === "ready" ||
          ps === "running" ||
          ps === "suspended"
        );
      });
      if (unsettled) return false;
    }
    return true;
  }

  runFailed(state: GraphRuntimeState): boolean {
    for (const [id, s] of Object.entries(state.node_status)) {
      if (s !== "failed") continue;
      // failed without successful error route activation leaves run failed
      const hasErrorRoute = this.plan.transition_table.some(
        (t) => t.source_node === id && t.kind === "error",
      );
      const hasFallback = typeof this.plan.fallback_targets[id] === "string";
      const hasPolicy = !!this.plan.error_policies[id];
      if (!hasErrorRoute && !hasFallback && !hasPolicy) return true;
      // if error route target also failed/not activated
      const targetReadyOrDone = Object.entries(state.node_status).some(
        ([tid, ts]) =>
          tid !== id &&
          (ts === "completed" ||
            ts === "ready" ||
            ts === "running" ||
            ts === "failed"),
      );
      if (!targetReadyOrDone && this.isTerminal(state)) return true;
    }
    return false;
  }
}
