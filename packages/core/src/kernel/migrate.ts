import type Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION_RE = /^(\d{4})_.*\.sql$/;

export function migrate(db: Database.Database, migrationsDir: string): number {
  const current = Number(db.pragma("user_version", { simple: true }));
  const files = readdirSync(migrationsDir)
    .map((name) => {
      const m = MIGRATION_RE.exec(name);
      if (!m) return null;
      return { version: Number(m[1]), name };
    })
    .filter((x): x is { version: number; name: string } => x !== null)
    .sort((a, b) => a.version - b.version);

  let applied = 0;
  for (const file of files) {
    if (file.version <= current) continue;
    const sql = readFileSync(join(migrationsDir, file.name), "utf8");
    const run = db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${file.version}`);
    });
    run();
    applied += 1;
  }
  return applied;
}
