import { describe, it, expect } from "vitest";
import type { LoopSpec } from "@xinhuo/contracts";
import {
  loopSpecToFlow,
  flowToLoopSpec,
} from "../../src/canvas/loopspec-flow";

function sampleSpec(): LoopSpec {
  return {
    loopspec_id: "ls-1",
    version: "1.0.0",
    status: "draft",
    input_schema: { goal: "string" },
    output_schema: { result: "string" },
    state_schema: { scratch: "object" },
    nodes: [
      {
        node_id: "n1",
        type_ref: { type_id: "model.tool_loop", contract_version: "1" },
        config: { a: 1 },
        policy_overrides: {},
        label: "Model",
        position: { x: 10, y: 20 },
        ui: { width: 260, height: 160 },
      },
      {
        node_id: "n2",
        type_ref: { type_id: "ledger", contract_version: "1" },
        config: {},
        policy_overrides: { x: true },
        label: "Ledger",
        position: { x: 240, y: 20 },
      },
    ],
    edges: [
      {
        edge_id: "e1",
        transition: {
          source_node: "n1",
          source_terminal_status: "completed",
          target_node: "n2",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "n1", output_port: "completion_proposal" },
            target: { node_id: "n2", input_port: "proposal" },
            mapping: {},
            merge_policy: "single",
          },
        ],
      },
    ],
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
  };
}

describe("loopspec <-> flow", () => {
  it("round-trips losslessly", () => {
    const spec = sampleSpec();
    const { nodes, edges } = loopSpecToFlow(spec);
    const back = flowToLoopSpec(spec, nodes, edges);
    expect(back).toEqual(spec);
  });

  it("only moving position keeps graph structure", () => {
    const spec = sampleSpec();
    const { nodes, edges } = loopSpecToFlow(spec);
    nodes[0].position = { x: 999, y: 999 };
    const back = flowToLoopSpec(spec, nodes, edges);
    expect(back.nodes[0].position).toEqual({ x: 999, y: 999 });
    expect(back.nodes.map((n) => n.node_id)).toEqual(["n1", "n2"]);
    expect(back.edges).toEqual(spec.edges);
    // structure (type/config/edges) unchanged
    expect(back.nodes[0].type_ref).toEqual(spec.nodes[0].type_ref);
    expect(back.nodes[0].config).toEqual(spec.nodes[0].config);
  });
});
