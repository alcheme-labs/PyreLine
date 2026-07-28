import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { resolveReadToolDescription } from "./read-prompt.js";

const params_schema = z.object({
  path: z.string(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
});

export function createReadTool(): XhTool {
  return {
    name: "read",
    description: resolveReadToolDescription("full"),
    params_schema,
    effect_profile: "read_only",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const { path, offset, limit } = parsed.data;
      try {
        const content = await ctx.fs.read(path, { offset, limit });
        return { content };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        };
      }
    },
  };
}
