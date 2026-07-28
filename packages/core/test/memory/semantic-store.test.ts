import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import {
  SemanticStore,
  statementKey,
} from "../../src/memory/semantic-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, store: new SemanticStore(db) };
}

describe("SemanticStore", () => {
  it("inserts with origin traceability (AC-014)", () => {
    const { db, store } = setup();
    const r = store.insert({
      scope: "task",
      task_id: "t1",
      statement: "timeout: 30s",
      confidence: 0.8,
      origin_type: "episode",
      origin_ref: "ep1",
      provenance: [
        { origin_type: "episode", origin_ref: "ep1", produced_at: 1 },
      ],
    });
    expect(r.status).toBe("active");
    const got = store.get(r.semantic_id)!;
    expect(got.origin_type).toBe("episode");
    expect(got.origin_ref).toBe("ep1");
    const ev = db
      .prepare(`SELECT * FROM memory_evidence WHERE semantic_id = ?`)
      .all(r.semantic_id) as Array<{ origin_ref: string }>;
    expect(ev).toHaveLength(1);
    expect(ev[0]!.origin_ref).toBe("ep1");
  });

  it("marks both sides contested on key conflict (MEM-009 / AC-007)", () => {
    const { store } = setup();
    expect(statementKey("timeout: 30s")).toBe("timeout");
    const a = store.insert({
      scope: "task",
      task_id: "t1",
      statement: "timeout: 30s",
      confidence: 0.7,
      origin_type: "episode",
      origin_ref: "ep-a",
      provenance: [
        { origin_type: "episode", origin_ref: "ep-a", produced_at: 1 },
      ],
    });
    expect(a.status).toBe("active");

    const b = store.insert({
      scope: "task",
      task_id: "t1",
      statement: "timeout: 60s",
      confidence: 0.9,
      origin_type: "episode",
      origin_ref: "ep-b",
      provenance: [
        { origin_type: "episode", origin_ref: "ep-b", produced_at: 2 },
      ],
    });
    expect(b.status).toBe("contested");
    expect(store.get(a.semantic_id)!.status).toBe("contested");
    expect(store.get(b.semantic_id)!.status).toBe("contested");
    const contested = store.listContested({ task_id: "t1" });
    expect(contested.map((c) => c.semantic_id).sort()).toEqual(
      [a.semantic_id, b.semantic_id].sort(),
    );
  });

  it("does not delete old fact on conflict", () => {
    const { db, store } = setup();
    const a = store.insert({
      scope: "task",
      task_id: "t1",
      statement: "unit: ms",
      confidence: 0.5,
      origin_type: "user_input",
      origin_ref: "u1",
      provenance: [
        { origin_type: "user_input", origin_ref: "u1", produced_at: 1 },
      ],
    });
    store.insert({
      scope: "task",
      task_id: "t1",
      statement: "unit: s",
      confidence: 0.5,
      origin_type: "user_input",
      origin_ref: "u2",
      provenance: [
        { origin_type: "user_input", origin_ref: "u2", produced_at: 2 },
      ],
    });
    const n = (
      db.prepare(`SELECT COUNT(*) AS n FROM memory_semantic`).get() as {
        n: number;
      }
    ).n;
    expect(n).toBe(2);
    expect(store.get(a.semantic_id)).not.toBeNull();
  });

  it("markDeprecated sets status", () => {
    const { store } = setup();
    const a = store.insert({
      scope: "task",
      task_id: "t1",
      statement: "x: 1",
      confidence: 0.5,
      origin_type: "event",
      origin_ref: "e1",
      provenance: [{ origin_type: "event", origin_ref: "e1", produced_at: 1 }],
    });
    store.markDeprecated(a.semantic_id, "user resolved");
    expect(store.get(a.semantic_id)!.status).toBe("deprecated");
  });
});
