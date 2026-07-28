import { z } from "zod";
import type { ToolExecContext, ToolOutcome, XhTool } from "./index.js";

const ALLOWED = new Set(["status", "diff", "log", "add", "commit", "checkout"]);

const params_schema = z.object({
  args: z.array(z.string()).min(1),
});

function validateGitArgs(args: string[]): string | null {
  const sub = args[0]!;
  if (!ALLOWED.has(sub)) {
    return `git subcommand not allowed: ${sub} (whitelist: status|diff|log|add|commit|checkout -- <path>)`;
  }
  if (sub === "checkout") {
    if (args.length !== 3 || args[1] !== "--" || !args[2]) {
      return "git checkout only allows: checkout -- <path>";
    }
  }
  return null;
}

export function createGitTool(): XhTool {
  return {
    name: "git",
    description:
      "Run a whitelisted git subcommand: status|diff|log|add|commit|checkout -- <path>",
    params_schema,
    effect_profile: "non_idempotent",
    async execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome> {
      const parsed = params_schema.safeParse(params);
      if (!parsed.success) {
        return { content: parsed.error.message, is_error: true };
      }
      const denied = validateGitArgs(parsed.data.args);
      if (denied) {
        return { content: denied, is_error: true };
      }
      const cmd = ["git", ...parsed.data.args]
        .map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))
        .join(" ");
      try {
        const result = await ctx.shell.exec(cmd, {
          cwd: ctx.projectRoot,
          timeoutMs: 30_000,
          signal: ctx.signal,
        });
        const content = [
          result.stdout,
          result.stderr ? `stderr:\n${result.stderr}` : "",
          `exit_code=${result.exit_code}`,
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
