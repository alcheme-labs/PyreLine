import { describe, expect, it } from "vitest";
import type {
  CallableAgentEntry,
  EvidenceContract,
  LoopSpec,
} from "@xinhuo/contracts";
import { mergeChildEvidenceContract } from "../../src/compiler/child-evidence.js";
import { validateSubagentNodes } from "../../src/compiler/validate-subagent.js";

const childRef = {
  package_id: "child.pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:child",
};

const catalogEntry: CallableAgentEntry = {
  package_id: "child.pkg",
  exact_package_version: "1.0.0",
  display_name: "Child",
  purpose: "code",
  input_schema: {},
  output_schema: {},
  evidence_schema: {},
  required_capabilities: {
    version: 1,
    allow_tools: [],
    fs_read: [],
    fs_write: [],
    shell: "deny",
    network: "deny",
  },
  default_budget: { max_tokens: 100 },
  package_content_hash: "sha256:child",
};

function parentEvidence(
  requirements: EvidenceContract["requirements"],
): EvidenceContract {
  return {
    contract_id: "parent",
    requirements,
    contract_hash: "sha256:parent",
  };
}

function baseSpec(over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">): LoopSpec {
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

function validSubagentNode(node_id = "sa") {
  return {
    node_id,
    type_ref: { type_id: "subagent", contract_version: "1" },
    config: {
      child_agent_package_ref: childRef,
      goal_input_port: "goal",
      payload_input_ports: ["payload"],
      artifact_input_ports: ["artifacts"],
      delegated_scope_request: { workspace: "repo" },
      budget_request: { max_tokens: 50 },
      mode: "await",
    },
    policy_overrides: { recovery: "human_confirm" },
  };
}

function bindingEdges(nodeId: string) {
  return [
    {
      edge_id: "in",
      transition: {
        source_node: "start",
        source_terminal_status: "completed",
        target_node: nodeId,
        kind: "success" as const,
        priority: 0,
      },
      bindings: [
        {
          source: { node_id: "start", output_port: "g" },
          target: { node_id: nodeId, input_port: "goal" },
          mapping: {},
          merge_policy: "single" as const,
        },
        {
          source: { node_id: "start", output_port: "p" },
          target: { node_id: nodeId, input_port: "payload" },
          mapping: {},
          merge_policy: "collect" as const,
        },
        {
          source: { node_id: "start", output_port: "a" },
          target: { node_id: nodeId, input_port: "artifacts" },
          mapping: {},
          merge_policy: "collect" as const,
        },
      ],
    },
    {
      edge_id: "out",
      transition: {
        source_node: nodeId,
        source_terminal_status: "completed",
        target_node: "end",
        kind: "success" as const,
        priority: 0,
      },
      bindings: [
        {
          source: { node_id: nodeId, output_port: "result" },
          target: { node_id: "end", input_port: "in" },
          mapping: {},
          merge_policy: "single" as const,
        },
      ],
    },
    {
      edge_id: "err",
      transition: {
        source_node: nodeId,
        source_terminal_status: "failed",
        target_node: "end",
        kind: "error" as const,
        priority: 0,
      },
      bindings: [
        {
          source: { node_id: nodeId, output_port: "error" },
          target: { node_id: "end", input_port: "err" },
          mapping: {},
          merge_policy: "single" as const,
        },
      ],
    },
  ];
}

describe("mergeChildEvidenceContract", () => {
  it("throws when evidence type intersection is empty (R-41)", () => {
    const parent = parentEvidence([
      {
        requirement_id: "r1",
        description: "d",
        evidence_type: "diff",
        required: true,
        mandatory_for_descendants: true,
        min_count: 1,
      },
    ]);
    expect(() =>
      mergeChildEvidenceContract(parent, {
        requirements: [
          {
            requirement_id: "r1",
            description: "d",
            evidence_type: "test_pass",
            required: true,
            mandatory_for_descendants: false,
            min_count: 1,
          },
        ],
      }),
    ).toThrow(/intersection|empty|evidence/i);
  });

  it("stable hash for same merge inputs (R-41)", () => {
    const parent = parentEvidence([
      {
        requirement_id: "r1",
        description: "d",
        evidence_type: "diff",
        required: true,
        mandatory_for_descendants: true,
        min_count: 1,
      },
    ]);
    const schema = {
      requirements: [
        {
          requirement_id: "r1",
          description: "d",
          evidence_type: "diff",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ],
    };
    const a = mergeChildEvidenceContract(parent, schema);
    const b = mergeChildEvidenceContract(parent, schema);
    expect(a.hash).toBe(b.hash);
    expect(a.contract.contract_hash).toBe(a.hash);
  });
});

describe("validateSubagentNodes", () => {
  it("fails missing bindings (R-40)", () => {
    const s = baseSpec({
      nodes: [validSubagentNode()],
      edges: [],
    });
    const issues = validateSubagentNodes(s, [catalogEntry]);
    expect(issues.some((i) => i.code === "subagent_binding_missing")).toBe(true);
  });

  it("fails catalog miss / floating version (R-31)", () => {
    const node = validSubagentNode();
    node.config.child_agent_package_ref = {
      ...childRef,
      exact_version: "9.9.9",
    };
    const s = baseSpec({
      nodes: [
        {
          node_id: "start",
          type_ref: { type_id: "condition", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        node,
        {
          node_id: "end",
          type_ref: { type_id: "condition", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: bindingEdges("sa"),
    });
    const issues = validateSubagentNodes(s, [catalogEntry]);
    expect(issues.some((i) => i.code === "catalog_miss")).toBe(true);
  });

  it("passes exact catalog match with required bindings", () => {
    const s = baseSpec({
      nodes: [
        {
          node_id: "start",
          type_ref: { type_id: "condition", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        validSubagentNode(),
        {
          node_id: "end",
          type_ref: { type_id: "condition", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      edges: bindingEdges("sa"),
    });
    expect(validateSubagentNodes(s, [catalogEntry])).toEqual([]);
  });
});
