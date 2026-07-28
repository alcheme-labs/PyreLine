import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { dryRunEdit } from "../../context/edit-pipeline.js";

const params_schema = z.object({
  path: z.string(),
  content: z.string(),
  hypothesis: z.string().optional(),
});

export function createWriteTool(): XhTool {
  return {
    name: "write",
    description:
      "Create or overwrite a file (prefer over bash heredoc/echo). Prefer edit for existing files; use write for new files or full rewrites when necessary.",
    params_schema,
    effect_profile: "idempotent_write",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const { path, content, hypothesis } = parsed.data;
      try {
        const dry = await dryRunEdit(ctx.fs, {
          file: path,
          new_str: content,
          hypothesis: hypothesis ?? "write",
        });
        if (!dry.ok) {
          return {
            content: `dry-run failed: ${dry.reason}`,
            is_error: true,
            detail: { reason: dry.reason },
          };
        }
        await ctx.fs.write(path, content);
        return {
          content: `wrote ${path}`,
          detail: { preview_diff: dry.preview_diff },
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
