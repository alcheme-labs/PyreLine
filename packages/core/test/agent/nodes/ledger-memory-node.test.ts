import { describe, expect, it } from "vitest";
import { openDb } from "../../../src/kernel/db.js";
import { migrate } from "../../../src/kernel/migrate.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLedgerNodeAdapter } from "../../../src/agent/nodes/ledger-node.js";
import { createMemoryNodeAdapter } from "../../../src/agent/nodes/memory-node.js";
import { MemoryContextBuilder } from "../../../src/memory/memory-context.js";
import { GoalSpineProjector } from "../../../src/memory/goal-spine.js";
import { EpisodicStore } from "../../../src/memory/episodic-store.js";
import { LedgerStore } from "../../../src/ledger/ledger-store.js";
import type { NodeExecutionContext } from "../../../src/agent/model-node.js";
import { contentHash } from "../../../src/kernel/canonical.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../../src/agent/operations.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../../migrations");

function ctx(task_id = "t1"): NodeExecutionContext {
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
    node_id: "n1",
    execution_id: "x1",
    execution_plan_hash: "sha256:p",
    run_contract_version: "1",
    state_version: 0,
    lineage_epoch: 1,
    fencing_token: "f",
    capability_envelope: capability,
    capability_envelope_hash: contentHash(capability),
    budget: {},
    project_root: "/tmp",
    abort_signal: new AbortController().signal,
    goal_spine_version: 1,
    task_id,
    fs: localFsOperations("/tmp"),
    shell: localShellOperations(),
  };
}

describe("LedgerNode / MemoryNode", () => {
  it("LedgerNode emits completion_proposal for outbox", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const adapter = createLedgerNodeAdapter({ db });
    const result = await adapter.execute(ctx(), [
      {
        envelope_id: "e1",
        schema_ref: "completion_proposal",
        schema_version: "1",
        payload: {
          task_id: "t1",
          run_id: "r1",
          summary: "done",
          evidence_refs: [],
          open_issues: [],
        },
        producer: { run_id: "r1", node_id: "m", execution_id: "x" },
        target_binding_ref: "proposal",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 1,
        created_at: 1,
        sensitivity: "internal",
      },
    ]);
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(
        result.outputs.some((o) => o.schema_ref === "completion_proposal"),
      ).toBe(true);
    }
  });

  it("MemoryNode returns context summary with provenance", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const project = ledger.createProject({
      root_path: "/tmp",
      name: "p",
    });
    const task = ledger.createTask({
      project_id: project.project_id,
      title: "ship",
    });
    const builder = new MemoryContextBuilder(
      new GoalSpineProjector(db, ledger),
      new EpisodicStore(db),
    );
    const adapter = createMemoryNodeAdapter({ builder });
    const result = await adapter.execute(ctx(task.task_id), []);
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.outputs[0]?.provenance[0]?.origin_type).toBe("memory");
      expect(result.outputs[0]?.payload).toMatchObject({
        token_estimate: expect.any(Number),
      });
    }
  });
});
