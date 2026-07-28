import { describe, it, expect } from "vitest";
import { deriveOverlay } from "../../src/canvas/RunOverlay";
import type { RunEvent } from "../../src/api";

function ev(type: string, node_id?: string, payload = {}): RunEvent {
  return {
    event_id: Math.random().toString(36).slice(2),
    run_id: "r",
    type,
    node_id,
    payload,
    created_at: Date.now(),
  };
}

describe("deriveOverlay", () => {
  it("maps node lifecycle to status and lights edges from producers", () => {
    const edges = [
      { id: "e1", source: "a", target: "b" },
      { id: "e2", source: "b", target: "c" },
    ];
    const events = [
      ev("node_started", "a"),
      ev("node_completed", "a"),
      ev("node_started", "b"),
    ];
    const o = deriveOverlay(events, edges);
    expect(o.nodeStatus.a).toBe("completed");
    expect(o.nodeStatus.b).toBe("running");
    expect(o.activeEdges).toEqual(["e1"]);
  });

  it("approval_requested -> suspended", () => {
    const o = deriveOverlay([ev("approval_requested", "x")], []);
    expect(o.nodeStatus.x).toBe("suspended");
  });
});
