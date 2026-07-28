import type {
  AgentPackageRef,
  CallableAgentEntry,
  DataEnvelope,
  GoalContract,
  HandoffEnvelope,
  ResourceBudget,
  RunContract,
} from "@xinhuo/contracts";
import type { ErrorEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { mergeChildEvidenceContract } from "../compiler/child-evidence.js";

export type ChildRunSource = "dynamic_tool" | "explicit_node";

export interface ChildRunRequest {
  source: ChildRunSource;
  parent_run_id: string;
  parent_node_id: string;
  parent_execution_id: string;
  source_key: string;
  child_agent_package_ref: AgentPackageRef;
  goal: GoalContract;
  input_envelopes: DataEnvelope[];
  artifact_refs: string[];
  delegated_scope_request: Record<string, unknown>;
  budget_request: ResourceBudget;
  mode: "await";
}

export type HandoffDraft = Omit<
  HandoffEnvelope,
  | "child_run_id"
  | "capability_envelope_ref"
  | "execution_principal_ref"
  | "sandbox_profile_ref"
  | "delegated_resource_tokens"
> & {
  /** Full delegated goal (objective/constraints) for child RunContract. */
  goal_snapshot?: GoalContract;
};

export function computeInvocationId(input: {
  parent_run_id: string;
  parent_node_id: string;
  source_key: string;
}): string {
  return contentHash({
    parent_run_id: input.parent_run_id,
    parent_node_id: input.parent_node_id,
    source_key: input.source_key,
  });
}

function throwEnvelope(env: ErrorEnvelope): never {
  throw Object.assign(new Error(env.message), env);
}

function refsEqual(a: AgentPackageRef, b: AgentPackageRef): boolean {
  return (
    a.package_id === b.package_id &&
    a.exact_version === b.exact_version &&
    a.content_hash === b.content_hash
  );
}

function scopeAllowed(
  request: Record<string, unknown>,
  allowed: string[],
): boolean {
  const keys = Object.keys(request);
  if (keys.length === 0) return true;
  for (const k of keys) {
    if (!allowed.includes(k) && !allowed.includes("*")) return false;
  }
  return true;
}

export function normalizeChildRunRequest(
  req: ChildRunRequest,
  parent: RunContract,
  catalog: CallableAgentEntry[],
  existing?: { invocation_id: string; request_hash: string } | null,
): {
  invocation_id: string;
  request_hash: string;
  handoff_draft: HandoffDraft;
  child_evidence_contract_ref: string;
  catalog_entry: CallableAgentEntry;
} {
  const policy = parent.agent_invocation_policy;
  if (!policy.enabled) {
    throwEnvelope({
      code: "invocation_disabled",
      category: "permission",
      retryable: false,
      message: "agent_invocation_policy.enabled=false",
      evidence: [],
    });
  }

  if (req.mode !== "await" || !policy.invocation_mode_allowlist.includes("await")) {
    throwEnvelope({
      code: "mode_not_allowed",
      category: "validation",
      retryable: false,
      message: `mode ${req.mode} not in allowlist`,
      evidence: [],
    });
  }

  const inCatalog = catalog.find(
    (e) =>
      e.package_id === req.child_agent_package_ref.package_id &&
      e.exact_package_version === req.child_agent_package_ref.exact_version &&
      e.package_content_hash === req.child_agent_package_ref.content_hash,
  );
  if (!inCatalog) {
    throwEnvelope({
      code: "package_not_in_catalog",
      category: "permission",
      retryable: false,
      message: "AgentPackageRef not in callable_agent_catalog",
      evidence: [],
    });
  }

  const allowed = policy.allowed_package_versions.some((r) =>
    refsEqual(r, req.child_agent_package_ref),
  );
  if (!allowed) {
    throwEnvelope({
      code: "package_not_allowed",
      category: "permission",
      retryable: false,
      message: "AgentPackageRef not in allowed_package_versions (R-31)",
      evidence: [],
    });
  }

  if (!scopeAllowed(req.delegated_scope_request, policy.allowed_delegated_scopes)) {
    throwEnvelope({
      code: "scope_not_allowed",
      category: "permission",
      retryable: false,
      message: "delegated_scope_request exceeds allowed_delegated_scopes",
      evidence: [],
    });
  }

  const { contract, hash: evidenceHash } = mergeChildEvidenceContract(
    parent.evidence_contract,
    inCatalog.evidence_schema,
  );

  const request_hash = contentHash({
    source: req.source,
    source_key: req.source_key,
    child_agent_package_ref: req.child_agent_package_ref,
    goal: req.goal,
    input_envelopes: req.input_envelopes.map((e) => e.content_hash),
    artifact_refs: req.artifact_refs,
    delegated_scope_request: req.delegated_scope_request,
    budget_request: req.budget_request,
    mode: req.mode,
    evidence_hash: evidenceHash,
  });

  const invocation_id = computeInvocationId({
    parent_run_id: req.parent_run_id,
    parent_node_id: req.parent_node_id,
    source_key: req.source_key,
  });

  if (existing && existing.invocation_id === invocation_id) {
    if (existing.request_hash !== request_hash) {
      throwEnvelope({
        code: "invocation_replay_conflict",
        category: "conflict",
        retryable: false,
        message: "same invocation_id with different request_hash",
        evidence: [invocation_id],
      });
    }
  }

  const handoff_draft: HandoffDraft = {
    schema_version: "1",
    parent_run_id: req.parent_run_id,
    parent_node_id: req.parent_node_id,
    invocation_id,
    child_agent_package_ref: req.child_agent_package_ref,
    goal_contract_ref: req.goal.goal_id,
    goal_spine_version: req.goal.goal_spine_version,
    goal_snapshot: req.goal,
    delegated_scope: req.delegated_scope_request,
    input_envelopes: req.input_envelopes,
    artifact_refs: req.artifact_refs,
    provenance: [],
    resource_budget: req.budget_request,
    child_evidence_contract_ref: `evidence:${evidenceHash}`,
    recall_policy_ref: "parent",
    memory_baseline_snapshot_ref: parent.memory_baseline_snapshot_ref,
    parent_memory_overlay_watermark: parent.run_memory_overlay_watermark,
    expected_output_schema: inCatalog.output_schema,
  };

  void contract;
  return {
    invocation_id,
    request_hash,
    handoff_draft,
    child_evidence_contract_ref: `evidence:${evidenceHash}`,
    catalog_entry: inCatalog,
  };
}
