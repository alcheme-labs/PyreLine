import type Database from "better-sqlite3";
import { crashPoint } from "./crash-point.js";
import { newId, now } from "./ids.js";
import type { OutboxKind } from "./state-transaction.js";

export type OutboxHandler = (
  payload: unknown,
  idempotencyKey: string,
) => Promise<unknown>;

export class OutboxDispatcher {
  private handlers = new Map<OutboxKind, OutboxHandler>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: Database.Database) {}

  register(kind: OutboxKind, handler: OutboxHandler): void {
    this.handlers.set(kind, handler);
  }

  async tick(): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT outbox_id, kind, idempotency_key, payload FROM outbox
         WHERE status = 'pending' ORDER BY created_at ASC`,
      )
      .all() as Array<{
      outbox_id: string;
      kind: OutboxKind;
      idempotency_key: string;
      payload: string;
    }>;

    let consumed = 0;
    for (const row of rows) {
      const handler = this.handlers.get(row.kind);
      if (!handler) continue;
      try {
        const result = await handler(
          JSON.parse(row.payload) as unknown,
          row.idempotency_key,
        );
        crashPoint("after_outbox_handler_before_consume");
        const stillPending = this.db
          .prepare(
            `SELECT status FROM outbox WHERE outbox_id = ?`,
          )
          .get(row.outbox_id) as { status: string } | undefined;
        if (!stillPending || stillPending.status !== "pending") continue;
        this.db
          .prepare(
            `UPDATE outbox SET status = 'consumed', result = ?, consumed_at = ?
             WHERE outbox_id = ? AND status = 'pending'`,
          )
          .run(JSON.stringify(result), now(), row.outbox_id);
        consumed += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db
          .prepare(
            `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
             VALUES (?, 'system', 'effect_unknown', ?, ?)`,
          )
          .run(
            newId(),
            JSON.stringify({
              outbox_id: row.outbox_id,
              error: message,
            }),
            now(),
          );
      }
    }
    return consumed;
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
