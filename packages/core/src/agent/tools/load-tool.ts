import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { resolveLoadToolDescription } from "./load-tool-prompt.js";

export const LOAD_TOOL_NAME = "load_tool";

/**
 * Meta-tool: when harness.tools.deferred is on, model calls this to pull
 * schemas into the active tool pool for subsequent turns.
 */
export function createLoadToolTool(onLoad: (names: string[]) => string[]): XhTool {
  return {
    name: LOAD_TOOL_NAME,
    description: resolveLoadToolDescription("full"),
    params_schema: z.object({
      names: z.array(z.string()).min(1),
    }),
    effect_profile: "read_only",
    async execute(params: unknown, _ctx: ToolExecContext): Promise<ToolOutcome> {
      const p = params as { names: string[] };
      const loaded = onLoad(p.names);
      return {
        content: `Loaded tools: ${loaded.join(", ") || "(none matched)"}`,
      };
    },
  };
}
