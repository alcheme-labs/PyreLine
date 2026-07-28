import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import type { EvidenceContract, ExecutionPlan, RunContract } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { EffectJournal } from "../../src/kernel/effect-journal.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import { LineageManager } from "../../src/kernel/lineage.js";
import { StateStore } from "../../src/kernel/state-store.js";
import { CheckpointManager } from "../../src/kernel/checkpoint.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { StateTransaction } from "../../src/kernel/state-transaction.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";
import { buildToolset } from "../../src/agent/tools/index.js";
import { evaluateToolCall } from "../../src/agent/permission.js";
import { HookPipeline } from "../../src/agent/hooks.js";
import { deviationGuardHook } from "../../src/agent/deviation-guard.js";
import { createModelNode, type ModelNodeAdapter } from "../../src/agent/model-node.js";
import { ProviderRegistry } from "../../src/agent/pi/provider-registry.js";
import { RunExecutor } from "../../src/agent/run-executor.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { ledgerProposalHandler } from "../../src/ledger/ledger-outbox-handler.js";
import { GitSnapshot } from "../../src/context/git-snapshot.js";
import { now } from "../../src/kernel/ids.js";
import {
  createFakeModel,
  createFakeStreamFn,
  type FakeTurn,
} from "../agent/fake-model.js";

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

function evidenceContract(
  requirements: EvidenceContract["requirements"],
): EvidenceContract {
  return {
    contract_id: "ec1",
    requirements,
    contract_hash: "h1",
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

function minimalContract(
  taskId: string,
  over: Partial<RunContract> = {},
): RunContract {
  return {
    run_contract_id: `rc-${taskId}`,
    run_id: "",
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "m1",
    goal_contract: {
      goal_id: `g-${taskId}`,
      task_id: taskId,
      goal_spine_version: 1,
      objective: "implement feature",
      definition_of_done: ["test_pass", "diff"],
    },
    evidence_contract: evidenceContract([
      {
        requirement_id: "r-test",
        description: "tests pass",
        evidence_type: "test_pass",
        required: true,
        mandatory_for_descendants: false,
        min_count: 1,
      },
      {
        requirement_id: "r-diff",
        description: "code diff",
        evidence_type: "artifact",
        required: true,
        mandatory_for_descendants: false,
        min_count: 1,
      },
    ]),
    state_contract_ref: "sc",
    capability_envelope: capability,
    resource_budget: { max_tool_calls: 40 },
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

function setupWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "xinhuo-golden-"));
  execSync("git init && git config user.email t@t && git config user.name t", {
    cwd: root,
  });
  writeFileSync(join(root, "README.md"), "# demo\n");
  writeFileSync(join(root, "src.ts"), "export const n = 1;\n");
  execSync("git add -A && git commit -m init", { cwd: root });
  return root;
}

function setup(script: FakeTurn[], shell: "allow" | "ask" | "deny" = "allow") {
  const root = setupWorkspace();
  const db = openDb({ path: join(root, "xinhuo.db") });
  migrate(db, MIGRATIONS);
  const fs = localFsOperations(root);
  const shellOps = localShellOperations();
  const tools = buildToolset({ fs, shell: shellOps, projectRoot: root });
  const events = new EventStore(db);
  const effects = new EffectJournal(db);
  const approvals = new ApprovalStore(db);
  const lineage = new LineageManager(db);
  const state = new StateStore(db);
  const checkpoints = new CheckpointManager(db);
  const ledger = new LedgerStore(db);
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
    stream_fn: createFakeStreamFn(script),
    model: createFakeModel(),
    fs,
    shell: shellOps,
  });
  const project = ledger.createProject({ root_path: root, name: "demo" });
  return {
    root,
    db,
    executor,
    events,
    approvals,
    lineage,
    ledger,
    checkpoints,
    modelNode: modelNode as ModelNodeAdapter,
    project,
    shell,
  };
}

async function tickLedger(
  db: ReturnType<typeof openDb>,
  ledger: LedgerStore,
  taskId: string,
  patch?: (body: Record<string, unknown>) => void,
) {
  const rows = db
    .prepare(
      `SELECT outbox_id, payload FROM outbox WHERE kind='ledger_proposal' AND status='pending'`,
    )
    .all() as Array<{ outbox_id: string; payload: string }>;
  for (const row of rows) {
    const body = JSON.parse(row.payload) as Record<string, unknown>;
    if (body.schema_ref === "completion_proposal" && body.payload) {
      const p = body.payload as Record<string, unknown>;
      p.task_id = taskId;
      patch?.(p);
      body.payload = p;
      db.prepare(`UPDATE outbox SET payload = ? WHERE outbox_id = ?`).run(
        JSON.stringify(body),
        row.outbox_id,
      );
    }
  }
  const dispatcher = new OutboxDispatcher(db);
  dispatcher.register("ledger_proposal", ledgerProposalHandler(db, ledger));
  await dispatcher.tick();
}

describe("M0-H2 golden path and failure modes", () => {
  it("1: golden path → done with events, checkpoint, git diff", async () => {
    const script: FakeTurn[] = [
      {
        kind: "assistant",
        toolCalls: [{ name: "read", arguments: { path: "src.ts" } }],
        stopReason: "toolUse",
      },
      {
        kind: "assistant",
        toolCalls: [
          {
            name: "edit",
            arguments: {
              path: "src.ts",
              oldStr: "export const n = 1;",
              newStr: "export const n = 2;",
              hypothesis: "bump",
            },
          },
        ],
        stopReason: "toolUse",
      },
      {
        kind: "assistant",
        toolCalls: [
          {
            name: "bash",
            arguments: { command: "test -f src.ts && echo PASS" },
          },
        ],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "feature complete", stopReason: "stop" },
    ];
    const ctx = setup(script);
    const git = new GitSnapshot(ctx.root);
    const snap = await git.capture("pre");

    const task = ctx.ledger.createTask({
      project_id: ctx.project.project_id,
      title: "bump n",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r-test",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ctx.ledger.updateStatus(task.task_id, "ready", 1, "r");
    ctx.ledger.updateStatus(task.task_id, "in_progress", 2, "s");

    const runId = ctx.executor.createRun({
      task_id: task.task_id,
      run_contract: minimalContract(task.task_id, {
        evidence_contract: task.evidence_contract,
      }),
      execution_plan: minimalPlan(),
    });
    await ctx.executor.start(runId);

    const types = ctx.events.listByRun(runId).map((e) => e.type);
    expect(types).toContain("run_started");
    expect(types).toContain("run_completed");
    expect(types.some((t) => t.startsWith("tool_") || t === "tool_settled")).toBe(
      true,
    );
    expect(ctx.checkpoints.latest(runId)).toBeTruthy();

    const diff = await git.diffSince(snap);
    expect(diff.length).toBeGreaterThan(0);

    const testEvt = ctx.events
      .listByRun(runId)
      .find((e) => e.type === "tool_settled" && (e.payload as { tool_name?: string }).tool_name === "bash");
    expect(testEvt).toBeTruthy();
    ctx.ledger.addEvidence({
      task_id: task.task_id,
      requirement_id: "r-test",
      evidence_type: "test_pass",
      content_ref: `run_event:${testEvt!.event_id}`,
      provenance: {
        origin_type: "run_event",
        origin_ref: testEvt!.event_id,
        produced_at: now(),
      },
    });

    await tickLedger(ctx.db, ctx.ledger, task.task_id, (p) => {
      p.evidence_refs = [`run_event:${testEvt!.event_id}`];
      p.summary = "done";
    });
    expect(ctx.ledger.getTask(task.task_id)?.status).toBe("done");
  });

  it("2: incomplete evidence rejects; task stays in_progress (R-14)", async () => {
    const ctx = setup([
      { kind: "assistant", text: "claim done without tests", stopReason: "stop" },
    ]);
    const task = ctx.ledger.createTask({
      project_id: ctx.project.project_id,
      title: "t",
      evidence_contract: evidenceContract([
        {
          requirement_id: "r-test",
          description: "tests",
          evidence_type: "test_pass",
          required: true,
          mandatory_for_descendants: false,
          min_count: 1,
        },
      ]),
    });
    ctx.ledger.updateStatus(task.task_id, "ready", 1, "r");
    ctx.ledger.updateStatus(task.task_id, "in_progress", 2, "s");
    const runId = ctx.executor.createRun({
      task_id: task.task_id,
      run_contract: minimalContract(task.task_id, {
        evidence_contract: task.evidence_contract,
      }),
      execution_plan: minimalPlan(),
    });
    await ctx.executor.start(runId);

    await tickLedger(ctx.db, ctx.ledger, task.task_id, (p) => {
      p.evidence_refs = [];
      p.summary = "no evidence";
    });

    expect(ctx.ledger.getTask(task.task_id)?.status).toBe("in_progress");
    const decision = ctx.db
      .prepare(
        `SELECT payload FROM task_event WHERE task_id = ? AND type = 'decision'`,
      )
      .get(task.task_id) as { payload: string };
    const body = JSON.parse(decision.payload) as {
      accepted: boolean;
      reason: string;
    };
    expect(body.accepted).toBe(false);
    expect(body.reason).toMatch(/r-test|test_pass|missing/i);
  });

  it("3: approval deny → is_error → safe command → complete (AC-010)", async () => {
    const script: FakeTurn[] = [
      {
        kind: "assistant",
        toolCalls: [
          { name: "bash", arguments: { command: "rm -rf /tmp/xinhuo-danger" } },
        ],
        stopReason: "toolUse",
      },
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo safe" } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "recovered", stopReason: "stop" },
    ];
    const ctx = setup(script, "ask");
    const contract = minimalContract("t-ask");
    contract.capability_envelope = {
      ...contract.capability_envelope,
      shell: "ask",
    };
    const task = ctx.ledger.createTask({
      project_id: ctx.project.project_id,
      title: "safe",
    });
    const runId = ctx.executor.createRun({
      task_id: task.task_id,
      run_contract: contract,
      execution_plan: minimalPlan(),
    });
    await ctx.executor.start(runId);
    expect(
      (ctx.db.prepare(`SELECT status FROM run_meta WHERE run_id=?`).get(runId) as {
        status: string;
      }).status,
    ).toBe("suspended");

    const pending = ctx.approvals.listPending()[0]!;
    ctx.approvals.decide(pending.approval_id, "denied", "tester");

    // after deny, allow shell so safe echo can run without re-ask
    const row = ctx.db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(runId) as { run_contract: string };
    const rc = JSON.parse(row.run_contract) as RunContract;
    rc.capability_envelope.shell = "allow";
    ctx.db
      .prepare(`UPDATE run_meta SET run_contract = ? WHERE run_id = ?`)
      .run(JSON.stringify(rc), runId);

    await ctx.executor.resume(runId);
    const meta = ctx.db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string };
    expect(meta.status).toBe("completed");
    const settled = ctx.events
      .listByRun(runId)
      .filter((e) => e.type === "tool_settled");
    expect(settled.length).toBeGreaterThanOrEqual(1);
  });

  it("4: steer injects at next turn with steer_injected (AC-005)", async () => {
    let sawSteer = false;
    const script: FakeTurn[] = [
      {
        kind: "assistant",
        toolCalls: [{ name: "ls", arguments: { path: "." } }],
        stopReason: "toolUse",
      },
      {
        kind: "factory",
        create: (c) => {
          const texts = c.messages
            .filter((m) => m.role === "user")
            .flatMap((m) =>
              typeof m.content === "string"
                ? [m.content]
                : m.content
                    .filter((b) => b.type === "text")
                    .map((b) => (b as { text: string }).text),
            );
          sawSteer = texts.some((t) => t.includes("STEER:") && t.includes("方案B"));
          return { kind: "assistant", text: "switched", stopReason: "stop" };
        },
      },
    ];
    const ctx = setup(script);
    const runId = ctx.executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("t1"),
      execution_plan: minimalPlan(),
    });
    ctx.executor.steer(runId, "改用方案B");
    await ctx.executor.start(runId);
    expect(sawSteer).toBe(true);
    expect(
      ctx.events.listByRun(runId).some((e) => e.type === "steer_injected"),
    ).toBe(true);
  });

  it("5: followUp successor epoch+1; old fencing rejected (R-18/R-24)", async () => {
    const ctx = setup([
      { kind: "assistant", text: "first done", stopReason: "stop" },
    ]);
    const runId = ctx.executor.createRun({
      task_id: "t1",
      run_contract: minimalContract("t1"),
      execution_plan: minimalPlan(),
    });
    await ctx.executor.start(runId);
    const oldLin = ctx.lineage.get(
      (ctx.db.prepare(`SELECT lineage_id FROM run_meta WHERE run_id=?`).get(runId) as {
        lineage_id: string;
      }).lineage_id,
    )!;
    const oldToken = oldLin.fencing_token;
    const oldEpoch = oldLin.epoch;

    ctx.executor.followUp(runId, "continue with B");
    const nextId = await ctx.executor.drainFollowUps(runId);
    expect(nextId).toBeTruthy();

    const newLin = ctx.lineage.get(oldLin.lineage_id)!;
    expect(newLin.epoch).toBe(oldEpoch + 1);
    expect(newLin.owner_run_id).toBe(nextId);
    expect(newLin.fencing_token).not.toBe(oldToken);

    const meta = ctx.db
      .prepare(`SELECT status, state_version FROM run_meta WHERE run_id = ?`)
      .get(runId) as { status: string; state_version: number };
    expect(meta.status).toBe("superseded");

    const tx = new StateTransaction(ctx.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: oldEpoch,
      fencing_token: oldToken,
    });
    tx.stageEvent({ run_id: runId, type: "node_completed", payload: {} });
    const cas = tx.commitCas();
    expect(cas.ok).toBe(false);
    if (!cas.ok) expect(cas.reason).toBe("fenced");
  });

  it("6: two FakeModel endpoints yield equivalent ledger outcomes (AC-001)", async () => {
    async function runOnce(modelId: string) {
      const script: FakeTurn[] = [
        {
          kind: "assistant",
          toolCalls: [{ name: "bash", arguments: { command: "echo ok" } }],
          stopReason: "toolUse",
        },
        { kind: "assistant", text: "done", stopReason: "stop" },
      ];
      const root = setupWorkspace();
      mkdirSync(join(root, ".xinhuo"), { recursive: true });
      const db = openDb({ path: join(root, "xinhuo.db") });
      migrate(db, MIGRATIONS);
      const fs = localFsOperations(root);
      const shellOps = localShellOperations();
      const tools = buildToolset({ fs, shell: shellOps, projectRoot: root });
      const events = new EventStore(db);
      const effects = new EffectJournal(db);
      const approvals = new ApprovalStore(db);
      const lineage = new LineageManager(db);
      const state = new StateStore(db);
      const checkpoints = new CheckpointManager(db);
      const ledger = new LedgerStore(db);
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
        model: { endpoint_id: modelId, model_id: modelId },
        system_prompt: "sys",
      });
      const executor = new RunExecutor({
        db,
        modelNode,
        kernel: { lineage, events, state, checkpoints, approvals, effects },
        projectRoot: root,
        stream_fn: createFakeStreamFn(script),
        model: createFakeModel(modelId),
        fs,
        shell: shellOps,
      });
      const project = ledger.createProject({ root_path: root, name: modelId });
      const task = ledger.createTask({
        project_id: project.project_id,
        title: "t",
        evidence_contract: evidenceContract([
          {
            requirement_id: "r-test",
            description: "tests",
            evidence_type: "test_pass",
            required: true,
            mandatory_for_descendants: false,
            min_count: 1,
          },
        ]),
      });
      ledger.updateStatus(task.task_id, "ready", 1, "r");
      ledger.updateStatus(task.task_id, "in_progress", 2, "s");
      const runId = executor.createRun({
        task_id: task.task_id,
        run_contract: minimalContract(task.task_id, {
          evidence_contract: task.evidence_contract,
          model_config_snapshot_ref: modelId,
        }),
        execution_plan: minimalPlan(),
      });
      await executor.start(runId);
      const testEvt = events
        .listByRun(runId)
        .find(
          (e) =>
            e.type === "tool_settled" &&
            (e.payload as { tool_name?: string }).tool_name === "bash",
        )!;
      ledger.addEvidence({
        task_id: task.task_id,
        requirement_id: "r-test",
        evidence_type: "test_pass",
        content_ref: `run_event:${testEvt.event_id}`,
        provenance: {
          origin_type: "run_event",
          origin_ref: testEvt.event_id,
          produced_at: now(),
        },
      });
      await tickLedger(db, ledger, task.task_id, (p) => {
        p.evidence_refs = [`run_event:${testEvt.event_id}`];
      });
      const eventTypes = events
        .listByRun(runId)
        .map((e) => e.type)
        .filter((t) => t !== "hook_decision");
      return {
        status: ledger.getTask(task.task_id)?.status,
        runStatus: (
          db.prepare(`SELECT status FROM run_meta WHERE run_id=?`).get(runId) as {
            status: string;
          }
        ).status,
        eventTypes,
      };
    }

    const a = await runOnce("endpoint-a");
    const b = await runOnce("endpoint-b");
    expect(a.status).toBe("done");
    expect(b.status).toBe("done");
    expect(a.runStatus).toBe(b.runStatus);
    expect(a.eventTypes).toEqual(b.eventTypes);
  });
});
