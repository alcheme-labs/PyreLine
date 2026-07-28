import { describe, expect, it } from "vitest";
import { buildBashToolPrompt } from "../../../src/agent/tools/bash-prompt.js";
import { buildInvokeAgentToolPrompt } from "../../../src/agent/tools/invoke-agent-prompt.js";
import { buildEditToolPrompt } from "../../../src/agent/tools/edit-prompt.js";
import { resolveReadToolDescription } from "../../../src/agent/tools/read-prompt.js";
import { buildLoadToolPrompt } from "../../../src/agent/tools/load-tool-prompt.js";
import { withResolvedToolDescriptions } from "../../../src/agent/tools/tool-prompt-resolve.js";
import { DEFAULT_HARNESS } from "../../../src/agent/pi/harness-config.js";
import { formatCompactSummaryMessage } from "../../../src/agent/pi/compact-prompt.js";
import { TODO_PROGRESS_SYSTEM_CLAUSE } from "../../../src/agent/tools/todo-prompt.js";
import { buildPromptLayers } from "../../../src/agent/pi/prompt-layers.js";
import { z } from "zod";
import type { XhTool } from "../../../src/agent/tools/index.js";

describe("bash prompt behavior", () => {
  it("includes dedicated-tool preference, quoting, parallel, git safety, commit guide", () => {
    const p = buildBashToolPrompt({ includeGitGuide: true });
    expect(p).toContain("NOT find");
    expect(p).toContain("NOT grep or rg");
    expect(p).toContain("NOT cat/head/tail");
    expect(p).toContain("NOT sed/awk");
    expect(p).toContain("path with spaces");
    expect(p).toContain("&&");
    expect(p).toContain("DO NOT use newlines to separate commands");
    expect(p).toContain("NEVER skip hooks");
    expect(p).toContain("# Committing changes with git");
    expect(p).toContain("HEREDOC");
    expect(p).toContain("# Creating pull requests");
  });

  it("can omit git guide", () => {
    const p = buildBashToolPrompt({ includeGitGuide: false });
    expect(p).not.toContain("# Committing changes with git");
  });
});

describe("invoke-agent prompt behavior", () => {
  it("includes when/when-not and writing the prompt", () => {
    const p = buildInvokeAgentToolPrompt();
    expect(p).toContain("## When to use invoke_agent");
    expect(p).toContain("## When NOT to use invoke_agent");
    expect(p).toContain("## Writing the prompt");
    expect(p).toContain("Pass on what you already know");
    expect(p).toContain("self-contained briefing");
    expect(p).toContain("use the read tool");
    expect(p).toContain("CallableAgents");
  });
});

describe("edit/read/load manuals", () => {
  it("edit prefers uniqueness + read-first", () => {
    const p = buildEditToolPrompt();
    expect(p).toContain("oldStr");
    expect(p).toContain("all=true");
    expect(p).toContain("read tool");
  });
  it("load_tool distinguishes discovery vs fetch", () => {
    expect(buildLoadToolPrompt()).toContain("Discovery vs execution");
  });
  it("read short is compact", () => {
    expect(resolveReadToolDescription("short").length).toBeLessThan(200);
  });
});

describe("compact + progress clauses", () => {
  it("compact message keeps evidence contract", () => {
    const m = formatCompactSummaryMessage(3, "touched a.ts");
    expect(m).toContain("context_summarized");
    expect(m).toContain("definition_of_done");
    expect(m).toContain("touched a.ts");
  });
  it("progress_hints appends todo clause to system", () => {
    const h = structuredClone(DEFAULT_HARNESS);
    const layers = buildPromptLayers("STATIC", h, {});
    expect(layers.system_for_model).toContain("STATIC");
    expect(layers.system_for_model).toContain(
      TODO_PROGRESS_SYSTEM_CLAUSE.slice(0, 40),
    );
  });
});

describe("withResolvedToolDescriptions", () => {
  const stub = (name: string, description: string): XhTool => ({
    name,
    description,
    params_schema: z.object({}),
    effect_profile: "read_only",
    async execute() {
      return { content: "" };
    },
  });

  it("switches bash/edit/read/load to short via harness", () => {
    const tools = [
      stub("bash", "x"),
      stub("invoke_agent", "y"),
      stub("edit", "e"),
      stub("read", "r"),
      stub("load_tool", "l"),
    ];
    const h = structuredClone(DEFAULT_HARNESS);
    h.tools.bash_prompt = "short";
    h.tools.invoke_agent_prompt = "short";
    h.tools.edit_prompt = "short";
    h.tools.read_prompt = "short";
    h.tools.load_tool_prompt = "short";
    const out = withResolvedToolDescriptions(tools, h);
    for (const t of out) {
      expect(t.description.length).toBeLessThan(400);
    }
  });
});
