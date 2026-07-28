import type Database from "better-sqlite3";
import { newId, now } from "./ids.js";

export interface Checkpoint {
  checkpoint_id: string;
  run_id: string;
  last_event_id: string;
  state_version: number;
  git_snapshot_ref?: string;
  created_at: number;
}

export class CheckpointManager {
  constructor(private readonly db: Database.Database) {}

  tryCreate(
    runId: string,
    gitSnapshotRef?: string,
  ):
    | { ok: true; checkpoint_id: string }
    | { ok: false; blocked: string[] } {
    const blocked: string[] = [];

    const unsettledEffects = this.db
      .prepare(
        `SELECT effect_id, status FROM effect_journal
         WHERE status IN ('pending', 'executing', 'unknown')`,
      )
      .all() as Array<{ effect_id: string; status: string }>;
    for (const e of unsettledEffects) {
      blocked.push(`effect:${e.effect_id}:${e.status}`);
    }

    const pendingApprovals = this.db
      .prepare(
        `SELECT approval_id, body FROM approval WHERE decision = 'pending'`,
      )
      .all() as Array<{ approval_id: string; body: string }>;
    for (const a of pendingApprovals) {
      const body = JSON.parse(a.body) as { run_id?: string };
      if (body.run_id === runId) {
        blocked.push(`approval:${a.approval_id}:pending`);
      }
    }

    if (blocked.length > 0) {
      return { ok: false, blocked };
    }

    const meta = this.db
      .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
      .get(runId) as { state_version: number } | undefined;
    if (!meta) {
      return { ok: false, blocked: [`run_meta_missing:${runId}`] };
    }

    const lastEvent = this.db
      .prepare(
        `SELECT event_id FROM run_event WHERE run_id = ? ORDER BY event_id DESC LIMIT 1`,
      )
      .get(runId) as { event_id: string } | undefined;
    if (!lastEvent) {
      return { ok: false, blocked: ["no_events"] };
    }

    const checkpoint_id = newId();
    const ts = now();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO checkpoint (checkpoint_id, run_id, last_event_id, state_version, git_snapshot_ref, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          checkpoint_id,
          runId,
          lastEvent.event_id,
          meta.state_version,
          gitSnapshotRef ?? null,
          ts,
        );
      this.db
        .prepare(
          `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
           VALUES (?, ?, 'checkpoint_created', ?, ?)`,
        )
        .run(
          newId(),
          runId,
          JSON.stringify({ checkpoint_id }),
          ts,
        );
    }).immediate();

    return { ok: true, checkpoint_id };
  }

  latest(runId: string): Checkpoint | null {
    const row = this.db
      .prepare(
        `SELECT checkpoint_id, run_id, last_event_id, state_version, git_snapshot_ref, created_at
         FROM checkpoint WHERE run_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(runId) as
      | {
          checkpoint_id: string;
          run_id: string;
          last_event_id: string;
          state_version: number;
          git_snapshot_ref: string | null;
          created_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      checkpoint_id: row.checkpoint_id,
      run_id: row.run_id,
      last_event_id: row.last_event_id,
      state_version: row.state_version,
      git_snapshot_ref: row.git_snapshot_ref ?? undefined,
      created_at: row.created_at,
    };
  }
}
