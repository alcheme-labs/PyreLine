import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceContract, ServiceDecision } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { newId, now } from "../../src/kernel/ids.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { acceptCompletion } from "../../src/ledger/completion.js";
import { ledgerProposalHandler } from "../../src/ledger/ledger-outbox-handler.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const ledger = new LedgerStore(db);
  return { db, ledger };
}

function evidenceContract(
  requirements: EvidenceContract["requirements"],
): EvidenceContract {
  return {
    contract_id: "ec1",
    requirements,
    contract_hash: "h1",
  };
}

function seedRunEvent(db: ReturnType<typeof openDb>, eventId: string, runId = "run1") {
  db.prepare(
    `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
     VALUES (?, ?, 'tool_settled', '{}', ?)`,
  ).run(eventId, runId, now());
}

describe("acceptCompletion", () => {
  it("accepts when evidence is complete → done", () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const evId = newId();
    seedRunEvent(db, evId);
    const task = ledger.createTask({
      project_id: p.project_id,
      title: "t",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r1",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ledger.updateStatus(task.task_id, "ready", 1, "r");
    ledger.updateStatus(task.task_id, "in_progress", 2, "s");
    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r1",
      evidence_type: "test_pass",
      content_ref: `run_event:${evId}`,
      provenance: { origin_type: "run_event", origin_ref: evId, produced_at: 1 },
    });

    const decision = acceptCompletion(db, ledger, {
      task_id: task.task_id,
      run_id: "run1",
      summary: "done",
      evidence_refs: [`run_event:${evId}`],
      open_issues: [],
    });
    expect(decision.accepted).toBe(true);
    expect(ledger.getTask(task.task_id)?.status).toBe("done");
    const events = db
      .prepare(`SELECT type FROM task_event WHERE task_id = ? AND type = 'decision'`)
      .all(task.task_id) as Array<{ type: string }>;
    expect(events.length).toBe(1);
  });

  it("rejects missing evidence and leaves status unchanged", () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const task = ledger.createTask({
      project_id: p.project_id,
      title: "t",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r1",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ledger.updateStatus(task.task_id, "ready", 1, "r");
    ledger.updateStatus(task.task_id, "in_progress", 2, "s");

    const decision = acceptCompletion(db, ledger, {
      task_id: task.task_id,
      run_id: "run1",
      summary: "claim",
      evidence_refs: [],
      open_issues: [],
    });
    expect(decision.accepted).toBe(false);
    expect(decision.reason).toBeTruthy();
    expect(ledger.getTask(task.task_id)?.status).toBe("in_progress");
  });

  it("stops at review when contract requires human_confirmation", () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const evId = newId();
    seedRunEvent(db, evId);
    const task = ledger.createTask({
      project_id: p.project_id,
      title: "t",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r1",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
        {
          requirement_id: "r2",
          description: "human",
          evidence_type: "human_confirmation",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ledger.updateStatus(task.task_id, "ready", 1, "r");
    ledger.updateStatus(task.task_id, "in_progress", 2, "s");
    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r1",
      evidence_type: "test_pass",
      content_ref: `run_event:${evId}`,
      provenance: { origin_type: "run_event", origin_ref: evId, produced_at: 1 },
    });

    const decision = acceptCompletion(db, ledger, {
      task_id: task.task_id,
      run_id: "run1",
      summary: "ready for review",
      evidence_refs: [`run_event:${evId}`],
      open_issues: [],
    });
    expect(decision.accepted).toBe(true);
    expect(ledger.getTask(task.task_id)?.status).toBe("review");
  });
});

describe("ledgerProposalHandler R-15", () => {
  it("replayed tick yields one Decision and one status transition", async () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const evId = newId();
    seedRunEvent(db, evId, "run1");
    const task = ledger.createTask({
      project_id: p.project_id,
      title: "t",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r1",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ledger.updateStatus(task.task_id, "ready", 1, "r");
    ledger.updateStatus(task.task_id, "in_progress", 2, "s");
    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r1",
      evidence_type: "test_pass",
      content_ref: `run_event:${evId}`,
      provenance: { origin_type: "run_event", origin_ref: evId, produced_at: 1 },
    });

    const proposal = {
      task_id: task.task_id,
      run_id: "run1",
      summary: "done",
      evidence_refs: [`run_event:${evId}`],
      open_issues: [],
    };
    const outboxId = newId();
    const ikey = `completion:run1:exec1`;
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'ledger_proposal', ?, ?, 'pending', ?)`,
    ).run(outboxId, ikey, JSON.stringify(proposal), now());

    const dispatcher = new OutboxDispatcher(db);
    const handler = ledgerProposalHandler(db, ledger);
    let handlerCalls = 0;
    dispatcher.register("ledger_proposal", async (payload, key) => {
      handlerCalls += 1;
      return handler(payload, key);
    });

    await dispatcher.tick();
    expect(ledger.getTask(task.task_id)?.status).toBe("done");
    const first = db
      .prepare(`SELECT result, status FROM outbox WHERE outbox_id = ?`)
      .get(outboxId) as { result: string; status: string };
    expect(first.status).toBe("consumed");
    const d1 = JSON.parse(first.result) as ServiceDecision;
    expect(d1.accepted).toBe(true);

    // simulate crash-after-decision: reset to pending, clear result (replay)
    db.prepare(
      `UPDATE outbox SET status = 'pending', result = NULL, consumed_at = NULL WHERE outbox_id = ?`,
    ).run(outboxId);

    await dispatcher.tick();
    expect(handlerCalls).toBe(2);
    expect(ledger.getTask(task.task_id)?.status).toBe("done");
    const decisions = db
      .prepare(
        `SELECT event_id FROM task_event WHERE task_id = ? AND type = 'decision'`,
      )
      .all(task.task_id) as Array<{ event_id: string }>;
    expect(decisions.length).toBe(1);
    const runDecisions = db
      .prepare(
        `SELECT event_id FROM run_event WHERE run_id = 'run1' AND type = 'decision_received'`,
      )
      .all() as Array<{ event_id: string }>;
    expect(runDecisions.length).toBe(1);
    const second = db
      .prepare(`SELECT result FROM outbox WHERE outbox_id = ?`)
      .get(outboxId) as { result: string };
    expect(JSON.parse(second.result)).toEqual(d1);
  });
});
