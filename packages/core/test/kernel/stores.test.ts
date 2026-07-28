import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { StateStore } from "../../src/kernel/state-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return db;
}

describe("EventStore", () => {
  it("appends events and lists them in order", () => {
    const db = setup();
    const store = new EventStore(db);
    const a = store.append({ run_id: "r1", type: "run_created", payload: { n: 1 } });
    const b = store.append({ run_id: "r1", type: "run_started", payload: { n: 2 } });
    expect(a.event_id < b.event_id).toBe(true);
    const list = store.listByRun("r1");
    expect(list.map((e) => e.event_id)).toEqual([a.event_id, b.event_id]);
  });

  it("listByRun supports afterEventId and limit", () => {
    const db = setup();
    const store = new EventStore(db);
    const a = store.append({ run_id: "r1", type: "run_created", payload: {} });
    const b = store.append({ run_id: "r1", type: "run_started", payload: {} });
    store.append({ run_id: "r1", type: "run_suspended", payload: {} });
    expect(store.listByRun("r1", a.event_id, 1).map((e) => e.event_id)).toEqual([
      b.event_id,
    ]);
  });
});

describe("StateStore", () => {
  it("returns null for missing path", () => {
    const db = setup();
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', 'l1', 'running', '{}', '{}', 0, 1, 1)`,
    ).run();
    const store = new StateStore(db);
    expect(store.read("r1", "local.x")).toBeNull();
    expect(store.currentRunVersion("r1")).toBe(0);
  });

  it("reads path and prefix after direct insert", () => {
    const db = setup();
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', 'l1', 'running', '{}', '{}', 3, 1, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO run_state (run_id, path, value, version, updated_at) VALUES ('r1', 'local.a', '1', 2, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO run_state (run_id, path, value, version, updated_at) VALUES ('r1', 'local.b', '"x"', 3, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO run_state (run_id, path, value, version, updated_at) VALUES ('r1', 'outputs.z', 'true', 3, 1)`,
    ).run();
    const store = new StateStore(db);
    expect(store.read("r1", "local.a")).toEqual({ value: 1, version: 2 });
    expect(store.readPrefix("r1", "local.")).toEqual([
      { path: "local.a", value: 1, version: 2 },
      { path: "local.b", value: "x", version: 3 },
    ]);
    expect(store.currentRunVersion("r1")).toBe(3);
  });
});
