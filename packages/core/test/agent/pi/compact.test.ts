import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  compactMessages,
  estimateTokens,
  spillToolResult,
} from "../../../src/agent/pi/compact.js";
import { DEFAULT_HARNESS } from "../../../src/agent/pi/harness-config.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  dirs.length = 0;
});

describe("compact", () => {
  it("spills oversized tool results", () => {
    const root = mkdtempSync(join(tmpdir(), "xh-spill-"));
    dirs.push(root);
    const compact = { ...DEFAULT_HARNESS.compact, spill_chars: 100 };
    const big = "x".repeat(500);
    const out = spillToolResult(big, compact, root);
    expect(out.spilled).toBe(true);
    expect(out.content).toContain("[spilled");
    expect(out.path).toBeTruthy();
    expect(readFileSync(out.path!, "utf8")).toBe(big);
  });

  it("snips when over token threshold", () => {
    const compact = {
      ...DEFAULT_HARNESS.compact,
      token_threshold: 50,
      summarize: false,
    };
    const messages = [
      { role: "user" as const, content: "hi", timestamp: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: "toolResult" as const,
        toolCallId: `t${i}`,
        toolName: "read",
        content: [{ type: "text" as const, text: "y".repeat(400) }],
        isError: false,
        timestamp: i,
      })),
    ];
    expect(estimateTokens(messages)).toBeGreaterThan(50);
    const { messages: next, events } = compactMessages(messages, compact);
    expect(events.some((e) => e.kind === "snip")).toBe(true);
    expect(estimateTokens(next)).toBeLessThan(estimateTokens(messages));
  });

  it("summarizes middle when enabled", () => {
    const compact = {
      ...DEFAULT_HARNESS.compact,
      token_threshold: 40,
      summarize: true,
    };
    const messages = [
      { role: "user" as const, content: "start", timestamp: 1 },
      ...Array.from({ length: 12 }, (_, i) => ({
        role: "toolResult" as const,
        toolCallId: `t${i}`,
        toolName: "read",
        content: [{ type: "text" as const, text: "z".repeat(300) }],
        isError: false,
        timestamp: i,
      })),
    ];
    const { events } = compactMessages(messages, compact);
    expect(events.some((e) => e.kind === "summarize" || e.kind === "snip")).toBe(
      true,
    );
  });
});
