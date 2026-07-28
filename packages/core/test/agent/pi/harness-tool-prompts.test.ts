import { describe, expect, it } from "vitest";
import {
  harnessForModelMode,
  parseHarnessConfig,
} from "../../../src/agent/pi/harness-config.js";

describe("harness tool prompt presets", () => {
  it("defaults to full tool prompts + progress/plan hints", () => {
    const h = parseHarnessConfig(undefined);
    expect(h.tools.bash_prompt).toBe("full");
    expect(h.tools.invoke_agent_prompt).toBe("full");
    expect(h.tools.edit_prompt).toBe("full");
    expect(h.tools.read_prompt).toBe("full");
    expect(h.tools.load_tool_prompt).toBe("full");
    expect(h.tools.bash_include_git_guide).toBe(true);
    expect(h.prompt.progress_hints).toBe(true);
    expect(h.prompt.plan_ask_hints).toBe(true);
  });

  it("parses short overrides from canvas config", () => {
    const h = parseHarnessConfig({
      prompt: { progress_hints: false, plan_ask_hints: false },
      tools: {
        bash_prompt: "short",
        invoke_agent_prompt: "short",
        edit_prompt: "short",
        read_prompt: "short",
        load_tool_prompt: "short",
        bash_include_git_guide: false,
      },
    });
    expect(h.tools.bash_prompt).toBe("short");
    expect(h.tools.invoke_agent_prompt).toBe("short");
    expect(h.tools.edit_prompt).toBe("short");
    expect(h.tools.read_prompt).toBe("short");
    expect(h.tools.load_tool_prompt).toBe("short");
    expect(h.tools.bash_include_git_guide).toBe(false);
    expect(h.prompt.progress_hints).toBe(false);
    expect(h.prompt.plan_ask_hints).toBe(false);
  });

  it("completion mode strips progress/plan_ask hints", () => {
    const h = parseHarnessConfig(undefined);
    const c = harnessForModelMode(h, "completion");
    expect(c.prompt.progress_hints).toBe(false);
    expect(c.prompt.plan_ask_hints).toBe(false);
    expect(harnessForModelMode(h, "tool_loop").prompt.progress_hints).toBe(
      true,
    );
  });
});
