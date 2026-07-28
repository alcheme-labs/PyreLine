import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";

const params_schema = z.object({
  pattern: z.string(),
  cwd: z.string().default("."),
  glob: z.string().optional(),
});

export function createGrepTool(): XhTool {
  return {
    name: "grep",
    description:
      "Search file contents with regex (prefer over grep/rg via bash). Optional glob filter.",
    params_schema,
    effect_profile: "read_only",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      try {
        const hits = await ctx.fs.grep(
          parsed.data.pattern,
          parsed.data.cwd,
          parsed.data.glob,
        );
        const content = hits
          .map((h) => `${h.file}:${h.line}:${h.text}`)
          .join("\n");
        return { content, detail: hits };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        };
      }
    },
  };
}
