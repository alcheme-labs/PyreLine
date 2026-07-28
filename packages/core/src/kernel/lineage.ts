import type Database from "better-sqlite3";
import type {
  ExecutionPlan,
  LineageControl,
  RunContract,
} from "@xinhuo/contracts";
import { newId, now } from "./ids.js";

export class LineageManager {
  onAfterSupersede?: (input: {
    old_run_id: string;
    new_run_id: string;
    lineage_id: string;
  }) => void;

  constructor(private readonly db: Database.Database) {}

  createLineage(runId: string): LineageControl {
    const control: LineageControl = {
      lineage_id: newId(),
      epoch: 1,
      owner_run_id: runId,
      lease_expires_at: 0,
      fencing_token: newId(),
    };
    this.db
      .prepare(
        `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, lease_expires_at, fencing_token)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        control.lineage_id,
        control.epoch,
        control.owner_run_id,
        control.lease_expires_at,
        control.fencing_token,
      );
    return control;
  }

  get(lineageId: string): LineageControl | null {
    const row = this.db
      .prepare(`SELECT * FROM lineage_control WHERE lineage_id = ?`)
      .get(lineageId) as
      | {
          lineage_id: string;
          epoch: number;
          owner_run_id: string;
          lease_expires_at: number | null;
          fencing_token: string;
        }
      | undefined;
    if (!row) return null;
    return {
      lineage_id: row.lineage_id,
      epoch: row.epoch,
      owner_run_id: row.owner_run_id,
      lease_expires_at: row.lease_expires_at ?? 0,
      fencing_token: row.fencing_token,
    };
  }

  verify(
    lineageId: string,
    epoch: number,
    token: string,
    runId: string,
  ): boolean {
    const c = this.get(lineageId);
    if (!c) return false;
    return (
      c.epoch === epoch &&
      c.fencing_token === token &&
      c.owner_run_id === runId
    );
  }

  supersede(input: {
    lineage_id: string;
    expected_epoch: number;
    old_run_id: string;
    new_run_id: string;
    new_run_contract: RunContract;
    new_execution_plan: ExecutionPlan;
  }):
    | { ok: true; control: LineageControl }
    | { ok: false; reason: "epoch_conflict" } {
    let result:
      | { ok: true; control: LineageControl }
      | { ok: false; reason: "epoch_conflict" };
    try {
      result = this.db
        .transaction(() => {
          const current = this.db
            .prepare(
              `SELECT epoch, owner_run_id FROM lineage_control WHERE lineage_id = ?`,
            )
            .get(input.lineage_id) as
            | { epoch: number; owner_run_id: string }
            | undefined;
          if (!current || current.epoch !== input.expected_epoch) {
            throw new EpochConflict();
          }
          const oldMeta = this.db
            .prepare(`SELECT state_version FROM run_meta WHERE run_id = ?`)
            .get(input.old_run_id) as { state_version: number } | undefined;
          if (!oldMeta) {
            throw new Error(`run_meta missing: ${input.old_run_id}`);
          }
          const ts = now();
          const fencing_token = newId();
          const newEpoch = input.expected_epoch + 1;
          this.db
            .prepare(
              `UPDATE lineage_control
             SET epoch = ?, owner_run_id = ?, fencing_token = ?
             WHERE lineage_id = ? AND epoch = ?`,
            )
            .run(
              newEpoch,
              input.new_run_id,
              fencing_token,
              input.lineage_id,
              input.expected_epoch,
            );
          this.db
            .prepare(
              `UPDATE run_meta SET status = 'superseded', updated_at = ? WHERE run_id = ?`,
            )
            .run(ts, input.old_run_id);
          this.db
            .prepare(
              `INSERT INTO run_meta (
              run_id, lineage_id, status, run_contract, execution_plan,
              state_version, successor_of, created_at, updated_at
            ) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              input.new_run_id,
              input.lineage_id,
              JSON.stringify(input.new_run_contract),
              JSON.stringify(input.new_execution_plan),
              oldMeta.state_version,
              input.old_run_id,
              ts,
              ts,
            );
          const control: LineageControl = {
            lineage_id: input.lineage_id,
            epoch: newEpoch,
            owner_run_id: input.new_run_id,
            lease_expires_at: 0,
            fencing_token,
          };
          return { ok: true as const, control };
        })
        .immediate();
    } catch (err) {
      if (err instanceof EpochConflict) {
        return { ok: false, reason: "epoch_conflict" };
      }
      throw err;
    }
    if (result.ok) {
      this.onAfterSupersede?.({
        old_run_id: input.old_run_id,
        new_run_id: input.new_run_id,
        lineage_id: input.lineage_id,
      });
    }
    return result;
  }
}

class EpochConflict extends Error {
  constructor() {
    super("epoch_conflict");
  }
}
