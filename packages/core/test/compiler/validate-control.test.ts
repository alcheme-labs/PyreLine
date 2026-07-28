import { describe, expect, it } from "vitest";
import type { LoopSpec } from "@xinhuo/contracts";
import { validateControlFlow } from "../../src/compiler/validate-control.js";

function spec(over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: {},
    output_schema: {},
    state_schema: {},
    policy_requirements: {},
    error_routes: [],
    test_cases: [],
    ...over,
  };
}

function node(id: string) {
  return {
    node_id: id,
    type_ref: { type_id: "condition", contract_version: "1" },
    config: {},
    policy_overrides: {},
  };
}

describe("validateControlFlow", () => {
  it("flags unreachable nodes", () => {
    const s = spec({
      nodes: [node("a"), node("orphan")],
      edges: [],
    });
    // both are starts (no targets) — both reachable as starts
    expect(validateControlFlow(s).some((i) => i.code === "unreachable_node")).toBe(
      false,
    );
    const s2 = spec({
      nodes: [node("a"), node("b"), node("orphan")],
      edges: [
        {
          edge_id: "e1",
          transition: {
            source_node: "a",
            source_terminal_status: "completed",
            target_node: "b",
            kind: "success",
            priority: 0,
          },
          bindings: [],
        },
        {
          edge_id: "e2",
          transition: {
            source_node: "orphan",
            source_terminal_status: "completed",
            target_node: "orphan",
            kind: "success",
            priority: 0,
          },
          bindings: [],
        },
      ],
    });
    // orphan has self-edge so it's a target → not a start; not reachable from a
    const issues = validateControlFlow(s2);
    expect(issues.some((i) => i.code === "unreachable_node" && i.path.includes("orphan"))).toBe(
      true,
    );
  });

  it("requires loop budget on back-edge", () => {
    const s = spec({
      nodes: [node("start"), node("a"), node("b")],
      edges: [
        {
          edge_id: "e0",
          transition: {
            source_node: "start",
            source_terminal_status: "completed",
            target_node: "a",
            kind: "success",
            priority: 0,
          },
          bindings: [],
        },
        {
          edge_id: "e1",
          transition: {
            source_node: "a",
            source_terminal_status: "completed",
            target_node: "b",
            kind: "success",
            priority: 0,
          },
          bindings: [],
        },
        {
          edge_id: "e2",
          transition: {
            source_node: "b",
            source_terminal_status: "completed",
            target_node: "a",
            kind: "success",
            priority: 0,
          },
          bindings: [],
        },
      ],
    });
    expect(validateControlFlow(s).some((i) => i.code === "loop_without_budget")).toBe(
      true,
    );
    const ok = {
      ...s,
      policy_requirements: { resource_budget: { tokens: 1 } },
    };
    expect(validateControlFlow(ok).some((i) => i.code === "loop_without_budget")).toBe(
      false,
    );
  });

  it("rejects conditional edges with overlapping priority", () => {
    const s = spec({
      nodes: [node("a"), node("b"), node("c")],
      edges: [
        {
          edge_id: "e1",
          transition: {
            source_node: "a",
            source_terminal_status: "completed",
            target_node: "b",
            kind: "conditional",
            priority: 1,
            condition: { eq: true },
          },
          bindings: [],
        },
        {
          edge_id: "e2",
          transition: {
            source_node: "a",
            source_terminal_status: "completed",
            target_node: "c",
            kind: "conditional",
            priority: 1,
            condition: { eq: false },
          },
          bindings: [],
        },
      ],
    });
    expect(
      validateControlFlow(s).some((i) => i.code === "conditional_priority_overlap"),
    ).toBe(true);
  });
});
