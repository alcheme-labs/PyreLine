import type { ReactNode } from "react";
import type { LoopSpec, NodeInstance } from "@xinhuo/contracts";
import { useI18n } from "../i18n/I18nContext";
import { fieldHint, nodeMeta } from "../i18n/nodeCatalog";

function FieldLabel({
  locale,
  name,
  hintKey,
  children,
}: {
  locale: "zh" | "en";
  name: string;
  hintKey?: string;
  children: ReactNode;
}) {
  const hint = fieldHint(locale, hintKey ?? name);
  return (
    <label>
      <span className="field-label-row">
        <span>{name}</span>
      </span>
      {hint ? <span className="field-hint">{hint}</span> : null}
      {children}
    </label>
  );
}

const TOOL_OPTIONS = [
  "read",
  "write",
  "edit",
  "ls",
  "glob",
  "grep",
  "bash",
  "git",
  "invoke_agent",
];

function readStr(config: Record<string, unknown>, key: string): string {
  const v = config[key];
  if (v === undefined || v === null) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return String(v);
  }
  return JSON.stringify(v, null, 2);
}

export function NodeInspector(props: {
  spec: LoopSpec;
  nodeId: string | null;
  onChange(next: LoopSpec): void;
  onClose(): void;
}) {
  const { locale, t, ui } = useI18n();
  if (!props.nodeId) return null;
  const node = props.spec.nodes.find((n) => n.node_id === props.nodeId);
  if (!node) return null;

  const typeId = node.type_ref.type_id;
  const meta = nodeMeta(locale, typeId);
  const recovery = String(node.policy_overrides.recovery ?? "");
  const allowTools = Array.isArray(node.config.allow_tools)
    ? (node.config.allow_tools as string[])
    : [];

  const patchNode = (patch: Partial<NodeInstance>) => {
    props.onChange({
      ...props.spec,
      nodes: props.spec.nodes.map((n) =>
        n.node_id === node.node_id ? { ...n, ...patch } : n,
      ),
    });
  };

  const patchConfig = (key: string, value: unknown) => {
    patchNode({ config: { ...node.config, [key]: value } });
  };

  const toggleTool = (name: string) => {
    const next = allowTools.includes(name)
      ? allowTools.filter((t) => t !== name)
      : [...allowTools, name];
    patchConfig("allow_tools", next);
  };

  const remove = () => {
    props.onChange({
      ...props.spec,
      nodes: props.spec.nodes.filter((n) => n.node_id !== node.node_id),
      edges: props.spec.edges.filter(
        (e) =>
          e.transition.source_node !== node.node_id &&
          e.transition.target_node !== node.node_id,
      ),
    });
    props.onClose();
  };

  const isModel =
    typeId === "model.tool_loop" || typeId === "model.completion";

  return (
    <aside className="node-inspector">
      <header>
        <strong>{t.canvas.nodeProps}</strong>
        <button type="button" onClick={props.onClose}>
          ×
        </button>
      </header>
      <div className="node-role">
        <div className="node-role-title">{meta.title}</div>
        <div className="node-role-desc">{meta.desc}</div>
        {meta.when ? (
          <div className="node-role-when">
            <strong>{ui.nodeInspector.usage}</strong> {meta.when}
          </div>
        ) : null}
      </div>
      <FieldLabel locale={locale} name="node_id">
        <input value={node.node_id} readOnly />
      </FieldLabel>
      <FieldLabel locale={locale} name={t.canvas.typeId} hintKey="node_id">
        <input value={typeId} readOnly />
      </FieldLabel>
      <FieldLabel locale={locale} name="label">
        <input
          value={node.label ?? ""}
          placeholder={meta.short}
          onChange={(e) => patchNode({ label: e.target.value })}
        />
      </FieldLabel>

      {isModel && (
        <FieldLabel locale={locale} name="system_prompt">
          <textarea
            rows={8}
            value={readStr(node.config, "system_prompt")}
            onChange={(e) => patchConfig("system_prompt", e.target.value)}
          />
        </FieldLabel>
      )}

      {typeId === "model.tool_loop" && (
        <fieldset className="tool-allow">
          <legend>{ui.nodeInspector.guardLegend}</legend>
          <p className="field-hint block">
            {ui.nodeInspector.guardHint}
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={
                Boolean(
                  (
                    node.config.supervisor as
                      | { deviation?: { enabled?: boolean } }
                      | undefined
                  )?.deviation?.enabled ??
                    (node.config.supervisor ? true : false),
                )
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const deviation = {
                  ...((prev.deviation as object) ?? {}),
                  enabled: e.target.checked,
                  on_hit:
                    (prev.deviation as { on_hit?: string } | undefined)
                      ?.on_hit ?? "steer",
                };
                patchConfig("supervisor", { ...prev, deviation });
              }}
            />
            <span>
              deviation.enabled
              <span className="field-hint inline">
                {fieldHint(locale, "deviation.enabled")}
              </span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={Boolean(
                (node.config.supervisor as { memory_refresh?: boolean } | undefined)
                  ?.memory_refresh,
              )}
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  memory_refresh: e.target.checked,
                });
              }}
            />
            <span>
              memory_refresh
              <span className="field-hint inline">
                {fieldHint(locale, "memory_refresh")}
              </span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={Boolean(
                (node.config.supervisor as { causal_recall?: boolean } | undefined)
                  ?.causal_recall,
              )}
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  causal_recall: e.target.checked,
                });
              }}
            />
            <span>
              causal_recall
              <span className="field-hint inline">
                {fieldHint(locale, "causal_recall")}
              </span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={Boolean(
                (
                  node.config.supervisor as
                    | { goal_check?: { enabled?: boolean } }
                    | undefined
                )?.goal_check?.enabled,
              )}
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const gc =
                  typeof prev.goal_check === "object" && prev.goal_check
                    ? (prev.goal_check as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  goal_check: {
                    every_n_turns: 5,
                    on_drift: "ask",
                    ...gc,
                    enabled: e.target.checked,
                  },
                });
              }}
            />
            <span>
              goal_check.enabled
              <span className="field-hint inline">
                {fieldHint(locale, "goal_check.enabled")}
              </span>
            </span>
          </label>
          <label>
            goal_check.every_n
            <span className="field-hint">
              {fieldHint(locale, "goal_check.every_n")}
            </span>
            <input
              type="number"
              min={1}
              value={
                (
                  node.config.supervisor as
                    | { goal_check?: { every_n_turns?: number } }
                    | undefined
                )?.goal_check?.every_n_turns ?? 5
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const gc =
                  typeof prev.goal_check === "object" && prev.goal_check
                    ? (prev.goal_check as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  goal_check: {
                    enabled: false,
                    on_drift: "ask",
                    ...gc,
                    every_n_turns: Math.max(1, Number(e.target.value) || 5),
                  },
                });
              }}
            />
          </label>
          <label>
            goal_check.on_drift
            <select
              value={
                (
                  node.config.supervisor as
                    | { goal_check?: { on_drift?: string } }
                    | undefined
                )?.goal_check?.on_drift ?? "ask"
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const gc =
                  typeof prev.goal_check === "object" && prev.goal_check
                    ? (prev.goal_check as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  goal_check: {
                    enabled: false,
                    every_n_turns: 5,
                    ...gc,
                    on_drift: e.target.value,
                  },
                });
              }}
            >
              <option value="ask">ask</option>
              <option value="steer">steer</option>
              <option value="warn">warn</option>
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={
                (
                  node.config.supervisor as
                    | {
                        goal_check?: {
                          milestone?: { enabled?: boolean };
                        };
                      }
                    | undefined
                )?.goal_check?.milestone?.enabled !== false
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const gc =
                  typeof prev.goal_check === "object" && prev.goal_check
                    ? (prev.goal_check as Record<string, unknown>)
                    : {};
                const ms =
                  typeof gc.milestone === "object" && gc.milestone
                    ? (gc.milestone as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  goal_check: {
                    enabled: false,
                    every_n_turns: 5,
                    on_drift: "ask",
                    ...gc,
                    milestone: {
                      stall_after_turns: 10,
                      ...ms,
                      enabled: e.target.checked,
                    },
                  },
                });
              }}
            />
            goal_check.milestone.enabled
          </label>
          <label>
            milestone.stall_after_turns
            <input
              type="number"
              min={1}
              value={
                (
                  node.config.supervisor as
                    | {
                        goal_check?: {
                          milestone?: { stall_after_turns?: number };
                        };
                      }
                    | undefined
                )?.goal_check?.milestone?.stall_after_turns ?? 10
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                const gc =
                  typeof prev.goal_check === "object" && prev.goal_check
                    ? (prev.goal_check as Record<string, unknown>)
                    : {};
                const ms =
                  typeof gc.milestone === "object" && gc.milestone
                    ? (gc.milestone as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  goal_check: {
                    enabled: false,
                    every_n_turns: 5,
                    on_drift: "ask",
                    ...gc,
                    milestone: {
                      enabled: true,
                      ...ms,
                      stall_after_turns: Math.max(
                        1,
                        Number(e.target.value) || 10,
                      ),
                    },
                  },
                });
              }}
            />
          </label>
          <label>
            on_hit
            <select
              value={
                (
                  node.config.supervisor as
                    | { deviation?: { on_hit?: string } }
                    | undefined
                )?.deviation?.on_hit ?? "steer"
              }
              onChange={(e) => {
                const prev =
                  typeof node.config.supervisor === "object" &&
                  node.config.supervisor
                    ? (node.config.supervisor as Record<string, unknown>)
                    : {};
                patchConfig("supervisor", {
                  ...prev,
                  deviation: {
                    ...((prev.deviation as object) ?? { enabled: true }),
                    on_hit: e.target.value,
                  },
                });
              }}
            >
              <option value="steer">steer</option>
              <option value="ask">ask</option>
              <option value="block">block</option>
              <option value="warn">warn</option>
            </select>
          </label>
        </fieldset>
      )}

      {typeId === "model.tool_loop" && (
        <fieldset className="tool-allow">
          <legend>{t.canvas.harnessPrompt}</legend>
          {(() => {
            const DEFAULT_HARNESS = {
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
            const h = {
              ...DEFAULT_HARNESS,
              ...(typeof node.config.harness === "object" && node.config.harness
                ? (node.config.harness as Record<string, unknown>)
                : {}),
            };
            const prompt = {
              ...DEFAULT_HARNESS.prompt,
              ...(typeof h.prompt === "object" && h.prompt
                ? (h.prompt as Record<string, unknown>)
                : {}),
            };
            const dyn = {
              ...DEFAULT_HARNESS.prompt.dynamic,
              ...(typeof prompt.dynamic === "object" && prompt.dynamic
                ? (prompt.dynamic as Record<string, unknown>)
                : {}),
            };
            const patchHarness = (next: Record<string, unknown>) =>
              patchConfig("harness", next);
            const patchPrompt = (p: Record<string, unknown>) =>
              patchHarness({
                ...DEFAULT_HARNESS,
                ...h,
                prompt: { ...prompt, ...p },
              });
            const patchDyn = (key: string, val: unknown) =>
              patchPrompt({ dynamic: { ...dyn, [key]: val } });
            const promptRec = prompt as Record<string, unknown>;
            const memPolicy = {
              enabled: true,
              top_k: 12,
              min_score: 0,
              when: "each_turn",
              intensity: "full",
              ...(typeof promptRec.memory_policy === "object" &&
              promptRec.memory_policy
                ? (promptRec.memory_policy as Record<string, unknown>)
                : {}),
            };
            const patchMemPolicy = (p: Record<string, unknown>) =>
              patchPrompt({ memory_policy: { ...memPolicy, ...p } });
            const dynKeys = [
              "memory",
              "causal",
              "git_status",
              "date",
              "callable_catalog",
            ] as const;
            return (
              <>
                {dynKeys.map((k) => (
                  <label key={k} className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(dyn[k])}
                      onChange={(e) => patchDyn(k, e.target.checked)}
                    />
                    dynamic.{k}
                  </label>
                ))}
                <label>
                  memory when
                  <select
                    value={String(memPolicy.when)}
                    onChange={(e) => patchMemPolicy({ when: e.target.value })}
                  >
                    <option value="run_start">run_start</option>
                    <option value="each_turn">each_turn</option>
                    <option value="supervisor_only">supervisor_only</option>
                  </select>
                </label>
                <label>
                  memory intensity
                  <select
                    value={String(memPolicy.intensity)}
                    onChange={(e) =>
                      patchMemPolicy({ intensity: e.target.value })
                    }
                  >
                    <option value="off">off</option>
                    <option value="light">light</option>
                    <option value="full">full</option>
                  </select>
                </label>
                <label>
                  memory top_k
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={Number(memPolicy.top_k) || 12}
                    onChange={(e) =>
                      patchMemPolicy({ top_k: Number(e.target.value) || 12 })
                    }
                  />
                </label>
                <label>
                  project_files (comma)
                  <input
                    value={
                      Array.isArray(dyn.project_files)
                        ? (dyn.project_files as string[]).join(", ")
                        : "AGENTS.md, CLAUDE.md"
                    }
                    onChange={(e) =>
                      patchDyn(
                        "project_files",
                        e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      )
                    }
                  />
                </label>
                <label>
                  inject_as
                  <select
                    value={
                      prompt.inject_as === "system_tail"
                        ? "system_tail"
                        : "user_reminder"
                    }
                    onChange={(e) => patchPrompt({ inject_as: e.target.value })}
                  >
                    <option value="user_reminder">user_reminder</option>
                    <option value="system_tail">system_tail</option>
                  </select>
                </label>
                <label>
                  reminder_prefix
                  <input
                    value={
                      typeof prompt.reminder_prefix === "string"
                        ? prompt.reminder_prefix
                        : "SYSTEM_REMINDER:"
                    }
                    onChange={(e) =>
                      patchPrompt({ reminder_prefix: e.target.value })
                    }
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={prompt.progress_hints !== false}
                    onChange={(e) =>
                      patchPrompt({ progress_hints: e.target.checked })
                    }
                  />
                  progress_hints
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={prompt.plan_ask_hints !== false}
                    onChange={(e) =>
                      patchPrompt({ plan_ask_hints: e.target.checked })
                    }
                  />
                  plan_ask_hints
                </label>
              </>
            );
          })()}
        </fieldset>
      )}

      {typeId === "model.tool_loop" && (
        <fieldset className="tool-allow">
          <legend>{t.canvas.harnessCompact}</legend>
          {(() => {
            const h =
              typeof node.config.harness === "object" && node.config.harness
                ? (node.config.harness as Record<string, unknown>)
                : {};
            const compact =
              typeof h.compact === "object" && h.compact
                ? (h.compact as Record<string, unknown>)
                : {};
            const patchCompact = (c: Record<string, unknown>) =>
              patchConfig("harness", { ...h, compact: { ...compact, ...c } });
            return (
              <>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(compact.enabled ?? true)}
                    onChange={(e) => patchCompact({ enabled: e.target.checked })}
                  />
                  compact.enabled
                </label>
                <label>
                  token_threshold
                  <input
                    type="number"
                    value={Number(compact.token_threshold ?? 80000)}
                    onChange={(e) =>
                      patchCompact({ token_threshold: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  spill_chars
                  <input
                    type="number"
                    value={Number(compact.spill_chars ?? 20000)}
                    onChange={(e) =>
                      patchCompact({ spill_chars: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(compact.summarize)}
                    onChange={(e) =>
                      patchCompact({ summarize: e.target.checked })
                    }
                  />
                  summarize
                </label>
              </>
            );
          })()}
        </fieldset>
      )}

      {typeId === "model.tool_loop" && (
        <fieldset className="tool-allow">
          <legend>{t.canvas.harnessTools}</legend>
          {(() => {
            const h =
              typeof node.config.harness === "object" && node.config.harness
                ? (node.config.harness as Record<string, unknown>)
                : {};
            const toolsCfg =
              typeof h.tools === "object" && h.tools
                ? (h.tools as Record<string, unknown>)
                : {};
            const patchTools = (c: Record<string, unknown>) =>
              patchConfig("harness", { ...h, tools: { ...toolsCfg, ...c } });
            return (
              <>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(toolsCfg.streaming_execute)}
                    onChange={(e) =>
                      patchTools({ streaming_execute: e.target.checked })
                    }
                  />
                  streaming_execute
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(toolsCfg.readonly_parallel ?? true)}
                    onChange={(e) =>
                      patchTools({ readonly_parallel: e.target.checked })
                    }
                  />
                  readonly_parallel
                </label>
                <label>
                  max_parallel
                  <input
                    type="number"
                    value={Number(toolsCfg.max_parallel ?? 4)}
                    onChange={(e) =>
                      patchTools({ max_parallel: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(toolsCfg.deferred)}
                    onChange={(e) =>
                      patchTools({ deferred: e.target.checked })
                    }
                  />
                  deferred
                </label>
                <label>
                  always_load (comma)
                  <input
                    value={
                      Array.isArray(toolsCfg.always_load)
                        ? (toolsCfg.always_load as string[]).join(", ")
                        : "read, edit, bash, load_tool"
                    }
                    onChange={(e) =>
                      patchTools({
                        always_load: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                <label>
                  bash_prompt
                  <select
                    value={
                      toolsCfg.bash_prompt === "short" ? "short" : "full"
                    }
                    onChange={(e) =>
                      patchTools({ bash_prompt: e.target.value })
                    }
                  >
                    <option value="full">full (CC-density)</option>
                    <option value="short">short</option>
                  </select>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={toolsCfg.bash_include_git_guide !== false}
                    onChange={(e) =>
                      patchTools({
                        bash_include_git_guide: e.target.checked,
                      })
                    }
                  />
                  bash_include_git_guide
                </label>
                <label>
                  invoke_agent_prompt
                  <select
                    value={
                      toolsCfg.invoke_agent_prompt === "short"
                        ? "short"
                        : "full"
                    }
                    onChange={(e) =>
                      patchTools({ invoke_agent_prompt: e.target.value })
                    }
                  >
                    <option value="full">full (briefing clauses)</option>
                    <option value="short">short</option>
                  </select>
                </label>
                <label>
                  edit_prompt
                  <select
                    value={toolsCfg.edit_prompt === "short" ? "short" : "full"}
                    onChange={(e) =>
                      patchTools({ edit_prompt: e.target.value })
                    }
                  >
                    <option value="full">full</option>
                    <option value="short">short</option>
                  </select>
                </label>
                <label>
                  read_prompt
                  <select
                    value={toolsCfg.read_prompt === "short" ? "short" : "full"}
                    onChange={(e) =>
                      patchTools({ read_prompt: e.target.value })
                    }
                  >
                    <option value="full">full</option>
                    <option value="short">short</option>
                  </select>
                </label>
                <label>
                  load_tool_prompt
                  <select
                    value={
                      toolsCfg.load_tool_prompt === "short" ? "short" : "full"
                    }
                    onChange={(e) =>
                      patchTools({ load_tool_prompt: e.target.value })
                    }
                  >
                    <option value="full">full</option>
                    <option value="short">short</option>
                  </select>
                </label>
              </>
            );
          })()}
        </fieldset>
      )}

      {typeId === "model.tool_loop" && (
        <fieldset className="tool-allow">
          <legend>allow_tools</legend>
          {TOOL_OPTIONS.map((t) => (
            <label key={t} className="check">
              <input
                type="checkbox"
                checked={allowTools.includes(t)}
                onChange={() => toggleTool(t)}
              />
              {t}
            </label>
          ))}
        </fieldset>
      )}

      {typeId === "supervisor.clarify" && (
        <>
          <label>
            slots (JSON)
            <textarea
              rows={5}
              value={
                node.config.slots !== undefined
                  ? JSON.stringify(node.config.slots, null, 2)
                  : "[]"
              }
              onChange={(e) => {
                try {
                  patchConfig("slots", JSON.parse(e.target.value || "[]"));
                } catch {
                  /* typing */
                }
              }}
            />
          </label>
          <label>
            ask_hint
            <textarea
              rows={2}
              value={
                typeof node.config.ask_hint === "string"
                  ? node.config.ask_hint
                  : ""
              }
              onChange={(e) => patchConfig("ask_hint", e.target.value)}
            />
          </label>
        </>
      )}

      {typeId === "supervisor.scale" && (
        <label>
          large_threshold
          <input
            type="number"
            step="0.1"
            min={0}
            max={1}
            value={Number(node.config.large_threshold ?? 0.6)}
            onChange={(e) =>
              patchConfig("large_threshold", Number(e.target.value))
            }
          />
        </label>
      )}

      {typeId === "tool" && (
        <>
          <label>
            tool_name
            <input
              value={readStr(node.config, "tool_name")}
              onChange={(e) => patchConfig("tool_name", e.target.value)}
            />
          </label>
          <label>
            default_params (JSON)
            <textarea
              rows={4}
              value={
                node.config.default_params !== undefined
                  ? JSON.stringify(node.config.default_params, null, 2)
                  : "{}"
              }
              onChange={(e) => {
                try {
                  patchConfig("default_params", JSON.parse(e.target.value || "{}"));
                } catch {
                  /* typing */
                }
              }}
            />
          </label>
        </>
      )}

      {typeId === "condition" && (
        <label>
          expression (JSON)
          <textarea
            rows={5}
            value={
              node.config.expression !== undefined
                ? JSON.stringify(node.config.expression, null, 2)
                : ""
            }
            onChange={(e) => {
              try {
                patchConfig("expression", JSON.parse(e.target.value || "{}"));
              } catch {
                /* typing */
              }
            }}
          />
        </label>
      )}

      {typeId === "subagent" && (
        <>
          <label>
            mode
            <select
              value={readStr(node.config, "mode") || "await"}
              onChange={(e) => patchConfig("mode", e.target.value)}
            >
              <option value="await">await</option>
              <option value="detach">detach</option>
            </select>
          </label>
          <label>
            child_agent_package_ref (JSON)
            <textarea
              rows={5}
              value={
                node.config.child_agent_package_ref !== undefined
                  ? JSON.stringify(node.config.child_agent_package_ref, null, 2)
                  : "{}"
              }
              onChange={(e) => {
                try {
                  patchConfig(
                    "child_agent_package_ref",
                    JSON.parse(e.target.value || "{}"),
                  );
                } catch {
                  /* typing */
                }
              }}
            />
          </label>
        </>
      )}

      <label>
        recovery
        <select
          value={recovery}
          onChange={(e) =>
            patchNode({
              policy_overrides: {
                ...node.policy_overrides,
                ...(e.target.value
                  ? { recovery: e.target.value }
                  : (() => {
                      const { recovery: _r, ...rest } = node.policy_overrides;
                      void _r;
                      return rest;
                    })()),
              },
            })
          }
        >
          <option value="">(none)</option>
          <option value="human_confirm">human_confirm</option>
          <option value="retry">retry</option>
          <option value="fail">fail</option>
        </select>
      </label>

      <label>
        config (JSON)
        <textarea
          rows={6}
          value={JSON.stringify(node.config, null, 2)}
          onChange={(e) => {
            try {
              patchNode({ config: JSON.parse(e.target.value) });
            } catch {
              /* keep typing */
            }
          }}
        />
      </label>
      <button type="button" className="danger" onClick={remove}>
        {ui.nodeInspector.deleteNode}
      </button>
    </aside>
  );
}
