import { describe, expect, it } from "vitest";
import type { LoopSpec, NodeTypeContract } from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import {
  resolveCollectionOrders,
  validatePortSchemas,
} from "../../src/compiler/validate-schema.js";

function streamType(): NodeTypeContract {
  return {
    type_id: "stream.probe",
    contract_version: "1",
    config_schema: {},
    input_ports: [
      {
        name: "in",
        schema_ref: "s",
        required: true,
        cardinality: "stream",
        sensitivity: "public",
        delivery: "value",
      },
    ],
    output_ports: [
      {
        name: "out",
        schema_ref: "s",
        required: true,
        cardinality: "stream",
        sensitivity: "public",
        delivery: "value",
      },
    ],
    state_access: { read: [], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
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

function emptySpec(over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">): LoopSpec {
  return {
    loopspec_id: "ls1",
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

describe("validatePortSchemas", () => {
  it("rejects schema_incompatible bindings", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const spec = emptySpec({
      nodes: [
        {
          node_id: "a",
          type_ref: { type_id: "condition", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "b",
          type_ref: { type_id: "tool", contract_version: "1" },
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
            target_node: "b",
            kind: "success",
            priority: 0,
          },
          bindings: [
            {
              source: { node_id: "a", output_port: "true" },
              target: { node_id: "b", input_port: "args" },
              mapping: {},
              merge_policy: "single",
            },
          ],
        },
      ],
    });
    const issues = validatePortSchemas(spec, reg);
    expect(issues.some((i) => i.code === "schema_incompatible")).toBe(true);
  });

  it("rejects missing required input", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const spec = emptySpec({
      nodes: [
        {
          node_id: "t",
          type_ref: { type_id: "tool", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    const issues = validatePortSchemas(spec, reg);
    expect(issues.some((i) => i.code === "missing_required_input")).toBe(true);
  });

  it("rejects stream cardinality (R-5)", () => {
    const reg = new NodeTypeRegistry();
    reg.register(streamType());
    const spec = emptySpec({
      nodes: [
        {
          node_id: "s",
          type_ref: { type_id: "stream.probe", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    const issues = validatePortSchemas(spec, reg);
    expect(issues.some((i) => i.code === "stream_rejected")).toBe(true);
  });

  it("assigns stable collection order without explicit ordering", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const collType: NodeTypeContract = {
      type_id: "collect.sink",
      contract_version: "1",
      config_schema: {},
      input_ports: [
        {
          name: "items",
          schema_ref: "json",
          required: true,
          cardinality: "collection",
          sensitivity: "public",
          delivery: "value",
        },
      ],
      output_ports: [],
      state_access: { read: [], write: [] },
      capability_requirements: [],
      effect_profile: "pure",
      lifecycle: {
        can_suspend: false,
        can_resume: false,
        can_cancel: true,
        can_compensate: false,
      },
      error_codes: [],
      ui_manifest: {},
    };
    const srcType: NodeTypeContract = {
      type_id: "collect.src",
      contract_version: "1",
      config_schema: {},
      input_ports: [],
      output_ports: [
        {
          name: "out",
          schema_ref: "json",
          required: true,
          cardinality: "single",
          sensitivity: "public",
          delivery: "value",
        },
      ],
      state_access: { read: [], write: [] },
      capability_requirements: [],
      effect_profile: "pure",
      lifecycle: {
        can_suspend: false,
        can_resume: false,
        can_cancel: true,
        can_compensate: false,
      },
      error_codes: [],
      ui_manifest: {},
    };
    reg.register(collType);
    reg.register(srcType);
    const spec = emptySpec({
      nodes: [
        {
          node_id: "s1",
          type_ref: { type_id: "collect.src", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "s2",
          type_ref: { type_id: "collect.src", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "c",
          type_ref: { type_id: "collect.sink", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [
        {
          edge_id: "e1",
          transition: {
            source_node: "s1",
            source_terminal_status: "completed",
            target_node: "c",
            kind: "success",
            priority: 0,
          },
          bindings: [
            {
              source: { node_id: "s1", output_port: "out" },
              target: { node_id: "c", input_port: "items" },
              mapping: {},
              merge_policy: "collect",
            },
          ],
        },
        {
          edge_id: "e2",
          transition: {
            source_node: "s2",
            source_terminal_status: "completed",
            target_node: "c",
            kind: "success",
            priority: 0,
          },
          bindings: [
            {
              source: { node_id: "s2", output_port: "out" },
              target: { node_id: "c", input_port: "items" },
              mapping: {},
              merge_policy: "collect",
            },
          ],
        },
      ],
    });
    expect(validatePortSchemas(spec, reg)).toEqual([]);
    const orders = resolveCollectionOrders(spec);
    expect(orders.get("c.items")).toEqual([0, 1000]);
    expect(resolveCollectionOrders(spec).get("c.items")).toEqual(
      resolveCollectionOrders(spec).get("c.items"),
    );
  });

  it("allows entry required port from input_schema", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const spec = emptySpec({
      input_schema: { args: {} },
      nodes: [
        {
          node_id: "t",
          type_ref: { type_id: "tool", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: [],
    });
    expect(validatePortSchemas(spec, reg)).toEqual([]);
  });
});
