import type { LoopSpec } from "@xinhuo/contracts";
import { defaultHarnessForTemplate } from "../agent/pi/harness-config.js";
import {
  DEFAULT_CODING_SYSTEM_PROMPT,
  DEFAULT_PLAN_SYSTEM_PROMPT,
} from "../agent/pi/default-system-prompt.js";

const DEFAULT_ALLOW_TOOLS = [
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

/**
 * 系统主 Loop 模板：守护链 + Coding 循环框。
 * clarify ──ready──► scale ──large──► plan ──► coding_agent ──► ledger
 *    │ need_input         └──small────────────► coding_agent
 *    └──► ask_user ──► scale
 */
export function mainLoopTemplate(): LoopSpec {
  return {
    loopspec_id: "system.main",
    version: "2",
    status: "published",
    input_schema: { goal: {} },
    output_schema: { task_update: {} },
    state_schema: { run: {}, ledger: {} },
    nodes: [
      {
        node_id: "clarify",
        type_ref: { type_id: "supervisor.clarify", contract_version: "1" },
        config: {
          slots: [
            { key: "objective", required: true },
            { key: "acceptance", required: false },
          ],
          on_missing: "ask",
          ask_hint:
            "Ask only for missing slots required to proceed safely. Prefer options over open essays.",
        },
        policy_overrides: {},
        label: "澄清目标",
        position: { x: 40, y: 200 },
      },
      {
        node_id: "ask_user",
        type_ref: { type_id: "human_approval", contract_version: "1" },
        config: {},
        policy_overrides: { recovery: "human_confirm" },
        label: "询问用户",
        position: { x: 40, y: 380 },
      },
      {
        node_id: "scale",
        type_ref: { type_id: "supervisor.scale", contract_version: "1" },
        config: {
          heuristics: ["file_span", "dependency_depth"],
          large_threshold: 0.6,
          on_large: "plan_only",
        },
        policy_overrides: {},
        label: "判断规模",
        position: { x: 300, y: 200 },
      },
      {
        node_id: "plan",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {
          mode: "completion",
          system_prompt: DEFAULT_PLAN_SYSTEM_PROMPT,
        },
        policy_overrides: {},
        label: "制定计划",
        position: { x: 560, y: 80 },
      },
      {
        node_id: "coding_agent",
        type_ref: { type_id: "model.tool_loop", contract_version: "1" },
        config: {
          mode: "tool_loop",
          system_prompt: DEFAULT_CODING_SYSTEM_PROMPT,
          allow_tools: DEFAULT_ALLOW_TOOLS,
          supervisor: {
            deviation: { enabled: true, on_hit: "steer" },
            memory_refresh: true,
            causal_recall: true,
            steer_prefix: "GUARD:",
            // 默认关闭；打开后每 N turn 对照目标做偏航检查
            goal_check: {
              enabled: false,
              every_n_turns: 5,
              on_drift: "ask",
              milestone: { enabled: true, stall_after_turns: 10 },
            },
          },
          harness: defaultHarnessForTemplate(),
        },
        policy_overrides: { recovery: "human_confirm" },
        label: "编码 Agent",
        position: { x: 560, y: 280 },
        ui: { width: 280, height: 200 },
      },
      {
        node_id: "ledger",
        type_ref: { type_id: "ledger", contract_version: "1" },
        config: {},
        policy_overrides: {},
        label: "任务账本",
        position: { x: 900, y: 280 },
      },
    ],
    edges: [
      {
        edge_id: "e_clarify_ready",
        transition: {
          source_node: "clarify",
          source_terminal_status: "completed",
          target_node: "scale",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "clarify", output_port: "goal" },
            target: { node_id: "scale", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_clarify_need_input",
        transition: {
          source_node: "clarify",
          source_terminal_status: "completed",
          target_node: "ask_user",
          kind: "conditional",
          condition: { matched: false },
          priority: 1,
        },
        bindings: [
          {
            source: { node_id: "clarify", output_port: "need_input" },
            target: { node_id: "ask_user", input_port: "approval" },
            mapping: { schema_ref: "approval_envelope" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_ask_to_scale",
        transition: {
          source_node: "ask_user",
          source_terminal_status: "completed",
          target_node: "scale",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "ask_user", output_port: "decision" },
            target: { node_id: "scale", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_scale_large",
        transition: {
          source_node: "scale",
          source_terminal_status: "completed",
          target_node: "plan",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "scale", output_port: "goal" },
            target: { node_id: "plan", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_scale_small",
        transition: {
          source_node: "scale",
          source_terminal_status: "completed",
          target_node: "coding_agent",
          kind: "conditional",
          condition: { matched: false },
          priority: 1,
        },
        bindings: [
          {
            source: { node_id: "scale", output_port: "goal" },
            target: { node_id: "coding_agent", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_plan_to_coding",
        transition: {
          source_node: "plan",
          source_terminal_status: "completed",
          target_node: "coding_agent",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "plan", output_port: "result" },
            target: { node_id: "coding_agent", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
          {
            source: { node_id: "plan", output_port: "result" },
            target: { node_id: "coding_agent", input_port: "context" },
            mapping: { schema_ref: "context_slice" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_coding_to_ledger",
        transition: {
          source_node: "coding_agent",
          source_terminal_status: "completed",
          target_node: "ledger",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: {
              node_id: "coding_agent",
              output_port: "completion_proposal",
            },
            target: { node_id: "ledger", input_port: "proposal" },
            mapping: { schema_ref: "completion_proposal" },
            merge_policy: "single",
          },
        ],
      },
    ],
    policy_requirements: {
      tool_catalog_version: "tc-1",
      resource_budget: { max_tool_calls: 200 },
    },
    error_routes: [],
    test_cases: [],
  };
}
