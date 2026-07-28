import { describe, expect, it } from "vitest";
import type {
  GoalSpineProjection,
  MemoryContext,
  RunEvent,
} from "@xinhuo/contracts";
import {
  assembleContext,
  compressHistory,
} from "../../src/context/context-assembler.js";

function spine(overrides: Partial<GoalSpineProjection> = {}): GoalSpineProjection {
  return {
    goal_spine_version: 1,
    task_id: "t1",
    top_goal: "ship feature",
    sub_goals: ["a"],
    success_criteria: ["done"],
    failure_modes: [],
    current_focus: "edit auth.ts",
    projected_at: 1,
    ...overrides,
  };
}

function memory(
  episodes: MemoryContext["episodes"],
  gs = spine(),
): MemoryContext {
  return {
    built_at: 1,
    goal_spine: gs,
    episodes,
    token_estimate: 100,
  };
}

function ep(
  id: string,
  kind: "success" | "failure" | "blocker" | "observation",
  selection_reason: string,
  salience = 0.5,
): MemoryContext["episodes"][number] {
  return {
    episode: {
      episode_id: id,
      scope: "task",
      task_id: "t1",
      kind,
      summary: `summary-${id}`,
      salience,
      goal_relevance: salience,
      goal_spine_version: 1,
      provenance: [],
      created_at: 1,
    },
    selection_reason,
  };
}

function evt(
  id: string,
  type: string,
  payload: Record<string, unknown>,
  created_at: number,
): RunEvent {
  return {
    event_id: id,
    run_id: "r1",
    type,
    payload,
    created_at,
  };
}

describe("assembleContext", () => {
  it("keeps anchors intact under any budget", () => {
    const gs = spine();
    const ctx = assembleContext({
      goal_spine: gs,
      memory: memory([ep("e1", "observation", "score:0.1", 0.1)]),
      repo_map: "# RepoMap\n\n## focus.ts\nfn\n\n## other.ts\nother",
      token_budget: 1,
    });
    expect(ctx.anchors.join("\n")).toContain(gs.top_goal);
    expect(ctx.anchors.join("\n")).toContain(gs.current_focus);
    expect(ctx.system_blocks[0]).toContain(gs.top_goal);
  });

  it("compresses repo map and low-score episodes before anchors", () => {
    const ctx = assembleContext({
      goal_spine: spine(),
      memory: memory([
        ep("hi", "failure", "score:0.9", 0.9),
        ep("lo", "observation", "score:0.1", 0.1),
      ]),
      repo_map:
        "# RepoMap\n\n## focus.ts\nfn\n\n## neighbor.ts\nn\n\n## far.ts\nfarfarfar",
      token_budget: 120,
    });
    const joined = ctx.system_blocks.join("\n");
    expect(joined).toContain("ship feature");
    // low episode may be dropped under tight budget
    expect(ctx.token_estimate).toBeLessThanOrEqual(120);
  });
});

describe("compressHistory", () => {
  it("keeps old task-relevant tool events over new unrelated messages (AC-004)", () => {
    const events: RunEvent[] = [
      evt("old-rel", "tool_settled", { path: "auth.ts", tool: "edit" }, 1),
      evt("old-noise", "message_delta", { text: "hello unrelated" }, 2),
      evt("new-noise", "message_delta", { text: "recent chatter" }, 100),
      evt("fail", "tool_denied", { reason: "x" }, 50),
    ];
    const { kept, dropped_refs } = compressHistory(events, 80, ["auth.ts"]);
    expect(kept.some((e) => e.event_id === "old-rel")).toBe(true);
    expect(kept.some((e) => e.event_id === "fail")).toBe(true);
    expect(kept.some((e) => e.event_id === "new-noise")).toBe(false);
    expect(dropped_refs).toContain("new-noise");
  });

  it("never drops when budget is huge", () => {
    const events = [
      evt("a", "message_delta", { text: "x" }, 1),
      evt("b", "message_delta", { text: "y" }, 2),
    ];
    const { kept, dropped_refs } = compressHistory(events, 10_000, []);
    expect(kept).toHaveLength(2);
    expect(dropped_refs).toEqual([]);
  });
});
