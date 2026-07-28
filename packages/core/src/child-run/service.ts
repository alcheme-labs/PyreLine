import type Database from "better-sqlite3";
import type {
  ChildInvocationIntent,
  ExecutionPlan,
  GoalContract,
  HandoffEnvelope,
  LoopSpec,
  ResourceBudget,
  RunContract,
} from "@xinhuo/contracts";
import { compileExecutionPlan } from "../compiler/compile.js";
import { registerBuiltinNodeTypes } from "../compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../compiler/node-type-registry.js";
import { contentHash } from "../kernel/canonical.js";
import { crashPoint } from "../kernel/crash-point.js";
import { newId, now } from "../kernel/ids.js";
import { StateTransaction } from "../kernel/state-transaction.js";
import type { OutboxHandler } from "../kernel/outbox.js";
import type { HookPipeline } from "../agent/hooks.js";
import type { RunExecutor } from "../agent/run-executor.js";
import type { AgentPackageRegistry } from "../package/registry.js";
import type { OutboxDispatcher } from "../kernel/outbox.js";
import { ChildBudgetGuard } from "./budget.js";
import {
  normalizeChildRunRequest,
  type ChildRunRequest,
} from "./normalize.js";
import { PrincipalIssuer, type SandboxMode } from "./principal.js";
import { ChildRunStore } from "./store.js";
import { settleDispatchFailureCas } from "./settle.js";

export interface ChildRunServiceDeps {
  db: Database.Database;
  store: ChildRunStore;
  budget: ChildBudgetGuard;
  principals: PrincipalIssuer;
  registry: AgentPackageRegistry;
  runs: RunExecutor;
  outbox: OutboxDispatcher;
  hooks: HookPipeline;
}

export class ChildRunService {
  constructor(private readonly deps: ChildRunServiceDeps) {}

  get store(): ChildRunStore {
    return this.deps.store;
  }

  get budget(): ChildBudgetGuard {
    return this.deps.budget;
  }

  get principals(): PrincipalIssuer {
    return this.deps.principals;
  }

  get db(): Database.Database {
    return this.deps.db;
  }

  get hooks(): HookPipeline {
    return this.deps.hooks;
  }

  get runs(): RunExecutor {
    return this.deps.runs;
  }

  /** Two entrypoints share this API (R-25). */
  async invoke(
    req: ChildRunRequest,
    parentTx: {
      run_id: string;
      fencing_token: string;
      lineage_epoch: number;
      state_version: number;
    },
  ): Promise<{ invocation_id: string; child_run_id: string }> {
    const parentMeta = this.deps.db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(parentTx.run_id) as { run_contract: string } | undefined;
    if (!parentMeta) {
      throw Object.assign(new Error(`parent run missing: ${parentTx.run_id}`), {
        code: "PARENT_RUN_MISSING",
        category: "validation",
        retryable: false,
        message: `parent run missing: ${parentTx.run_id}`,
        evidence: [],
      });
    }
    const parent = JSON.parse(parentMeta.run_contract) as RunContract;
    const catalog = parent.callable_agent_catalog_snapshot;
    const provisionalId = contentHash({
      parent_run_id: req.parent_run_id,
      parent_node_id: req.parent_node_id,
      source_key: req.source_key,
    });
    const existing = this.deps.store.getByInvocation(provisionalId);

    const normalized = normalizeChildRunRequest(
      req,
      parent,
      catalog,
      existing
        ? {
            invocation_id: existing.invocation_id,
            request_hash: existing.request_hash,
          }
        : null,
    );

    if (existing && existing.request_hash === normalized.request_hash) {
      return {
        invocation_id: existing.invocation_id,
        child_run_id: existing.preallocated_child_run_id,
      };
    }

    const before = await this.deps.hooks.dispatch("before_child_invocation", {
      run_id: req.parent_run_id,
      node_id: req.parent_node_id,
      execution_id: req.parent_execution_id,
      request_hash: normalized.request_hash,
      scope: req.source,
    });
    if (before.decision === "block" || before.decision === "ask") {
      throw Object.assign(
        new Error(before.reason ?? "before_child_invocation blocked"),
        {
          code: "CHILD_INVOCATION_BLOCKED",
          category: "permission",
          retryable: false,
          message: before.reason ?? "blocked",
          evidence: before.evidence,
        },
      );
    }

    const child_run_id = newId();
    const child_lineage_id = newId();
    const settlement_token_ref = `settle:${normalized.invocation_id}`;
    const draft_ref = `handoff:${normalized.invocation_id}`;

    const reserved = this.deps.budget.reserveCas({
      parent_run_id: req.parent_run_id,
      invocation_id: normalized.invocation_id,
      policy: parent.agent_invocation_policy,
      request: req.budget_request,
      current_depth: parent.agent_invocation_policy.current_agent_depth,
    });
    if (!reserved.ok) {
      throw Object.assign(new Error(reserved.code), {
        code: reserved.code,
        category: "budget",
        retryable: false,
        message: reserved.code,
        evidence: [],
      });
    }

    this.deps.store.putHandoffDraft(draft_ref, normalized.handoff_draft);
    this.deps.store.putSettlementToken(
      settlement_token_ref,
      normalized.invocation_id,
    );

    const intent: ChildInvocationIntent = {
      invocation_id: normalized.invocation_id,
      request_hash: normalized.request_hash,
      source_key: req.source_key,
      parent_run_id: req.parent_run_id,
      parent_node_id: req.parent_node_id,
      parent_execution_id: req.parent_execution_id,
      preallocated_child_run_id: child_run_id,
      child_lineage_id,
      child_owner_run_id: child_run_id,
      child_agent_package_ref: req.child_agent_package_ref,
      normalized_handoff_draft_ref: draft_ref,
      reserved_budget: reserved.reserved,
      reserved_slot: reserved.slot,
      lineage_epoch: parentTx.lineage_epoch,
      fencing_token: parentTx.fencing_token,
      child_effect_fence_epoch: 0,
      invocation_settlement_token_ref: settlement_token_ref,
      status: "prepared",
    };

    const tx = new StateTransaction(this.deps.db, {
      run_id: parentTx.run_id,
      expected_state_version: parentTx.state_version,
      expected_lineage_epoch: parentTx.lineage_epoch,
      fencing_token: parentTx.fencing_token,
    });
    tx.stageStatePatch(`child.await.${normalized.invocation_id}`, {
      status: "await_child",
      child_run_id,
      source: req.source,
      source_key: req.source_key,
    });
    tx.stageEvent({
      run_id: req.parent_run_id,
      node_id: req.parent_node_id,
      execution_id: req.parent_execution_id,
      type: "child_invocation_prepared",
      payload: {
        invocation_id: normalized.invocation_id,
        child_run_id,
        source: req.source,
      },
    });
    tx.stageOutboxProposal(
      "dispatch_child",
      `dispatch_child:${normalized.invocation_id}`,
      {
        invocation_id: normalized.invocation_id,
        child_run_id,
        source: req.source,
        parent_run_id: req.parent_run_id,
      },
    );
    tx.stageRunStatus("suspended");

    try {
      this.deps.db.transaction(() => {
        this.deps.store.insertIntent(intent);
        const cas = tx.commitCas();
        if (!cas.ok) {
          throw Object.assign(new Error(cas.reason), {
            code: cas.reason,
            category: "conflict",
            retryable: true,
            message: cas.reason,
            evidence: [],
          });
        }
      })();
    } catch (err) {
      this.deps.budget.releaseOnFailure(normalized.invocation_id);
      throw err;
    }

    crashPoint("after_child_intent_before_dispatch");

    return {
      invocation_id: normalized.invocation_id,
      child_run_id,
    };
  }

  async dispatchChild(payload: {
    invocation_id: string;
    child_run_id: string;
    source: string;
    parent_run_id: string;
    mode?: SandboxMode;
  }): Promise<unknown> {
    const intent = this.deps.store.getByInvocation(payload.invocation_id);
    if (!intent) {
      return { skipped: true, reason: "missing_intent" };
    }
    if (intent.status === "running" || intent.status === "settled") {
      return {
        skipped: true,
        reason: "already_dispatched",
        child_run_id: intent.preallocated_child_run_id,
      };
    }
    if (intent.status === "cancelled") {
      return { skipped: true, reason: "cancelled" };
    }

    const bound = this.deps.store.bindPreallocated(
      payload.invocation_id,
      intent.preallocated_child_run_id,
    );
    if (!bound) {
      return { skipped: true, reason: "bind_failed" };
    }

    const parentMeta = this.deps.db
      .prepare(
        `SELECT run_contract, execution_plan FROM run_meta WHERE run_id = ?`,
      )
      .get(intent.parent_run_id) as
      | { run_contract: string; execution_plan: string }
      | undefined;
    if (!parentMeta) {
      settleDispatchFailureCas(this.deps.db, {
        invocation_id: intent.invocation_id,
        error_code: "PARENT_MISSING",
        message: "parent run missing at dispatch",
      });
      return { failed: true };
    }
    const parent = JSON.parse(parentMeta.run_contract) as RunContract;
    const draft = this.deps.store.getHandoffDraft(
      intent.normalized_handoff_draft_ref,
    ) as Record<string, unknown> | null;

    const mode: SandboxMode = payload.mode ?? "trusted_local";
    let principal;
    try {
      principal = this.deps.principals.issueIdempotent({
        child_run_id: intent.preallocated_child_run_id,
        capability_hash: contentHash(parent.capability_envelope),
        parent_envelope: parent.capability_envelope,
        delegated_scope:
          (draft?.delegated_scope as Record<string, unknown>) ?? {},
        mode,
        fencing_token: intent.fencing_token,
        child_effect_fence_epoch: intent.child_effect_fence_epoch,
      });
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code: string }).code)
          : "PRINCIPAL_ISSUE_FAILED";
      settleDispatchFailureCas(this.deps.db, {
        invocation_id: intent.invocation_id,
        error_code: code,
        message: err instanceof Error ? err.message : String(err),
      });
      return { failed: true, code };
    }

    const handoff: HandoffEnvelope = {
      ...(draft as Omit<
        HandoffEnvelope,
        | "child_run_id"
        | "capability_envelope_ref"
        | "execution_principal_ref"
        | "sandbox_profile_ref"
        | "delegated_resource_tokens"
      >),
      child_run_id: intent.preallocated_child_run_id,
      capability_envelope_ref: `cap:${contentHash(principal.capability_envelope)}`,
      execution_principal_ref: principal.principal_id,
      sandbox_profile_ref: principal.isolation_hint,
      delegated_resource_tokens: principal.resource_tokens.map(
        (t) => t.token_id,
      ),
    };

    this.deps.store.putHandoffDraft(
      `${intent.normalized_handoff_draft_ref}:final`,
      handoff,
    );

    if (
      !this.deps.store.casStatus(intent.invocation_id, "prepared", "dispatchable")
    ) {
      const cur = this.deps.store.getByInvocation(intent.invocation_id);
      if (cur?.status !== "dispatchable" && cur?.status !== "running") {
        return { skipped: true, reason: "status_race", status: cur?.status };
      }
    }

    const goalSnapshot =
      (draft?.goal_snapshot as GoalContract | undefined) ?? undefined;
    const childContract = buildChildRunContract(
      parent,
      intent,
      principal.capability_envelope,
      handoff,
      goalSnapshot,
    );
    let childPlan: ExecutionPlan;
    try {
      childPlan = buildChildExecutionPlan(
        parent,
        intent,
        childContract,
        this.deps.registry,
      );
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code: string }).code)
          : "CHILD_PACKAGE_COMPILE_FAILED";
      settleDispatchFailureCas(this.deps.db, {
        invocation_id: intent.invocation_id,
        error_code: code,
        message: err instanceof Error ? err.message : String(err),
      });
      return { failed: true, code };
    }

    const existingChild = this.deps.db
      .prepare(`SELECT run_id FROM run_meta WHERE run_id = ?`)
      .get(intent.preallocated_child_run_id) as { run_id: string } | undefined;

    if (!existingChild) {
      this.createPreallocatedChildRun({
        child_run_id: intent.preallocated_child_run_id,
        child_lineage_id: intent.child_lineage_id,
        contract: childContract,
        plan: childPlan,
      });
    }

    crashPoint("after_child_created_before_dispatcher_return");

    this.deps.store.casStatus(intent.invocation_id, "dispatchable", "running");

    void this.deps.runs.start(intent.preallocated_child_run_id).catch(() => {
      /* failure settled by run path / tests */
    });

    return {
      ok: true,
      child_run_id: intent.preallocated_child_run_id,
      invocation_id: intent.invocation_id,
    };
  }

  private createPreallocatedChildRun(input: {
    child_run_id: string;
    child_lineage_id: string;
    contract: RunContract;
    plan: ExecutionPlan;
  }): void {
    const ts = now();
    this.deps.db
      .prepare(
        `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, lease_expires_at, fencing_token)
         VALUES (?, 1, ?, 0, ?)`,
      )
      .run(input.child_lineage_id, input.child_run_id, newId());

    const contract: RunContract = {
      ...input.contract,
      run_id: input.child_run_id,
      run_contract_id: `rc-${input.child_run_id}`,
    };
    this.deps.db
      .prepare(
        `INSERT INTO run_meta (
          run_id, lineage_id, status, run_contract, execution_plan,
          state_version, created_at, updated_at
        ) VALUES (?, ?, 'created', ?, ?, 0, ?, ?)`,
      )
      .run(
        input.child_run_id,
        input.child_lineage_id,
        JSON.stringify(contract),
        JSON.stringify(input.plan),
        ts,
        ts,
      );
  }
}

export function childDispatchHandler(svc: ChildRunService): OutboxHandler {
  return async (payload) => {
    const p = payload as {
      invocation_id: string;
      child_run_id: string;
      source: string;
      parent_run_id: string;
      mode?: SandboxMode;
    };
    return svc.dispatchChild(p);
  };
}

function buildChildRunContract(
  parent: RunContract,
  intent: ChildInvocationIntent,
  capability: RunContract["capability_envelope"],
  handoff: HandoffEnvelope,
  goalSnapshot?: GoalContract,
): RunContract {
  const goal: GoalContract = goalSnapshot
    ? { ...goalSnapshot }
    : {
        ...parent.goal_contract,
        goal_id: String(handoff.goal_contract_ref),
        goal_spine_version: handoff.goal_spine_version,
        objective: parent.goal_contract.objective,
      };
  return {
    ...parent,
    run_contract_id: "",
    run_id: intent.preallocated_child_run_id,
    agent_package_version: intent.child_agent_package_ref,
    goal_contract: goal,
    capability_envelope: capability,
    resource_budget: intent.reserved_budget,
    agent_invocation_policy: {
      ...parent.agent_invocation_policy,
      current_agent_depth:
        parent.agent_invocation_policy.current_agent_depth + 1,
    },
    callable_agent_catalog_snapshot: parent.callable_agent_catalog_snapshot,
    evidence_contract: {
      contract_id: handoff.child_evidence_contract_ref,
      requirements: parent.evidence_contract.requirements.filter(
        (r) => r.mandatory_for_descendants,
      ),
      contract_hash: handoff.child_evidence_contract_ref,
    },
    parent_child_boundary: {
      parent_run_id: intent.parent_run_id,
      invocation_id: intent.invocation_id,
    },
  };
}

function buildChildExecutionPlan(
  parent: RunContract,
  intent: ChildInvocationIntent,
  childContract: RunContract,
  registry: AgentPackageRegistry,
): ExecutionPlan {
  const ref = intent.child_agent_package_ref;
  const pkg = registry.get(ref.package_id, ref.exact_version);
  const loopspec = registry.getLoopSpecSnapshot(
    ref.package_id,
    ref.exact_version,
  );
  if (pkg) {
    if (!loopspec || loopspec.nodes.length === 0) {
      throw Object.assign(
        new Error(
          `child package has no LoopSpec graph: ${ref.package_id}@${ref.exact_version}`,
        ),
        {
          code: "CHILD_PACKAGE_NO_LOOPSPEC",
          category: "validation",
          retryable: false,
          message: `child package has no LoopSpec graph: ${ref.package_id}@${ref.exact_version}`,
          evidence: [],
        },
      );
    }
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const compiled = compileExecutionPlan({
      spec: loopspec as LoopSpec,
      run_contract: childContract,
      package_ref: ref,
      types,
      system_prompt_snapshot_ref: pkg.system_prompt_snapshot_ref,
    });
    if (!compiled.ok) {
      throw Object.assign(new Error("child package LoopSpec compile failed"), {
        code: "CHILD_PACKAGE_COMPILE_FAILED",
        category: "validation",
        retryable: false,
        message: JSON.stringify(compiled.issues),
        evidence: [],
      });
    }
    return {
      ...compiled.plan,
      model_config_snapshot_ref: parent.model_config_snapshot_ref,
      budget_allocation: intent.reserved_budget as ResourceBudget,
      resolved_callable_agent_catalog:
        childContract.callable_agent_catalog_snapshot,
      resolved_agent_invocation_policy: childContract.agent_invocation_policy,
    };
  }
  // Unregistered fixture refs (tests) → empty plan (legacy model loop).
  return {
    agent_package_version: ref,
    loopspec_version: "1",
    run_contract_version: "1",
    system_prompt_snapshot_ref: "child",
    model_config_snapshot_ref: parent.model_config_snapshot_ref,
    entry_nodes: ["start"],
    terminal_nodes: ["end"],
    resolved_node_instances: [],
    resolved_node_types: [],
    resolved_schemas: {},
    resolved_capabilities: {},
    resolved_callable_agent_catalog:
      childContract.callable_agent_catalog_snapshot,
    resolved_agent_invocation_policy: childContract.agent_invocation_policy,
    resolved_port_bindings: [],
    resolved_mappings: {},
    transition_table: [],
    state_access_plan: {},
    concurrency_plan: {},
    checkpoint_plan: {},
    hook_pipeline: [],
    deviation_policy: {},
    error_policies: {},
    fallback_targets: {},
    budget_allocation: intent.reserved_budget as ResourceBudget,
    plan_hash: contentHash({ child: intent.preallocated_child_run_id }),
  };
}
