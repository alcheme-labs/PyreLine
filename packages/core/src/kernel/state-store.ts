import type Database from "better-sqlite3";

export class StateStore {
  constructor(private readonly db: Database.Database) {}

  read(
    runId: string,
    path: string,
  ): { value: unknown; version: number } | null {
    const row = this.db
      .prepare(
        `SELECT value, version FROM run_state WHERE run_id = ? AND path = ?`,
      )
      .get(runId, path) as { value: string; version: number } | undefined;
    if (!row) return null;
    return { value: JSON.parse(row.value) as unknown, version: row.version };
  }

  readPrefix(
    runId: string,
    prefix: string,
  ): Array<{ path: string; value: unknown; version: number }> {
    const rows = this.db
      .prepare(
        `SELECT path, value, version FROM run_state
         WHERE run_id = ? AND path LIKE ? ESCAPE '\\'
         ORDER BY path ASC`,
      )
      .all(runId, `${prefix.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`) as Array<{
      path: string;
      value: string;
      version: number;
    }>;
    return rows.map((r) => ({
      path: r.path,
      value: JSON.parse(r.value) as unknown,
      version: r.version,
    }));
  }

  currentRunVersion(runId: string): number {
    const row = this.db
      .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
      .get(runId) as { state_version: number } | undefined;
    if (!row) {
      throw new Error(`run_meta not found: ${runId}`);
    }
    return row.state_version;
  }
}
