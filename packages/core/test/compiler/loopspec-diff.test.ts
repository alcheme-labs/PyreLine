import { describe, expect, it } from "vitest";
import type { LoopSpec } from "@xinhuo/contracts";
import { diffLoopSpec } from "../../src/compiler/loopspec-diff.js";

function spec(): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: {},
    output_schema: {},
    state_schema: {},
    nodes: [
      {
        node_id: "n1",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: { expression: { op: "exists", path: "a" } },
        policy_overrides: {},
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    policy_requirements: {},
    error_routes: [],
    test_cases: [],
  };
}

describe("diffLoopSpec", () => {
  it("empty diff for identical (ignoring position)", () => {
    const a = spec();
    const b = spec();
    b.nodes[0].position = { x: 99, y: 99 };
    expect(diffLoopSpec(a, b)).toEqual({
      nodes: { added: [], removed: [], changed: [] },
      edges: { added: [], removed: [], changed: [] },
      config: [],
    });
  });

  it("added / removed node", () => {
    const a = spec();
    const b = spec();
    b.nodes.push({
      node_id: "n2",
      type_ref: { type_id: "condition", contract_version: "1" },
      config: {},
      policy_overrides: {},
    });
    const d = diffLoopSpec(a, b);
    expect(d.nodes.added).toEqual(["n2"]);
    expect(diffLoopSpec(b, a).nodes.removed).toEqual(["n2"]);
  });

  it("config change reported per path", () => {
    const a = spec();
    const b = spec();
    b.nodes[0].config = { expression: { op: "exists", path: "z" } };
    const d = diffLoopSpec(a, b);
    expect(d.nodes.changed).toEqual(["n1"]);
    expect(d.config[0].path).toBe("config.expression");
  });
});
