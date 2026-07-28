import type { LoopSpec, EdgeContract, NodeInstance, DataBinding } from "@xinhuo/contracts";
import type { Node, Edge } from "@xyflow/react";

export type FlowNodeData = {
  type_id: string;
  contract_version: string;
  config: Record<string, unknown>;
  policy_overrides: Record<string, unknown>;
  label?: string;
  ui?: { parent_id?: string; width?: number; height?: number };
};

export type FlowEdgeData = {
  edge: EdgeContract;
};

/** Builtin port names for default binding inference. */
export const NODE_PORTS: Record<
  string,
  { inputs: Array<{ name: string; schema_ref: string }>; outputs: Array<{ name: string; schema_ref: string }> }
> = {
  "model.completion": {
    inputs: [
      { name: "goal", schema_ref: "goal_contract" },
      { name: "context", schema_ref: "context_slice" },
    ],
    outputs: [{ name: "result", schema_ref: "model_output" }],
  },
  "model.tool_loop": {
    inputs: [
      { name: "goal", schema_ref: "goal_contract" },
      { name: "context", schema_ref: "context_slice" },
      { name: "tools", schema_ref: "tool_catalog" },
    ],
    outputs: [{ name: "completion_proposal", schema_ref: "completion_proposal" }],
  },
  tool: {
    inputs: [{ name: "args", schema_ref: "tool_args" }],
    outputs: [{ name: "observation", schema_ref: "tool_observation" }],
  },
  condition: {
    inputs: [{ name: "value", schema_ref: "json" }],
    outputs: [
      { name: "true", schema_ref: "json" },
      { name: "false", schema_ref: "json" },
    ],
  },
  ledger: {
    inputs: [{ name: "proposal", schema_ref: "completion_proposal" }],
    outputs: [{ name: "task_update", schema_ref: "ledger_task" }],
  },
  memory: {
    inputs: [{ name: "proposal", schema_ref: "memory_proposal" }],
    outputs: [{ name: "episode", schema_ref: "episode" }],
  },
  human_approval: {
    inputs: [{ name: "approval", schema_ref: "approval_envelope" }],
    outputs: [{ name: "decision", schema_ref: "approval_decision" }],
  },
  "supervisor.clarify": {
    inputs: [{ name: "goal", schema_ref: "goal_contract" }],
    outputs: [
      { name: "ready", schema_ref: "json" },
      { name: "need_input", schema_ref: "json" },
      { name: "goal", schema_ref: "goal_contract" },
    ],
  },
  "supervisor.scale": {
    inputs: [{ name: "goal", schema_ref: "goal_contract" }],
    outputs: [
      { name: "large", schema_ref: "json" },
      { name: "small", schema_ref: "json" },
      { name: "goal", schema_ref: "goal_contract" },
    ],
  },
  "supervisor.guard": {
    inputs: [],
    outputs: [],
  },
  subagent: {
    inputs: [
      { name: "goal", schema_ref: "goal_contract" },
      { name: "payload", schema_ref: "json" },
      { name: "artifacts", schema_ref: "artifact_ref" },
    ],
    outputs: [
      { name: "result", schema_ref: "child_result" },
      { name: "error", schema_ref: "error_envelope" },
    ],
  },
};

export function inferDefaultBindings(
  sourceType: string,
  targetType: string,
  sourceId: string,
  targetId: string,
): DataBinding[] {
  const outs = NODE_PORTS[sourceType]?.outputs ?? [];
  const ins = NODE_PORTS[targetType]?.inputs ?? [];
  if (outs.length === 0 || ins.length === 0) return [];
  // Prefer schema_ref match; else first→first with target schema override.
  const out = outs[0]!;
  const match = ins.find((i) => i.schema_ref === out.schema_ref) ?? ins[0]!;
  return [
    {
      source: { node_id: sourceId, output_port: out.name },
      target: { node_id: targetId, input_port: match.name },
      mapping: { schema_ref: match.schema_ref },
      merge_policy: "single",
    },
  ];
}

export function loopSpecToFlow(spec: LoopSpec): {
  nodes: Node<FlowNodeData>[];
  edges: Edge<FlowEdgeData>[];
} {
  const nodes = spec.nodes.map((n, i): Node<FlowNodeData> => {
    const isLoop = n.type_ref.type_id === "model.tool_loop";
    const w = n.ui?.width ?? (isLoop ? 260 : undefined);
    const h = n.ui?.height ?? (isLoop ? 160 : undefined);
    return {
      id: n.node_id,
      type: isLoop ? "loopFrame" : "loop",
      position: n.position ?? { x: (i % 4) * 220, y: Math.floor(i / 4) * 140 },
      style: w && h ? { width: w, height: h } : undefined,
      data: {
        type_id: n.type_ref.type_id,
        contract_version: n.type_ref.contract_version,
        config: n.config,
        policy_overrides: n.policy_overrides,
        label: n.label,
        ui: n.ui,
      },
    };
  });

  const edges = spec.edges.map((e): Edge<FlowEdgeData> => ({
    id: e.edge_id,
    source: e.transition.source_node,
    target: e.transition.target_node,
    label: e.transition.kind,
    data: { edge: e },
  }));

  return { nodes, edges };
}

export function flowToLoopSpec(
  base: LoopSpec,
  nodes: Node<FlowNodeData>[],
  edges: Edge<FlowEdgeData>[],
): LoopSpec {
  const prev = new Map(base.nodes.map((n) => [n.node_id, n]));

  const nextNodes = nodes.map((fn): NodeInstance => {
    const existing = prev.get(fn.id);
    const width =
      typeof fn.style?.width === "number"
        ? fn.style.width
        : fn.data.ui?.width;
    const height =
      typeof fn.style?.height === "number"
        ? fn.style.height
        : fn.data.ui?.height;
    const ui = {
      ...(fn.data.ui ?? {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(fn.parentId ? { parent_id: fn.parentId } : {}),
    };
    const hasUi = Object.keys(ui).length > 0;
    return {
      node_id: fn.id,
      type_ref: {
        type_id: fn.data.type_id,
        contract_version: fn.data.contract_version,
      },
      config: fn.data.config,
      policy_overrides: fn.data.policy_overrides,
      ...(fn.data.label !== undefined ? { label: fn.data.label } : {}),
      position: fn.position ?? existing?.position ?? { x: 0, y: 0 },
      ...(hasUi ? { ui } : {}),
    };
  });

  const prevEdges = new Map(base.edges.map((e) => [e.edge_id, e]));
  const typeById = new Map(nodes.map((n) => [n.id, n.data.type_id]));
  const nextEdges = edges.map((fe): EdgeContract => {
    if (fe.data?.edge) {
      // Keep bindings; sync transition endpoints if RF moved connection ends
      return {
        ...fe.data.edge,
        edge_id: fe.id,
        transition: {
          ...fe.data.edge.transition,
          source_node: fe.source,
          target_node: fe.target,
        },
      };
    }
    const existing = prevEdges.get(fe.id);
    if (existing) return existing;
    const srcType = typeById.get(fe.source) ?? "";
    const tgtType = typeById.get(fe.target) ?? "";
    return {
      edge_id: fe.id,
      transition: {
        source_node: fe.source,
        source_terminal_status: "completed",
        target_node: fe.target,
        kind: "success",
        priority: 0,
      },
      bindings: inferDefaultBindings(srcType, tgtType, fe.source, fe.target),
    };
  });

  return { ...base, nodes: nextNodes, edges: nextEdges };
}
