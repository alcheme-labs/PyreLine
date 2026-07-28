import { describe, expect, it } from "vitest";
import {
  evaluateGoalCheck,
  evaluateGoalCheckAsync,
  evaluateMilestoneStall,
  overlapScore,
  runJudgeWithTimeout,
  summarizeToolParams,
  tokenizeGoalText,
} from "../../src/agent/goal-check.js";

describe("goal-check", () => {
  it("tokenizes and scores overlap", () => {
    expect(tokenizeGoalText("fix auth.ts login").has("auth.ts")).toBe(true);
    expect(
      overlapScore("重构登录 auth.ts jwt", ["edit", "auth.ts", "jwt"]),
    ).toBeGreaterThan(0.15);
    expect(overlapScore("重构登录", ["weather", "news", "joke"])).toBeLessThan(
      0.15,
    );
  });

  it("skips when disabled or wrong turn", () => {
    expect(
      evaluateGoalCheck({
        objective: "build foo",
        recent_tool_summaries: ["bash"],
        turn_index: 5,
        config: { enabled: false },
      }).status,
    ).toBe("skip");
    expect(
      evaluateGoalCheck({
        objective: "build foo",
        recent_tool_summaries: ["bash"],
        turn_index: 3,
        config: { enabled: true, every_n_turns: 5 },
      }).status,
    ).toBe("skip");
  });

  it("detects drift vs on_track", () => {
    const drift = evaluateGoalCheck({
      objective: "实现用户登录与 JWT",
      recent_tool_summaries: ["read", "weather.py", "joke.md"],
      turn_index: 5,
      config: { enabled: true, every_n_turns: 5, min_overlap: 0.15 },
    });
    expect(drift.status).toBe("drift_suspected");

    const ok = evaluateGoalCheck({
      objective: "实现用户登录与 JWT",
      recent_tool_summaries: ["edit", "auth.ts", "jwt", "login"],
      turn_index: 10,
      config: { enabled: true, every_n_turns: 5, min_overlap: 0.15 },
    });
    expect(ok.status).toBe("on_track");
  });

  it("judge can override drift to on_track", async () => {
    const r = await evaluateGoalCheckAsync(
      {
        objective: "实现登录",
        recent_tool_summaries: ["unrelated"],
        turn_index: 5,
        config: { enabled: true, every_n_turns: 5, min_overlap: 0.99 },
      },
      async () => "on_track",
    );
    expect(r.status).toBe("on_track");
  });

  it("summarizeToolParams keeps path/command for overlap", () => {
    expect(
      summarizeToolParams("edit", { path: "src/auth.ts" }),
    ).toContain("auth.ts");
    expect(
      summarizeToolParams("bash", { command: "pnpm test" }),
    ).toContain("pnpm test");
  });

  it("judge timeout keeps drift", async () => {
    const j = await runJudgeWithTimeout(
      () => new Promise(() => {}),
      "obj",
      ["x"],
      30,
    );
    expect(j).toBe("timeout");
  });

  it("milestone stall: unmet + over turns", () => {
    const stalled = evaluateMilestoneStall({
      enabled: true,
      stall_after_turns: 10,
      turns_since_progress: 10,
      requirements: [
        {
          requirement_id: "r1",
          description: "tests pass",
          min_count: 1,
          satisfied: 0,
        },
      ],
    });
    expect(stalled.stalled).toBe(true);
    if (stalled.stalled) expect(stalled.next_milestone).toBe("tests pass");

    expect(
      evaluateMilestoneStall({
        enabled: true,
        stall_after_turns: 10,
        turns_since_progress: 3,
        requirements: [
          {
            requirement_id: "r1",
            description: "tests pass",
            min_count: 1,
            satisfied: 0,
          },
        ],
      }).stalled,
    ).toBe(false);

    expect(
      evaluateMilestoneStall({
        enabled: true,
        stall_after_turns: 10,
        turns_since_progress: 99,
        requirements: [],
      }).stalled,
    ).toBe(false);
  });

  it("on_track + stall upgrades to drift", () => {
    const r = evaluateGoalCheck({
      objective: "实现用户登录与 JWT",
      recent_tool_summaries: ["edit", "auth.ts", "jwt", "login"],
      turn_index: 10,
      config: { enabled: true, every_n_turns: 5, min_overlap: 0.15 },
      milestone: {
        enabled: true,
        stall_after_turns: 10,
        turns_since_progress: 12,
        requirements: [
          {
            requirement_id: "r1",
            description: "e2e login",
            min_count: 1,
            satisfied: 0,
          },
        ],
      },
    });
    expect(r.status).toBe("drift_suspected");
    if (r.status === "drift_suspected") {
      expect(r.reason).toContain("milestone stall");
      expect(r.next_milestone).toBe("e2e login");
    }
  });

  it("judge cannot clear milestone stall", async () => {
    const r = await evaluateGoalCheckAsync(
      {
        objective: "实现登录",
        recent_tool_summaries: ["unrelated"],
        turn_index: 5,
        config: { enabled: true, every_n_turns: 5, min_overlap: 0.99 },
        milestone: {
          enabled: true,
          stall_after_turns: 5,
          turns_since_progress: 5,
          requirements: [
            {
              requirement_id: "r1",
              description: "diff",
              min_count: 1,
              satisfied: 0,
            },
          ],
        },
      },
      async () => "on_track",
    );
    expect(r.status).toBe("drift_suspected");
  });
});
