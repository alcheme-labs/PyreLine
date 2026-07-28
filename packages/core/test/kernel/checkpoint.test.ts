import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { CheckpointManager } from "../../src/kernel/checkpoint.js";
import { now } from "../../src/kernel/ids.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function seed(db: ReturnType<typeof openDb>) {
  const ts = now();
  db.prepare(
    `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, fencing_token)
     VALUES ('lin1', 1, 'r1', 'ft')`,
  ).run();
  db.prepare(
    `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
     VALUES ('r1', 'lin1', 'running', '{}', '{}', 2, ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
     VALUES ('ev1', 'r1', 'run_started', '{}', ?)`,
  ).run(ts);
}

describe("CheckpointManager", () => {
  it("blocks when unsettled effect exists", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seed(db);
    const ts = now();
    db.prepare(
      `INSERT INTO effect_journal (
        effect_id, execution_id, tool_call_index, request_hash, idempotency_key,
        target, lineage_epoch, fencing_token, attempt, status, created_at, updated_at
      ) VALUES ('ef1', 'x1', 0, 'h', 'ik', 'shell', 1, 'ft', 0, 'pending', ?, ?)`,
    ).run(ts, ts);
    const mgr = new CheckpointManager(db);
    const r = mgr.tryCreate("r1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.blocked.length).toBeGreaterThan(0);
  });

  it("creates checkpoint when safe and returns latest", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seed(db);
    const mgr = new CheckpointManager(db);
    const r = mgr.tryCreate("r1", "git:abc");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const latest = mgr.latest("r1");
    expect(latest?.checkpoint_id).toBe(r.checkpoint_id);
    expect(latest?.git_snapshot_ref).toBe("git:abc");
    expect(latest?.state_version).toBe(2);
    expect(latest?.last_event_id).toBe("ev1");
  });
});
