import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("LedgerStore.listTimeline", () => {
  it("projects events onto lanes", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/t", name: "t" });
    const root = ledger.createTask({
      project_id: p.project_id,
      title: "Root",
    });
    const a = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: root.task_id,
      title: "Lane A",
    });
    const b = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: root.task_id,
      title: "Lane B",
    });
    ledger.updateStatus(a.task_id, "ready", 1, "go");
    ledger.updateStatus(b.task_id, "ready", 1, "go");

    const tl = ledger.listTimeline(p.project_id);
    expect(tl.lanes.some((l) => l.lane_id === a.task_id)).toBe(true);
    expect(tl.lanes.some((l) => l.lane_id === b.task_id)).toBe(true);
    expect(tl.events.length).toBeGreaterThan(0);
    const aEv = tl.events.filter((e) => e.lane_id === a.task_id);
    expect(aEv.some((e) => e.type === "status_changed")).toBe(true);

    const filtered = ledger.listTimeline(p.project_id, {
      lane_task_ids: [a.task_id],
    });
    expect(filtered.lanes.every((l) => l.lane_id === a.task_id)).toBe(true);
    expect(filtered.events.every((e) => e.lane_id === a.task_id)).toBe(true);
    expect(filtered.events.some((e) => e.task_id === b.task_id)).toBe(false);
  });
});
