import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal } from "../child-run/fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";
import { settleChildResultCas } from "../../src/child-run/settle.js";
import { contentHash } from "../../src/kernel/canonical.js";

/**
 * Crash kill-point recovery assertions (R-26/R-32) without process.exit:
 * each case seeds the post-crash durable state and re-runs the idempotent path.
 */
describe("child crash recovery kill points (R-26)", () => {
  it("after_child_intent_before_dispatch: outbox redelivery creates one child (R-26)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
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
    // crash before outbox consume — pending dispatch_child remains
    expect(store.getByInvocation(out.invocation_id)?.status).toBe("prepared");
    await outbox.tick();
    await outbox.tick();
    const n = svc.db
      .prepare(`SELECT COUNT(*) AS n FROM run_meta WHERE run_id = ?`)
      .get(out.child_run_id) as { n: number };
    expect(n.n).toBe(1);
  });

  it("after_child_created_before_dispatcher_return: CAS finds same child", async () => {
    const { svc, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex1",
      source_key: "tool_call:tc2",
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
    // simulate redispatch
    await svc.dispatchChild({
      invocation_id: out.invocation_id,
      child_run_id: out.child_run_id,
      source: "dynamic_tool",
      parent_run_id: run_id,
    });
    const n = svc.db
      .prepare(`SELECT COUNT(*) AS n FROM run_meta WHERE run_id = ?`)
      .get(out.child_run_id) as { n: number };
    expect(n.n).toBe(1);
  });

  it("after_child_result_before_parent_wake: wake once", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex1",
      source_key: "tool_call:tc3",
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
    settleChildResultCas(svc.db, {
      invocation_id: out.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env",
      usage: {},
      owner_run_id: out.child_run_id,
    });
    await outbox.tick();
    await outbox.tick();
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "delivered",
    );
    const obs = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_event WHERE type='tool_observation' AND run_id=?`,
      )
      .get(run_id) as { n: number };
    expect(obs.n).toBe(1);
  });

  it("after_credential_issue_before_receipt: reuse same principal (R-32)", async () => {
    const { principals, insertParentRun } = setupChildRunEnv();
    insertParentRun();
    const parent = {
      version: 1,
      allow_tools: ["read"],
      deny_tools: [] as string[],
      fs_read: ["**/*"],
      fs_write: [] as string[],
      shell: "deny" as const,
      network: "deny" as const,
      secrets_access: "deny" as const,
    };
    const input = {
      child_run_id: "cr-cred",
      capability_hash: contentHash(parent),
      parent_envelope: parent,
      delegated_scope: {},
      mode: "trusted_local" as const,
      fencing_token: "ft",
      child_effect_fence_epoch: 0,
    };
    const a = principals.issueIdempotent(input);
    // crash after issue before receipt is covered by issueIdempotent writing pending then receipt;
    // re-issue must reuse
    const b = principals.issueIdempotent(input);
    expect(a.principal_id).toBe(b.principal_id);
    expect(a.resource_tokens[0]?.token_id).toBe(b.resource_tokens[0]?.token_id);
  });
});
