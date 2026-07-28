import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreFacade } from "@xinhuo/core";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../../core/test/agent/fake-model.js";
import {
  attachEventStream,
  type ClientMessage,
  type ServerMessage,
} from "../src/event-stream.js";

class FakeSocket {
  readonly sent: ServerMessage[] = [];
  private readonly handlers = new Map<string, Set<(data: string) => void>>();

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }

  on(event: string, handler: (data: string) => void): void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler);
    this.handlers.set(event, set);
  }

  emit(event: string, data: string): void {
    for (const h of this.handlers.get(event) ?? []) h(data);
  }

  close(): void {
    for (const h of this.handlers.get("close") ?? []) h("");
  }
}

describe("event stream", () => {
  it("replays history then live events gapless and strictly increasing", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-ws-"));
    const core = createCoreFacade({
      projectRoot: root,
      dbPath: ":memory:",
      shell: "allow",
      stream_fn: createFakeStreamFn([
        { kind: "assistant", text: "done", stopReason: "stop" },
      ]),
      model: createFakeModel(),
    });
    const bus = new EventEmitter();
    // wire store notifications already on core.events

    const project = core.createProject({ root_path: root, name: "ws" });
    const task = core.createTask({
      project_id: project.project_id,
      title: "t",
    });
    const { run_id } = await core.startRun(task.task_id, {
      endpoint_id: "fake",
      model_id: "fake",
    });
    await core.awaitStart(run_id);

    const history = core.listEvents(run_id);
    expect(history.length).toBeGreaterThan(1);

    const sock = new FakeSocket();
    attachEventStream({
      socket: sock as unknown as import("ws").WebSocket,
      events: core.events,
      listEvents: (runId, after) => core.listEvents(runId, after),
    });

    const mid = history[Math.floor(history.length / 2)]!.event_id;
    sock.emit(
      "message",
      JSON.stringify({
        op: "subscribe",
        run_id,
        after: mid,
      } satisfies ClientMessage),
    );

    // append a live event after subscribe
    const live = core.events.append({
      run_id,
      type: "message_delta",
      payload: { text: "live" },
    });

    await new Promise((r) => setTimeout(r, 10));

    const eventMsgs = sock.sent.filter((m) => m.op === "event");
    const ids = eventMsgs.map((m) => (m as { event: { event_id: string } }).event.event_id);
    expect(ids.length).toBeGreaterThan(0);
    // strictly increasing, no gaps relative to sorted unique
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id > mid)).toBe(true);
    expect(ids).toContain(live.event_id);

    // reconnect with after = last received: no duplicates
    const sock2 = new FakeSocket();
    attachEventStream({
      socket: sock2 as unknown as import("ws").WebSocket,
      events: core.events,
      listEvents: (runId, after) => core.listEvents(runId, after),
    });
    const last = ids[ids.length - 1]!;
    sock2.emit(
      "message",
      JSON.stringify({
        op: "subscribe",
        run_id,
        after: last,
      } satisfies ClientMessage),
    );
    const more = core.events.append({
      run_id,
      type: "message_delta",
      payload: { text: "more" },
    });
    await new Promise((r) => setTimeout(r, 10));
    const ids2 = sock2.sent
      .filter((m) => m.op === "event")
      .map((m) => (m as { event: { event_id: string } }).event.event_id);
    expect(ids2).not.toContain(last);
    expect(ids2).toContain(more.event_id);
    void bus;
  });
});
