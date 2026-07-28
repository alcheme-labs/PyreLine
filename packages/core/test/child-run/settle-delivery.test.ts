import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal } from "./fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";
import { settleChildResultCas } from "../../src/child-run/settle.js";
import { deliverToParent } from "../../src/child-run/delivery.js";

describe("settle + parent wake delivery", () => {
  it("settle writes result, releases budget, wakes parent once", async () => {
    const { svc, store, outbox, hooks, insertParentRun } = setupChildRunEnv();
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
    await outbox.tick();

    const ok = settleChildResultCas(svc.db, {
      invocation_id: out.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env:done",
      usage: { max_tool_calls: 1 },
      owner_run_id: out.child_run_id,
    });
    expect(ok).toBe(true);
    expect(store.getResult(out.invocation_id)?.terminal_status).toBe(
      "completed",
    );

    await outbox.tick();
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "delivered",
    );

    const obs = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_event WHERE run_id = ? AND type = 'tool_observation'`,
      )
      .get(run_id) as { n: number };
    expect(obs.n).toBe(1);

    // duplicate settle/wake
    settleChildResultCas(svc.db, {
      invocation_id: out.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env:done",
      usage: { max_tool_calls: 1 },
      owner_run_id: out.child_run_id,
    });
    await deliverToParent(
      { db: svc.db, store, hooks },
      { invocation_id: out.invocation_id, source: "dynamic_tool" },
    );
    const obs2 = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_event WHERE run_id = ? AND type = 'tool_observation'`,
      )
      .get(run_id) as { n: number };
    expect(obs2.n).toBe(1);
  });

  it("explicit_node settles SubagentNode and sets activate_success_edge", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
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
    settleChildResultCas(svc.db, {
      invocation_id: out.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env:done",
      usage: {},
      owner_run_id: out.child_run_id,
    });
    await outbox.tick();
    const settlement = svc.db
      .prepare(
        `SELECT outcome FROM execution_settlement WHERE execution_id = ?`,
      )
      .get("ex-sub") as { outcome: string } | undefined;
    expect(settlement?.outcome).toBe("completed");
    const patch = svc.db
      .prepare(
        `SELECT value FROM run_state WHERE run_id = ? AND path = ?`,
      )
      .get(run_id, `child.await.${out.invocation_id}`) as
      | { value: string }
      | undefined;
    expect(JSON.parse(patch!.value).activate_success_edge).toBe(true);
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "delivered",
    );
  });
});
