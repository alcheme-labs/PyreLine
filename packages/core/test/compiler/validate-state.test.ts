import { describe, expect, it } from "vitest";
import type { LoopSpec, NodeTypeContract } from "@xinhuo/contracts";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { validateStateAccess } from "../../src/compiler/validate-state.js";

function writer(type_id: string, write: string[]): NodeTypeContract {
  return {
    type_id,
    contract_version: "1",
    config_schema: {},
    input_ports: [],
    output_ports: [],
    state_access: { read: [], write },
    capability_requirements: [],
    effect_profile: "idempotent_write",
    lifecycle: {
      can_suspend: false,
      can_resume: false,
      can_cancel: true,
      can_compensate: false,
    },
    error_codes: [],
    ui_manifest: {},
  };
}

function spec(over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: {},
    output_schema: {},
    state_schema: { shared: {} },
    policy_requirements: {},
    error_routes: [],
    test_cases: [],
    ...over,
  };
}

describe("validateStateAccess", () => {
  it("fails parallel writers without merge_policy (R-6)", () => {
    const reg = new NodeTypeRegistry();
    reg.register(writer("w.a", ["shared"]));
    reg.register(writer("w.b", ["shared"]));
    const s = spec({
      nodes: [
        {
          node_id: "a",
          type_ref: { type_id: "w.a", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "b",
          type_ref: { type_id: "w.b", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    expect(validateStateAccess(s, reg).some((i) => i.code === "parallel_write_no_merge")).toBe(
      true,
    );
  });

  it("passes parallel writers with reject_conflict merge_policy", () => {
    const reg = new NodeTypeRegistry();
    reg.register(writer("w.a", ["shared"]));
    reg.register(writer("w.b", ["shared"]));
    const s = spec({
      nodes: [
        {
          node_id: "a",
          type_ref: { type_id: "w.a", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "b",
          type_ref: { type_id: "w.b", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "sink",
          type_ref: { type_id: "w.a", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [
        {
          edge_id: "e1",
          transition: {
            source_node: "a",
            source_terminal_status: "completed",
            target_node: "sink",
            kind: "success",
            priority: 0,
          },
          bindings: [
            {
              source: { node_id: "a", output_port: "x" },
              target: { node_id: "sink", input_port: "y" },
              target_state_path: "shared",
              mapping: {},
              merge_policy: "reject_conflict",
            },
          ],
        },
        {
          edge_id: "e2",
          transition: {
            source_node: "b",
            source_terminal_status: "completed",
            target_node: "sink",
            kind: "success",
            priority: 0,
          },
          bindings: [
            {
              source: { node_id: "b", output_port: "x" },
              target: { node_id: "sink", input_port: "y" },
              target_state_path: "shared",
              mapping: {},
              merge_policy: "reject_conflict",
            },
          ],
        },
      ],
    });
    expect(validateStateAccess(s, reg).some((i) => i.code === "parallel_write_no_merge")).toBe(
      false,
    );
  });
});
