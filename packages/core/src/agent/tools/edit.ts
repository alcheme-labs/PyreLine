import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";
import { dryRunEdit } from "../../context/edit-pipeline.js";
import { resolveEditToolDescription } from "./edit-prompt.js";

const params_schema = z.object({
  path: z.string(),
  oldStr: z.string(),
  newStr: z.string(),
  all: z.boolean().optional(),
  hypothesis: z.string().optional(),
});

export function createEditTool(): XhTool {
  return {
    name: "edit",
    description: resolveEditToolDescription("full"),
    params_schema,
    effect_profile: "idempotent_write",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const { path, oldStr, newStr, all, hypothesis } = parsed.data;
      try {
        if (!all) {
          const dry = await dryRunEdit(ctx.fs, {
            file: path,
            old_str: oldStr,
            new_str: newStr,
            hypothesis: hypothesis ?? "edit",
          });
          if (!dry.ok) {
            return {
              content: `dry-run failed: ${dry.reason}`,
              is_error: true,
              detail: { reason: dry.reason },
            };
          }
          const { replaced } = await ctx.fs.replace(path, oldStr, newStr, false);
          return {
            content: `replaced ${replaced} occurrence(s) in ${path}`,
            detail: { replaced, preview_diff: dry.preview_diff },
          };
        }

        let current: string;
        try {
          current = await ctx.fs.read(path);
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            is_error: true,
          };
        }
        if (!current.includes(oldStr)) {
          return {
            content: "dry-run failed: old_str_not_found",
            is_error: true,
            detail: { reason: "old_str_not_found" },
          };
        }
        const next = current.split(oldStr).join(newStr);
        if (next === current) {
          return {
            content: "dry-run failed: no_change",
            is_error: true,
            detail: { reason: "no_change" },
          };
        }
        const preview_diff = createTwoFilesPatch(
          path,
          path,
          current,
          next,
          "before",
          "after",
        );
        const { replaced } = await ctx.fs.replace(path, oldStr, newStr, true);
        return {
          content: `replaced ${replaced} occurrence(s) in ${path}`,
          detail: { replaced, preview_diff },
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
