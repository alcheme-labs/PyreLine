import type { NodeTypeContract, PortContract } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "./node-type-registry.js";

const V = "1";

function port(
  name: string,
  schema_ref: string,
  opts: Partial<PortContract> = {},
): PortContract {
  return {
    name,
    schema_ref,
    required: opts.required ?? true,
    cardinality: opts.cardinality ?? "single",
    sensitivity: opts.sensitivity ?? "public",
    delivery: opts.delivery ?? "value",
  };
}

const suspendLifecycle = {
  can_suspend: true,
  can_resume: true,
  can_cancel: true,
  can_compensate: false,
};

const pureLifecycle = {
  can_suspend: false,
  can_resume: false,
  can_cancel: true,
  can_compensate: false,
};

function base(
  partial: Omit<NodeTypeContract, "contract_version" | "ui_manifest"> & {
    contract_version?: string;
  },
): NodeTypeContract {
  return {
    ...partial,
    contract_version: partial.contract_version ?? V,
    ui_manifest: {},
  };
}

export const BUILTIN_NODE_TYPES: NodeTypeContract[] = [
  base({
    type_id: "model.completion",
    config_schema: {
      mode: "completion",
      system_prompt: "",
    },
    input_ports: [
      port("goal", "goal_contract"),
      port("context", "context_slice", { required: false }),
    ],
    output_ports: [port("result", "model_output")],
    state_access: { read: ["run.*"], write: [] },
    capability_requirements: ["model"],
    effect_profile: "read_only",
    lifecycle: suspendLifecycle,
    error_codes: ["model_error", "budget_exhausted"],
  }),
  base({
    type_id: "model.tool_loop",
    // system_prompt / allow_tools are runtime-consumed from NodeInstance.config
    config_schema: {
      mode: "tool_loop",
      system_prompt: "",
      allow_tools: [] as string[],
    },
    input_ports: [
      port("goal", "goal_contract"),
      port("context", "context_slice", { required: false }),
      port("tools", "tool_catalog", { required: false }),
    ],
    output_ports: [port("completion_proposal", "completion_proposal")],
    state_access: { read: ["run.*"], write: ["run.messages"] },
    capability_requirements: ["model", "tools"],
    effect_profile: "non_idempotent",
    lifecycle: suspendLifecycle,
    error_codes: ["model_error", "budget_exhausted", "tool_failed"],
  }),
  base({
    type_id: "tool",
    config_schema: { tool_name: "" },
    input_ports: [port("args", "tool_args")],
    output_ports: [port("observation", "tool_observation")],
    state_access: { read: [], write: [] },
    capability_requirements: ["tools"],
    effect_profile: "non_idempotent",
    lifecycle: suspendLifecycle,
    error_codes: ["tool_failed", "permission_denied"],
  }),
  base({
    type_id: "condition",
    config_schema: { expression: "" },
    input_ports: [port("value", "json")],
    output_ports: [
      port("true", "json", { required: false }),
      port("false", "json", { required: false }),
    ],
    state_access: { read: [], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
    lifecycle: pureLifecycle,
    error_codes: ["condition_error"],
  }),
  base({
    type_id: "ledger",
    config_schema: {},
    input_ports: [port("proposal", "completion_proposal")],
    output_ports: [port("task_update", "ledger_task")],
    state_access: { read: ["ledger.*"], write: ["ledger.*"] },
    capability_requirements: ["ledger"],
    effect_profile: "idempotent_write",
    lifecycle: pureLifecycle,
    error_codes: ["ledger_rejected", "dod_unmet"],
  }),
  base({
    type_id: "memory",
    config_schema: {},
    input_ports: [port("proposal", "memory_proposal")],
    output_ports: [port("episode", "episode", { required: false })],
    state_access: { read: ["memory.*"], write: ["memory.*"] },
    capability_requirements: ["memory"],
    effect_profile: "idempotent_write",
    lifecycle: pureLifecycle,
    error_codes: ["memory_rejected"],
  }),
  base({
    type_id: "human_approval",
    config_schema: {},
    input_ports: [port("approval", "approval_envelope")],
    output_ports: [port("decision", "approval_decision")],
    state_access: { read: [], write: [] },
    capability_requirements: ["approval"],
    effect_profile: "non_idempotent",
    lifecycle: suspendLifecycle,
    error_codes: ["approval_denied", "approval_timeout"],
  }),
  base({
    type_id: "subagent",
    config_schema: {
      child_agent_package_ref: {},
      mode: "await",
    },
    input_ports: [
      port("goal", "goal_contract"),
      port("payload", "json", { required: false, cardinality: "collection" }),
      port("artifacts", "artifact_ref", {
        required: false,
        cardinality: "collection",
        delivery: "artifact_ref",
      }),
    ],
    output_ports: [
      port("result", "child_result"),
      port("error", "error_envelope", { required: false }),
    ],
    state_access: { read: [], write: [] },
    capability_requirements: ["child_run"],
    effect_profile: "non_idempotent",
    lifecycle: suspendLifecycle,
    error_codes: [
      "child_failed",
      "budget_rejected",
      "sandbox_unavailable",
      "invocation_replay_conflict",
    ],
  }),
  base({
    type_id: "supervisor.clarify",
    config_schema: {
      slots: [{ key: "objective", required: true }],
      on_missing: "ask",
    },
    input_ports: [port("goal", "goal_contract")],
    output_ports: [
      port("ready", "json", { required: false }),
      port("need_input", "json", { required: false }),
      port("goal", "goal_contract", { required: false }),
    ],
    state_access: { read: ["ledger.*"], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
    lifecycle: pureLifecycle,
    error_codes: ["clarify_error"],
  }),
  base({
    type_id: "supervisor.scale",
    config_schema: {
      heuristics: ["file_span"],
      large_threshold: 0.6,
      on_large: "plan_only",
    },
    input_ports: [port("goal", "goal_contract")],
    output_ports: [
      port("large", "json", { required: false }),
      port("small", "json", { required: false }),
      port("goal", "goal_contract", { required: false }),
    ],
    state_access: { read: ["ledger.*"], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
    lifecycle: pureLifecycle,
    error_codes: ["scale_error"],
  }),
  base({
    type_id: "supervisor.guard",
    // Palette-only / attach marker — runtime uses tool_loop.config.supervisor
    config_schema: {
      deviation: { enabled: true, on_hit: "steer" },
      memory_refresh: true,
      causal_recall: true,
    },
    input_ports: [],
    output_ports: [],
    state_access: { read: [], write: [] },
    capability_requirements: [],
    effect_profile: "pure",
    lifecycle: pureLifecycle,
    error_codes: [],
  }),
];

export function registerBuiltinNodeTypes(reg: NodeTypeRegistry): void {
  for (const t of BUILTIN_NODE_TYPES) {
    reg.register(t);
  }
}
