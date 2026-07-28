import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ErrorEnvelope } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, ledger: new LedgerStore(db) };
}

function asEnvelope(e: unknown): ErrorEnvelope {
  return e as ErrorEnvelope;
}

describe("LedgerStore", () => {
  it("rejects cyclic depends_on edges (AC-008)", () => {
    const { ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const a = ledger.createTask({ project_id: p.project_id, title: "A" });
    const b = ledger.createTask({ project_id: p.project_id, title: "B" });
    ledger.addEdge(a.task_id, b.task_id, "depends_on");
    try {
      ledger.addEdge(b.task_id, a.task_id, "depends_on");
      expect.fail("expected cycle rejection");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("conflict");
    }
  });

  it("rejects cyclic blocks edges", () => {
    const { ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const a = ledger.createTask({ project_id: p.project_id, title: "A" });
    const b = ledger.createTask({ project_id: p.project_id, title: "B" });
    const c = ledger.createTask({ project_id: p.project_id, title: "C" });
    ledger.addEdge(a.task_id, b.task_id, "blocks");
    ledger.addEdge(b.task_id, c.task_id, "blocks");
    try {
      ledger.addEdge(c.task_id, a.task_id, "blocks");
      expect.fail("expected cycle rejection");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("conflict");
    }
  });

  it("allows cyclic relates_to edges", () => {
    const { ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const a = ledger.createTask({ project_id: p.project_id, title: "A" });
    const b = ledger.createTask({ project_id: p.project_id, title: "B" });
    ledger.addEdge(a.task_id, b.task_id, "relates_to");
    expect(() => ledger.addEdge(b.task_id, a.task_id, "relates_to")).not.toThrow();
  });

  it("rejects createTask beyond max_task_depth", () => {
    const { ledger } = setup();
    const p = ledger.createProject({
      root_path: "/r",
      name: "p",
      max_task_depth: 1,
    });
    const root = ledger.createTask({ project_id: p.project_id, title: "root" });
    expect(root.depth).toBe(0);
    const child = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: root.task_id,
      title: "child",
    });
    expect(child.depth).toBe(1);
    try {
      ledger.createTask({
        project_id: p.project_id,
        parent_task_id: child.task_id,
        title: "too deep",
      });
      expect.fail("expected depth rejection");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("validation");
    }
  });

  it("lowering max_task_depth does not break existing tasks (AC-008)", () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({
      root_path: "/r",
      name: "p",
      max_task_depth: 3,
    });
    const t0 = ledger.createTask({ project_id: p.project_id, title: "d0" });
    const t1 = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: t0.task_id,
      title: "d1",
    });
    const t2 = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: t1.task_id,
      title: "d2",
    });
    expect(t2.depth).toBe(2);
    db.prepare(`UPDATE project SET max_task_depth = 1 WHERE project_id = ?`).run(
      p.project_id,
    );
    expect(ledger.getTask(t2.task_id)?.depth).toBe(2);
    expect(ledger.taskTree(p.project_id).map((t) => t.task_id)).toContain(t2.task_id);
    try {
      ledger.createTask({
        project_id: p.project_id,
        parent_task_id: t2.task_id,
        title: "deeper",
      });
      expect.fail("expected depth rejection after lower");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("validation");
    }
  });

  it("rejects updateStatus directly to done", () => {
    const { ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({ project_id: p.project_id, title: "t" });
    ledger.updateStatus(t.task_id, "ready", 1, "go");
    ledger.updateStatus(t.task_id, "in_progress", 2, "start");
    ledger.updateStatus(t.task_id, "review", 3, "review");
    try {
      ledger.updateStatus(t.task_id, "done", 4, "finish");
      expect.fail("expected done rejection");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("validation");
    }
    expect(ledger.getTask(t.task_id)?.status).toBe("review");
  });

  it("rejects illegal draft→done transition", () => {
    const { ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({ project_id: p.project_id, title: "t" });
    try {
      ledger.updateStatus(t.task_id, "done", 1, "skip");
      expect.fail("expected illegal transition");
    } catch (e) {
      expect(asEnvelope(e).category).toBe("validation");
    }
    expect(ledger.getTask(t.task_id)?.status).toBe("draft");
  });

  it("emits task_event on each mutation", () => {
    const { db, ledger } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({ project_id: p.project_id, title: "t" });
    ledger.updateStatus(t.task_id, "ready", 1, "ready");
    ledger.addEvidence({
      task_id: t.task_id,
      requirement_id: "r1",
      evidence_type: "test_pass",
      content_ref: "run_event:e1",
      provenance: {
        origin_type: "run_event",
        origin_ref: "e1",
        produced_at: 1,
      },
    });
    const events = db
      .prepare(`SELECT type FROM task_event WHERE task_id = ? ORDER BY created_at, event_id`)
      .all(t.task_id) as Array<{ type: string }>;
    expect(events.map((e) => e.type)).toEqual([
      "created",
      "status_changed",
      "evidence_added",
    ]);
  });
});
