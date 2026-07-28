import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CapabilityEnvelope,
  LoopSpec,
  RunContract,
} from "@xinhuo/contracts";
import { openDb } from "../../../src/kernel/db.js";
import { migrate } from "../../../src/kernel/migrate.js";
import { EventStore } from "../../../src/kernel/event-store.js";
import { EffectJournal } from "../../../src/kernel/effect-journal.js";
import { ApprovalStore } from "../../../src/kernel/approval-store.js";
import { LineageManager } from "../../../src/kernel/lineage.js";
import { StateStore } from "../../../src/kernel/state-store.js";
import { CheckpointManager } from "../../../src/kernel/checkpoint.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../../src/agent/operations.js";
import { buildToolset } from "../../../src/agent/tools/index.js";
import { evaluateToolCall } from "../../../src/agent/permission.js";
import { HookPipeline } from "../../../src/agent/hooks.js";
import { createModelNode } from "../../../src/agent/model-node.js";
import { ProviderRegistry } from "../../../src/agent/pi/provider-registry.js";
import { RunExecutor } from "../../../src/agent/run-executor.js";
import { NodeAdapterRegistry } from "../../../src/agent/graph/adapter-registry.js";
import { createToolNodeAdapter } from "../../../src/agent/nodes/tool-node.js";
import { createConditionNodeAdapter } from "../../../src/agent/nodes/condition-node.js";
import { createLedgerNodeAdapter } from "../../../src/agent/nodes/ledger-node.js";
import { createMemoryNodeAdapter } from "../../../src/agent/nodes/memory-node.js";
import { createHumanApprovalNodeAdapter } from "../../../src/agent/nodes/human-approval-node.js";
import { registerBuiltinNodeTypes } from "../../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../../src/compiler/node-type-registry.js";
import { compileExecutionPlan } from "../../../src/compiler/compile.js";
import { MemoryContextBuilder } from "../../../src/memory/memory-context.js";
import { GoalSpineProjector } from "../../../src/memory/goal-spine.js";
import { EpisodicStore } from "../../../src/memory/episodic-store.js";
import { LedgerStore } from "../../../src/ledger/ledger-store.js";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../fake-model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../../migrations");

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:pkg",
};

const ceiling: CapabilityEnvelope = {
  version: 1,
  allow_tools: [
    "model",
    "tools",
    "ledger",
    "memory",
    "approval",
    "read",
    "write",
    "edit",
    "ls",
    "glob",
    "grep",
    "bash",
    "git",
  ],
  deny_tools: [],
  fs_read: ["**/*"],
  fs_write: ["**/*"],
  shell: "allow",
  network: "deny",
};

function runContract(): RunContract {
  return {
    run_contract_id: "rc1",
    run_id: "r1",
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "fake:fake",
    goal_contract: {
      goal_id: "g1",
      task_id: "t1",
      goal_spine_version: 1,
      objective: "say hello",
      definition_of_done: ["done"],
    },
    evidence_contract: {
      contract_id: "ec1",
      requirements: [],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "sc",
    capability_envelope: ceiling,
    resource_budget: { max_tool_calls: 20 },
    tool_catalog_snapshot: { version: "tc-1", tools: [] },
    callable_agent_catalog_snapshot: [],
    agent_invocation_policy: {
      enabled: false,
      allowed_package_versions: [],
      current_agent_depth: 0,
      max_child_depth: 0,
      max_active_children: 0,
      per_child_budget_ceiling: {},
      total_child_budget_ceiling: {},
      allowed_delegated_scopes: [],
      invocation_mode_allowlist: ["await"],
    },
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
  };
}

/** Condition → Tool(read) → Model(completion); false branch → sink (skipped) */
function graphSpec(_filePath: string): LoopSpec {
  return {
    loopspec_id: "g-e2e",
    version: "1",
    status: "draft",
    input_schema: { value: {} },
    output_schema: { result: {} },
    state_schema: { run: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
    nodes: [
      {
        node_id: "cond",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: {
          expression: { op: "exists", path: "text" },
        },
        policy_overrides: {},
      },
      {
        node_id: "tool",
        type_ref: { type_id: "tool", contract_version: "1" },
        config: { tool_name: "read", default_params: { path: "note.txt" } },
        policy_overrides: { recovery: "human_confirm" },
      },
      {
        node_id: "sink",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: {
          expression: { op: "eq", path: "matched", value: false },
        },
        policy_overrides: {},
      },
      {
        node_id: "model",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
    ],
    edges: [
      {
        edge_id: "e_true",
        transition: {
          source_node: "cond",
          source_terminal_status: "completed",
          target_node: "tool",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "cond", output_port: "true" },
            target: { node_id: "tool", input_port: "args" },
            mapping: { schema_ref: "tool_args" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_false",
        transition: {
          source_node: "cond",
          source_terminal_status: "completed",
          target_node: "sink",
          kind: "conditional",
          condition: { matched: false },
          priority: 1,
        },
        bindings: [
          {
            source: { node_id: "cond", output_port: "false" },
            target: { node_id: "sink", input_port: "value" },
            mapping: { schema_ref: "json" },
            merge_policy: "single",
          },
        ],
      },
      {
        edge_id: "e_tool_model",
        transition: {
          source_node: "tool",
          source_terminal_status: "completed",
          target_node: "model",
          kind: "success",
          priority: 0,
        },
        bindings: [
          {
            source: { node_id: "tool", output_port: "observation" },
            target: { node_id: "model", input_port: "goal" },
            mapping: { schema_ref: "goal_contract" },
            merge_policy: "single",
          },
          {
            source: { node_id: "tool", output_port: "observation" },
            target: { node_id: "model", input_port: "context" },
            mapping: { schema_ref: "context_slice" },
            merge_policy: "single",
          },
        ],
      },
    ],
  };
}

describe("graph e2e", () => {
  it("Condition → Tool(read) → Model(completion) runs to terminal", async () => {
    const root = mkdtempSync(join(tmpdir(), "xh-ge2e-"));
    writeFileSync(join(root, "note.txt"), "payload");
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const events = new EventStore(db);
    const effects = new EffectJournal(db);
    const approvals = new ApprovalStore(db);
    const lineage = new LineageManager(db);
    const state = new StateStore(db);
    const checkpoints = new CheckpointManager(db);
    const fs = localFsOperations(root);
    const shell = localShellOperations();
    const toolList = buildToolset({ fs, shell, projectRoot: root });
    const tools = new Map(toolList.map((t) => [t.name, t]));
    const hooks = new HookPipeline([], events);
    const modelNode = createModelNode({
      providers: new ProviderRegistry([]),
      tools: toolList,
      hooks,
      permission: evaluateToolCall,
      effects,
      approvals,
      events,
      db,
    });
    const fake = createFakeModel();
    const stream_fn = createFakeStreamFn([
      { kind: "assistant", text: "done", stopReason: "stop" },
    ]);

    const ledger = new LedgerStore(db);
    const adapters = new NodeAdapterRegistry();
    adapters.register("model.completion", modelNode);
    adapters.register("model.tool_loop", modelNode);
    adapters.register(
      "tool",
      createToolNodeAdapter({
        tools,
        effects,
        approvals,
        events,
        hooks,
        evaluate: evaluateToolCall,
      }),
    );
    adapters.register("condition", createConditionNodeAdapter());
    adapters.register("ledger", createLedgerNodeAdapter({ db }));
    adapters.register(
      "memory",
      createMemoryNodeAdapter({
        builder: new MemoryContextBuilder(
          new GoalSpineProjector(db, ledger),
          new EpisodicStore(db),
        ),
      }),
    );
    adapters.register(
      "human_approval",
      createHumanApprovalNodeAdapter({ approvals, events }),
    );

    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const spec = graphSpec("note.txt");

    const compiled = compileExecutionPlan({
      spec,
      run_contract: runContract(),
      package_ref: pkgRef,
      types,
      system_prompt_snapshot_ref: "prompt",
    });
    if (!compiled.ok) {
      console.error(compiled.issues);
    }
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const executor = new RunExecutor({
      db,
      modelNode,
      adapters,
      kernel: { lineage, events, state, checkpoints, approvals, effects },
      projectRoot: root,
      stream_fn,
      model: fake,
      fs,
      shell,
    });

    const run_id = executor.createRun({
      task_id: "t1",
      run_contract: runContract(),
      execution_plan: compiled.plan,
    });

    await executor.start(run_id);

    const meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(run_id) as { status: string };
    expect(meta.status).toBe("completed");

    const evs = events.listByRun(run_id);
    expect(evs.some((e) => e.type === "node_started" && e.node_id === "cond")).toBe(
      true,
    );
    expect(
      evs.some((e) => e.type === "node_completed" && e.node_id === "tool"),
    ).toBe(true);
    expect(
      evs.some((e) => e.type === "node_completed" && e.node_id === "model"),
    ).toBe(true);
    expect(evs.some((e) => e.type === "producer_skipped")).toBe(true);
    expect(evs.some((e) => e.type === "run_completed")).toBe(true);
  });

  it("subagent adapter throws WP-3 required", () => {
    const reg = new NodeAdapterRegistry();
    expect(() => reg.get("subagent")).toThrow(/WP-3 required/);
  });
});
