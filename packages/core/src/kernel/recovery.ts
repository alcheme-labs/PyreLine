import type Database from "better-sqlite3";
import { newId, now } from "./ids.js";

export interface RecoveryReport {
  unknown_effects: string[];
  pending_outbox: number;
  suspended_runs: string[];
}

export function recover(db: Database.Database): RecoveryReport {
  const ts = now();
  // Single-worker restart: all `executing` are unknown (side effect may have run).
  // Also expire leased `pending`/`executing` past lease (stuck-worker path).
  const expired = db
    .prepare(
      `SELECT effect_id, execution_id FROM effect_journal
       WHERE status = 'executing'
          OR (
            status IN ('pending', 'executing')
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at < ?
          )`,
    )
    .all(ts) as Array<{ effect_id: string; execution_id: string }>;

  const unknown_effects: string[] = [];
  const suspended_runs = new Set<string>();

  const markUnknown = db.prepare(
    `UPDATE effect_journal SET status = 'unknown', updated_at = ? WHERE effect_id = ?`,
  );
  const findRun = db.prepare(
    `SELECT run_id FROM execution_settlement WHERE execution_id = ?
     UNION
     SELECT run_id FROM run_event WHERE execution_id = ? LIMIT 1`,
  );
  const suspend = db.prepare(
    `UPDATE run_meta SET status = 'suspended', updated_at = ? WHERE run_id = ?`,
  );
  const insertEvent = db.prepare(
    `INSERT INTO run_event (event_id, run_id, execution_id, type, payload, created_at)
     VALUES (?, ?, ?, 'effect_unknown', ?, ?)`,
  );

  db.transaction(() => {
    for (const row of expired) {
      markUnknown.run(ts, row.effect_id);
      unknown_effects.push(row.effect_id);
      const runRow = findRun.get(row.execution_id, row.execution_id) as
        | { run_id: string }
        | undefined;
      // Prefer owner from lineage via any run that is running with matching effects context:
      // if no event/settlement yet, suspend all running runs that share fencing via effect token —
      // fallback: scan run_meta for running runs (single-worker MVP: typically one).
      let runId = runRow?.run_id;
      if (!runId) {
        const running = db
          .prepare(`SELECT run_id FROM run_meta WHERE status = 'running' LIMIT 1`)
          .get() as { run_id: string } | undefined;
        runId = running?.run_id;
      }
      if (runId) {
        suspend.run(ts, runId);
        suspended_runs.add(runId);
        insertEvent.run(
          newId(),
          runId,
          row.execution_id,
          JSON.stringify({ effect_id: row.effect_id }),
          ts,
        );
      }
    }
  }).immediate();

  const pending_outbox = (
    db.prepare(`SELECT COUNT(*) AS c FROM outbox WHERE status = 'pending'`).get() as {
      c: number;
    }
  ).c;

  return {
    unknown_effects,
    pending_outbox,
    suspended_runs: [...suspended_runs],
  };
}
