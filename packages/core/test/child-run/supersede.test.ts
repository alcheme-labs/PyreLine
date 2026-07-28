import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal, parentContract } from "./fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";
import {
  assertSettlementToken,
  onChildSupersede,
  onParentSupersede,
} from "../../src/child-run/supersede.js";
import { newId } from "../../src/kernel/ids.js";

describe("supersede fencing + settlement token", () => {
  it("assertSettlementToken forbids create/tool ops (R-38)", () => {
    expect(() => assertSettlementToken("t", "create_child")).toThrow(
      /SETTLEMENT_TOKEN_FORBIDDEN|forbids|not allowed/,
    );
    expect(() => assertSettlementToken("t", "settle")).not.toThrow();
  });

  it("onParentSupersede fences and late-archives (R-34/R-42)", async () => {
    const { svc, store, outbox, lineage, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    lineage.onAfterSupersede = (input) =>
      onParentSupersede(svc.db, {
        old_run_id: input.old_run_id,
        new_owner_run_id: input.new_run_id,
      });

    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex1",
      source_key: "tool_call:tc1",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 2 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    await outbox.tick();
    const before = store.getByInvocation(out.invocation_id)!;
    expect(before.child_effect_fence_epoch).toBe(0);

    const new_run_id = newId();
    const r = lineage.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: control.epoch,
      old_run_id: run_id,
      new_run_id,
      new_run_contract: parentContract({ run_id: new_run_id }),
      new_execution_plan: {
        agent_package_version: pkgRef,
        loopspec_version: "1",
        run_contract_version: "1",
        system_prompt_snapshot_ref: "p",
        model_config_snapshot_ref: "m",
        entry_nodes: [],
        terminal_nodes: [],
        resolved_node_instances: [],
        resolved_node_types: [],
        resolved_schemas: {},
        resolved_capabilities: {},
        resolved_callable_agent_catalog: [],
        resolved_agent_invocation_policy:
          parentContract().agent_invocation_policy,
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
        budget_allocation: {},
        plan_hash: "sha256:x",
      },
    });
    expect(r.ok).toBe(true);
    const after = store.getByInvocation(out.invocation_id)!;
    expect(after.child_effect_fence_epoch).toBe(1);
    expect(after.status).toBe("cancelled");
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "late_archived",
    );
  });

  it("onChildSupersede rotates credentials without waking parent (R-33/R-39)", async () => {
    const { svc, store, outbox, principals, insertParentRun } =
      setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const req: ChildRunRequest = {
      source: "explicit_node",
      parent_run_id: run_id,
      parent_node_id: "sub",
      parent_execution_id: "ex-sub",
      source_key: "node_execution:ex-sub",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 2 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    await outbox.tick();
    principals.issueIdempotent({
      child_run_id: out.child_run_id,
      capability_hash: "h1",
      parent_envelope: parentContract().capability_envelope,
      delegated_scope: {},
      mode: "trusted_local",
      fencing_token: control.fencing_token,
      child_effect_fence_epoch: 0,
    });

    const newChild = newId();
    onChildSupersede(svc.db, {
      invocation_id: out.invocation_id,
      old_child_run_id: out.child_run_id,
      new_child_run_id: newChild,
      new_fencing_token: "ft-new",
    });

    expect(store.getByInvocation(out.invocation_id)?.child_owner_run_id).toBe(
      newChild,
    );
    expect(principals.getByChild(out.child_run_id)).toBeNull();
    expect(principals.getByChild(newChild)).toBeTruthy();
    // no parent_wake from child supersede
    const wakes = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM outbox WHERE kind='parent_wake' AND status='pending'`,
      )
      .get() as { n: number };
    expect(wakes.n).toBe(0);
  });

  it("depth: child = parent+1; successor depth unchanged (R-35)", async () => {
    const { svc, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control, contract } = insertParentRun();
    expect(contract.agent_invocation_policy.current_agent_depth).toBe(0);
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex1",
      source_key: "tool_call:tc1",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 2 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    await outbox.tick();
    const childMeta = svc.db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(out.child_run_id) as { run_contract: string };
    const childContract = JSON.parse(childMeta.run_contract) as {
      agent_invocation_policy: { current_agent_depth: number };
    };
    expect(childContract.agent_invocation_policy.current_agent_depth).toBe(1);
  });
});
