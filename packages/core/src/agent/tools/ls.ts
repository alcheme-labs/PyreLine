import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";

const params_schema = z.object({
  path: z.string().default("."),
});

export function createLsTool(): XhTool {
  return {
    name: "ls",
    description: "List directory entries relative to the project root",
    params_schema,
    effect_profile: "read_only",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params ?? {});
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      try {
        const entries = await ctx.fs.list(parsed.data.path);
        return { content: entries.join("\n"), detail: entries };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        };
      }
    },
  };
}
