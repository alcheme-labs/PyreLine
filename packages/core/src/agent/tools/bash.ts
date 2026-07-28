import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { resolveBashToolDescription } from "./bash-prompt.js";

const params_schema = z.object({
  command: z.string(),
  timeoutMs: z.number().int().positive().default(30_000),
});

export function createBashTool(): XhTool {
  return {
    name: "bash",
    // Default full; free-loop re-resolves from harness.tools.bash_prompt each turn.
    description: resolveBashToolDescription("full"),
    params_schema,
    effect_profile: "non_idempotent",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const { command, timeoutMs } = parsed.data;
      try {
        const result = await ctx.shell.exec(command, {
          cwd: ctx.projectRoot,
          timeoutMs,
          signal: ctx.signal,
        });
        const content = [
          result.stdout,
          result.stderr ? `stderr:\n${result.stderr}` : "",
          `exit_code=${result.exit_code}`,
          result.truncated ? "truncated=true" : "",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          content,
          detail: result,
          is_error: result.exit_code !== 0,
        };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        };
      }
    },
  };
}
