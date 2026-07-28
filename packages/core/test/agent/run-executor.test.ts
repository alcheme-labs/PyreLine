import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import type { DataEnvelope, ExecutionPlan, RunContract } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { EffectJournal } from "../../src/kernel/effect-journal.js";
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
import { NodeAdapterRegistry } from "../../src/agent/graph/adapter-registry.js";
import type { NodeAdapter } from "../../src/agent/model-node.js";
import {
  createFakeModel,
  createFakeStreamFn,
} from "./fake-model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:a",
};

const capability = {
  version: 1,
  allow_tools: ["read", "write", "edit", "ls", "glob", "grep", "bash", "git"],
  deny_tools: [] as string[],
  fs_read: ["**/*"],
  fs_write: ["**/*"],
  shell: "allow" as const,
  network: "deny" as const,
  secrets_access: "deny" as const,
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

function minimalContract(
  runId: string,
  over: Partial<RunContract> = {},
): RunContract {
  return {
    run_contract_id: `rc-${runId}`,
    run_id: runId,
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "m1",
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
    capability_envelope: capability,
    resource_budget: { max_tool_calls: 20 },
    tool_catalog_snapshot: { version: "1", tools: [] },
    callable_agent_catalog_snapshot: [],
    agent_invocation_policy: invocationPolicy,
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
    ...over,
  };
}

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

function setup(
  script = createFakeStreamFn([
    { kind: "assistant", text: "hello done", stopReason: "stop" },
  ]),
  adapters?: NodeAdapterRegistry,
) {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const root = mkdtempSync(join(tmpdir(), "xinhuo-re-"));
  const fs = localFsOperations(root);
  const shell = localShellOperations();
  const tools = buildToolset({ fs, shell, projectRoot: root });
  const events = new EventStore(db);
  const effects = new EffectJournal(db);
  const approvals = new ApprovalStore(db);
  const lineage = new LineageManager(db);
  const state = new StateStore(db);
  const checkpoints = new CheckpointManager(db);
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
  const executor = new RunExecutor({
    db,
    modelNode,
    kernel: { lineage, events, state, checkpoints, approvals, effects },
    projectRoot: root,
    stream_fn: script,
    model: createFakeModel(),
    fs,
    shell,
    adapters,
  });
  return { db, executor, events, approvals, lineage, root };
}

describe("RunExecutor", () => {
  it("runs Start→ModelNode→End with event sequence and outbox proposal (R-14)", async () => {
    const { db, executor, events } = setup();
    const runId = executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("pending"),
      execution_plan: minimalPlan(),
    });
    // createRun assigns real run_id into contract
    await executor.start(runId);

    const types = events.listByRun(runId).map((e) => e.type);
    expect(types).toContain("run_started");
    expect(types).toContain("run_completed");
    expect(types.some((t) => t === "node_completed" || t === "node_started")).toBe(
      true,
    );

    const outbox = db
      .prepare(`SELECT kind, payload FROM outbox`)
      .all() as Array<{ kind: string; payload: string }>;
    expect(outbox.some((o) => o.kind === "ledger_proposal")).toBe(true);
    const proposal = outbox.find((o) => o.kind === "ledger_proposal")!;
    const body = JSON.parse(proposal.payload) as { schema_ref?: string };
    expect(JSON.stringify(body)).toMatch(/completion_proposal/);

    // no ledger table mutation — only outbox
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
      .all() as Array<{ name: string }>;
    expect(tables.every((t) => t.name !== "ledger_task")).toBe(true);

    const meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("completed");
  });

  it("delivers every producer input to a fan-in target", async () => {
    const received: DataEnvelope[] = [];
    const adapter = (execute: NodeAdapter["execute"]): NodeAdapter => ({
      execute,
      async resume() {
        throw new Error("not suspendable");
      },
      async cancel(_ctx, reason) {
        return { status: "cancelled", reason, settled_effects: [] };
      },
    });
    const adapters = new NodeAdapterRegistry();
    adapters.register(
      "test.producer",
      adapter(async (ctx) => ({
        status: "completed",
        outputs: [
          {
            envelope_id: `from-${ctx.node_id}`,
            schema_ref: "json",
            schema_version: "1",
            payload: { source: ctx.node_id },
            producer: {
              run_id: ctx.run_id,
              node_id: ctx.node_id,
              execution_id: ctx.execution_id,
            },
            target_binding_ref: "out",
            sequence: ctx.node_id === "A" ? 0 : 1,
            content_hash: `hash-${ctx.node_id}`,
            provenance: [],
            goal_spine_version: ctx.goal_spine_version,
            created_at: 1,
            sensitivity: "public",
          },
        ],
        state_patch: {},
        evidence: [],
        effect_receipts: [],
      })),
    );
    adapters.register(
      "test.collector",
      adapter(async (_ctx, inputs) => {
        received.push(...inputs);
        return {
          status: "completed",
          outputs: [],
          state_patch: {},
          evidence: [],
          effect_receipts: [],
        };
      }),
    );
    const plan: ExecutionPlan = {
      ...minimalPlan(),
      entry_nodes: ["A", "B"],
      terminal_nodes: ["C"],
      resolved_node_instances: [
        {
          node_id: "A",
          type_ref: { type_id: "test.producer", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "B",
          type_ref: { type_id: "test.producer", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
        {
          node_id: "C",
          type_ref: { type_id: "test.collector", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      resolved_port_bindings: [
        {
          source: { node_id: "A", output_port: "out" },
          target: { node_id: "C", input_port: "in" },
          mapping: {},
          merge_policy: "collect",
        },
        {
          source: { node_id: "B", output_port: "out" },
          target: { node_id: "C", input_port: "in" },
          mapping: {},
          merge_policy: "collect",
        },
      ],
      transition_table: [
        {
          source_node: "A",
          source_terminal_status: "completed",
          target_node: "C",
          kind: "success",
          priority: 0,
        },
        {
          source_node: "B",
          source_terminal_status: "completed",
          target_node: "C",
          kind: "success",
          priority: 0,
        },
      ],
    };
    const { db, executor } = setup(undefined, adapters);
    const runId = executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("pending"),
      execution_plan: plan,
    });

    await executor.start(runId);

    expect(received.map((item) => item.envelope_id)).toEqual(["from-A", "from-B"]);
    const meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("completed");
  });

  it("suspended → approve → resume", async () => {
    const script = createFakeStreamFn([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "done after resume", stopReason: "stop" },
    ]);
    const { db, executor, approvals } = setup(script);
    const contract = minimalContract("pending");
    contract.capability_envelope = {
      ...contract.capability_envelope,
      shell: "ask",
    };
    const runId = executor.createRun({
      task_id: "t1",
      run_contract: contract,
      execution_plan: minimalPlan(),
    });
    await executor.start(runId);
    let meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("suspended");

    const pending = approvals.listPending()[0]!;
    approvals.decide(pending.approval_id, "approved", "tester");

    // allow shell on resume continue
    const row = db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(runId) as { run_contract: string };
    const rc = JSON.parse(row.run_contract) as RunContract;
    rc.capability_envelope.shell = "allow";
    db.prepare(`UPDATE run_meta SET run_contract = ? WHERE run_id = ?`).run(
      JSON.stringify(rc),
      runId,
    );

    // replace stream for post-tool continuation
    executor.setStreamFn(
      createFakeStreamFn([
        { kind: "assistant", text: "done after resume", stopReason: "stop" },
      ]),
    );

    await executor.resume(runId);
    meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("completed");
  });

  it("followUp while running does nothing; after complete creates new run (AC-005)", async () => {
    const { db, executor } = setup(
      createFakeStreamFn([
        { kind: "assistant", text: "first", stopReason: "stop" },
      ]),
    );
    const runId = executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("pending"),
      execution_plan: minimalPlan(),
    });

    // mark running without finishing model — followUp must not create run
    db.prepare(`UPDATE run_meta SET status = 'running' WHERE run_id = ?`).run(
      runId,
    );
    executor.followUp(runId, "follow up please");
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM run_meta`).get() as { c: number })
        .c,
    ).toBe(1);

    // complete the run
    db.prepare(`UPDATE run_meta SET status = 'created' WHERE run_id = ?`).run(
      runId,
    );
    await executor.start(runId);
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM run_meta`).get() as { c: number })
        .c,
    ).toBe(1);

    const nextId = await executor.drainFollowUps(runId);
    expect(nextId).toBeTruthy();
    expect(nextId).not.toBe(runId);

    const after = db
      .prepare(
        `SELECT run_id, status, successor_of FROM run_meta ORDER BY created_at`,
      )
      .all() as Array<{
      run_id: string;
      status: string;
      successor_of: string | null;
    }>;
    expect(after).toHaveLength(2);
    expect(after[0]!.status).toBe("superseded");
    expect(after[1]!.successor_of).toBe(runId);
  });

  it("cancel marks cancelled", async () => {
    const { db, executor } = setup();
    const runId = executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("pending"),
      execution_plan: minimalPlan(),
    });
    await executor.cancel(runId, "user");
    const meta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("cancelled");
  });
});
