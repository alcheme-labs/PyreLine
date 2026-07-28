import { describe, expect, it } from "vitest";
import { DEFAULT_HARNESS } from "../../../src/agent/pi/harness-config.js";
import {
  buildPromptLayers,
  stripReminderMessages,
} from "../../../src/agent/pi/prompt-layers.js";

describe("buildPromptLayers", () => {
  it("injects dynamic as user_reminder by default", () => {
    const h = structuredClone(DEFAULT_HARNESS);
    h.prompt.progress_hints = false;
    h.prompt.plan_ask_hints = false;
    const layers = buildPromptLayers(
      "You are static.",
      h,
      { memory: '{"k":1}', catalog: "agents..." },
      Date.parse("2026-07-24T00:00:00Z"),
    );
    expect(layers.system_for_model).toBe("You are static.");
    expect(layers.reminder_message).toContain("SYSTEM_REMINDER:");
    expect(layers.reminder_message).toContain("MemoryContext");
    expect(layers.reminder_message).toContain("2026-07-24");
  });

  it("appends progress and plan_ask clauses when enabled", () => {
    const h = structuredClone(DEFAULT_HARNESS);
    h.prompt.progress_hints = true;
    h.prompt.plan_ask_hints = true;
    const layers = buildPromptLayers("STATIC", h, {});
    expect(layers.system_for_model).toContain("Progress tracking");
    expect(layers.system_for_model).toContain("Plan-then-execute");
    expect(layers.system_for_model).toContain("When to ask the user");
  });

  it("appends dynamic to system when inject_as=system_tail", () => {
    const h = structuredClone(DEFAULT_HARNESS);
    h.prompt.inject_as = "system_tail";
    h.prompt.dynamic.date = false;
    const layers = buildPromptLayers("STATIC", h, { memory: "m1" });
    expect(layers.system_for_model).toContain("STATIC");
    expect(layers.system_for_model).toContain("MemoryContext");
    expect(layers.reminder_message).toBeNull();
  });

  it("omits disabled dynamic sections", () => {
    const h = structuredClone(DEFAULT_HARNESS);
    h.prompt.dynamic.memory = false;
    h.prompt.dynamic.date = false;
    h.prompt.dynamic.callable_catalog = false;
    const layers = buildPromptLayers("S", h, {
      memory: "should-not-appear",
      catalog: "nope",
    });
    expect(layers.reminder_message).toBeNull();
  });

  it("stripReminderMessages removes only prefixed user msgs", () => {
    const msgs = [
      { role: "user" as const, content: "goal", timestamp: 1 },
      {
        role: "user" as const,
        content: "SYSTEM_REMINDER:\nold",
        timestamp: 2,
      },
      {
        role: "user" as const,
        content: "SYSTEM_REMINDER:\nnew",
        timestamp: 3,
      },
      { role: "user" as const, content: "STEER: keep", timestamp: 4 },
    ];
    stripReminderMessages(msgs, "SYSTEM_REMINDER:");
    expect(msgs.map((m) => m.content)).toEqual(["goal", "STEER: keep"]);
  });
});
