import type { Message } from "@earendil-works/pi-ai";
import type { HarnessConfig } from "./harness-config.js";
import { TODO_PROGRESS_SYSTEM_CLAUSE } from "../tools/todo-prompt.js";
import {
  ASK_USER_DISCIPLINE,
  PLAN_MODE_DISCIPLINE,
} from "./plan-ask-prompts.js";

export type DynamicContextParts = {
  memory?: string | null;
  causal?: string | null;
  project_files?: Array<{ path: string; content: string }>;
  git_status?: string | null;
  catalog?: string | null;
  deferred_tools?: string[];
};

export type PromptLayers = {
  static_prompt: string;
  dynamic_block: string;
  /** systemPrompt for callModel */
  system_for_model: string;
  /** user message to inject this turn, or null */
  reminder_message: string | null;
};

/** Reminder / dynamic section kinds (stable titles for models + Inspector). */
export type PromptSectionKind =
  | "Date"
  | "MemoryContext"
  | "CausalExperience"
  | "ProjectFiles"
  | "GitStatus"
  | "CallableAgents"
  | "DeferredTools";

function joinSections(
  parts: Array<{ title: PromptSectionKind | string; body: string }>,
): string {
  return parts
    .filter((p) => p.body.trim().length > 0)
    .map((p) => `# ${p.title}\n${p.body.trim()}`)
    .join("\n\n");
}

function withHarnessStaticClauses(
  staticPrompt: string,
  harness: HarnessConfig,
): string {
  const extras: string[] = [];
  if (harness.prompt.progress_hints) extras.push(TODO_PROGRESS_SYSTEM_CLAUSE);
  if (harness.prompt.plan_ask_hints) {
    extras.push(PLAN_MODE_DISCIPLINE, ASK_USER_DISCIPLINE);
  }
  if (extras.length === 0) return staticPrompt;
  return `${staticPrompt}\n\n${extras.join("\n\n")}`;
}

/** Pure: assemble static + dynamic for one turn. */
export function buildPromptLayers(
  staticPrompt: string,
  harness: HarnessConfig,
  parts: DynamicContextParts,
  nowMs: number = Date.now(),
): PromptLayers {
  staticPrompt = withHarnessStaticClauses(staticPrompt, harness);
  const dyn = harness.prompt.dynamic;
  const sections: Array<{ title: PromptSectionKind; body: string }> = [];

  if (dyn.date) {
    sections.push({
      title: "Date",
      body: new Date(nowMs).toISOString().slice(0, 10),
    });
  }
  const memOn =
    dyn.memory &&
    harness.prompt.memory_policy.enabled &&
    harness.prompt.memory_policy.intensity !== "off" &&
    harness.prompt.memory_policy.when !== "supervisor_only";
  if (memOn && parts.memory) {
    sections.push({ title: "MemoryContext", body: parts.memory });
  }
  if (dyn.causal && parts.causal) {
    sections.push({ title: "CausalExperience", body: parts.causal });
  }
  if (dyn.project_files?.length && parts.project_files?.length) {
    const body = parts.project_files
      .map((f) => `## ${f.path}\n${f.content}`)
      .join("\n\n");
    sections.push({ title: "ProjectFiles", body });
  }
  if (dyn.git_status && parts.git_status) {
    sections.push({ title: "GitStatus", body: parts.git_status });
  }
  if (dyn.callable_catalog && parts.catalog) {
    sections.push({ title: "CallableAgents", body: parts.catalog });
  }
  if (parts.deferred_tools && parts.deferred_tools.length > 0) {
    sections.push({
      title: "DeferredTools",
      body: `Schemas not loaded. Use load_tool to enable: ${parts.deferred_tools.join(", ")}`,
    });
  }

  const dynamic_block = joinSections(sections);
  const prefix = harness.prompt.reminder_prefix;

  if (harness.prompt.inject_as === "system_tail") {
    return {
      static_prompt: staticPrompt,
      dynamic_block,
      system_for_model: dynamic_block
        ? `${staticPrompt}\n\n${dynamic_block}`
        : staticPrompt,
      reminder_message: null,
    };
  }

  return {
    static_prompt: staticPrompt,
    dynamic_block,
    system_for_model: staticPrompt,
    reminder_message: dynamic_block
      ? `${prefix}\n${dynamic_block}`
      : null,
  };
}

/** Drop prior user messages that are harness reminders (same prefix). */
export function stripReminderMessages(
  messages: Message[],
  prefix: string,
): void {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (
      m.role === "user" &&
      typeof m.content === "string" &&
      m.content.startsWith(prefix)
    ) {
      messages.splice(i, 1);
    }
  }
}

export async function collectDynamicParts(input: {
  harness: HarnessConfig;
  fs: { read(path: string): Promise<string> };
  shell?: {
    exec(
      cmd: string,
      opts: { cwd: string; timeoutMs: number; signal?: AbortSignal },
    ): Promise<{ stdout: string; exit_code: number }>;
  };
  project_root: string;
  signal?: AbortSignal;
  memory?: () => string | null | Promise<string | null>;
  causal?: () => string | null | Promise<string | null>;
  catalog?: string | null;
  deferred_tools?: string[];
}): Promise<DynamicContextParts> {
  const dyn = input.harness.prompt.dynamic;
  const out: DynamicContextParts = {
    catalog: dyn.callable_catalog ? input.catalog ?? null : null,
    deferred_tools: input.deferred_tools,
  };

  const wantMem =
    input.harness.prompt.memory_policy.enabled &&
    input.harness.prompt.memory_policy.intensity !== "off" &&
    input.harness.prompt.memory_policy.when !== "supervisor_only" &&
    (dyn.memory || input.harness.prompt.memory_policy.enabled);
  if (wantMem && input.memory) {
    out.memory = await input.memory();
  }
  if (dyn.causal && input.causal) {
    out.causal = await input.causal();
  }

  if (dyn.project_files.length > 0) {
    const files: Array<{ path: string; content: string }> = [];
    for (const rel of dyn.project_files) {
      try {
        const content = await input.fs.read(rel);
        if (content.trim()) {
          files.push({
            path: rel,
            content:
              content.length > 4000 ? content.slice(0, 4000) + "…" : content,
          });
        }
      } catch {
        // missing file ok
      }
    }
    out.project_files = files;
  }

  if (dyn.git_status && input.shell) {
    try {
      const r = await input.shell.exec("git status -sb", {
        cwd: input.project_root,
        timeoutMs: 5000,
        signal: input.signal,
      });
      if (r.exit_code === 0) {
        const body =
          r.stdout.length > 2000 ? r.stdout.slice(0, 2000) + "…" : r.stdout;
        out.git_status =
          "Git status snapshot at injection time (may be stale; refresh with tools if needed):\n" +
          (body.trim() || "(clean)");
      }
    } catch {
      // ignore
    }
  }

  return out;
}
