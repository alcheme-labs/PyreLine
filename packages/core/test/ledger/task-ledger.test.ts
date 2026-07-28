import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("LedgerStore.listTaskLedger + splitTask", () => {
  it("projects self + aux lanes without project 主轴", () => {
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
      title: "Aux A",
      aux_kind: "lane",
    });
    const nested = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: a.task_id,
      title: "Nested",
      aux_kind: "milestone",
    });
    ledger.updateStatus(nested.task_id, "ready", 1, "go");

    const tl = ledger.listTaskLedger(root.task_id);
    expect(tl.lanes.some((l) => l.lane_id === "project")).toBe(false);
    expect(tl.lanes.find((l) => l.kind === "self")?.lane_id).toBe(
      root.task_id,
    );
    expect(tl.lanes.some((l) => l.lane_id === a.task_id)).toBe(true);
    expect(tl.lanes.some((l) => l.lane_id === nested.task_id)).toBe(false);
    const nestedEv = tl.events.filter((e) => e.task_id === nested.task_id);
    expect(nestedEv.every((e) => e.lane_id === a.task_id)).toBe(true);
  });

  it("splitTask creates children with kind and events", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/t", name: "t" });
    const root = ledger.createTask({
      project_id: p.project_id,
      title: "Root",
    });
    const kids = ledger.splitTask({
      parent_task_id: root.task_id,
      parts: [
        { title: "M1", aux_kind: "milestone" },
        { title: "L1", aux_kind: "lane" },
      ],
    });
    expect(kids).toHaveLength(2);
    expect(kids[0]!.goal?.kind).toBe("milestone");
    expect(kids[1]!.goal?.kind).toBe("lane");
    expect(kids.every((k) => k.parent_task_id === root.task_id)).toBe(true);

    const tl = ledger.listTaskLedger(root.task_id);
    expect(tl.events.some((e) => e.type === "split")).toBe(true);
    expect(tl.lanes.filter((l) => l.kind !== "self")).toHaveLength(2);
  });

  it("splitTask respects max_task_depth", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({
      root_path: "/t",
      name: "t",
      max_task_depth: 1,
    });
    const root = ledger.createTask({
      project_id: p.project_id,
      title: "Root",
    });
    const child = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: root.task_id,
      title: "Child",
    });
    expect(() =>
      ledger.splitTask({
        parent_task_id: child.task_id,
        parts: [{ title: "Too deep" }],
      }),
    ).toThrow(/max_task_depth/);
  });

  it("createTask rejects parent from another project", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const a = ledger.createProject({ root_path: "/a", name: "a" });
    const b = ledger.createProject({ root_path: "/b", name: "b" });
    const parent = ledger.createTask({
      project_id: a.project_id,
      title: "A root",
    });
    expect(() =>
      ledger.createTask({
        project_id: b.project_id,
        parent_task_id: parent.task_id,
        title: "cross",
      }),
    ).toThrow(/different project/);
  });

  it("setTaskGoal preserves aux kind when objective updates", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/t", name: "t" });
    const root = ledger.createTask({
      project_id: p.project_id,
      title: "Root",
    });
    const [aux] = ledger.splitTask({
      parent_task_id: root.task_id,
      parts: [{ title: "Lane", aux_kind: "lane" }],
    });
    const next = ledger.setTaskGoal(aux!.task_id, {
      ...aux!.goal!,
      objective: "updated objective",
      goal_spine_version: (aux!.goal?.goal_spine_version ?? 1) + 1,
      kind: aux!.goal?.kind,
    });
    expect(next.goal?.kind).toBe("lane");
  });
});
