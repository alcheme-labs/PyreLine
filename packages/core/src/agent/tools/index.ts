import { z } from "zod";
import type { FsOperations, ShellOperations } from "../operations.js";

export interface ToolExecContext {
  fs: FsOperations;
  shell: ShellOperations;
  projectRoot: string;
  signal: AbortSignal;
}

export interface ToolOutcome {
  content: string;
  detail?: unknown;
  is_error?: boolean;
}

export interface XhTool {
  name: string;
  description: string;
  params_schema: z.ZodType;
  effect_profile: "read_only" | "idempotent_write" | "non_idempotent";
  execute(params: unknown, ctx: ToolExecContext): Promise<ToolOutcome>;
}

import { createReadTool } from "./read.js";
import { createWriteTool } from "./write.js";
import { createEditTool } from "./edit.js";
import { createLsTool } from "./ls.js";
import { createGlobTool } from "./glob.js";
import { createGrepTool } from "./grep.js";
import { createBashTool } from "./bash.js";
import { createGitTool } from "./git.js";

export function buildToolset(
  _ctx: Omit<ToolExecContext, "signal">,
): XhTool[] {
  return [
    createReadTool(),
    createWriteTool(),
    createEditTool(),
    createLsTool(),
    createGlobTool(),
    createGrepTool(),
    createBashTool(),
    createGitTool(),
  ];
}
