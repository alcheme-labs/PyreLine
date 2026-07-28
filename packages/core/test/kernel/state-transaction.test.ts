import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { StateTransaction } from "../../src/kernel/state-transaction.js";
import { StateStore } from "../../src/kernel/state-store.js";
import { EventStore } from "../../src/kernel/event-store.js";
import type { DataEnvelope } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function seedRun(db: ReturnType<typeof openDb>, opts?: { version?: number; token?: string; epoch?: number }) {
  const version = opts?.version ?? 0;
  const token = opts?.token ?? "ft-1";
  const epoch = opts?.epoch ?? 1;
  db.prepare(
    `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, lease_expires_at, fencing_token)
     VALUES ('lin1', ?, 'r1', NULL, ?)`,
  ).run(epoch, token);
  db.prepare(
    `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
     VALUES ('r1', 'lin1', 'running', '{}', '{}', ?, 1, 1)`,
  ).run(version);
}

function envelope(id: string): DataEnvelope {
  return {
    envelope_id: id,
    schema_ref: "s",
    schema_version: "1",
    payload: { ok: true },
    producer: { run_id: "r1", node_id: "n1", execution_id: "x1" },
    target_binding_ref: "b1",
    sequence: 0,
    content_hash: "sha256:c",
    provenance: [],
    goal_spine_version: 1,
    created_at: 1,
    sensitivity: "public",
  };
}

describe("StateTransaction.commitCas", () => {
  it("commits state, event, outbox atomically and bumps version", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    const tx = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    });
    const result = tx
      .stageStatePatch("local.x", 42)
      .stageEvent({ run_id: "r1", type: "node_completed", payload: { n: 1 } })
      .stageOutboxProposal("ledger_proposal", "ob-1", { cmd: "x" })
      .stageRunStatus("suspended")
      .commitCas();
    expect(result).toEqual({ ok: true, new_version: 1 });
    const states = new StateStore(db);
    expect(states.read("r1", "local.x")).toEqual({ value: 42, version: 1 });
    expect(states.currentRunVersion("r1")).toBe(1);
    expect(new EventStore(db).listByRun("r1")).toHaveLength(1);
    const ob = db.prepare(`SELECT status FROM outbox WHERE idempotency_key=?`).get("ob-1") as {
      status: string;
    };
    expect(ob.status).toBe("pending");
    const meta = db.prepare(`SELECT status FROM run_meta WHERE run_id='r1'`).get() as {
      status: string;
    };
    expect(meta.status).toBe("suspended");
  });

  it("second tx with same expected version gets version_conflict (R-7)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    const a = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    });
    const b = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    });
    expect(a.stageStatePatch("local.a", 1).commitCas().ok).toBe(true);
    const r = b.stageStatePatch("local.b", 2).stageEvent({
      run_id: "r1",
      type: "turn_started",
      payload: {},
    }).commitCas();
    expect(r).toEqual({ ok: false, reason: "version_conflict" });
    expect(new StateStore(db).read("r1", "local.b")).toBeNull();
    expect(new EventStore(db).listByRun("r1")).toHaveLength(0);
  });

  it("rejects wrong fencing_token as fenced (R-24)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    const r = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "wrong",
    })
      .stageStatePatch("local.x", 1)
      .commitCas();
    expect(r).toEqual({ ok: false, reason: "fenced" });
    expect(new StateStore(db).read("r1", "local.x")).toBeNull();
  });

  it("rejects duplicate settlement and envelope", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    const first = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    })
      .stageEnvelope(envelope("env1"))
      .stageExecutionSettlement({
        execution_id: "ex1",
        node_id: "n1",
        outcome: "completed",
      })
      .commitCas();
    expect(first.ok).toBe(true);
    const dupEnv = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 1,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    })
      .stageEnvelope(envelope("env1"))
      .commitCas();
    expect(dupEnv).toEqual({ ok: false, reason: "duplicate_envelope" });
    const dupSet = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 1,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    })
      .stageExecutionSettlement({
        execution_id: "ex1",
        node_id: "n1",
        outcome: "completed",
      })
      .commitCas();
    expect(dupSet).toEqual({ ok: false, reason: "duplicate_settlement" });
  });

  it("skips duplicate outbox idempotency key silently", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    expect(
      new StateTransaction(db, {
        run_id: "r1",
        expected_state_version: 0,
        expected_lineage_epoch: 1,
        fencing_token: "ft-1",
      })
        .stageOutboxProposal("memory_proposal", "same-key", { a: 1 })
        .commitCas().ok,
    ).toBe(true);
    expect(
      new StateTransaction(db, {
        run_id: "r1",
        expected_state_version: 1,
        expected_lineage_epoch: 1,
        fencing_token: "ft-1",
      })
        .stageOutboxProposal("memory_proposal", "same-key", { a: 2 })
        .commitCas(),
    ).toEqual({ ok: true, new_version: 2 });
    const count = db.prepare(`SELECT COUNT(*) AS c FROM outbox`).get() as { c: number };
    expect(count.c).toBe(1);
  });

  it("returns effect_not_settled when receipt ref is not settled", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    seedRun(db);
    db.prepare(
      `INSERT INTO effect_journal (
        effect_id, execution_id, tool_call_index, request_hash, idempotency_key,
        target, lineage_epoch, fencing_token, attempt, status, created_at, updated_at
      ) VALUES ('ef1', 'x1', 0, 'h', 'ik', 'shell', 1, 'ft-1', 0, 'pending', 1, 1)`,
    ).run();
    const r = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 0,
      expected_lineage_epoch: 1,
      fencing_token: "ft-1",
    })
      .stageEffectReceiptRef("ef1")
      .commitCas();
    expect(r).toEqual({ ok: false, reason: "effect_not_settled" });
  });
});
