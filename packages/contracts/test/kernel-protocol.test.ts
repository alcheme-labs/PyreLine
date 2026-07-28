import { describe, expect, it } from "vitest";
import {
  EffectIntentSchema,
  EffectReceiptSchema,
  ServiceProposalSchema,
  ServiceDecisionSchema,
  ApprovalEnvelopeSchema,
  ChildInvocationIntentSchema,
  ChildResultRecordSchema,
  HandoffEnvelopeSchema,
  HookDecisionSchema,
  NodeResultSchema,
} from "../src/kernel-protocol.js";

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:a",
};

const provenance = {
  origin_type: "user_input" as const,
  origin_ref: "u1",
  produced_at: 1,
};

const envelope = {
  envelope_id: "e1",
  schema_ref: "s",
  schema_version: "1",
  payload: { x: 1 },
  producer: { run_id: "r1", node_id: "n1", execution_id: "x1" },
  target_binding_ref: "b1",
  sequence: 0,
  content_hash: "sha256:c",
  provenance: [provenance],
  goal_spine_version: 1,
  created_at: 1,
  sensitivity: "public" as const,
};

describe("EffectIntentSchema", () => {
  const valid = {
    effect_id: "ef1",
    execution_id: "x1",
    tool_call_index: 0,
    request_hash: "sha256:r",
    idempotency_key: "ik1",
    target: "shell",
    lineage_epoch: 1,
    fencing_token: "ft",
    attempt: 0,
    status: "pending" as const,
  };
  it("accepts valid intent", () => {
    expect(EffectIntentSchema.parse(valid).status).toBe("pending");
  });
  it("rejects bad status", () => {
    expect(() => EffectIntentSchema.parse({ ...valid, status: "done" })).toThrow();
  });
});

describe("EffectReceiptSchema", () => {
  const valid = {
    effect_id: "ef1",
    provider_receipt: {},
    outcome: "success" as const,
    response_hash: "sha256:r",
    settled_at: 1,
  };
  it("accepts valid receipt", () => {
    expect(EffectReceiptSchema.parse(valid).outcome).toBe("success");
  });
  it("rejects bad outcome", () => {
    expect(() => EffectReceiptSchema.parse({ ...valid, outcome: "maybe" })).toThrow();
  });
});

describe("ServiceProposalSchema", () => {
  const valid = {
    proposal_id: "p1",
    idempotency_key: "ik",
    service: "ledger" as const,
    consistency: "await_decision" as const,
    command: "complete_task",
    payload: {},
    provenance: [provenance],
    execution_id: "x1",
  };
  it("accepts valid proposal", () => {
    expect(ServiceProposalSchema.parse(valid).service).toBe("ledger");
  });
  it("rejects bad service", () => {
    expect(() => ServiceProposalSchema.parse({ ...valid, service: "git" })).toThrow();
  });
});

describe("ServiceDecisionSchema", () => {
  const valid = {
    proposal_id: "p1",
    accepted: true,
    decision_event_ref: "ev1",
  };
  it("accepts valid decision", () => {
    expect(ServiceDecisionSchema.parse(valid).accepted).toBe(true);
  });
  it("rejects missing proposal_id", () => {
    expect(() =>
      ServiceDecisionSchema.parse({ accepted: true, decision_event_ref: "ev1" }),
    ).toThrow();
  });
});

describe("ApprovalEnvelopeSchema", () => {
  const valid = {
    approval_id: "a1",
    proposal_hash: "sha256:p",
    run_id: "r1",
    node_id: "n1",
    execution_id: "x1",
    execution_plan_hash: "sha256:plan",
    run_contract_version: "1",
    lineage_epoch: 1,
    fencing_token: "ft",
    state_version: 1,
    capability_envelope_hash: "sha256:c",
    exact_parameters_hash: "sha256:p",
    expires_at: 100,
    single_use: true,
    decision: "pending" as const,
  };
  it("accepts valid approval", () => {
    expect(ApprovalEnvelopeSchema.parse(valid).decision).toBe("pending");
  });
  it("rejects bad decision", () => {
    expect(() => ApprovalEnvelopeSchema.parse({ ...valid, decision: "maybe" })).toThrow();
  });
});

describe("ChildInvocationIntentSchema", () => {
  const valid = {
    invocation_id: "inv1",
    request_hash: "sha256:r",
    source_key: "sk",
    parent_run_id: "r1",
    parent_node_id: "n1",
    parent_execution_id: "x1",
    preallocated_child_run_id: "cr1",
    child_lineage_id: "cl1",
    child_owner_run_id: "cr1",
    child_agent_package_ref: pkgRef,
    normalized_handoff_draft_ref: "hd1",
    reserved_budget: {},
    reserved_slot: 1,
    lineage_epoch: 1,
    fencing_token: "ft",
    child_effect_fence_epoch: 0,
    invocation_settlement_token_ref: "tok",
    status: "prepared" as const,
  };
  it("accepts valid invocation", () => {
    expect(ChildInvocationIntentSchema.parse(valid).status).toBe("prepared");
  });
  it("rejects bad status", () => {
    expect(() =>
      ChildInvocationIntentSchema.parse({ ...valid, status: "queued" }),
    ).toThrow();
  });
});

describe("ChildResultRecordSchema", () => {
  const valid = {
    invocation_id: "inv1",
    child_run_id: "cr1",
    child_lineage_owner_run_id: "cr1",
    terminal_status: "completed" as const,
    result_envelope_ref: "re1",
    usage_settlement: {},
    parent_delivery_status: "pending" as const,
    result_hash: "sha256:r",
  };
  it("accepts valid result", () => {
    expect(ChildResultRecordSchema.parse(valid).terminal_status).toBe("completed");
  });
  it("rejects bad terminal_status", () => {
    expect(() =>
      ChildResultRecordSchema.parse({ ...valid, terminal_status: "running" }),
    ).toThrow();
  });
});

describe("HandoffEnvelopeSchema", () => {
  const valid = {
    schema_version: "1",
    parent_run_id: "r1",
    parent_node_id: "n1",
    invocation_id: "inv1",
    child_run_id: "cr1",
    child_agent_package_ref: pkgRef,
    goal_contract_ref: "g1",
    goal_spine_version: 1,
    delegated_scope: {},
    input_envelopes: [envelope],
    artifact_refs: [],
    provenance: [provenance],
    capability_envelope_ref: "cap1",
    execution_principal_ref: "ep1",
    sandbox_profile_ref: "sp1",
    delegated_resource_tokens: [],
    resource_budget: {},
    child_evidence_contract_ref: "ce1",
    recall_policy_ref: "rp1",
    memory_baseline_snapshot_ref: "mb1",
    parent_memory_overlay_watermark: 0,
    expected_output_schema: {},
  };
  it("accepts valid handoff", () => {
    expect(HandoffEnvelopeSchema.parse(valid).child_run_id).toBe("cr1");
  });
  it("rejects missing child_run_id", () => {
    const { child_run_id: _, ...rest } = valid;
    expect(() => HandoffEnvelopeSchema.parse(rest)).toThrow();
  });
});

describe("HookDecisionSchema", () => {
  it("accepts allow", () => {
    expect(HookDecisionSchema.parse({ decision: "allow", evidence: [] }).decision).toBe(
      "allow",
    );
  });
  it("rejects bad decision", () => {
    expect(() => HookDecisionSchema.parse({ decision: "maybe", evidence: [] })).toThrow();
  });
});

describe("NodeResultSchema", () => {
  it("accepts completed", () => {
    expect(
      NodeResultSchema.parse({
        status: "completed",
        outputs: [envelope],
        state_patch: {},
        evidence: [],
        effect_receipts: [],
      }).status,
    ).toBe("completed");
  });
  it("accepts suspended", () => {
    expect(
      NodeResultSchema.parse({
        status: "suspended",
        reason: "wait",
        resume_token: "rt",
      }).status,
    ).toBe("suspended");
  });
  it("accepts failed", () => {
    expect(
      NodeResultSchema.parse({
        status: "failed",
        error: {
          code: "E",
          category: "validation",
          retryable: false,
          message: "bad",
        },
      }).status,
    ).toBe("failed");
  });
  it("accepts cancelled", () => {
    expect(
      NodeResultSchema.parse({
        status: "cancelled",
        reason: "user",
        settled_effects: [],
      }).status,
    ).toBe("cancelled");
  });
  it("rejects unknown status", () => {
    expect(() => NodeResultSchema.parse({ status: "running" })).toThrow();
  });
});
