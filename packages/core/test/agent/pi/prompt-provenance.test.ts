import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDefaultCodingSystemPrompt } from "../../../src/agent/pi/default-system-prompt.js";

const sourceFiles = [
  "../../../src/agent/pi/compact-prompt.ts",
  "../../../src/agent/pi/default-system-prompt.ts",
  "../../../src/agent/pi/plan-ask-prompts.ts",
  "../../../src/agent/nodes/clarify-node.ts",
  "../../../src/agent/tools/bash-prompt.ts",
  "../../../src/agent/tools/edit-prompt.ts",
  "../../../src/agent/tools/invoke-agent-prompt.ts",
  "../../../src/agent/tools/load-tool-prompt.ts",
  "../../../src/agent/tools/read-prompt.ts",
  "../../../src/agent/tools/todo-prompt.ts",
  "../../../src/memory/service-prompts.ts",
];

describe("PYRELINE prompt provenance", () => {
  it("uses product-owned source descriptions", () => {
    const source = sourceFiles
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");

    expect(source).not.toMatch(/clause-level adaptation/i);
    expect(source).not.toMatch(/design inherited/i);
    expect(source).not.toMatch(/XinHuo-adapted/i);
    expect(source).not.toMatch(/adapted from battle-tested/i);
    expect(source).not.toMatch(
      /CC (?:SessionMemory|ToolSearch|services)|(?:Agent|Bash|TodoWrite)Tool\/prompt\.ts/i,
    );
    expect(source).not.toMatch(
      /Aider-style|Aider\/CC|OpenCode\/CC|CC-like|CC\/OpenCode|MagicDocs-style|Pi-like/i,
    );
    expect(source).not.toMatch(
      /EnterPlanMode|AskUserQuestion(?:-style| analogue)|File(?:Read|Edit)Tool-style/i,
    );
  });

  it("does not emit third-party product comparisons", () => {
    const prompt = buildDefaultCodingSystemPrompt().replaceAll("CLAUDE.md", "");
    expect(prompt).not.toMatch(/Claude Code|Aider|OpenCode|MagicDocs|\bCC\b/);
  });
});
