import { describe, expect, it } from "vitest";
import { openDb } from "../../../src/kernel/db.js";
import { migrate } from "../../../src/kernel/migrate.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ApprovalStore } from "../../../src/kernel/approval-store.js";
import { EventStore } from "../../../src/kernel/event-store.js";
import { createHumanApprovalNodeAdapter } from "../../../src/agent/nodes/human-approval-node.js";
import type { NodeExecutionContext } from "../../../src/agent/model-node.js";
import { contentHash } from "../../../src/kernel/canonical.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../../src/agent/operations.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../../migrations");

function ctx(state_version = 0): NodeExecutionContext {
  const capability = {
    version: 1,
    allow_tools: [],
    deny_tools: [] as string[],
    fs_read: [],
    fs_write: [],
    shell: "deny" as const,
    network: "deny" as const,
    secrets_access: "deny" as const,
  };
  return {
    run_id: "r1",
    node_id: "h1",
    execution_id: "x1",
    execution_plan_hash: "sha256:p",
    run_contract_version: "1",
    state_version,
    lineage_epoch: 1,
    fencing_token: "f",
    capability_envelope: capability,
    capability_envelope_hash: contentHash(capability),
    budget: {},
    project_root: "/tmp",
    abort_signal: new AbortController().signal,
    goal_spine_version: 1,
    fs: localFsOperations("/tmp"),
    shell: localShellOperations(),
  };
}

describe("HumanApprovalNode", () => {
  it("pending → approve continues", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const approvals = new ApprovalStore(db);
    const events = new EventStore(db);
    const adapter = createHumanApprovalNodeAdapter({ approvals, events });
    const suspended = await adapter.execute(ctx(0), [
      {
        envelope_id: "e1",
        schema_ref: "approval_envelope",
        schema_version: "1",
        payload: {
          action: "deploy",
          ask_hint: "Confirm deploy target",
          missing_slots: ["objective"],
        },
        producer: { run_id: "r1", node_id: "x", execution_id: "x" },
        target_binding_ref: "approval",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 1,
        created_at: 1,
        sensitivity: "internal",
      },
    ]);
    expect(suspended.status).toBe("suspended");
    if (suspended.status !== "suspended") return;
    const pending = approvals.listPending();
    expect(pending).toHaveLength(1);
    const evs = events.listByRun("r1");
    const asked = evs.find((e) => e.type === "approval_requested");
    expect(asked?.payload).toMatchObject({
      tool_name: "ask_user",
      params: { ask_hint: "Confirm deploy target" },
    });
    approvals.decide(pending[0]!.approval_id, "approved", "user");
    const done = await adapter.resume(ctx(0), suspended.resume_token);
    expect(done.status).toBe("completed");
  });

  it("parameter hash / version drift rejects (R-10)", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const approvals = new ApprovalStore(db);
    const adapter = createHumanApprovalNodeAdapter({ approvals });
    const suspended = await adapter.execute(ctx(0), [
      {
        envelope_id: "e1",
        schema_ref: "approval_envelope",
        schema_version: "1",
        payload: { action: "deploy" },
        producer: { run_id: "r1", node_id: "x", execution_id: "x" },
        target_binding_ref: "approval",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 1,
        created_at: 1,
        sensitivity: "internal",
      },
    ]);
    if (suspended.status !== "suspended") return;
    const pending = approvals.listPending();
    approvals.decide(pending[0]!.approval_id, "approved", "user");
    const failed = await adapter.resume(ctx(99), suspended.resume_token);
    expect(failed.status).toBe("failed");
  });
});
