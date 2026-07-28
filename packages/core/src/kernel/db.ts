import Database from "better-sqlite3";

export interface DbOptions {
  path: string;
}

export function openDb(opts: DbOptions): Database.Database {
  const db = new Database(opts.path);
  if (opts.path !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}
