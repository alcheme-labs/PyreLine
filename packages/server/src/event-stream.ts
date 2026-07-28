import type { WebSocket } from "ws";
import type { ErrorEnvelope, RunEvent } from "@xinhuo/contracts";
import { eventBus, type EventStore } from "@xinhuo/core";

export type ClientMessage = {
  op: "subscribe";
  run_id: string;
  after: string | null;
};

export type ServerMessage =
  | { op: "event"; event: RunEvent }
  | { op: "error"; error: ErrorEnvelope };

export interface EventStreamDeps {
  socket: WebSocket;
  events: EventStore;
  listEvents: (runId: string, after?: string) => RunEvent[];
}

function send(socket: WebSocket, msg: ServerMessage): void {
  if (socket.readyState === 1 /* OPEN */ || typeof (socket as { send: (d: string) => void }).send === "function") {
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      /* closed */
    }
  }
}

function err(message: string, code = "WS_ERROR"): ErrorEnvelope {
  return {
    code,
    category: "validation",
    retryable: false,
    message,
    evidence: [],
  };
}

/**
 * Gapless subscribe: register live listener first (buffer), replay DB after cursor,
 * then flush buffer with event_id dedupe.
 */
export function attachEventStream(deps: EventStreamDeps): void {
  const { socket, listEvents } = deps;
  let subscribedRun: string | null = null;
  const seen = new Set<string>();
  const liveBuffer: RunEvent[] = [];
  let replaying = false;

  const onLive = (event: RunEvent) => {
    if (!subscribedRun || event.run_id !== subscribedRun) return;
    if (replaying) {
      liveBuffer.push(event);
      return;
    }
    if (seen.has(event.event_id)) return;
    seen.add(event.event_id);
    send(socket, { op: "event", event });
  };

  eventBus.on("event", onLive);

  const cleanup = () => {
    eventBus.off("event", onLive);
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);

  socket.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      send(socket, { op: "error", error: err("invalid json", "INVALID_JSON") });
      return;
    }
    if (msg.op !== "subscribe" || !msg.run_id) {
      send(socket, { op: "error", error: err("expected subscribe", "INVALID_OP") });
      return;
    }

    subscribedRun = msg.run_id;
    seen.clear();
    liveBuffer.length = 0;
    replaying = true;

    // Live listener already registered — buffer while we query DB
    const after =
      msg.after === null || msg.after === undefined ? undefined : msg.after;
    const history = listEvents(msg.run_id, after);
    for (const event of history) {
      if (seen.has(event.event_id)) continue;
      seen.add(event.event_id);
      send(socket, { op: "event", event });
    }

    replaying = false;
    for (const event of liveBuffer) {
      if (seen.has(event.event_id)) continue;
      seen.add(event.event_id);
      send(socket, { op: "event", event });
    }
    liveBuffer.length = 0;
  });
}
