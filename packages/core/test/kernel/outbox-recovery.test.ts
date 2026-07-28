import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { recover } from "../../src/kernel/recovery.js";
import { newId, now } from "../../src/kernel/ids.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("OutboxDispatcher", () => {
  it("consumes successes, retries failures, never double-consumes", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ts = now();
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'ledger_proposal', 'k1', '{}', 'pending', ?)`,
    ).run(newId(), ts);
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'ledger_proposal', 'k2', '{}', 'pending', ?)`,
    ).run(newId(), ts + 1);

    const dispatcher = new OutboxDispatcher(db);
    let calls = 0;
    dispatcher.register("ledger_proposal", async (_payload, key) => {
      calls += 1;
      if (key === "k2" && calls < 3) throw new Error("fail once");
      return { ok: key };
    });

    await dispatcher.tick();
    const after1 = db
      .prepare(`SELECT idempotency_key, status FROM outbox ORDER BY created_at`)
      .all() as Array<{ idempotency_key: string; status: string }>;
    expect(after1.find((r) => r.idempotency_key === "k1")?.status).toBe("consumed");
    expect(after1.find((r) => r.idempotency_key === "k2")?.status).toBe("pending");

    await dispatcher.tick();
    const after2 = db
      .prepare(`SELECT status FROM outbox WHERE idempotency_key='k2'`)
      .get() as { status: string };
    expect(after2.status).toBe("consumed");

    const before = calls;
    await dispatcher.tick();
    expect(calls).toBe(before);
  });
});

describe("recover", () => {
  it("marks expired executing effects unknown and suspends run", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ts = now();
    db.prepare(
      `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, fencing_token)
       VALUES ('lin1', 1, 'r1', 'ft')`,
    ).run();
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', 'lin1', 'running', '{}', '{}', 0, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO effect_journal (
        effect_id, execution_id, tool_call_index, request_hash, idempotency_key,
        target, lineage_epoch, fencing_token, owner_worker_id, lease_expires_at,
        attempt, status, created_at, updated_at
      ) VALUES ('ef1', 'x1', 0, 'h', 'ik', 'shell', 1, 'ft', 'w1', ?, 0, 'executing', ?, ?)`,
    ).run(ts - 10_000, ts, ts);

    const report = recover(db);
    expect(report.unknown_effects).toContain("ef1");
    expect(report.suspended_runs).toContain("r1");
    const effect = db
      .prepare(`SELECT status FROM effect_journal WHERE effect_id='ef1'`)
      .get() as { status: string };
    expect(effect.status).toBe("unknown");
    const meta = db.prepare(`SELECT status FROM run_meta WHERE run_id='r1'`).get() as {
      status: string;
    };
    expect(meta.status).toBe("suspended");
  });
});
