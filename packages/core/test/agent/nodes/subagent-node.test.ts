import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal } from "../../child-run/fixtures.js";
import { createSubagentNodeAdapter } from "../../../src/agent/nodes/subagent-node.js";
import { contentHash } from "../../../src/kernel/canonical.js";
import { now } from "../../../src/kernel/ids.js";
import type { DataEnvelope, CapabilityEnvelope } from "@xinhuo/contracts";

const cap: CapabilityEnvelope = {
  version: 1,
  allow_tools: ["read"],
  deny_tools: [],
  fs_read: ["**/*"],
  fs_write: [],
  shell: "deny",
  network: "deny",
  secrets_access: "deny",
};

describe("SubagentNode adapter", () => {
  it("invokes shared ChildRunService and suspends await_child", async () => {
    const { svc, insertParentRun, outbox } = setupChildRunEnv();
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
    const result = await adapter.execute(
      {
        run_id,
        node_id: "sub",
        execution_id: "ex-sub",
        execution_plan_hash: "sha256:p",
        run_contract_version: "1",
        state_version: 0,
        lineage_epoch: control.epoch,
        fencing_token: control.fencing_token,
        capability_envelope: cap,
        capability_envelope_hash: contentHash(cap),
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
    expect(result.status).toBe("suspended");
    if (result.status === "suspended") {
      expect(result.reason).toBe("await_child");
    }
    await outbox.tick();
    const childCount = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM child_invocation WHERE parent_run_id = ?`,
      )
      .get(run_id) as { n: number };
    expect(childCount.n).toBe(1);
  });
});
