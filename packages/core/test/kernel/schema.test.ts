import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

const KERNEL_TABLES = [
  "run_event",
  "run_state",
  "run_meta",
  "lineage_control",
  "data_envelope",
  "execution_settlement",
  "effect_journal",
  "outbox",
  "approval",
  "checkpoint",
] as const;

describe("kernel schema migration 0002", () => {
  it("creates all kernel tables", () => {
    const db = openDb({ path: ":memory:" });
    const applied = migrate(db, MIGRATIONS);
    expect(applied).toBeGreaterThanOrEqual(2);
    expect(db.pragma("user_version", { simple: true })).toBe(applied);
    for (const table of KERNEL_TABLES) {
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .get(table) as { name: string } | undefined;
      expect(row?.name, table).toBe(table);
    }
  });

  it("enforces effect_journal idempotency_key uniqueness", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const insert = db.prepare(`
      INSERT INTO effect_journal (
        effect_id, execution_id, tool_call_index, request_hash, idempotency_key,
        target, lineage_epoch, fencing_token, attempt, status, created_at, updated_at
      ) VALUES (?, ?, 0, 'h', ?, 'shell', 1, 'ft', 0, 'pending', 1, 1)
    `);
    insert.run("ef1", "x1", "ik-same");
    expect(() => insert.run("ef2", "x1", "ik-same")).toThrow();
  });

  it("enforces outbox idempotency_key uniqueness", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const insert = db.prepare(`
      INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
      VALUES (?, 'ledger_proposal', ?, '{}', 'pending', 1)
    `);
    insert.run("ob1", "ik-ob");
    expect(() => insert.run("ob2", "ik-ob")).toThrow();
  });
});
