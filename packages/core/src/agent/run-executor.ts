import { resolve } from "node:path";
import type Database from "better-sqlite3";
import type { Model, StreamFunction } from "@earendil-works/pi-ai";
import type {
  DataEnvelope,
  ExecutionPlan,
  NodeInstance,
  NodeResult,
  RunContract,
} from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { crashPoint } from "../kernel/crash-point.js";
import { newId, now } from "../kernel/ids.js";
import { LineageManager } from "../kernel/lineage.js";
import { EventStore } from "../kernel/event-store.js";
import { StateStore } from "../kernel/state-store.js";
import { CheckpointManager } from "../kernel/checkpoint.js";
import { ApprovalStore } from "../kernel/approval-store.js";
import { EffectJournal } from "../kernel/effect-journal.js";
import { StateTransaction } from "../kernel/state-transaction.js";
import type { FsOperations, ShellOperations } from "./operations.js";
import {
  localFsOperations,
  localShellOperations,
} from "./operations.js";
import type {
  ModelNodeAdapter,
  NodeAdapter,
  NodeExecutionContext,
} from "./model-node.js";
import {
  shouldRefreshMemory,
  type MemoryContextBuilder,
} from "../memory/memory-context.js";
import {
  mergeMemoryPolicy,
  memoryPolicySettingKey,
  type MemoryPolicy,
} from "../memory/memory-policy.js";
import {
  approvalPolicySettingKey,
  parseApprovalPolicy,
  type ApprovalPolicyMode,
} from "./approval-policy.js";
import { parseHarnessConfig } from "./pi/harness-config.js";
import { DEFAULT_CODING_SYSTEM_PROMPT } from "./pi/default-system-prompt.js";
import { NodeAdapterRegistry } from "./graph/adapter-registry.js";
import {
  GraphScheduler,
  createInitialGraphState,
  type GraphRuntimeState,
} from "./graph/scheduler.js";
import { EnvelopeRouter } from "./graph/envelope-router.js";
import { partitionReadyNodes, runParallel } from "./graph/parallel.js";

export interface KernelModules {
  lineage: LineageManager;
  events: EventStore;
  state: StateStore;
  checkpoints: CheckpointManager;
  approvals: ApprovalStore;
  effects: EffectJournal;
}

export interface RunExecutorDeps {
  db: Database.Database;
  modelNode: NodeAdapter;
  kernel: KernelModules;
  projectRoot: string;
  /** Offline injection for FakeModel */
  stream_fn?: StreamFunction;
  model?: Model<string>;
  fs?: FsOperations;
  shell?: ShellOperations;
  /** Optional MemoryContext assembly (05 M0-E5) */
  memory?: {
    builder: MemoryContextBuilder;
    token_budget?: number;
  };
  /** Optional causal lesson recall for harness.prompt.dynamic.causal */
  causal?: {
    recallForPrompt(taskId: string): string | null;
  };
  /** Graph adapters (M1-G10); falls back to modelNode for legacy empty plans */
  adapters?: NodeAdapterRegistry;
  /** After a child run settles, drain outbox (parent_wake). */
  onChildSettled?: () => Promise<void>;
}

interface RunRecord {
  task_id: string;
  resume_token?: string;
  resume_node_id?: string;
}

export class RunExecutor {
  private readonly followUps = new Map<
    string,
    Array<{ message: string; model?: { endpoint_id: string; model_id: string } }>
  >();
  private readonly records = new Map<string, RunRecord>();
  private stream_fn: StreamFunction | undefined;
  private model: Model<string> | undefined;
  private readonly fs: FsOperations;
  private readonly shell: ShellOperations;

  constructor(private readonly deps: RunExecutorDeps) {
    this.stream_fn = deps.stream_fn;
    this.model = deps.model;
    this.fs = deps.fs ?? localFsOperations(deps.projectRoot);
    this.shell = deps.shell ?? localShellOperations();
  }

  setStreamFn(fn: StreamFunction): void {
    this.stream_fn = fn;
  }

  createRun(input: {
    task_id: string;
    run_contract: RunContract;
    execution_plan: ExecutionPlan;
  }): string {
    const run_id = newId();
    const control = this.deps.kernel.lineage.createLineage(run_id);
    const contract: RunContract = {
      ...input.run_contract,
      run_id,
      run_contract_id: input.run_contract.run_contract_id || `rc-${run_id}`,
    };
    const ts = now();
    this.deps.db
      .prepare(
        `INSERT INTO run_meta (
          run_id, lineage_id, status, run_contract, execution_plan,
          state_version, created_at, updated_at
        ) VALUES (?, ?, 'created', ?, ?, 0, ?, ?)`,
      )
      .run(
        run_id,
        control.lineage_id,
        JSON.stringify(contract),
        JSON.stringify(input.execution_plan),
        ts,
        ts,
      );

    this.deps.kernel.events.append({
      run_id,
      type: "run_created",
      payload: {
        task_id: input.task_id,
        lineage_id: control.lineage_id,
        message: contract.goal_contract.objective,
      },
    });

    this.records.set(run_id, { task_id: input.task_id });
    return run_id;
  }

  async start(runId: string): Promise<void> {
    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);
    const contract = JSON.parse(meta.run_contract) as RunContract;
    const plan = JSON.parse(meta.execution_plan) as ExecutionPlan;

    const tx0 = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });
    tx0
      .stageRunStatus("running")
      .stageEvent({
        run_id: runId,
        type: "run_started",
        payload: {},
      })
      .commitCas();

    if (this.isLegacyPlan(plan)) {
      await this.startLegacy(runId, contract, plan);
      return;
    }

    await this.runGraph(runId, contract, plan);
    await this.afterTerminal(runId);
  }

  async resume(runId: string): Promise<void> {
    const rec = this.records.get(runId);
    const resumeToken =
      rec?.resume_token ??
      (this.deps.kernel.state.read(runId, "control.resume_token")
        ?.value as string | undefined);
    if (!resumeToken) {
      throw new Error(`no resume_token for run ${runId}`);
    }

    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);
    const contract = JSON.parse(meta.run_contract) as RunContract;
    const plan = JSON.parse(meta.execution_plan) as ExecutionPlan;

    const askVersion =
      (this.deps.kernel.state.read(runId, "control.ask_state_version")
        ?.value as number | undefined) ?? meta.state_version;

    if (this.isLegacyPlan(plan)) {
      const ctx = this.buildCtx(runId, meta, contract, plan, lineage, "model");
      ctx.state_version = askVersion;
      this.deps.kernel.events.append({
        run_id: runId,
        type: "run_resumed",
        payload: { resume_token: resumeToken },
      });
      const result = await this.deps.modelNode.resume(ctx, resumeToken);
      await this.commitNodeResult(runId, ctx.execution_id, "model", result, {
        finalizeRun: true,
      });
      await this.afterTerminal(runId);
      return;
    }

    const nodeId =
      rec?.resume_node_id ??
      (this.deps.kernel.state.read(runId, "control.resume_node_id")
        ?.value as string | undefined) ??
      this.findSuspendedNode(runId);
    if (!nodeId) throw new Error(`no resume_node_id for run ${runId}`);

    this.deps.kernel.events.append({
      run_id: runId,
      type: "run_resumed",
      payload: { resume_token: resumeToken, node_id: nodeId },
    });

    const runtime = this.loadGraphRuntime(runId, plan);
    const router = new EnvelopeRouter(plan);
    const scheduler = new GraphScheduler(plan);
    const pendingInputs = this.loadPendingInputs(runId);

    const txRun = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: this.loadMeta(runId).state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });
    txRun.stageRunStatus("running").commitCas();

    const meta2 = this.loadMeta(runId);
    const ctx = this.buildCtx(runId, meta2, contract, plan, lineage, nodeId);
    ctx.state_version = askVersion;
    const adapter = this.adapterFor(plan, nodeId);
    const result = await adapter.resume(ctx, resumeToken);
    await this.handleGraphNodeResult({
      runId,
      nodeId,
      execution_id: ctx.execution_id,
      result,
      plan,
      contract,
      scheduler,
      router,
      runtime,
      pendingInputs,
    });

    if (result.status !== "suspended") {
      await this.drainGraph(
        runId,
        contract,
        plan,
        scheduler,
        router,
        runtime,
        pendingInputs,
      );
      await this.afterTerminal(runId);
    }
  }

  steer(runId: string, message: string): void {
    const node = this.deps.modelNode as ModelNodeAdapter;
    if (typeof node.steer === "function") {
      node.steer(runId, message);
    }
  }

  followUp(
    runId: string,
    message: string,
    model?: { endpoint_id: string; model_id: string },
  ): void {
    const q = this.followUps.get(runId) ?? [];
    q.push({ message, model });
    this.followUps.set(runId, q);
  }

  async drainFollowUps(
    runId: string,
    opts?: {
      /** Rebuild contract/plan from current task runtime (preferred). */
      materialize?: (input: {
        message: string;
        model?: { endpoint_id: string; model_id: string };
        oldContract: RunContract;
        oldPlan: ExecutionPlan;
      }) => { contract: RunContract; plan: ExecutionPlan };
    },
  ): Promise<string | undefined> {
    const meta = this.loadMeta(runId);
    if (
      meta.status !== "completed" &&
      meta.status !== "failed" &&
      meta.status !== "cancelled"
    ) {
      return undefined;
    }
    const queue = this.followUps.get(runId) ?? [];
    if (queue.length === 0) return undefined;
    this.followUps.delete(runId);

    const message = queue.map((x) => x.message).join("\n");
    const model = [...queue].reverse().find((x) => x.model)?.model;
    const lineage = this.requireLineage(meta.lineage_id);
    const oldContract = JSON.parse(meta.run_contract) as RunContract;
    const oldPlan = JSON.parse(meta.execution_plan) as ExecutionPlan;
    const new_run_id = newId();
    let newContract: RunContract;
    let newPlan: ExecutionPlan;
    if (opts?.materialize) {
      const built = opts.materialize({
        message,
        model,
        oldContract,
        oldPlan,
      });
      newContract = {
        ...built.contract,
        run_id: new_run_id,
        run_contract_id: `rc-${new_run_id}`,
        goal_contract: {
          ...built.contract.goal_contract,
          objective: message,
        },
      };
      newPlan = built.plan;
    } else {
      newContract = {
        ...oldContract,
        run_id: new_run_id,
        run_contract_id: `rc-${new_run_id}`,
        goal_contract: {
          ...oldContract.goal_contract,
          objective: message,
        },
        ...(model
          ? {
              model_config_snapshot_ref: `${model.endpoint_id}:${model.model_id}`,
            }
          : {}),
      };
      newPlan = oldPlan;
    }
    const result = this.deps.kernel.lineage.supersede({
      lineage_id: meta.lineage_id,
      expected_epoch: lineage.epoch,
      old_run_id: runId,
      new_run_id,
      new_run_contract: newContract,
      new_execution_plan: newPlan,
    });
    if (!result.ok) {
      throw new Error("followUp supersede failed");
    }
    const rec = this.records.get(runId);
    this.records.set(new_run_id, { task_id: rec?.task_id ?? "unknown" });
    this.deps.kernel.events.append({
      run_id: new_run_id,
      type: "followup_queued",
      payload: { from_run_id: runId, message },
    });
    return new_run_id;
  }

  async cancel(runId: string, reason: string): Promise<void> {
    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);
    const contract = JSON.parse(meta.run_contract) as RunContract;
    const plan = JSON.parse(meta.execution_plan) as ExecutionPlan;
    const ctx = this.buildCtx(runId, meta, contract, plan, lineage, "model");
    await this.deps.modelNode.cancel(ctx, reason);

    const tx = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });
    tx
      .stageRunStatus("cancelled")
      .stageEvent({
        run_id: runId,
        type: "run_cancelled",
        payload: { reason },
      })
      .commitCas();
  }

  private isLegacyPlan(plan: ExecutionPlan): boolean {
    return plan.resolved_node_instances.length === 0;
  }

  private async startLegacy(
    runId: string,
    contract: RunContract,
    plan: ExecutionPlan,
  ): Promise<void> {
    const meta2 = this.loadMeta(runId);
    const lineage = this.requireLineage(meta2.lineage_id);
    const ctx = this.buildCtx(runId, meta2, contract, plan, lineage, "model");
    const execution_id = ctx.execution_id;

    this.deps.kernel.events.append({
      run_id: runId,
      node_id: "model",
      execution_id,
      type: "node_started",
      payload: { mode: "tool_loop" },
    });

    const inputs = [this.userEnvelope(runId, execution_id, contract)];
    const result = await this.deps.modelNode.execute(ctx, inputs);
    await this.commitNodeResult(runId, execution_id, "model", result, {
      finalizeRun: true,
    });
    await this.afterTerminal(runId);
  }

  private async runGraph(
    runId: string,
    contract: RunContract,
    plan: ExecutionPlan,
  ): Promise<void> {
    const scheduler = new GraphScheduler(plan);
    const router = new EnvelopeRouter(plan);
    const runtime = createInitialGraphState(plan);
    scheduler.seedReady(runtime);
    const pendingInputs = new Map<string, DataEnvelope[]>();

    // Seed entry inputs from user objective
    for (const entry of plan.entry_nodes) {
      const eid = newId();
      pendingInputs.set(entry, [
        this.userEnvelope(runId, eid, contract, `${entry}.in`),
      ]);
    }

    this.persistGraphRuntime(runId, runtime, pendingInputs);
    await this.drainGraph(
      runId,
      contract,
      plan,
      scheduler,
      router,
      runtime,
      pendingInputs,
    );
  }

  private async drainGraph(
    runId: string,
    contract: RunContract,
    plan: ExecutionPlan,
    scheduler: GraphScheduler,
    router: EnvelopeRouter,
    runtime: GraphRuntimeState,
    pendingInputs: Map<string, DataEnvelope[]>,
  ): Promise<void> {
    while (!scheduler.isTerminal(runtime)) {
      const ready = scheduler.currentReady(runtime);
      if (ready.length === 0) break;

      const typeMap = this.effectProfileMap(plan);
      const { parallel, serial } = partitionReadyNodes(plan, ready, typeMap);

      if (serial.length > 0 && parallel.length > 0) {
        // writer exclusive: run serial first one-by-one, then parallel
        for (const nodeId of serial) {
          await this.executeGraphNode(
            runId,
            contract,
            plan,
            scheduler,
            router,
            runtime,
            pendingInputs,
            nodeId,
          );
          if (runtime.node_status[nodeId] === "suspended") {
            this.persistGraphRuntime(runId, runtime, pendingInputs);
            return;
          }
        }
        if (parallel.length > 0) {
          const results = await runParallel(parallel, (nodeId) =>
            this.executeGraphNodeCollect(
              runId,
              contract,
              plan,
              scheduler,
              runtime,
              pendingInputs,
              nodeId,
            ),
          );
          for (const [nodeId, result] of results) {
            await this.handleGraphNodeResult({
              runId,
              nodeId,
              execution_id: runtime.active_executions[nodeId] ?? newId(),
              result,
              plan,
              contract,
              scheduler,
              router,
              runtime,
              pendingInputs,
            });
            if (result.status === "suspended") {
              this.persistGraphRuntime(runId, runtime, pendingInputs);
              return;
            }
          }
        }
      } else if (parallel.length > 1 && serial.length === 0) {
        const results = await runParallel(parallel, (nodeId) =>
          this.executeGraphNodeCollect(
            runId,
            contract,
            plan,
            scheduler,
            runtime,
            pendingInputs,
            nodeId,
          ),
        );
        for (const [nodeId, result] of results) {
          await this.handleGraphNodeResult({
            runId,
            nodeId,
            execution_id: runtime.active_executions[nodeId] ?? newId(),
            result,
            plan,
            contract,
            scheduler,
            router,
            runtime,
            pendingInputs,
          });
          if (result.status === "suspended") {
            this.persistGraphRuntime(runId, runtime, pendingInputs);
            return;
          }
        }
      } else {
        for (const nodeId of [...serial, ...parallel]) {
          await this.executeGraphNode(
            runId,
            contract,
            plan,
            scheduler,
            router,
            runtime,
            pendingInputs,
            nodeId,
          );
          if (runtime.node_status[nodeId] === "suspended") {
            this.persistGraphRuntime(runId, runtime, pendingInputs);
            return;
          }
        }
      }
    }

    this.persistGraphRuntime(runId, runtime, pendingInputs);
    await this.finalizeGraphRun(runId, runtime, plan);
  }

  private effectProfileMap(
    plan: ExecutionPlan,
  ): Map<string, { effect_profile: string }> {
    const m = new Map<string, { effect_profile: string }>();
    for (const inst of plan.resolved_node_instances) {
      const typeId = inst.type_ref.type_id;
      const resolved = plan.resolved_node_types.find(
        (t) => t.type_id === typeId,
      );
      // Use type_id key for partition; also node_id
      const profile = inferEffectProfile(typeId);
      m.set(inst.node_id, { effect_profile: profile });
      m.set(typeId, { effect_profile: profile });
      void resolved;
    }
    return m;
  }

  private async executeGraphNode(
    runId: string,
    contract: RunContract,
    plan: ExecutionPlan,
    scheduler: GraphScheduler,
    router: EnvelopeRouter,
    runtime: GraphRuntimeState,
    pendingInputs: Map<string, DataEnvelope[]>,
    nodeId: string,
  ): Promise<void> {
    const result = await this.executeGraphNodeCollect(
      runId,
      contract,
      plan,
      scheduler,
      runtime,
      pendingInputs,
      nodeId,
    );
    await this.handleGraphNodeResult({
      runId,
      nodeId,
      execution_id: runtime.active_executions[nodeId] ?? newId(),
      result,
      plan,
      contract,
      scheduler,
      router,
      runtime,
      pendingInputs,
    });
  }

  private async executeGraphNodeCollect(
    runId: string,
    contract: RunContract,
    plan: ExecutionPlan,
    scheduler: GraphScheduler,
    runtime: GraphRuntimeState,
    pendingInputs: Map<string, DataEnvelope[]>,
    nodeId: string,
  ): Promise<NodeResult> {
    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);
    const ctx = this.buildCtx(runId, meta, contract, plan, lineage, nodeId);
    scheduler.markRunning(runtime, nodeId, ctx.execution_id);

    this.deps.kernel.events.append({
      run_id: runId,
      node_id: nodeId,
      execution_id: ctx.execution_id,
      type: "node_started",
      payload: {},
    });

    const inputs = pendingInputs.get(nodeId) ?? [];
    const adapter = this.adapterFor(plan, nodeId);
    return adapter.execute(ctx, inputs);
  }

  private async handleGraphNodeResult(args: {
    runId: string;
    nodeId: string;
    execution_id: string;
    result: NodeResult;
    plan: ExecutionPlan;
    contract: RunContract;
    scheduler: GraphScheduler;
    router: EnvelopeRouter;
    runtime: GraphRuntimeState;
    pendingInputs: Map<string, DataEnvelope[]>;
  }): Promise<void> {
    const {
      runId,
      nodeId,
      execution_id,
      result,
      plan,
      scheduler,
      router,
      runtime,
      pendingInputs,
    } = args;

    await this.commitNodeResult(runId, execution_id, nodeId, result, {
      finalizeRun: false,
      graph_runtime: runtime,
    });

    if (result.status === "completed") {
      const routed = router.route(nodeId, result.outputs, runtime);
      for (const { target_node, envelopes } of routed) {
        const existing = pendingInputs.get(target_node) ?? [];
        pendingInputs.set(
          target_node,
          router.mergeInputs(target_node, [...existing, ...envelopes]),
        );
      }
    }

    const { skip } = scheduler.onNodeTerminal(nodeId, result, runtime);
    if (skip.length > 0) {
      this.deps.kernel.events.append({
        run_id: runId,
        type: "producer_skipped",
        payload: { skip, from: nodeId },
      });
    }

    if (result.status === "suspended") {
      const rec = this.records.get(runId) ?? { task_id: "unknown" };
      if (result.status === "suspended") {
        rec.resume_token = result.resume_token;
        rec.resume_node_id = nodeId;
        this.records.set(runId, rec);
      }
    }

    this.persistGraphRuntime(runId, runtime, pendingInputs);
  }

  private async finalizeGraphRun(
    runId: string,
    runtime: GraphRuntimeState,
    plan: ExecutionPlan,
  ): Promise<void> {
    const meta = this.loadMeta(runId);
    if (
      meta.status === "suspended" ||
      meta.status === "completed" ||
      meta.status === "failed" ||
      meta.status === "cancelled"
    ) {
      return;
    }
    const lineage = this.requireLineage(meta.lineage_id);
    const failed = Object.entries(runtime.node_status).some(([id, s]) => {
      if (s !== "failed") return false;
      const routed = plan.transition_table.some(
        (t) => t.source_node === id && t.kind === "error",
      );
      const fb = plan.fallback_targets[id];
      const pol = plan.error_policies[id];
      if (routed || typeof fb === "string" || pol) {
        // check if error target completed
        const targets = plan.transition_table
          .filter((t) => t.source_node === id && t.kind === "error")
          .map((t) => t.target_node);
        if (typeof fb === "string") targets.push(fb);
        if (targets.some((t) => runtime.node_status[t] === "completed")) {
          return false;
        }
      }
      return true;
    });

    const tx = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });
    tx.stageStatePatch("graph_runtime", runtime);
    if (failed) {
      tx.stageRunStatus("failed").stageEvent({
        run_id: runId,
        type: "run_failed",
        payload: { error: { message: "graph node failed without route" } },
      });
    } else {
      tx.stageRunStatus("completed").stageEvent({
        run_id: runId,
        type: "run_completed",
        payload: { producer_skipped: runtime.producer_skipped },
      });
    }
    tx.commitCas();
    this.deps.kernel.checkpoints.tryCreate(runId);
  }

  /**
   * Debug: run a single node once with mock input envelopes (M2-B3).
   * Creates a throwaway run so ctx (fs/shell/model/memory) is fully wired.
   */
  async runSingleNode(input: {
    node_id: string;
    mock_inputs: Record<string, unknown>;
    run_contract: RunContract;
    plan: ExecutionPlan;
  }): Promise<{ outputs: DataEnvelope[]; status: string }> {
    const run_id = this.createRun({
      task_id: input.run_contract.goal_contract.task_id,
      run_contract: input.run_contract,
      execution_plan: input.plan,
    });
    const meta = this.loadMeta(run_id);
    const lineage = this.requireLineage(meta.lineage_id);
    const ctx = this.buildCtx(
      run_id,
      meta,
      input.run_contract,
      input.plan,
      lineage,
      input.node_id,
    );
    const inputs: DataEnvelope[] = Object.entries(input.mock_inputs).map(
      ([port, payload], i) => ({
        envelope_id: newId(),
        schema_ref: "mock",
        schema_version: "1",
        payload,
        producer: {
          run_id,
          node_id: `mock-${port}`,
          execution_id: ctx.execution_id,
        },
        target_binding_ref: `${input.node_id}.${port}`,
        sequence: i,
        content_hash: contentHash(payload),
        provenance: [],
        goal_spine_version: ctx.goal_spine_version,
        created_at: now(),
        sensitivity: "internal",
      }),
    );
    const adapter = this.adapterFor(input.plan, input.node_id);
    const result = await adapter.execute(ctx, inputs);
    return {
      outputs: result.status === "completed" ? result.outputs : [],
      status: result.status,
    };
  }

  private adapterFor(plan: ExecutionPlan, nodeId: string): NodeAdapter {
    const inst = plan.resolved_node_instances.find((n) => n.node_id === nodeId);
    const typeId = inst?.type_ref.type_id ?? "model.tool_loop";
    if (this.deps.adapters?.has(typeId)) {
      return this.deps.adapters.get(typeId);
    }
    if (
      typeId === "model.tool_loop" ||
      typeId === "model.completion" ||
      typeId.startsWith("model.")
    ) {
      return this.deps.modelNode;
    }
    if (this.deps.adapters) {
      return this.deps.adapters.get(typeId);
    }
    throw new Error(`no adapter for ${typeId}`);
  }

  private persistGraphRuntime(
    runId: string,
    runtime: GraphRuntimeState,
    pendingInputs: Map<string, DataEnvelope[]>,
  ): void {
    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);
    const tx = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });
    tx.stageStatePatch("graph_runtime", runtime);
    for (const [nid, status] of Object.entries(runtime.node_status)) {
      tx.stageStatePatch(`nodes.${nid}.status`, status);
    }
    const inputsObj: Record<string, DataEnvelope[]> = {};
    for (const [k, v] of pendingInputs) inputsObj[k] = v;
    tx.stageStatePatch("graph_pending_inputs", inputsObj);
    tx.commitCas();
  }

  private loadGraphRuntime(
    runId: string,
    plan: ExecutionPlan,
  ): GraphRuntimeState {
    const raw = this.deps.kernel.state.read(runId, "graph_runtime")?.value as
      | GraphRuntimeState
      | undefined;
    return raw ?? createInitialGraphState(plan);
  }

  private loadPendingInputs(runId: string): Map<string, DataEnvelope[]> {
    const raw = this.deps.kernel.state.read(runId, "graph_pending_inputs")
      ?.value as Record<string, DataEnvelope[]> | undefined;
    const m = new Map<string, DataEnvelope[]>();
    if (raw) {
      for (const [k, v] of Object.entries(raw)) m.set(k, v);
    }
    return m;
  }

  private findSuspendedNode(runId: string): string | undefined {
    const runtime = this.deps.kernel.state.read(runId, "graph_runtime")
      ?.value as GraphRuntimeState | undefined;
    if (!runtime) return undefined;
    return Object.entries(runtime.node_status).find(
      ([, s]) => s === "suspended",
    )?.[0];
  }

  private async afterTerminal(runId: string): Promise<void> {
    const meta = this.loadMeta(runId);
    if (
      meta.status !== "completed" &&
      meta.status !== "failed" &&
      meta.status !== "cancelled"
    ) {
      return;
    }
    try {
      const contract = JSON.parse(meta.run_contract) as RunContract;
      const boundary = contract.parent_child_boundary as {
        parent_run_id?: string;
        invocation_id?: string;
      };
      if (boundary?.invocation_id && boundary.parent_run_id) {
        const { settleChildResultCas } = await import(
          "../child-run/settle.js"
        );
        const settled = settleChildResultCas(this.deps.db, {
          invocation_id: boundary.invocation_id,
          terminal_status: meta.status,
          result_envelope_ref: `run:${runId}:${meta.status}`,
          usage: {},
          owner_run_id: runId,
        });
        if (settled && this.deps.onChildSettled) {
          await this.deps.onChildSettled();
        }
      }
    } catch {
      /* settlement best-effort; parent may still be woken by explicit settle */
    }
  }

  private async commitNodeResult(
    runId: string,
    execution_id: string,
    node_id: string,
    result: NodeResult,
    opts: {
      finalizeRun: boolean;
      graph_runtime?: GraphRuntimeState;
    },
  ): Promise<void> {
    const meta = this.loadMeta(runId);
    const lineage = this.requireLineage(meta.lineage_id);

    const tx = new StateTransaction(this.deps.db, {
      run_id: runId,
      expected_state_version: meta.state_version,
      expected_lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
    });

    if (opts.graph_runtime) {
      tx.stageStatePatch("graph_runtime", opts.graph_runtime);
      tx.stageStatePatch(`nodes.${node_id}.status`, result.status);
    }

    if (result.status === "completed") {
      for (const env of result.outputs) {
        tx.stageEnvelope(env);
        if (env.schema_ref === "completion_proposal") {
          tx.stageOutboxProposal(
            "ledger_proposal",
            `completion:${runId}:${execution_id}`,
            env,
          );
        }
        if (env.schema_ref === "memory_proposal") {
          tx.stageOutboxProposal(
            "memory_proposal",
            `memory:${runId}:${execution_id}`,
            env,
          );
        }
      }
      for (const [path, value] of Object.entries(result.state_patch)) {
        tx.stageStatePatch(path, value);
      }
      tx.stageExecutionSettlement({
        execution_id,
        node_id,
        outcome: "completed",
      });
      tx.stageEvent({
        run_id: runId,
        node_id,
        execution_id,
        type: "node_completed",
        payload: { evidence: result.evidence },
      });
      if (opts.finalizeRun) {
        tx.stageEvent({
          run_id: runId,
          type: "run_completed",
          payload: {},
        });
        tx.stageRunStatus("completed");
      }
      const committed = tx.commitCas();
      if (!committed.ok) {
        throw new Error(`commit failed: ${committed.reason}`);
      }
      crashPoint("after_tx_commit_before_outbox_tick");
      if (opts.finalizeRun) this.deps.kernel.checkpoints.tryCreate(runId);
      return;
    }

    if (result.status === "suspended") {
      const rec = this.records.get(runId) ?? { task_id: "unknown" };
      rec.resume_token = result.resume_token;
      rec.resume_node_id = node_id;
      this.records.set(runId, rec);
      tx.stageStatePatch("control.resume_token", result.resume_token);
      tx.stageStatePatch("control.resume_node_id", node_id);
      tx.stageStatePatch("control.ask_state_version", meta.state_version);
      tx.stageEvent({
        run_id: runId,
        node_id,
        execution_id,
        type: "node_suspended",
        payload: {
          reason: result.reason,
          resume_token: result.resume_token,
          wait_ref: result.wait_ref,
        },
      });
      tx.stageEvent({
        run_id: runId,
        type: "run_suspended",
        payload: { reason: result.reason },
      });
      tx.stageRunStatus("suspended");
      const committed = tx.commitCas();
      if (!committed.ok) {
        throw new Error(`commit failed: ${committed.reason}`);
      }
      return;
    }

    if (result.status === "failed") {
      tx.stageExecutionSettlement({
        execution_id,
        node_id,
        outcome: "failed",
      });
      tx.stageEvent({
        run_id: runId,
        node_id,
        execution_id,
        type: "node_failed",
        payload: { error: result.error },
      });
      if (opts.finalizeRun) {
        tx.stageEvent({
          run_id: runId,
          type: "run_failed",
          payload: { error: result.error },
        });
        tx.stageRunStatus("failed");
      }
      tx.commitCas();
      return;
    }

    if (result.status === "cancelled") {
      tx.stageEvent({
        run_id: runId,
        type: "run_cancelled",
        payload: { reason: result.reason },
      });
      tx.stageRunStatus("cancelled");
      tx.commitCas();
    }
  }

  private buildCtx(
    runId: string,
    meta: { state_version: number; lineage_id: string },
    contract: RunContract,
    plan: ExecutionPlan,
    lineage: { epoch: number; fencing_token: string },
    nodeId: string,
  ): NodeExecutionContext {
    const execution_id = newId();
    const inst: NodeInstance | undefined = plan.resolved_node_instances.find(
      (n) => n.node_id === nodeId,
    );
    const fromConfig =
      typeof inst?.config?.system_prompt === "string" &&
      (inst.config.system_prompt as string).trim().length > 0
        ? (inst.config.system_prompt as string)
        : null;
    // Static system only; dynamic context injected per turn via harness.
    const system_prompt = fromConfig ?? DEFAULT_CODING_SYSTEM_PROMPT;
    const taskIdForMem =
      this.records.get(runId)?.task_id ?? contract.goal_contract.task_id;
    const nodeHarness = parseHarnessConfig(inst?.config?.harness);
    const taskPolicyRaw = this.readTaskMemoryPolicy(taskIdForMem);
    const memPolicy = mergeMemoryPolicy(
      nodeHarness.prompt.memory_policy,
      taskPolicyRaw,
    );
    let memoryCached: string | null = null;
    let memoryInjectedOnce = false;
    const harness_dynamic =
      this.deps.memory || this.deps.causal
        ? {
            memory: this.deps.memory
              ? () => {
                  try {
                    if (
                      !memPolicy.enabled ||
                      memPolicy.intensity === "off" ||
                      memPolicy.when === "supervisor_only"
                    ) {
                      return null;
                    }
                    const recent = this.deps.kernel.events
                      .listByRun(runId)
                      .slice(-32);
                    const bootstrap =
                      recent.length > 0
                        ? recent
                        : [
                            {
                              event_id: "bootstrap",
                              run_id: runId,
                              type: "run_started",
                              payload: {},
                              created_at: now(),
                            },
                          ];
                    const refresh =
                      memPolicy.when === "each_turn"
                        ? true
                        : memPolicy.when === "run_start"
                          ? !memoryInjectedOnce ||
                            (memoryCached === null &&
                              shouldRefreshMemory(bootstrap))
                          : false;
                    if (refresh) {
                      const mc = this.deps.memory!.builder.build({
                        task_id: taskIdForMem,
                        token_budget: this.deps.memory!.token_budget ?? 800,
                        top_k: memPolicy.top_k,
                        min_score: memPolicy.min_score,
                        intensity: memPolicy.intensity,
                      });
                      memoryCached = JSON.stringify(mc);
                      memoryInjectedOnce = true;
                    }
                    return memoryCached;
                  } catch {
                    return memoryCached;
                  }
                }
              : undefined,
            causal: this.deps.causal
              ? () => {
                  try {
                    return this.deps.causal!.recallForPrompt(taskIdForMem);
                  } catch {
                    return null;
                  }
                }
              : undefined,
          }
        : undefined;

    const typeId = inst?.type_ref.type_id ?? "model.tool_loop";
    const mode =
      typeId === "model.completion"
        ? ("completion" as const)
        : ("tool_loop" as const);

    const memActive =
      memPolicy.enabled &&
      memPolicy.intensity !== "off" &&
      memPolicy.when !== "supervisor_only";
    const mergedConfig: Record<string, unknown> = {
      ...(inst?.config ?? {}),
      harness: {
        ...nodeHarness,
        prompt: {
          ...nodeHarness.prompt,
          memory_policy: memPolicy,
          dynamic: {
            ...nodeHarness.prompt.dynamic,
            memory: memActive || nodeHarness.prompt.dynamic.memory,
          },
        },
      },
    };

    return {
      run_id: runId,
      node_id: nodeId,
      execution_id,
      execution_plan_hash: plan.plan_hash,
      run_contract_version: plan.run_contract_version,
      state_version: meta.state_version,
      lineage_epoch: lineage.epoch,
      fencing_token: lineage.fencing_token,
      capability_envelope: contract.capability_envelope,
      capability_envelope_hash: contentHash(contract.capability_envelope),
      budget: contract.resource_budget,
      project_root: this.projectRootForTask(taskIdForMem),
      abort_signal: new AbortController().signal,
      goal_spine_version: contract.goal_contract.goal_spine_version,
      task_id:
        this.records.get(runId)?.task_id ?? contract.goal_contract.task_id,
      fs: localFsOperations(this.projectRootForTask(taskIdForMem)),
      shell: this.shell,
      stream_fn: this.stream_fn,
      model: this.model,
      model_config: {
        mode,
        model: modelHandleFromContract(contract),
        system_prompt,
      },
      node_config: mergedConfig,
      harness_dynamic,
      approval_policy: this.readTaskApprovalPolicy(taskIdForMem),
      get_approval_policy: () => this.readTaskApprovalPolicy(taskIdForMem),
      callable_agent_catalog: contract.callable_agent_catalog_snapshot,
    };
  }

  private userEnvelope(
    runId: string,
    execution_id: string,
    contract: RunContract,
    target_binding_ref = "model.in",
  ): DataEnvelope {
    const text = contract.goal_contract.objective;
    const payload = { text };
    return {
      envelope_id: newId(),
      schema_ref: "user_message",
      schema_version: "1",
      payload,
      producer: {
        run_id: runId,
        node_id: "start",
        execution_id,
      },
      target_binding_ref,
      sequence: 0,
      content_hash: contentHash(payload),
      provenance: [],
      goal_spine_version: contract.goal_contract.goal_spine_version,
      created_at: now(),
      sensitivity: "internal",
    };
  }

  private loadMeta(runId: string): {
    lineage_id: string;
    status: string;
    run_contract: string;
    execution_plan: string;
    state_version: number;
  } {
    const row = this.deps.db
      .prepare(
        `SELECT lineage_id, status, run_contract, execution_plan, state_version
         FROM run_meta WHERE run_id = ?`,
      )
      .get(runId) as
      | {
          lineage_id: string;
          status: string;
          run_contract: string;
          execution_plan: string;
          state_version: number;
        }
      | undefined;
    if (!row) throw new Error(`run not found: ${runId}`);
    return row;
  }

  private requireLineage(lineageId: string) {
    const c = this.deps.kernel.lineage.get(lineageId);
    if (!c) throw new Error(`lineage missing: ${lineageId}`);
    return c;
  }

  private readTaskMemoryPolicy(taskId: string): MemoryPolicy | null {
    const row = this.deps.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(memoryPolicySettingKey(taskId)) as
      | { value_json: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as MemoryPolicy;
    } catch {
      return null;
    }
  }

  private readTaskApprovalPolicy(taskId: string): ApprovalPolicyMode {
    const row = this.deps.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(approvalPolicySettingKey(taskId)) as
      | { value_json: string }
      | undefined;
    if (!row) return "assist";
    try {
      return parseApprovalPolicy(JSON.parse(row.value_json)).mode;
    } catch {
      return "assist";
    }
  }

  /**
   * Ledger project.root_path for the task.
   * Missing/synthetic task → server workspace; real task without root → throw.
   */
  private projectRootForTask(taskId: string): string {
    if (!taskId?.trim()) return this.deps.projectRoot;
    const row = this.deps.db
      .prepare(
        `SELECT t.task_id AS task_id, p.root_path AS root_path
         FROM task t
         LEFT JOIN project p ON p.project_id = t.project_id
         WHERE t.task_id = ?`,
      )
      .get(taskId) as { task_id: string; root_path: string | null } | undefined;
    if (!row) return this.deps.projectRoot;
    if (row.root_path?.trim()) {
      return resolve(row.root_path.trim());
    }
    throw new Error(`project root not found for task: ${taskId}`);
  }
}

function modelHandleFromContract(contract: RunContract): {
  endpoint_id: string;
  model_id: string;
} {
  const ref = contract.model_config_snapshot_ref;
  const i = ref.indexOf(":");
  if (i > 0) {
    return { endpoint_id: ref.slice(0, i), model_id: ref.slice(i + 1) };
  }
  return { endpoint_id: "fake", model_id: "fake" };
}

function inferEffectProfile(typeId: string): string {
  if (typeId === "condition") return "pure";
  if (typeId === "model.completion") return "read_only";
  if (typeId === "tool") return "non_idempotent";
  if (typeId === "ledger" || typeId === "memory") return "idempotent_write";
  if (typeId === "human_approval" || typeId === "model.tool_loop") {
    return "non_idempotent";
  }
  return "non_idempotent";
}
