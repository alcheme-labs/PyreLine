import { EventEmitter } from "node:events";
import type Database from "better-sqlite3";
import type { RunEvent } from "@xinhuo/contracts";
import { newId, now } from "./ids.js";

/** Process-local bus; append emits `event` with RunEvent. */
export const eventBus = new EventEmitter();

export class EventStore {
  constructor(private readonly db: Database.Database) {}

  append(e: Omit<RunEvent, "event_id" | "created_at">): RunEvent {
    const event: RunEvent = {
      event_id: newId(),
      run_id: e.run_id,
      node_id: e.node_id,
      execution_id: e.execution_id,
      type: e.type,
      payload: e.payload,
      created_at: now(),
    };
    this.db
      .prepare(
        `INSERT INTO run_event (event_id, run_id, node_id, execution_id, type, payload, created_at)
         VALUES (@event_id, @run_id, @node_id, @execution_id, @type, @payload, @created_at)`,
      )
      .run({
        event_id: event.event_id,
        run_id: event.run_id,
        node_id: event.node_id ?? null,
        execution_id: event.execution_id ?? null,
        type: event.type,
        payload: JSON.stringify(event.payload),
        created_at: event.created_at,
      });
    eventBus.emit("event", event);
    return event;
  }

  listByRun(runId: string, afterEventId?: string, limit?: number): RunEvent[] {
    let sql =
      `SELECT event_id, run_id, node_id, execution_id, type, payload, created_at
       FROM run_event WHERE run_id = ?`;
    const params: unknown[] = [runId];
    if (afterEventId !== undefined) {
      sql += ` AND event_id > ?`;
      params.push(afterEventId);
    }
    sql += ` ORDER BY event_id ASC`;
    if (limit !== undefined) {
      sql += ` LIMIT ?`;
      params.push(limit);
    }
    const rows = this.db.prepare(sql).all(...params) as Array<{
      event_id: string;
      run_id: string;
      node_id: string | null;
      execution_id: string | null;
      type: string;
      payload: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      event_id: r.event_id,
      run_id: r.run_id,
      node_id: r.node_id ?? undefined,
      execution_id: r.execution_id ?? undefined,
      type: r.type,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
      created_at: r.created_at,
    }));
  }
}
