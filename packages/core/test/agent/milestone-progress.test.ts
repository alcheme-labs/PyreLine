import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { contentHash } from "../../src/kernel/canonical.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { readMilestoneProgress } from "../../src/agent/milestone-progress.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("readMilestoneProgress", () => {
  it("skips human_confirmation and optional; matches evidence_type", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const requirements = [
      {
        requirement_id: "r-test",
        description: "tests pass",
        evidence_type: "test_pass" as const,
        required: true,
        mandatory_for_descendants: false,
        min_count: 1,
      },
      {
        requirement_id: "r-human",
        description: "human ok",
        evidence_type: "human_confirmation" as const,
        required: true,
        mandatory_for_descendants: false,
        min_count: 1,
      },
      {
        requirement_id: "r-opt",
        description: "optional artifact",
        evidence_type: "artifact" as const,
        required: false,
        mandatory_for_descendants: false,
        min_count: 1,
      },
    ];
    const contract = {
      contract_id: "c1",
      requirements,
      contract_hash: contentHash(requirements),
    };
    const task = ledger.createTask({
      project_id: p.project_id,
      title: "t",
      evidence_contract: contract,
    });

    const empty = readMilestoneProgress(db, task);
    expect(empty.requirements).toHaveLength(1);
    expect(empty.requirements[0]!.requirement_id).toBe("r-test");
    expect(empty.requirements[0]!.satisfied).toBe(0);

    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r-test",
      evidence_type: "diff",
      content_ref: "x",
      provenance: {
        origin_type: "run_event",
        origin_ref: "e1",
        produced_at: 1,
      },
    });
    const wrong = readMilestoneProgress(db, ledger.getTask(task.task_id)!);
    expect(wrong.requirements[0]!.satisfied).toBe(0);

    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r-test",
      evidence_type: "test_pass",
      content_ref: "y",
      provenance: {
        origin_type: "run_event",
        origin_ref: "e2",
        produced_at: 2,
      },
    });
    const ok = readMilestoneProgress(db, ledger.getTask(task.task_id)!);
    expect(ok.requirements[0]!.satisfied).toBe(1);
    expect(ok.next_milestone).toBeUndefined();
    expect(ok.progress_ts).toBeGreaterThan(0);
  });
});
