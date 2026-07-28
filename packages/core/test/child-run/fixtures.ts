import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CallableAgentEntry,
  GoalContract,
  RunContract,
} from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { StateStore } from "../../src/kernel/state-store.js";
import { CheckpointManager } from "../../src/kernel/checkpoint.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import { EffectJournal } from "../../src/kernel/effect-journal.js";
import { LineageManager } from "../../src/kernel/lineage.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { HookPipeline } from "../../src/agent/hooks.js";
import { RunExecutor } from "../../src/agent/run-executor.js";
import { createModelNode } from "../../src/agent/model-node.js";
import { ProviderRegistry } from "../../src/agent/pi/provider-registry.js";
import { evaluateToolCall } from "../../src/agent/permission.js";
import { ChildRunStore } from "../../src/child-run/store.js";
import { ChildBudgetGuard } from "../../src/child-run/budget.js";
import { PrincipalIssuer } from "../../src/child-run/principal.js";
import {
  ChildRunService,
  childDispatchHandler,
} from "../../src/child-run/service.js";
import { parentWakeHandler } from "../../src/child-run/delivery.js";
import { AgentPackageRegistry } from "../../src/package/registry.js";
import { newId, now } from "../../src/kernel/ids.js";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../agent/fake-model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = join(__dirname, "../../migrations");

export const pkgRef = {
  package_id: "child-pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:child",
};

export const cap = {
  version: 1,
  allow_tools: ["read"],
  deny_tools: [] as string[],
  fs_read: ["**/*"],
  fs_write: [] as string[],
  shell: "deny" as const,
  network: "deny" as const,
  secrets_access: "deny" as const,
};

export const catalog: CallableAgentEntry[] = [
  {
    package_id: "child-pkg",
    exact_package_version: "1.0.0",
    display_name: "Child",
    purpose: "test",
    input_schema: {},
    output_schema: { type: "object" },
    evidence_schema: {
      requirements: [
        {
          requirement_id: "e1",
          description: "d",
          evidence_type: "file",
          required: true,
        },
      ],
    },
    required_capabilities: cap,
    default_budget: { max_tool_calls: 3 },
    package_content_hash: "sha256:child",
  },
];

export const goal: GoalContract = {
  goal_id: "g1",
  task_id: "t1",
  goal_spine_version: 1,
  objective: "do",
  constraints: [],
  definition_of_done: ["done"],
};

export function parentContract(overrides: Partial<RunContract> = {}): RunContract {
  return {
    run_contract_id: "rc1",
    run_id: "",
    agent_package_version: {
      package_id: "parent",
      exact_version: "1",
      content_hash: "sha256:p",
    },
    model_config_snapshot_ref: "m",
    goal_contract: goal,
    evidence_contract: {
      contract_id: "ec",
      requirements: [
        {
          requirement_id: "parent-must",
          description: "p",
          evidence_type: "file",
          required: true,
          mandatory_for_descendants: true,
          min_count: 1,
        },
      ],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "sc",
    capability_envelope: cap,
    resource_budget: { max_tool_calls: 50 },
    tool_catalog_snapshot: { version: "1", tools: [] },
    callable_agent_catalog_snapshot: catalog,
    agent_invocation_policy: {
      enabled: true,
      allowed_package_versions: [pkgRef],
      current_agent_depth: 0,
      max_child_depth: 2,
      max_active_children: 4,
      per_child_budget_ceiling: { max_tool_calls: 10 },
      total_child_budget_ceiling: { max_tool_calls: 40 },
      allowed_delegated_scopes: ["fs", "tools", "*"],
      invocation_mode_allowlist: ["await"],
    },
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
    ...overrides,
  };
}

export function setupChildRunEnv() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const events = new EventStore(db);
  const effects = new EffectJournal(db);
  const approvals = new ApprovalStore(db);
  const lineage = new LineageManager(db);
  const state = new StateStore(db);
  const checkpoints = new CheckpointManager(db);
  const hooks = new HookPipeline([], events);
  const fake = createFakeModel([
    { type: "text", text: "child done" },
  ]);
  const modelNode = createModelNode({
    providers: new ProviderRegistry([]),
    tools: [],
    hooks,
    permission: evaluateToolCall,
    effects,
    approvals,
    events,
    db,
  });
  modelNode.setConfig({
    mode: "completion",
    model: { endpoint_id: "fake", model_id: fake.id },
    system_prompt: "child",
  });
  const store = new ChildRunStore(db);
  const budget = new ChildBudgetGuard(db);
  const principals = new PrincipalIssuer(db);
  const outbox = new OutboxDispatcher(db);
  const runs = new RunExecutor({
    db,
    modelNode,
    kernel: { lineage, events, state, checkpoints, approvals, effects },
    projectRoot: "/tmp",
    stream_fn: createFakeStreamFn(fake),
    model: fake,
    onChildSettled: async () => {
      await outbox.tick();
    },
  });
  const svc = new ChildRunService({
    db,
    store,
    budget,
    principals,
    registry: new AgentPackageRegistry(db),
    runs,
    outbox,
    hooks,
  });
  outbox.register("dispatch_child", childDispatchHandler(svc));
  outbox.register(
    "parent_wake",
    parentWakeHandler({
      db,
      store,
      hooks,
      resumeParent: (id) => runs.resume(id),
    }),
  );

  function insertParentRun(run_id?: string) {
    const id = run_id ?? newId();
    const control = lineage.createLineage(id);
    const contract = parentContract({ run_id: id, run_contract_id: `rc-${id}` });
    const ts = now();
    db.prepare(
      `INSERT INTO run_meta (
        run_id, lineage_id, status, run_contract, execution_plan,
        state_version, created_at, updated_at
      ) VALUES (?, ?, 'running', ?, ?, 0, ?, ?)`,
    ).run(
      id,
      control.lineage_id,
      JSON.stringify(contract),
      JSON.stringify({
        agent_package_version: contract.agent_package_version,
        loopspec_version: "1",
        run_contract_version: "1",
        system_prompt_snapshot_ref: "p",
        model_config_snapshot_ref: "m",
        entry_nodes: ["start"],
        terminal_nodes: ["end"],
        resolved_node_instances: [],
        resolved_node_types: [],
        resolved_schemas: {},
        resolved_capabilities: {},
        resolved_callable_agent_catalog: catalog,
        resolved_agent_invocation_policy: contract.agent_invocation_policy,
        resolved_port_bindings: [],
        resolved_mappings: {},
        transition_table: [],
        state_access_plan: {},
        concurrency_plan: {},
        checkpoint_plan: {},
        hook_pipeline: [],
        deviation_policy: {},
        error_policies: {},
        fallback_targets: {},
        budget_allocation: {},
        plan_hash: "sha256:plan",
      }),
      ts,
      ts,
    );
    return { run_id: id, control, contract };
  }

  return {
    db,
    svc,
    store,
    budget,
    principals,
    outbox,
    hooks,
    lineage,
    runs,
    insertParentRun,
  };
}
