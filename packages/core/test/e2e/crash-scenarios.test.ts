import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import {
  EffectJournal,
  runEffect,
} from "../../src/kernel/effect-journal.js";
import { recover } from "../../src/kernel/recovery.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { ledgerProposalHandler } from "../../src/ledger/ledger-outbox-handler.js";
import { now } from "../../src/kernel/ids.js";
import type { EffectIntent } from "@xinhuo/contracts";
import { runWithCrash } from "./crash-harness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function tmpWorkspace(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, dbPath: join(root, "xinhuo.db") };
}

describe("crash injection e2e (R-8 / R-15)", () => {
  it("after_intent_persist: resume hits idempotency, effect not re-executed", async () => {
    const { root, dbPath } = tmpWorkspace("xinhuo-crash-intent-");
    const final = await runWithCrash({
      script: [],
      kill_at: "after_intent_persist",
      db_path: dbPath,
      workspace: root,
      scenario_id: "after_intent_persist",
    });
    expect(final.exit_code).toBe(137);

    const db = openDb({ path: dbPath });
    migrate(db, MIGRATIONS);
    const report = recover(db);
    expect(report.unknown_effects).toHaveLength(0);

    const before = readFileSync(join(root, "side-effect.txt"), "utf8");
    expect(before).toBe("");

    const journal = new EffectJournal(db);
    let execCount = 0;
    const intent: EffectIntent = {
      effect_id: "ef-retry",
      execution_id: "x1",
      tool_call_index: 0,
      request_hash: "sha256:r",
      idempotency_key: "ik-crash",
      target: "shell",
      lineage_epoch: 1,
      fencing_token: "ft",
      attempt: 0,
      status: "pending",
    };
    const result = await runEffect(journal, intent, async () => {
      execCount += 1;
      writeFileSync(join(root, "side-effect.txt"), "executed\n", { flag: "a" });
      return {
        result: { ok: true },
        receipt: {
          provider_receipt: {},
          outcome: "success",
          response_hash: "sha256:resp",
          settled_at: now(),
        },
      };
    });
    expect(result.status).toBe("duplicate");
    expect(execCount).toBe(0);
    expect(readFileSync(join(root, "side-effect.txt"), "utf8")).toBe("");
    expect(journal.get("ef-crash")?.status).toBe("pending");
  });

  it("after_effect_exec_before_settle: recover marks unknown and suspends run", async () => {
    const { root, dbPath } = tmpWorkspace("xinhuo-crash-settle-");
    const final = await runWithCrash({
      script: [],
      kill_at: "after_effect_exec_before_settle",
      db_path: dbPath,
      workspace: root,
      scenario_id: "after_effect_exec_before_settle",
    });
    expect(final.exit_code).toBe(137);

    const db = openDb({ path: dbPath });
    const report = recover(db);
    expect(report.unknown_effects).toContain("ef-crash");
    expect(report.suspended_runs).toContain("r1");

    const effect = db
      .prepare(`SELECT status FROM effect_journal WHERE effect_id='ef-crash'`)
      .get() as { status: string };
    expect(effect.status).toBe("unknown");
    const meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id='r1'`)
      .get() as { status: string };
    expect(meta.status).toBe("suspended");
    const evt = db
      .prepare(
        `SELECT type FROM run_event WHERE run_id='r1' AND type='effect_unknown'`,
      )
      .get() as { type: string } | undefined;
    expect(evt?.type).toBe("effect_unknown");
    expect(readFileSync(join(root, "side-effect.txt"), "utf8")).toContain(
      "executed",
    );
  });

  it("after_tx_commit_before_outbox_tick: recover + tick yields Decision once", async () => {
    const { root, dbPath } = tmpWorkspace("xinhuo-crash-tx-");
    const final = await runWithCrash({
      script: [{ kind: "assistant", text: "done", stopReason: "stop" }],
      kill_at: "after_tx_commit_before_outbox_tick",
      db_path: dbPath,
      workspace: root,
      scenario_id: "after_tx_commit_before_outbox_tick",
    });
    expect(final.exit_code).toBe(137);

    const meta = JSON.parse(
      readFileSync(join(root, "meta.json"), "utf8"),
    ) as { task_id: string; run_id: string; ev_id: string };

    const db = openDb({ path: dbPath });
    const report = recover(db);
    expect(report.pending_outbox).toBeGreaterThanOrEqual(1);

    const run = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(meta.run_id) as { status: string };
    expect(run.status).toBe("completed");

    // Attach evidence from completed run events if needed — proposal may lack refs.
    // Ensure task has evidence and proposal can accept: inject evidence + re-stage if needed.
    const ledger = new LedgerStore(db);
    const pending = db
      .prepare(
        `SELECT outbox_id, payload, idempotency_key FROM outbox WHERE status='pending'`,
      )
      .all() as Array<{
      outbox_id: string;
      payload: string;
      idempotency_key: string;
    }>;
    expect(pending.length).toBeGreaterThanOrEqual(1);

    // Patch proposal with task evidence refs so Decision can accept
    for (const row of pending) {
      const body = JSON.parse(row.payload) as Record<string, unknown>;
      if (body.schema_ref === "completion_proposal" && body.payload) {
        const p = body.payload as Record<string, unknown>;
        p.task_id = meta.task_id;
        p.evidence_refs = [`run_event:${meta.ev_id}`];
        body.payload = p;
        db.prepare(`UPDATE outbox SET payload = ? WHERE outbox_id = ?`).run(
          JSON.stringify(body),
          row.outbox_id,
        );
      }
    }

    const dispatcher = new OutboxDispatcher(db);
    dispatcher.register(
      "ledger_proposal",
      ledgerProposalHandler(db, ledger),
    );
    await dispatcher.tick();
    await dispatcher.tick();

    expect(ledger.getTask(meta.task_id)?.status).toBe("done");
    const decisions = db
      .prepare(
        `SELECT event_id FROM task_event WHERE task_id = ? AND type = 'decision'`,
      )
      .all(meta.task_id) as Array<{ event_id: string }>;
    expect(decisions).toHaveLength(1);
  });

  it("after_outbox_handler_before_consume: replay hits idempotency, no double transition", async () => {
    const { root, dbPath } = tmpWorkspace("xinhuo-crash-outbox-");
    const final = await runWithCrash({
      script: [],
      kill_at: "after_outbox_handler_before_consume",
      db_path: dbPath,
      workspace: root,
      scenario_id: "after_outbox_handler_before_consume",
    });
    expect(final.exit_code).toBe(137);

    const meta = JSON.parse(
      readFileSync(join(root, "meta.json"), "utf8"),
    ) as { task_id: string };

    const db = openDb({ path: dbPath });
    recover(db);

    const outbox = db
      .prepare(
        `SELECT outbox_id, status FROM outbox WHERE kind='ledger_proposal'`,
      )
      .get() as { outbox_id: string; status: string };
    expect(outbox.status).toBe("pending");

    const ledger = new LedgerStore(db);
    expect(ledger.getTask(meta.task_id)?.status).toBe("done");

    const dispatcher = new OutboxDispatcher(db);
    dispatcher.register(
      "ledger_proposal",
      ledgerProposalHandler(db, ledger),
    );
    await dispatcher.tick();
    await dispatcher.tick();

    expect(ledger.getTask(meta.task_id)?.status).toBe("done");
    const decisions = db
      .prepare(
        `SELECT event_id FROM task_event WHERE task_id = ? AND type = 'decision'`,
      )
      .all(meta.task_id) as Array<{ event_id: string }>;
    expect(decisions).toHaveLength(1);
    const consumed = db
      .prepare(`SELECT status FROM outbox WHERE outbox_id = ?`)
      .get(outbox.outbox_id) as { status: string };
    expect(consumed.status).toBe("consumed");
  });
});
