/** tool_loop.config.harness — canvas-configurable Free Loop policy. */

import {
  DEFAULT_MEMORY_POLICY,
  parseMemoryPolicy,
  type MemoryPolicy,
} from "../../memory/memory-policy.js";

export type HarnessInjectAs = "system_tail" | "user_reminder";

export type HarnessPromptDynamic = {
  memory: boolean;
  causal: boolean;
  project_files: string[];
  git_status: boolean;
  date: boolean;
  callable_catalog: boolean;
};

export type HarnessPromptConfig = {
  dynamic: HarnessPromptDynamic;
  inject_as: HarnessInjectAs;
  reminder_prefix: string;
  memory_policy: MemoryPolicy;
  /** Inject TodoWrite-style progress discipline into system each turn. */
  progress_hints: boolean;
  /** Inject plan-then-execute + ask-user discipline clauses. */
  plan_ask_hints: boolean;
};

export type HarnessCompactConfig = {
  enabled: boolean;
  token_threshold: number;
  spill_chars: number;
  summarize: boolean;
};

export type ToolPromptDetail = "full" | "short";

export type HarnessToolsConfig = {
  streaming_execute: boolean;
  readonly_parallel: boolean;
  max_parallel: number;
  deferred: boolean;
  always_load: string[];
  /** Bash tool description density (CC BashTool ~21KB clauses when full). */
  bash_prompt: ToolPromptDetail;
  /** Include git commit/PR guide inside full bash description. */
  bash_include_git_guide: boolean;
  /** invoke_agent description density (CC AgentTool briefing clauses when full). */
  invoke_agent_prompt: ToolPromptDetail;
  edit_prompt: ToolPromptDetail;
  read_prompt: ToolPromptDetail;
  load_tool_prompt: ToolPromptDetail;
};

export type HarnessConfig = {
  prompt: HarnessPromptConfig;
  compact: HarnessCompactConfig;
  tools: HarnessToolsConfig;
};

export const DEFAULT_HARNESS: HarnessConfig = {
  prompt: {
    dynamic: {
      memory: true,
      causal: false,
      project_files: ["AGENTS.md", "CLAUDE.md"],
      git_status: true,
      date: true,
      callable_catalog: true,
    },
    inject_as: "user_reminder",
    reminder_prefix: "SYSTEM_REMINDER:",
    memory_policy: { ...DEFAULT_MEMORY_POLICY },
    progress_hints: true,
    plan_ask_hints: true,
  },
  compact: {
    enabled: true,
    token_threshold: 80_000,
    spill_chars: 20_000,
    summarize: false,
  },
  tools: {
    streaming_execute: false,
    readonly_parallel: true,
    max_parallel: 4,
    deferred: false,
    always_load: ["read", "edit", "bash", "load_tool"],
    bash_prompt: "full",
    bash_include_git_guide: true,
    invoke_agent_prompt: "full",
    edit_prompt: "full",
    read_prompt: "full",
    load_tool_prompt: "full",
  },
};

function asPromptDetail(v: unknown, fallback: ToolPromptDetail): ToolPromptDetail {
  return v === "full" || v === "short" ? v : fallback;
}

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asNum(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asStrArr(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return fallback;
  return v.filter((x): x is string => typeof x === "string" && x.length > 0);
}

/** Merge raw node.config.harness with defaults. Missing harness → defaults. */
export function parseHarnessConfig(raw: unknown): HarnessConfig {
  const base = DEFAULT_HARNESS;
  if (!raw || typeof raw !== "object") return structuredClone(base);
  const h = raw as Record<string, unknown>;
  const prompt = (h.prompt as Record<string, unknown> | undefined) ?? {};
  const dyn = (prompt.dynamic as Record<string, unknown> | undefined) ?? {};
  const compact = (h.compact as Record<string, unknown> | undefined) ?? {};
  const tools = (h.tools as Record<string, unknown> | undefined) ?? {};
  const inject =
    prompt.inject_as === "system_tail" || prompt.inject_as === "user_reminder"
      ? prompt.inject_as
      : base.prompt.inject_as;

  return {
    prompt: {
      dynamic: {
        memory: asBool(dyn.memory, base.prompt.dynamic.memory),
        causal: asBool(dyn.causal, base.prompt.dynamic.causal),
        project_files: asStrArr(
          dyn.project_files,
          base.prompt.dynamic.project_files,
        ),
        git_status: asBool(dyn.git_status, base.prompt.dynamic.git_status),
        date: asBool(dyn.date, base.prompt.dynamic.date),
        callable_catalog: asBool(
          dyn.callable_catalog,
          base.prompt.dynamic.callable_catalog,
        ),
      },
      inject_as: inject,
      reminder_prefix:
        typeof prompt.reminder_prefix === "string" &&
        prompt.reminder_prefix.length > 0
          ? prompt.reminder_prefix
          : base.prompt.reminder_prefix,
      memory_policy: parseMemoryPolicy(
        prompt.memory_policy ?? base.prompt.memory_policy,
      ),
      progress_hints: asBool(prompt.progress_hints, base.prompt.progress_hints),
      plan_ask_hints: asBool(prompt.plan_ask_hints, base.prompt.plan_ask_hints),
    },
    compact: {
      enabled: asBool(compact.enabled, base.compact.enabled),
      token_threshold: asNum(
        compact.token_threshold,
        base.compact.token_threshold,
      ),
      spill_chars: asNum(compact.spill_chars, base.compact.spill_chars),
      summarize: asBool(compact.summarize, base.compact.summarize),
    },
    tools: {
      streaming_execute: asBool(
        tools.streaming_execute,
        base.tools.streaming_execute,
      ),
      readonly_parallel: asBool(
        tools.readonly_parallel,
        base.tools.readonly_parallel,
      ),
      max_parallel: Math.max(
        1,
        asNum(tools.max_parallel, base.tools.max_parallel),
      ),
      deferred: asBool(tools.deferred, base.tools.deferred),
      always_load: asStrArr(tools.always_load, base.tools.always_load),
      bash_prompt: asPromptDetail(tools.bash_prompt, base.tools.bash_prompt),
      bash_include_git_guide: asBool(
        tools.bash_include_git_guide,
        base.tools.bash_include_git_guide,
      ),
      invoke_agent_prompt: asPromptDetail(
        tools.invoke_agent_prompt,
        base.tools.invoke_agent_prompt,
      ),
      edit_prompt: asPromptDetail(tools.edit_prompt, base.tools.edit_prompt),
      read_prompt: asPromptDetail(tools.read_prompt, base.tools.read_prompt),
      load_tool_prompt: asPromptDetail(
        tools.load_tool_prompt,
        base.tools.load_tool_prompt,
      ),
    },
  };
}

export function defaultHarnessForTemplate(): HarnessConfig {
  return structuredClone(DEFAULT_HARNESS);
}

/** Plan/completion must not inherit tool_loop todo/plan-ask system clauses. */
export function harnessForModelMode(
  harness: HarnessConfig,
  mode: "completion" | "tool_loop",
): HarnessConfig {
  if (mode !== "completion") return harness;
  return {
    ...harness,
    prompt: {
      ...harness.prompt,
      progress_hints: false,
      plan_ask_hints: false,
    },
  };
}
