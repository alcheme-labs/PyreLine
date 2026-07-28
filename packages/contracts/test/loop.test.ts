import { describe, expect, it } from "vitest";
import {
  PortContractSchema,
  NodeTypeContractSchema,
  NodeInstanceSchema,
  ControlTransitionSchema,
  DataBindingSchema,
  EdgeContractSchema,
  DataEnvelopeSchema,
  LoopSpecSchema,
  SubagentNodeConfigSchema,
} from "../src/loop.js";

const port = {
  name: "in",
  schema_ref: "s1",
  required: true,
  cardinality: "single" as const,
  sensitivity: "public" as const,
  delivery: "value" as const,
};

describe("PortContractSchema", () => {
  it("accepts valid port", () => {
    expect(PortContractSchema.parse(port).name).toBe("in");
  });
  it("rejects bad cardinality", () => {
    expect(() => PortContractSchema.parse({ ...port, cardinality: "many" })).toThrow();
  });
});

describe("NodeTypeContractSchema", () => {
  const valid = {
    type_id: "ModelNode",
    contract_version: "1",
    config_schema: {},
    input_ports: [port],
    output_ports: [],
    state_access: { read: [], write: [] },
    capability_requirements: [],
    effect_profile: "pure" as const,
    lifecycle: {
      can_suspend: true,
      can_resume: true,
      can_cancel: true,
      can_compensate: false,
    },
    error_codes: [],
    ui_manifest: {},
  };
  it("accepts valid node type", () => {
    expect(NodeTypeContractSchema.parse(valid).type_id).toBe("ModelNode");
  });
  it("rejects bad effect_profile", () => {
    expect(() =>
      NodeTypeContractSchema.parse({ ...valid, effect_profile: "side_effect" }),
    ).toThrow();
  });
});

describe("NodeInstanceSchema", () => {
  const valid = {
    node_id: "n1",
    type_ref: { type_id: "ModelNode", contract_version: "1" },
    config: {},
    policy_overrides: {},
  };
  it("accepts valid instance", () => {
    expect(NodeInstanceSchema.parse(valid).node_id).toBe("n1");
  });
  it("rejects missing type_ref", () => {
    expect(() =>
      NodeInstanceSchema.parse({ node_id: "n1", config: {}, policy_overrides: {} }),
    ).toThrow();
  });
});

describe("ControlTransitionSchema", () => {
  const valid = {
    source_node: "a",
    source_terminal_status: "completed",
    target_node: "b",
    kind: "success" as const,
    priority: 0,
  };
  it("accepts valid transition", () => {
    expect(ControlTransitionSchema.parse(valid).kind).toBe("success");
  });
  it("rejects bad kind", () => {
    expect(() => ControlTransitionSchema.parse({ ...valid, kind: "retry" })).toThrow();
  });
});

describe("DataBindingSchema", () => {
  const valid = {
    source: { node_id: "a", output_port: "out" },
    target: { node_id: "b", input_port: "in" },
    mapping: {},
    merge_policy: "single" as const,
  };
  it("accepts valid binding", () => {
    expect(DataBindingSchema.parse(valid).merge_policy).toBe("single");
  });
  it("rejects bad merge_policy", () => {
    expect(() =>
      DataBindingSchema.parse({ ...valid, merge_policy: "last_write" }),
    ).toThrow();
  });
});

describe("EdgeContractSchema", () => {
  const valid = {
    edge_id: "e1",
    transition: {
      source_node: "a",
      source_terminal_status: "completed",
      target_node: "b",
      kind: "success" as const,
      priority: 0,
    },
    bindings: [],
  };
  it("accepts valid edge", () => {
    expect(EdgeContractSchema.parse(valid).edge_id).toBe("e1");
  });
  it("rejects missing transition", () => {
    expect(() => EdgeContractSchema.parse({ edge_id: "e1", bindings: [] })).toThrow();
  });
});

describe("DataEnvelopeSchema", () => {
  const base = {
    envelope_id: "env1",
    schema_ref: "s1",
    schema_version: "1",
    producer: { run_id: "r1", node_id: "n1", execution_id: "x1" },
    target_binding_ref: "b1",
    sequence: 0,
    content_hash: "sha256:aa",
    provenance: [],
    goal_spine_version: 1,
    created_at: 1,
    sensitivity: "public" as const,
  };
  it("accepts payload only", () => {
    expect(DataEnvelopeSchema.parse({ ...base, payload: { ok: true } }).payload).toEqual({
      ok: true,
    });
  });
  it("accepts artifact_ref only", () => {
    expect(
      DataEnvelopeSchema.parse({ ...base, artifact_ref: "art_1" }).artifact_ref,
    ).toBe("art_1");
  });
  it("rejects both payload and artifact_ref", () => {
    expect(() =>
      DataEnvelopeSchema.parse({ ...base, payload: 1, artifact_ref: "a" }),
    ).toThrow();
  });
  it("rejects neither payload nor artifact_ref", () => {
    expect(() => DataEnvelopeSchema.parse(base)).toThrow();
  });
});

describe("LoopSpecSchema", () => {
  const valid = {
    loopspec_id: "ls1",
    version: "1",
    status: "draft" as const,
    input_schema: {},
    output_schema: {},
    state_schema: {},
    nodes: [],
    edges: [],
    policy_requirements: {},
    error_routes: [],
    test_cases: [],
  };
  it("accepts valid loopspec", () => {
    expect(LoopSpecSchema.parse(valid).status).toBe("draft");
  });
  it("rejects bad status", () => {
    expect(() => LoopSpecSchema.parse({ ...valid, status: "running" })).toThrow();
  });
});

describe("SubagentNodeConfigSchema", () => {
  const valid = {
    child_agent_package_ref: {
      package_id: "pkg",
      exact_version: "1.0.0",
      content_hash: "sha256:x",
    },
    goal_input_port: "goal",
    payload_input_ports: [],
    artifact_input_ports: [],
    delegated_scope_request: {},
    budget_request: {},
    mode: "await" as const,
  };
  it("accepts valid config", () => {
    expect(SubagentNodeConfigSchema.parse(valid).mode).toBe("await");
  });
  it("rejects non-await mode", () => {
    expect(() => SubagentNodeConfigSchema.parse({ ...valid, mode: "async" })).toThrow();
  });
});
