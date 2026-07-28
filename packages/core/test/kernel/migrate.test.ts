import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_MIGRATIONS = join(__dirname, "../../migrations");

describe("migrate", () => {
  it("applies pending migrations and records user_version", () => {
    const db = openDb({ path: ":memory:" });
    const applied = migrate(db, REAL_MIGRATIONS);
    expect(applied).toBeGreaterThanOrEqual(1);
    expect(db.pragma("user_version", { simple: true })).toBe(applied);
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get("schema_born_at") as
      | { value: string }
      | undefined;
    expect(row).toBeDefined();
    expect(row!.value).toMatch(/^\d+$/);
  });

  it("is idempotent: second call applies nothing", () => {
    const db = openDb({ path: ":memory:" });
    const first = migrate(db, REAL_MIGRATIONS);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(migrate(db, REAL_MIGRATIONS)).toBe(0);
    expect(db.pragma("user_version", { simple: true })).toBe(first);
  });

  it("rolls back on bad SQL and leaves user_version unchanged", () => {
    const dir = mkdtempSync(join(tmpdir(), "xinhuo-mig-"));
    writeFileSync(
      join(dir, "0001_ok.sql"),
      "CREATE TABLE t (id INTEGER PRIMARY KEY);\n",
    );
    const db = openDb({ path: ":memory:" });
    expect(migrate(db, dir)).toBe(1);
    expect(db.pragma("user_version", { simple: true })).toBe(1);

    writeFileSync(join(dir, "0002_bad.sql"), "THIS IS NOT VALID SQL;\n");
    expect(() => migrate(db, dir)).toThrow();
    expect(db.pragma("user_version", { simple: true })).toBe(1);
  });
});
