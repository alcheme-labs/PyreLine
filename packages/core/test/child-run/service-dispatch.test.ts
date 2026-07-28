import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal } from "./fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";

describe("ChildRunService dispatch", () => {
  it("invoke prepares intent + dispatch_child outbox; dispatch creates one child", async () => {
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
      delegated_scope_request: { fs: true },
      budget_request: { max_tool_calls: 3 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    expect(store.getByInvocation(out.invocation_id)?.status).toBe("prepared");
    const pending = svc.db
      .prepare(`SELECT kind FROM outbox WHERE status='pending'`)
      .all() as Array<{ kind: string }>;
    expect(pending.some((p) => p.kind === "dispatch_child")).toBe(true);

    await outbox.tick();
    const intent = store.getByInvocation(out.invocation_id)!;
    expect(["dispatchable", "running"]).toContain(intent.status);
    const child = svc.db
      .prepare(`SELECT run_id FROM run_meta WHERE run_id = ?`)
      .get(out.child_run_id) as { run_id: string } | undefined;
    expect(child?.run_id).toBe(out.child_run_id);

    // idempotent redispatch
    await outbox.tick();
    const children = svc.db
      .prepare(`SELECT COUNT(*) AS n FROM run_meta WHERE run_id = ?`)
      .get(out.child_run_id) as { n: number };
    expect(children.n).toBe(1);
  });

  it("replay same invocation_id returns existing child", async () => {
    const { svc, insertParentRun } = setupChildRunEnv();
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
    const a = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    const meta = svc.db
      .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
      .get(run_id) as { state_version: number };
    const b = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: meta.state_version,
    });
    expect(b.invocation_id).toBe(a.invocation_id);
    expect(b.child_run_id).toBe(a.child_run_id);
  });
});
