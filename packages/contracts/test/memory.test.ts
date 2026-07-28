import { describe, expect, it } from "vitest";
import {
  GoalSpineProjectionSchema,
  EpisodeSchema,
  MemoryContextSchema,
} from "../src/memory.js";
import { RunEventSchema, EVENT_TYPES } from "../src/events.js";

describe("GoalSpineProjectionSchema", () => {
  const valid = {
    goal_spine_version: 1,
    task_id: "t1",
    top_goal: "ship",
    sub_goals: [],
    success_criteria: ["done"],
    failure_modes: [],
    current_focus: "code",
    projected_at: 1,
  };
  it("accepts valid spine", () => {
    expect(GoalSpineProjectionSchema.parse(valid).task_id).toBe("t1");
  });
  it("rejects missing top_goal", () => {
    const { top_goal: _, ...rest } = valid;
    expect(() => GoalSpineProjectionSchema.parse(rest)).toThrow();
  });
});

describe("EpisodeSchema", () => {
  const valid = {
    episode_id: "ep1",
    scope: "task" as const,
    kind: "success" as const,
    summary: "ok",
    salience: 0.5,
    goal_relevance: 0.8,
    goal_spine_version: 1,
    provenance: [],
    created_at: 1,
  };
  it("accepts valid episode", () => {
    expect(EpisodeSchema.parse(valid).kind).toBe("success");
  });
  it("rejects salience out of range", () => {
    expect(() => EpisodeSchema.parse({ ...valid, salience: 1.5 })).toThrow();
  });
});

describe("MemoryContextSchema", () => {
  const spine = {
    goal_spine_version: 1,
    task_id: "t1",
    top_goal: "ship",
    sub_goals: [],
    success_criteria: [],
    failure_modes: [],
    current_focus: "x",
    projected_at: 1,
  };
  const episode = {
    episode_id: "ep1",
    scope: "project" as const,
    kind: "observation" as const,
    summary: "note",
    salience: 0,
    goal_relevance: 0,
    goal_spine_version: 1,
    provenance: [],
    created_at: 1,
  };
  it("accepts valid context", () => {
    expect(
      MemoryContextSchema.parse({
        built_at: 1,
        goal_spine: spine,
        episodes: [{ episode, selection_reason: "recent" }],
        token_estimate: 10,
      }).token_estimate,
    ).toBe(10);
  });
  it("rejects missing goal_spine", () => {
    expect(() =>
      MemoryContextSchema.parse({
        built_at: 1,
        episodes: [],
        token_estimate: 0,
      }),
    ).toThrow();
  });
});

describe("RunEventSchema", () => {
  it("accepts valid event", () => {
    expect(
      RunEventSchema.parse({
        event_id: "01ABC",
        run_id: "r1",
        type: "run_created",
        payload: {},
        created_at: 1,
      }).type,
    ).toBe("run_created");
  });
  it("rejects missing event_id", () => {
    expect(() =>
      RunEventSchema.parse({
        run_id: "r1",
        type: "run_created",
        payload: {},
        created_at: 1,
      }),
    ).toThrow();
  });
  it("EVENT_TYPES includes run_created", () => {
    expect(EVENT_TYPES).toContain("run_created");
  });
});
