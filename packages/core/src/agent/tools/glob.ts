import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";

const params_schema = z.object({
  pattern: z.string(),
  cwd: z.string().default("."),
});

export function createGlobTool(): XhTool {
  return {
    name: "glob",
    description:
      "Find files by glob pattern (prefer over find via bash).",
    params_schema,
    effect_profile: "read_only",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      try {
        const files = await ctx.fs.glob(parsed.data.pattern, parsed.data.cwd);
        return { content: files.join("\n"), detail: files };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        };
      }
    },
  };
}
