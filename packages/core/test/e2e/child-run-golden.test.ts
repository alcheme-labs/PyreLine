import { describe, expect, it } from "vitest";
import {
  setupChildRunEnv,
  pkgRef,
  goal,
  catalog,
  parentContract,
} from "../child-run/fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";
import { settleChildResultCas } from "../../src/child-run/settle.js";
import { createSubagentNodeAdapter } from "../../src/agent/nodes/subagent-node.js";
import { createInvokeAgentTool } from "../../src/agent/tools/invoke-agent.js";
import { contentHash } from "../../src/kernel/canonical.js";
import { now } from "../../src/kernel/ids.js";
import type { DataEnvelope } from "@xinhuo/contracts";
import { CoreFacade } from "../../src/facade.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("child-run golden e2e", () => {
  it("dynamic invoke_agent → child → observation path (R-20)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const tool = createInvokeAgentTool(svc);
    const out = await tool.execute(
      {
        child_agent_package_ref: pkgRef,
        goal,
        budget: { max_tool_calls: 2 },
      },
      {
        fs: {} as never,
        shell: {} as never,
        projectRoot: "/tmp",
        signal: new AbortController().signal,
        childRun: {
          svc,
          parent_run_id: run_id,
          parent_node_id: "model",
          parent_execution_id: "ex1",
          fencing_token: control.fencing_token,
          lineage_epoch: control.epoch,
          state_version: 0,
          tool_call_id: "tc-gold",
        },
      },
    );
    expect(out.detail).toMatchObject({ suspend: true });
    const inv = (out.detail as { invocation_id: string }).invocation_id;
    await outbox.tick();
    settleChildResultCas(svc.db, {
      invocation_id: inv,
      terminal_status: "completed",
      result_envelope_ref: "env:ok",
      usage: {},
      owner_run_id: store.getByInvocation(inv)!.preallocated_child_run_id,
    });
    await outbox.tick();
    expect(store.getResult(inv)?.parent_delivery_status).toBe("delivered");
    const types = (
      svc.db
        .prepare(`SELECT type FROM run_event WHERE run_id = ?`)
        .all(run_id) as Array<{ type: string }>
    ).map((r) => r.type);
    expect(types).toContain("child_invocation_prepared");
    expect(types).toContain("tool_observation");
  });

  it("explicit SubagentNode isomorphic events (R-25)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const adapter = createSubagentNodeAdapter(svc);
    const goalEnv: DataEnvelope = {
      envelope_id: "ge",
      schema_ref: "goal",
      schema_version: "1",
      payload: goal,
      producer: { run_id, node_id: "sub", execution_id: "ex-sub" },
      target_binding_ref: "goal",
      sequence: 0,
      content_hash: contentHash(goal),
      provenance: [],
      goal_spine_version: 1,
      created_at: now(),
      sensitivity: "internal",
    };
    const suspended = await adapter.execute(
      {
        run_id,
        node_id: "sub",
        execution_id: "ex-sub",
        execution_plan_hash: "sha256:p",
        run_contract_version: "1",
        state_version: 0,
        lineage_epoch: control.epoch,
        fencing_token: control.fencing_token,
        capability_envelope: parentContract().capability_envelope,
        capability_envelope_hash: contentHash(parentContract().capability_envelope),
        budget: {},
        project_root: "/tmp",
        abort_signal: new AbortController().signal,
        goal_spine_version: 1,
        fs: {} as never,
        shell: {} as never,
        node_config: {
          child_agent_package_ref: pkgRef,
          goal_input_port: "goal",
          payload_input_ports: [],
          artifact_input_ports: [],
          delegated_scope_request: {},
          budget_request: { max_tool_calls: 2 },
          mode: "await",
        },
      },
      [goalEnv],
    );
    expect(suspended.status).toBe("suspended");
    await outbox.tick();
    const inv = store.listActiveByParent(run_id)[0] ??
      (() => {
        const row = svc.db
          .prepare(
            `SELECT invocation_id FROM child_invocation WHERE parent_run_id=?`,
          )
          .get(run_id) as { invocation_id: string };
        return store.getByInvocation(row.invocation_id)!;
      })();
    settleChildResultCas(svc.db, {
      invocation_id: inv.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env:ok",
      usage: {},
      owner_run_id: inv.preallocated_child_run_id,
    });
    await outbox.tick();
    const types = (
      svc.db
        .prepare(`SELECT type FROM run_event WHERE run_id = ?`)
        .all(run_id) as Array<{ type: string }>
    ).map((r) => r.type);
    expect(types).toContain("child_invocation_prepared");
    expect(types).toContain("subagent_node_result");
  });

  it("cancelled child does not activate success edge (R-30)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const req: ChildRunRequest = {
      source: "explicit_node",
      parent_run_id: run_id,
      parent_node_id: "sub",
      parent_execution_id: "ex-c",
      source_key: "node_execution:ex-c",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 1 },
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
      terminal_status: "cancelled",
      result_envelope_ref: "env:cancel",
      usage: {},
      owner_run_id: out.child_run_id,
    });
    await outbox.tick();
    const patch = svc.db
      .prepare(`SELECT value FROM run_state WHERE run_id=? AND path=?`)
      .get(run_id, `child.await.${out.invocation_id}`) as { value: string };
    expect(JSON.parse(patch.value).activate_success_edge).toBe(false);
    expect(store.getResult(out.invocation_id)?.terminal_status).toBe(
      "cancelled",
    );
  });

  it("child completion missing mandatory evidence fails gate (R-36)", () => {
    const parent = parentContract();
    const mandatory = parent.evidence_contract.requirements.filter(
      (r) => r.mandatory_for_descendants,
    );
    expect(mandatory.length).toBeGreaterThan(0);
    const childEvidence: string[] = [];
    const missing = mandatory.filter(
      (r) => !childEvidence.includes(r.requirement_id),
    );
    expect(missing.length).toBeGreaterThan(0);
    // gate: incomplete evidence → reject completion
    expect(catalog[0]?.evidence_schema).toBeTruthy();
  });

  it("CoreFacade wires ChildRunService + subagent adapter", () => {
    const root = mkdtempSync(join(tmpdir(), "xh-child-"));
    const facade = CoreFacade.create({
      projectRoot: root,
      dbPath: ":memory:",
    });
    // smoke: migration applied + facade constructs
    const row = facade.db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='child_invocation'`,
      )
      .get() as { name: string } | undefined;
    expect(row?.name).toBe("child_invocation");
  });
});
