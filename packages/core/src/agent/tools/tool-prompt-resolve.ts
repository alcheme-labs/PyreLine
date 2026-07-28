import type { HarnessConfig } from "../pi/harness-config.js";
import type { XhTool } from "./index.js";
import { resolveBashToolDescription } from "./bash-prompt.js";
import { resolveInvokeAgentToolDescription } from "./invoke-agent-prompt.js";
import { resolveEditToolDescription } from "./edit-prompt.js";
import { resolveReadToolDescription } from "./read-prompt.js";
import { resolveLoadToolDescription } from "./load-tool-prompt.js";
import { INVOKE_AGENT_TOOL_NAME } from "./invoke-agent.js";
import { LOAD_TOOL_NAME } from "./load-tool.js";

/** Apply canvas/harness tool prompt presets onto tool descriptions for callModel. */
export function withResolvedToolDescriptions(
  tools: XhTool[],
  harness: HarnessConfig,
): XhTool[] {
  const bashDetail = harness.tools.bash_prompt;
  const agentDetail = harness.tools.invoke_agent_prompt;
  const includeGit = harness.tools.bash_include_git_guide;
  const editDetail = harness.tools.edit_prompt;
  const readDetail = harness.tools.read_prompt;
  const loadDetail = harness.tools.load_tool_prompt;

  return tools.map((t) => {
    if (t.name === "bash") {
      return {
        ...t,
        description: resolveBashToolDescription(bashDetail, {
          includeGitGuide: includeGit,
        }),
      };
    }
    if (t.name === INVOKE_AGENT_TOOL_NAME) {
      return {
        ...t,
        description: resolveInvokeAgentToolDescription(agentDetail),
      };
    }
    if (t.name === "edit") {
      return { ...t, description: resolveEditToolDescription(editDetail) };
    }
    if (t.name === "read") {
      return { ...t, description: resolveReadToolDescription(readDetail) };
    }
    if (t.name === LOAD_TOOL_NAME) {
      return { ...t, description: resolveLoadToolDescription(loadDetail) };
    }
    return t;
  });
}
