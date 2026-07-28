/**
 * Child process for crash injection. Driven by env:
 *   KILL_AT, DB_PATH, WORKSPACE, CRASH_SCENARIO, FAKE_SCRIPT
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { EffectIntent } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import {
  EffectJournal,
  runEffect,
} from "../../src/kernel/effect-journal.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { StateTransaction } from "../../src/kernel/state-transaction.js";
import { newId, now } from "../../src/kernel/ids.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { ledgerProposalHandler } from "../../src/ledger/ledger-outbox-handler.js";
import {
  createFakeModel,
  createFakeStreamFn,
  type FakeTurn,
} from "../agent/fake-model.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import { LineageManager } from "../../src/kernel/lineage.js";
import { StateStore } from "../../src/kernel/state-store.js";
import { CheckpointManager } from "../../src/kernel/checkpoint.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";
import { buildToolset } from "../../src/agent/tools/index.js";
import { evaluateToolCall } from "../../src/agent/permission.js";
import { HookPipeline } from "../../src/agent/hooks.js";
import { deviationGuardHook } from "../../src/agent/deviation-guard.js";
import { createModelNode } from "../../src/agent/model-node.js";
import { ProviderRegistry } from "../../src/agent/pi/provider-registry.js";
import { RunExecutor } from "../../src/agent/run-executor.js";
import type { ExecutionPlan, RunContract } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

const dbPath = process.env.DB_PATH!;
const workspace = process.env.WORKSPACE!;
const scenario = process.env.CRASH_SCENARIO!;
const script = JSON.parse(process.env.FAKE_SCRIPT ?? "[]") as FakeTurn[];

mkdirSync(workspace, { recursive: true });
mkdirSync(dirname(dbPath), { recursive: true });

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:a",
};
const invocationPolicy = {
  enabled: false,
  allowed_package_versions: [],
  current_agent_depth: 0,
  max_child_depth: 0,
  max_active_children: 0,
  per_child_budget_ceiling: {},
  total_child_budget_ceiling: {},
  allowed_delegated_scopes: [],
  invocation_mode_allowlist: ["await"] as ["await"],
};

function minimalPlan(): ExecutionPlan {
  return {
    agent_package_version: pkgRef,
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
    resolved_callable_agent_catalog: [],
    resolved_agent_invocation_policy: invocationPolicy,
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
  };
}

function minimalContract(runId: string, taskId: string): RunContract {
  return {
    run_contract_id: `rc-${runId}`,
    run_id: runId,
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "m1",
    goal_contract: {
      goal_id: "g1",
      task_id: taskId,
      goal_spine_version: 1,
      objective: "crash scenario",
      definition_of_done: ["done"],
    },
    evidence_contract: {
      contract_id: "ec1",
      requirements: [],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "sc",
    capability_envelope: {
      version: 1,
      allow_tools: ["read", "write", "edit", "ls", "glob", "grep", "bash", "git"],
      deny_tools: [],
      fs_read: ["**/*"],
      fs_write: ["**/*"],
      shell: "allow",
      network: "deny",
      secrets_access: "deny",
    },
    resource_budget: { max_tool_calls: 20 },
    tool_catalog_snapshot: { version: "1", tools: [] },
    callable_agent_catalog_snapshot: [],
    agent_invocation_policy: invocationPolicy,
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
  };
}

async function main(): Promise<void> {
  const db = openDb({ path: dbPath });
  migrate(db, MIGRATIONS);
  const ts = now();

  if (scenario === "after_intent_persist" || scenario === "after_effect_exec_before_settle") {
    db.prepare(
      `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, fencing_token)
       VALUES ('lin1', 1, 'r1', 'ft')`,
    ).run();
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', 'lin1', 'running', '{}', '{}', 0, ?, ?)`,
    ).run(ts, ts);
    const journal = new EffectJournal(db);
    const intent: EffectIntent = {
      effect_id: "ef-crash",
      execution_id: "x1",
      tool_call_index: 0,
      request_hash: "sha256:r",
      idempotency_key: "ik-crash",
      target: "shell",
      lineage_epoch: 1,
      fencing_token: "ft",
      attempt: 0,
      status: "pending",
    };
    writeFileSync(join(workspace, "side-effect.txt"), "", { flag: "a" });
    await runEffect(journal, intent, async () => {
      writeFileSync(join(workspace, "side-effect.txt"), "executed\n", {
        flag: "a",
      });
      return {
        result: { ok: true },
        receipt: {
          provider_receipt: {},
          outcome: "success" as const,
          response_hash: "sha256:resp",
          settled_at: now(),
        },
      };
    });
    // if KILL_AT did not fire, exit 0
    process.exit(0);
  }

  if (
    scenario === "after_tx_commit_before_outbox_tick" ||
    scenario === "after_outbox_handler_before_consume"
  ) {
    const ledger = new LedgerStore(db);
    const project = ledger.createProject({
      root_path: workspace,
      name: "crash",
    });
    const evId = newId();
    db.prepare(
      `INSERT INTO run_event (event_id, run_id, type, payload, created_at)
       VALUES (?, 'r-outbox', 'tool_settled', '{}', ?)`,
    ).run(evId, ts);
    const task = ledger.createTask({
      project_id: project.project_id,
      title: "t",
      evidence_contract: {
        contract_id: "ec1",
        requirements: [
          {
            requirement_id: "r1",
            description: "tests",
            evidence_type: "test_pass",
            required: true,
            mandatory_for_descendants: false,
            min_count: 1,
          },
        ],
        contract_hash: "h1",
      },
    });
    ledger.updateStatus(task.task_id, "ready", 1, "r");
    ledger.updateStatus(task.task_id, "in_progress", 2, "s");
    ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r1",
      evidence_type: "test_pass",
      content_ref: `run_event:${evId}`,
      provenance: {
        origin_type: "run_event",
        origin_ref: evId,
        produced_at: 1,
      },
    });

    writeFileSync(join(workspace, "meta.json"), JSON.stringify({
      task_id: task.task_id,
      ev_id: evId,
    }));

    if (scenario === "after_tx_commit_before_outbox_tick") {
      // Full run path: FakeModel completes → commit stages outbox → crashPoint
      const events = new EventStore(db);
      const effects = new EffectJournal(db);
      const approvals = new ApprovalStore(db);
      const lineage = new LineageManager(db);
      const state = new StateStore(db);
      const checkpoints = new CheckpointManager(db);
      const fs = localFsOperations(workspace);
      const shell = localShellOperations();
      const tools = buildToolset({ fs, shell, projectRoot: workspace });
      const hooks = new HookPipeline([deviationGuardHook({ db })], events);
      const modelNode = createModelNode({
        providers: new ProviderRegistry([]),
        tools,
        hooks,
        permission: evaluateToolCall,
        effects,
        approvals,
        events,
        db,
      });
      modelNode.setConfig({
        mode: "tool_loop",
        model: { endpoint_id: "fake", model_id: "fake" },
        system_prompt: "sys",
      });
      const turns =
        script.length > 0
          ? script
          : [{ kind: "assistant" as const, text: "done", stopReason: "stop" as const }];
      const executor = new RunExecutor({
        db,
        modelNode,
        kernel: { lineage, events, state, checkpoints, approvals, effects },
        projectRoot: workspace,
        stream_fn: createFakeStreamFn(turns),
        model: createFakeModel(),
        fs,
        shell,
      });
      const runId = executor.createRun({
        task_id: task.task_id,
        run_contract: minimalContract("pending", task.task_id),
        execution_plan: minimalPlan(),
      });
      writeFileSync(
        join(workspace, "meta.json"),
        JSON.stringify({ task_id: task.task_id, run_id: runId, ev_id: evId }),
      );
      await executor.start(runId);
      process.exit(0);
    }

    // after_outbox_handler_before_consume: stage outbox then tick (crashes in tick)
    const proposal = {
      task_id: task.task_id,
      run_id: "r-outbox",
      summary: "done",
      evidence_refs: [`run_event:${evId}`],
      open_issues: [],
    };
    const outboxId = newId();
    const ikey = `completion:r-outbox:exec1`;
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'ledger_proposal', ?, ?, 'pending', ?)`,
    ).run(outboxId, ikey, JSON.stringify(proposal), ts);

    // Ensure a run_meta exists for visibility
    db.prepare(
      `INSERT INTO lineage_control (lineage_id, epoch, owner_run_id, fencing_token)
       VALUES ('lin-out', 1, 'r-outbox', 'ft')`,
    ).run();
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r-outbox', 'lin-out', 'completed', '{}', '{}', 1, ?, ?)`,
    ).run(ts, ts);

    const dispatcher = new OutboxDispatcher(db);
    dispatcher.register(
      "ledger_proposal",
      ledgerProposalHandler(db, ledger),
    );
    await dispatcher.tick();
    process.exit(0);
  }

  // unused import guard for StateTransaction in alternate paths
  void StateTransaction;
  throw new Error(`unknown CRASH_SCENARIO: ${scenario}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
