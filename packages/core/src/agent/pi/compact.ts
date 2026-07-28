import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { newId } from "../../kernel/ids.js";
import type { HarnessCompactConfig } from "./harness-config.js";
import { formatCompactSummaryMessage } from "./compact-prompt.js";

export type CompactEvent = {
  kind: "spill" | "snip" | "summarize";
  detail: string;
};

/** Rough token estimate (~4 chars/token). */
export function estimateTokens(messages: Message[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += JSON.stringify(m).length;
  }
  return Math.ceil(chars / 4);
}

export function spillToolResult(
  content: string,
  compact: HarnessCompactConfig,
  projectRoot: string,
): { content: string; spilled: boolean; path?: string } {
  if (!compact.enabled || content.length <= compact.spill_chars) {
    return { content, spilled: false };
  }
  const dir = join(projectRoot, ".xinhuo", "artifacts", "tool-spill");
  mkdirSync(dir, { recursive: true });
  const id = newId();
  const path = join(dir, `${id}.txt`);
  writeFileSync(path, content, "utf8");
  const preview = content.slice(0, 500);
  return {
    content: `[spilled ${content.length} chars → ${path}]\n${preview}…`,
    spilled: true,
    path,
  };
}

/**
 * If over token_threshold: truncate old toolResult bodies; optionally
 * collapse middle history into one summary user message.
 */
export function compactMessages(
  messages: Message[],
  compact: HarnessCompactConfig,
): { messages: Message[]; events: CompactEvent[] } {
  if (!compact.enabled) return { messages, events: [] };
  const events: CompactEvent[] = [];
  let next = [...messages];
  const tokens = estimateTokens(next);
  if (tokens <= compact.token_threshold) {
    return { messages: next, events };
  }

  // Snip: shrink older toolResult contents
  let snipped = 0;
  const keepTail = 6;
  next = next.map((m, i) => {
    if (i >= next.length - keepTail) return m;
    if (m.role !== "toolResult") return m;
    const tr = m as ToolResultMessage;
    const text = tr.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");
    if (text.length <= 200) return m;
    snipped += 1;
    return {
      ...tr,
      content: [
        {
          type: "text" as const,
          text: `[compacted ${text.length} chars] ${text.slice(0, 120)}…`,
        },
      ],
    };
  });
  if (snipped > 0) {
    events.push({ kind: "snip", detail: `snipped ${snipped} tool results` });
  }

  if (compact.summarize && estimateTokens(next) > compact.token_threshold) {
    const head = next.slice(0, 1);
    const tailStart = Math.max(1, next.length - keepTail);
    const mid = next.slice(1, tailStart);
    const tail = next.slice(tailStart);
    if (mid.length > 0) {
      const summaryText = mid
        .map((m) => {
          if (m.role === "user" && typeof m.content === "string") {
            return `user: ${m.content.slice(0, 80)}`;
          }
          if (m.role === "assistant") {
            return "assistant: (turn)";
          }
          if (m.role === "toolResult") {
            return `tool:${(m as ToolResultMessage).toolName}`;
          }
          return m.role;
        })
        .join("; ");
      next = [
        ...head,
        {
          role: "user" as const,
          content: formatCompactSummaryMessage(mid.length, summaryText),
          timestamp: Date.now(),
        },
        ...tail,
      ];
      events.push({
        kind: "summarize",
        detail: `collapsed ${mid.length} messages`,
      });
    }
  }

  return { messages: next, events };
}
