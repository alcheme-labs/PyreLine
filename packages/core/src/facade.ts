import {
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { z } from "zod";
import type { Model, StreamFunction } from "@earendil-works/pi-ai";
import type {
  AgentPackageContract,
  AgentPackageRef,
  DataEnvelope,
  EvidenceContract,
  GoalContract,
  LoopSpec,
  RunContract,
  ExecutionPlan,
  RunEvent,
  ApprovalEnvelope,
  Task,
} from "@xinhuo/contracts";
import { compileExecutionPlan } from "./compiler/compile.js";
import { NodeTypeRegistry } from "./compiler/node-type-registry.js";
import { registerBuiltinNodeTypes } from "./compiler/builtin-node-types.js";
import { capabilityCeilingForSpec } from "./compiler/validate-capability.js";
import { diffLoopSpec, type LoopSpecDiff } from "./compiler/loopspec-diff.js";
import {
  defaultTaskRuntime,
  TaskRuntimeSettingsSchema,
  taskRuntimeSettingKey,
  type TaskRuntimeSettings,
} from "./agent/task-runtime.js";
import {
  DEFAULT_MEMORY_POLICY,
  memoryPolicySettingKey,
  parseMemoryPolicy,
  type MemoryPolicy,
} from "./memory/memory-policy.js";
import { DEFAULT_CODING_SYSTEM_PROMPT } from "./agent/pi/default-system-prompt.js";
import {
  DEFAULT_APPROVAL_POLICY,
  approvalPolicySettingKey,
  parseApprovalPolicy,
  type ApprovalPolicy,
} from "./agent/approval-policy.js";
import {
  CausalExperienceStore,
  DEFAULT_CAUSAL_RECALL_POLICY,
  type CausalExperience,
  type CausalRecallPolicy,
  type CausalScope,
} from "./memory/causal-experience.js";
import { extractCausalCandidates } from "./memory/causal-extractor.js";
import {
  formatLessonsForPrompt,
  lessonsFromCluster,
  recallCausalLessons,
  type CausalRecallQuery,
} from "./memory/causal-lesson.js";
import {
  MemoryLifecycleService,
  type MemoryEvalSettings,
  type MemoryEvalTickResult,
  type CleanupReminder,
} from "./memory/memory-lifecycle.js";
import { mainLoopTemplate } from "./loop/main-loop.js";
import type { ChildRunRequest } from "./child-run/normalize.js";
import { newId } from "./kernel/ids.js";
import { openDb } from "./kernel/db.js";
import { migrate } from "./kernel/migrate.js";
import { ensureWorkspaceDirs, workspacePaths } from "./kernel/paths.js";
import { contentHash } from "./kernel/canonical.js";
import { EventStore } from "./kernel/event-store.js";
import { StateStore } from "./kernel/state-store.js";
import { CheckpointManager, type Checkpoint } from "./kernel/checkpoint.js";
import { ApprovalStore } from "./kernel/approval-store.js";
import { EffectJournal } from "./kernel/effect-journal.js";
import { LineageManager } from "./kernel/lineage.js";
import { recover, type RecoveryReport } from "./kernel/recovery.js";
import { LedgerStore, type Project } from "./ledger/ledger-store.js";
import {
  localFsOperations,
  localShellOperations,
} from "./agent/operations.js";
import { buildToolset } from "./agent/tools/index.js";
import { evaluateToolCall } from "./agent/permission.js";
import { HookPipeline } from "./agent/hooks.js";
import { deviationGuardHook } from "./agent/deviation-guard.js";
import { createModelNode } from "./agent/model-node.js";
import {
  ProviderRegistry,
  type ModelHandle,
} from "./agent/pi/provider-registry.js";
import {
  EndpointConfigSchema,
  type EndpointConfig,
} from "./agent/endpoints-config.js";
import {
  loadModelsDevCatalog,
  mergeModelLists,
  providerToEndpointDraft,
} from "./agent/models-dev.js";
import {
  assertProbeBaseUrl,
  isLocalBaseUrl,
  normalizeCompatBaseUrl,
} from "./agent/endpoint-url.js";
import { RunExecutor } from "./agent/run-executor.js";
import { NodeAdapterRegistry } from "./agent/graph/adapter-registry.js";
import { createToolNodeAdapter } from "./agent/nodes/tool-node.js";
import { createClarifyNodeAdapter } from "./agent/nodes/clarify-node.js";
import { createScaleNodeAdapter } from "./agent/nodes/scale-node.js";
import { createConditionNodeAdapter } from "./agent/nodes/condition-node.js";
import { supervisorAttachHook } from "./agent/supervisor-attach.js";
import { goalCheckHook } from "./agent/goal-check-hook.js";
import type { GoalCheckJudge } from "./agent/goal-check.js";
import { createLedgerNodeAdapter } from "./agent/nodes/ledger-node.js";
import { createMemoryNodeAdapter } from "./agent/nodes/memory-node.js";
import { createHumanApprovalNodeAdapter } from "./agent/nodes/human-approval-node.js";
import { createSubagentNodeAdapter } from "./agent/nodes/subagent-node.js";
import { createInvokeAgentTool } from "./agent/tools/invoke-agent.js";
import { MemoryContextBuilder } from "./memory/memory-context.js";
import { GoalSpineProjector } from "./memory/goal-spine.js";
import { EpisodicStore } from "./memory/episodic-store.js";
import { SemanticStore } from "./memory/semantic-store.js";
import { MemoryGraph } from "./memory/memory-graph.js";
import { ConsolidationService } from "./memory/consolidate.js";
import { extractFailureChain, persistChain } from "./memory/causal-chain.js";
import { createLocalEmbedder, type LocalEmbedder } from "./memory/local-embedder.js";
import {
  MemoryPruneService,
  type MemoryPruneSettings,
  type PruneCandidate,
} from "./memory/memory-prune.js";
import { createPruneLlm, type PruneCompleteFn } from "./memory/prune-llm.js";
import { BruteCosineVectorIndex } from "./memory/vector-brute.js";
import type { ConsolidationCandidate } from "./memory/consolidate.js";
import type { SemanticRecord } from "./memory/semantic-store.js";
import type { MemoryContext } from "@xinhuo/contracts";
import { GitSnapshot } from "./context/git-snapshot.js";
import { OutboxDispatcher } from "./kernel/outbox.js";
import { ledgerProposalHandler } from "./ledger/ledger-outbox-handler.js";
import { memoryProposalHandler } from "./memory/memory-outbox-handler.js";
import { AgentPackageRegistry } from "./package/registry.js";
import {
  AgentPackagePublisher,
  type PublishAgentPackageResult,
} from "./package/publisher.js";
import { DefaultPackageTestRunner } from "./package/package-test-runner.js";
import { ChildRunStore } from "./child-run/store.js";
import { ChildBudgetGuard } from "./child-run/budget.js";
import { PrincipalIssuer } from "./child-run/principal.js";
import {
  ChildRunService,
  childDispatchHandler,
} from "./child-run/service.js";
import { parentWakeHandler } from "./child-run/delivery.js";
import { onParentSupersede } from "./child-run/supersede.js";

const MIGRATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../migrations",
);

const pkgRef = {
  package_id: "xinhuo-default",
  exact_version: "0.0.0",
  content_hash: "sha256:default",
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

/** Grant all built-in node capability tokens so any node type compiles (draft/debug + main loop). */
function grantNodeCapabilities(rc: RunContract): void {
  rc.capability_envelope = {
    ...rc.capability_envelope,
    allow_tools: [
      ...new Set([
        ...rc.capability_envelope.allow_tools,
        "model",
        "tools",
        "ledger",
        "memory",
        "approval",
        "child_run",
      ]),
    ],
  };
}

function draftTask(taskId: string, objective: string): Task {
  const ts = Date.now();
  return {
    task_id: taskId,
    project_id: "draft",
    parent_task_id: null,
    depth: 0,
    title: objective,
    status: "in_progress",
    goal: {
      goal_id: `g-${taskId}`,
      task_id: taskId,
      goal_spine_version: 1,
      objective,
      constraints: [],
      definition_of_done: ["done"],
    },
    created_at: ts,
    updated_at: ts,
  };
}

function buildRunContract(
  task: Task,
  model: ModelHandle,
  shell: "allow" | "ask" | "deny",
  catalog: import("@xinhuo/contracts").CallableAgentEntry[] = [],
): RunContract {
  const goal: GoalContract = task.goal ?? {
    goal_id: `g-${task.task_id}`,
    task_id: task.task_id,
    goal_spine_version: 1,
    objective: task.title,
    constraints: [],
    definition_of_done: ["done"],
  };
  const evidence: EvidenceContract = task.evidence_contract ?? {
    contract_id: `ec-${task.task_id}`,
    requirements: [],
    contract_hash: "sha256:e",
  };
  const allowed = catalog.map((e) => ({
    package_id: e.package_id,
    exact_version: e.exact_package_version,
    content_hash: e.package_content_hash,
  }));
  const childEnabled = catalog.length > 0;
  const allow_tools = [
    "read",
    "write",
    "edit",
    "ls",
    "glob",
    "grep",
    "bash",
    "git",
    ...(childEnabled ? (["invoke_agent"] as const) : []),
  ];
  return {
    run_contract_id: "",
    run_id: "",
    agent_package_version: pkgRef,
    model_config_snapshot_ref: `${model.endpoint_id}:${model.model_id}`,
    goal_contract: goal,
    evidence_contract: evidence,
    state_contract_ref: "sc",
    capability_envelope: {
      version: 1,
      allow_tools: [...allow_tools],
      deny_tools: childEnabled ? [] : ["invoke_agent"],
      fs_read: ["**/*"],
      fs_write: ["**/*"],
      shell,
      network: "deny",
      secrets_access: "deny",
    },
    resource_budget: { max_tool_calls: 50 },
    tool_catalog_snapshot: { version: "1", tools: [] },
    callable_agent_catalog_snapshot: catalog,
    agent_invocation_policy: {
      ...invocationPolicy,
      enabled: childEnabled,
      allowed_package_versions: allowed,
      max_child_depth: childEnabled ? 2 : 0,
      max_active_children: childEnabled ? 4 : 0,
      per_child_budget_ceiling: childEnabled
        ? { max_tool_calls: 20 }
        : {},
      total_child_budget_ceiling: childEnabled
        ? { max_tool_calls: 40 }
        : {},
      allowed_delegated_scopes: childEnabled ? ["*", "fs", "tools"] : [],
    },
    model_capability_policy: {},
    recall_policy: {},
    memory_baseline_snapshot_ref: "mb",
    run_memory_overlay_watermark: 0,
    parent_child_boundary: {},
  };
}

function stripInvokeAgentFromSpec(spec: LoopSpec): LoopSpec {
  return {
    ...spec,
    nodes: spec.nodes.map((n) => {
      if (n.type_ref.type_id !== "model.tool_loop") return n;
      const allow = (n.config as { allow_tools?: unknown })?.allow_tools;
      if (!Array.isArray(allow)) return n;
      return {
        ...n,
        config: {
          ...(n.config as Record<string, unknown>),
          allow_tools: allow.filter((t) => t !== "invoke_agent"),
        },
      };
    }),
  };
}

function ensureInvokeAgentOnSpec(spec: LoopSpec): LoopSpec {
  return {
    ...spec,
    nodes: spec.nodes.map((n) => {
      if (n.type_ref.type_id !== "model.tool_loop") return n;
      const allow = (n.config as { allow_tools?: unknown })?.allow_tools;
      if (!Array.isArray(allow)) {
        return {
          ...n,
          config: {
            ...(n.config as Record<string, unknown>),
            allow_tools: ["invoke_agent"],
          },
        };
      }
      if (allow.includes("invoke_agent")) return n;
      return {
        ...n,
        config: {
          ...(n.config as Record<string, unknown>),
          allow_tools: [...allow, "invoke_agent"],
        },
      };
    }),
  };
}

export interface CoreFacadeOptions {
  projectRoot: string;
  dbPath?: string;
  endpoints?: EndpointConfig[];
  stream_fn?: StreamFunction;
  model?: Model<string>;
  shell?: "allow" | "ask" | "deny";
  /** Optional LLM completer for memory prune; else heuristic. */
  pruneComplete?: PruneCompleteFn;
  /** Optional LLM judge for goal-check; else rule overlap only. */
  goalCheckJudge?: GoalCheckJudge;
}

export interface RunMetaView {
  run_id: string;
  task_id: string | null;
  status: string;
  lineage_id: string;
  state_version: number;
  created_at: number;
  updated_at: number;
  failure?: { message: string; retryable: boolean };
}

export class CoreFacade {
  readonly db: Database.Database;
  readonly projectRoot: string;
  readonly ledger: LedgerStore;
  readonly events: EventStore;
  readonly approvals: ApprovalStore;
  readonly checkpoints: CheckpointManager;
  readonly executor: RunExecutor;
  readonly git: GitSnapshot;
  readonly semantic: SemanticStore;
  readonly consolidate: ConsolidationService;
  readonly vectors: BruteCosineVectorIndex;
  readonly memoryBuilder: MemoryContextBuilder;
  readonly packages: AgentPackageRegistry;
  readonly childRuns: ChildRunService;
  readonly causal: CausalExperienceStore;
  readonly lifecycle: MemoryLifecycleService;
  readonly graph: MemoryGraph;
  readonly prune: MemoryPruneService;
  readonly embedder: LocalEmbedder;
  private readonly episodic: EpisodicStore;
  private readonly outbox: OutboxDispatcher;
  private readonly runTask = new Map<string, string>();
  private readonly gitRefs = new Map<string, string>();
  private readonly startPromises = new Map<string, Promise<void>>();
  private readonly runFailures = new Map<
    string,
    { message: string; retryable: boolean }
  >();
  private readonly shellMode: "allow" | "ask" | "deny";
  /** Public catalog (no secrets); set in create(). */
  private endpoints: EndpointConfig[] = [];
  private providers: ProviderRegistry | null = null;

  private constructor(
    db: Database.Database,
    projectRoot: string,
    executor: RunExecutor,
    kernel: {
      events: EventStore;
      approvals: ApprovalStore;
      checkpoints: CheckpointManager;
    },
    ledger: LedgerStore,
    outbox: OutboxDispatcher,
    shellMode: "allow" | "ask" | "deny",
    memory: {
      semantic: SemanticStore;
      consolidate: ConsolidationService;
      vectors: BruteCosineVectorIndex;
      builder: MemoryContextBuilder;
      graph: MemoryGraph;
      episodic: EpisodicStore;
      embedder: LocalEmbedder;
      prune: MemoryPruneService;
    },
    packages: AgentPackageRegistry,
    childRuns: ChildRunService,
  ) {
    this.db = db;
    this.projectRoot = projectRoot;
    this.executor = executor;
    this.events = kernel.events;
    this.approvals = kernel.approvals;
    this.checkpoints = kernel.checkpoints;
    this.ledger = ledger;
    this.outbox = outbox;
    this.git = new GitSnapshot(projectRoot);
    this.shellMode = shellMode;
    this.semantic = memory.semantic;
    this.consolidate = memory.consolidate;
    this.vectors = memory.vectors;
    this.memoryBuilder = memory.builder;
    this.graph = memory.graph;
    this.episodic = memory.episodic;
    this.embedder = memory.embedder;
    this.prune = memory.prune;
    this.packages = packages;
    this.childRuns = childRuns;
    this.causal = new CausalExperienceStore(db);
    this.lifecycle = new MemoryLifecycleService(
      db,
      this.causal,
      this.consolidate,
    );
  }

  static create(opts: CoreFacadeOptions): CoreFacade {
    const paths = workspacePaths(opts.projectRoot);
    if (opts.dbPath !== ":memory:") {
      ensureWorkspaceDirs(paths);
    }
    const dbPath = opts.dbPath ?? paths.dbFile;
    const db = openDb({ path: dbPath });
    migrate(db, MIGRATIONS);

    const events = new EventStore(db);
    const effects = new EffectJournal(db);
    const approvals = new ApprovalStore(db);
    const lineage = new LineageManager(db);
    const state = new StateStore(db);
    const checkpoints = new CheckpointManager(db);
    const ledger = new LedgerStore(db);

    const fs = localFsOperations(opts.projectRoot);
    const shell = localShellOperations();
    const tools = buildToolset({
      fs,
      shell,
      projectRoot: opts.projectRoot,
    });
    const childStore = new ChildRunStore(db);
    const childBudget = new ChildBudgetGuard(db);
    const childPrincipals = new PrincipalIssuer(db);
    const pkgRegistry = new AgentPackageRegistry(db);
    const childRunHolder: { svc: ChildRunService | null } = { svc: null };
    const childRunProxy = {
      get svc(): ChildRunService {
        if (!childRunHolder.svc) throw new Error("ChildRunService not ready");
        return childRunHolder.svc;
      },
    };
    tools.push(
      createInvokeAgentTool({
        invoke: (...args: Parameters<ChildRunService["invoke"]>) =>
          childRunProxy.svc.invoke(...args),
      } as ChildRunService),
    );

    const episodic = new EpisodicStore(db);
    const semantic = new SemanticStore(db);
    const graph = new MemoryGraph(db, ledger);
    const vectors = new BruteCosineVectorIndex(db);
    const embedder = createLocalEmbedder({
      cacheDir: join(opts.projectRoot, ".xinhuo", "embed-cache"),
    });
    const consolidate = new ConsolidationService(db, episodic, semantic, {
      vectors,
      embedder,
    });
    const spine = new GoalSpineProjector(db, ledger);
    const memoryBuilder = new MemoryContextBuilder(spine, episodic, {
      semantic,
      graph,
      vectors,
    });

    const causalEarly = new CausalExperienceStore(db);
    const pruneEarly = new MemoryPruneService(
      db,
      causalEarly,
      createPruneLlm(opts.pruneComplete),
    );
    const readTaskMemoryPolicy = (taskId: string) => {
      const row = db
        .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
        .get(memoryPolicySettingKey(taskId)) as
        | { value_json: string }
        | undefined;
      if (!row) return parseMemoryPolicy(null);
      try {
        return parseMemoryPolicy(JSON.parse(row.value_json));
      } catch {
        return parseMemoryPolicy(null);
      }
    };
    const buildCausalQuery = (taskId: string): CausalRecallQuery => {
      const task = ledger.getTask(taskId);
      const goal_focus = task?.goal?.objective ?? task?.title;
      const recent_tools: string[] = [];
      const error_signatures: string[] = [];
      const runRow = db
        .prepare(
          `SELECT run_id FROM run_meta
           WHERE json_extract(run_contract, '$.goal_contract.task_id') = ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(taskId) as { run_id: string } | undefined;
      if (runRow) {
        for (const ev of events.listByRun(runRow.run_id).slice(-40)) {
          if (ev.type === "tool_settled") {
            const p = ev.payload as { tool_name?: string; ok?: boolean };
            if (p.tool_name && p.ok === false) {
              recent_tools.push(p.tool_name);
              error_signatures.push("err:tool_failed");
            }
          } else if (ev.type === "node_failed") {
            const p = ev.payload as { error?: { code?: string } };
            if (p.error?.code) error_signatures.push(`err:${p.error.code}`);
          } else if (ev.type === "deviation_flagged") {
            error_signatures.push("kind:deviation");
          }
        }
      }
      return { goal_focus, recent_tools, error_signatures };
    };
    const matchedCausalLessons = (
      taskId: string,
      policy: CausalRecallPolicy = {
        ...DEFAULT_CAUSAL_RECALL_POLICY,
        enabled: true,
        min_score: 0.35,
        top_k: 5,
      },
    ) => {
      if (!policy.enabled) return [];
      const task = ledger.getTask(taskId);
      const refs: Record<"task" | "project" | "user", string> = {
        task: taskId,
        project: task?.project_id ?? "project",
        user: "user",
      };
      const pool: CausalExperience[] = [];
      for (const scope of policy.scopes) {
        pool.push(
          ...causalEarly.listConfirmed(
            scope,
            refs[scope],
            policy.min_confidence,
          ),
        );
      }
      const hits = recallCausalLessons(pool, buildCausalQuery(taskId), policy);
      for (const h of hits) causalEarly.bumpHit(h.experience.experience_id);
      return hits;
    };
    const hooks = new HookPipeline(
      [
        deviationGuardHook({ db, episodic }),
        goalCheckHook({
          db,
          judge: opts.goalCheckJudge,
          resolveTask: (taskId) => ledger.getTask(taskId),
          resolveObjective: (taskId) => {
            const task = ledger.getTask(taskId);
            const o = task?.goal?.objective ?? task?.title;
            return o?.trim() ? o : null;
          },
        }),
        supervisorAttachHook({
          recallCausal: (taskId) =>
            matchedCausalLessons(taskId).map((h) => ({
              action: h.experience.action,
              outcome: h.experience.outcome,
              confidence: h.experience.confidence,
              because: h.experience.because,
              policy: h.experience.policy,
            })),
          memoryWhen: (taskId) => readTaskMemoryPolicy(taskId).when,
          recallMemory: (taskId) => {
            const policy = readTaskMemoryPolicy(taskId);
            if (!policy.enabled || policy.intensity === "off") return null;
            try {
              const mc = memoryBuilder.build({
                task_id: taskId,
                token_budget: policy.intensity === "light" ? 400 : 800,
                top_k: policy.top_k,
                min_score: policy.min_score,
                intensity: policy.intensity,
              });
              const spine = mc.goal_spine;
              const lines = [
                `goal: ${spine.top_goal}`,
                `focus: ${spine.current_focus}`,
                ...mc.episodes.map(
                  (e) => `- [${e.episode.kind}] ${e.episode.summary}`,
                ),
              ];
              return lines.join("\n");
            } catch {
              return null;
            }
          },
        }),
      ],
      events,
    );
    const providers = new ProviderRegistry(opts.endpoints ?? []);
    const modelNode = createModelNode({
      providers,
      tools,
      hooks,
      permission: evaluateToolCall,
      effects,
      approvals,
      events,
      db,
      childRun: {
        get svc() {
          return childRunProxy.svc;
        },
        get catalog() {
          return pkgRegistry.list().map((ref) => {
            const contract = pkgRegistry.get(
              ref.package_id,
              ref.exact_version,
            );
            const loopspec = pkgRegistry.getLoopSpecSnapshot(
              ref.package_id,
              ref.exact_version,
            );
            return {
              package_id: ref.package_id,
              exact_package_version: ref.exact_version,
              display_name: ref.package_id,
              purpose: String(
                (contract?.invocation_manifest as { purpose?: string } | undefined)
                  ?.purpose ?? "published agent",
              ),
              input_schema: (loopspec?.input_schema ?? {}) as Record<
                string,
                unknown
              >,
              output_schema: (loopspec?.output_schema ?? {}) as Record<
                string,
                unknown
              >,
              evidence_schema: {},
              required_capabilities: contract?.capability_ceiling ?? {
                version: 1,
                allow_tools: [],
                deny_tools: [],
                fs_read: [],
                fs_write: [],
                shell: "deny" as const,
                network: "deny" as const,
                secrets_access: "deny" as const,
              },
              default_budget: contract?.budget_defaults ?? {
                max_tool_calls: 10,
              },
              package_content_hash: ref.content_hash,
            };
          });
        },
      },
    });
    modelNode.setConfig({
      mode: "tool_loop",
      model: opts.model
        ? { endpoint_id: "fake", model_id: opts.model.id }
        : { endpoint_id: "openrouter", model_id: "qwen/qwen3.6-flash" },
      system_prompt: DEFAULT_CODING_SYSTEM_PROMPT,
    });

    const toolMap = new Map(tools.map((t) => [t.name, t]));
    const adapters = new NodeAdapterRegistry();
    adapters.register("model.tool_loop", modelNode);
    adapters.register("model.completion", modelNode);
    adapters.register(
      "tool",
      createToolNodeAdapter({
        tools: toolMap,
        effects,
        approvals,
        events,
        hooks,
        evaluate: evaluateToolCall,
      }),
    );
    adapters.register("condition", createConditionNodeAdapter());
    adapters.register("supervisor.clarify", createClarifyNodeAdapter());
    adapters.register("supervisor.scale", createScaleNodeAdapter());
    adapters.register("ledger", createLedgerNodeAdapter({ db }));
    adapters.register(
      "memory",
      createMemoryNodeAdapter({
        builder: memoryBuilder,
      }),
    );
    adapters.register(
      "human_approval",
      createHumanApprovalNodeAdapter({ approvals, events }),
    );

    const outbox = new OutboxDispatcher(db);
    const executor = new RunExecutor({
      db,
      modelNode,
      adapters,
      kernel: { lineage, events, state, checkpoints, approvals, effects },
      projectRoot: opts.projectRoot,
      stream_fn: opts.stream_fn,
      model: opts.model,
      fs,
      shell,
      memory: { builder: memoryBuilder },
      causal: {
        recallForPrompt: (taskId) => {
          const hits = matchedCausalLessons(taskId, {
            ...DEFAULT_CAUSAL_RECALL_POLICY,
            enabled: true,
            min_score: 0.35,
            top_k: 5,
          });
          const text = formatLessonsForPrompt(hits);
          return text.trim() ? text : null;
        },
      },
      onChildSettled: async () => {
        await outbox.tick();
      },
    });

    const childSvc = new ChildRunService({
      db,
      store: childStore,
      budget: childBudget,
      principals: childPrincipals,
      registry: pkgRegistry,
      runs: executor,
      outbox,
      hooks,
    });
    childRunHolder.svc = childSvc;
    adapters.register("subagent", createSubagentNodeAdapter(childSvc));
    outbox.register("dispatch_child", childDispatchHandler(childSvc));
    outbox.register(
      "parent_wake",
      parentWakeHandler({
        db,
        store: childStore,
        hooks,
        resumeParent: (parentRunId) => executor.resume(parentRunId),
      }),
    );
    lineage.onAfterSupersede = (input) =>
      onParentSupersede(db, {
        old_run_id: input.old_run_id,
        new_owner_run_id: input.new_run_id,
      });
    outbox.register("ledger_proposal", ledgerProposalHandler(db, ledger));
    outbox.register("memory_proposal", memoryProposalHandler(db, episodic));
    if (opts.dbPath !== ":memory:") {
      outbox.start(1000);
    }

    const facade = new CoreFacade(
      db,
      opts.projectRoot,
      executor,
      { events, approvals, checkpoints },
      ledger,
      outbox,
      opts.shell ?? "ask",
      {
        semantic,
        consolidate,
        vectors,
        builder: memoryBuilder,
        graph,
        episodic,
        embedder,
        prune: pruneEarly,
      },
      pkgRegistry,
      childSvc,
    );
    facade.endpoints = opts.endpoints ?? [];
    facade.providers = providers;
    return facade;
  }

  /**
   * Endpoint/model catalog for UI (api keys never exposed).
   * Models: local presets + models.dev (OpenCode 同源目录) 合并。
   */
  async listEndpoints(): Promise<
    Array<{
      endpoint_id: string;
      kind: EndpointConfig["kind"];
      models: string[];
      default_model: string;
      catalog: "local" | "models.dev";
      api_key_env: string;
      base_url?: string;
      display_name?: string;
      key_configured: boolean;
      local_no_key?: boolean;
    }>
  > {
    const catalog = await loadModelsDevCatalog({
      cacheDir: join(workspacePaths(this.projectRoot).root, "cache"),
    });
    return this.endpoints.map((e) => {
      const remote = catalog[e.endpoint_id];
      const local = isLocalBaseUrl(e.base_url);
      const key_configured = Boolean(process.env[e.api_key_env]);
      return {
        endpoint_id: e.endpoint_id,
        kind: e.kind,
        models: mergeModelLists(e.models, remote?.models),
        default_model: e.default_model,
        catalog: remote ? ("models.dev" as const) : ("local" as const),
        api_key_env: e.api_key_env,
        base_url: e.base_url,
        display_name: e.display_name,
        key_configured,
        local_no_key: local && !key_configured,
      };
    });
  }

  /** Raw local config (for editor); no secrets. */
  getEndpointsConfig(): EndpointConfig[] {
    return this.endpoints.map((e) => ({ ...e, models: [...e.models] }));
  }

  /**
   * models.dev provider index for “从目录添加” (OpenCode 同源).
   * Includes env / api / npm so presets actually work.
   */
  async listProviderCatalog(opts?: { force?: boolean; q?: string }): Promise<
    Array<{
      id: string;
      name: string;
      env: string[];
      api?: string;
      npm?: string;
      model_count: number;
      sample_models: string[];
    }>
  > {
    const catalog = await loadModelsDevCatalog({
      cacheDir: join(workspacePaths(this.projectRoot).root, "cache"),
      force: opts?.force,
    });
    const q = opts?.q?.trim().toLowerCase();
    let rows = Object.values(catalog).map((p) => ({
      id: p.id,
      name: p.name ?? p.id,
      env: p.env,
      api: p.api,
      npm: p.npm,
      model_count: p.models.length,
      sample_models: p.models.slice(0, 6),
    }));
    if (q) {
      rows = rows.filter(
        (r) =>
          r.id.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q),
      );
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return rows;
  }

  async draftEndpointFromCatalog(providerId: string): Promise<
    ReturnType<typeof providerToEndpointDraft>
  > {
    const providers = await loadModelsDevCatalog({
      cacheDir: join(workspacePaths(this.projectRoot).root, "cache"),
    });
    const p = providers[providerId];
    if (!p) {
      throw Object.assign(new Error(`unknown provider in catalog: ${providerId}`), {
        code: "PROVIDER_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `unknown provider in catalog: ${providerId}`,
        evidence: [],
      });
    }
    return providerToEndpointDraft(p);
  }

  /**
   * Lightweight connectivity probe aligned with Pi runtime API paths.
   * Optional `draft` overlays unsaved form fields (does not persist).
   */
  async probeEndpoint(input: {
    endpoint_id: string;
    model_id?: string;
    draft?: Partial<EndpointConfig> & { api_key?: string };
  }): Promise<{ ok: boolean; message: string; status?: number }> {
    const saved = this.endpoints.find((e) => e.endpoint_id === input.endpoint_id);
    const d = input.draft;
    const kind = d?.kind ?? saved?.kind;
    if (!kind) {
      return { ok: false, message: `endpoint not found: ${input.endpoint_id}` };
    }
    const api_key_env = (d?.api_key_env ?? saved?.api_key_env ?? "").trim();
    let base =
      (d?.base_url ?? saved?.base_url ?? "").replace(/\/$/, "") ||
      (kind === "openai"
        ? "https://api.openai.com/v1"
        : kind === "anthropic"
          ? "https://api.anthropic.com"
          : kind === "google"
            ? "https://generativelanguage.googleapis.com"
            : "");
    if (kind === "openai_compat") {
      base = normalizeCompatBaseUrl(base) ?? "";
    }
    if (!base) {
      return { ok: false, message: "missing base_url" };
    }
    const safe = assertProbeBaseUrl(base);
    if (!safe.ok) return { ok: false, message: safe.message };

    const local = isLocalBaseUrl(base);
    const apiKey =
      (d?.api_key?.trim() || process.env[api_key_env] || (local ? "local" : ""));
    if (!apiKey) {
      return { ok: false, message: `missing API key env ${api_key_env || "(unset)"}` };
    }
    const model =
      input.model_id ?? d?.default_model ?? saved?.default_model ?? "model";
    const extraHeaders = { ...(saved?.headers ?? {}), ...(d?.headers ?? {}) };
    // Never let configured headers override the env-derived Authorization.
    const { authorization: _a, Authorization: _A, ...safeExtra } = extraHeaders as Record<
      string,
      string
    >;
    const headers: Record<string, string> = {
      ...safeExtra,
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    };
    try {
      if (kind === "anthropic") {
        const res = await fetch(`${base}/v1/messages`, {
          method: "POST",
          headers: {
            ...headers,
            "anthropic-version": "2023-06-01",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({
            model,
            max_tokens: 16,
            messages: [{ role: "user", content: "ping" }],
          }),
        });
        const text = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          message: res.ok
            ? `ok · ${model}`
            : text.slice(0, 240) || `HTTP ${res.status}`,
        };
      }
      if (kind === "google") {
        const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: "ping" }] }],
            generationConfig: { maxOutputTokens: 16 },
          }),
        });
        const text = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          message: res.ok
            ? `ok · ${model}`
            : text.slice(0, 240) || `HTTP ${res.status}`,
        };
      }
      if (kind === "openai") {
        // Pi runtime uses openai-responses
        const res = await fetch(`${base}/responses`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            input: "ping",
            max_output_tokens: 16,
          }),
        });
        const text = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          message: res.ok
            ? `ok · ${model}`
            : text.slice(0, 240) || `HTTP ${res.status}`,
        };
      }
      // openai_compat → chat/completions (Pi openAICompletionsApi)
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          max_tokens: 16,
          messages: [{ role: "user", content: "ping" }],
        }),
      });
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        message: res.ok
          ? `ok · ${model}`
          : text.slice(0, 240) || `HTTP ${res.status}`,
      };
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * Persist endpoints.json and hot-reload ProviderRegistry (no server restart).
   * Optional secrets: map of env var name → API key, written to the local credentials file.
   * Secrets keys must be `api_key_env` declared on the submitted endpoints.
   */
  saveEndpointsConfig(
    endpoints: EndpointConfig[],
    secrets?: Record<string, string>,
  ): EndpointConfig[] {
    const normalized = endpoints.map((e) => {
      if (e.kind !== "openai_compat") return e;
      const base = normalizeCompatBaseUrl(e.base_url);
      if (!base) {
        throw Object.assign(new Error(`${e.endpoint_id}: invalid base_url`), {
          code: "INVALID_BASE_URL",
          category: "validation",
          retryable: false,
          message: `${e.endpoint_id}: invalid base_url`,
          evidence: [],
        });
      }
      return { ...e, base_url: base };
    });
    const parsed = z.array(EndpointConfigSchema).parse(normalized);
    const ids = new Set<string>();
    const allowedEnv = new Set(parsed.map((e) => e.api_key_env));
    for (const e of parsed) {
      if (ids.has(e.endpoint_id)) {
        throw Object.assign(new Error(`duplicate endpoint_id: ${e.endpoint_id}`), {
          code: "DUPLICATE_ENDPOINT",
          category: "validation",
          retryable: false,
          message: `duplicate endpoint_id: ${e.endpoint_id}`,
          evidence: [],
        });
      }
      ids.add(e.endpoint_id);
    }
    const secretEntries: Array<[string, string]> = [];
    if (secrets) {
      for (const [envName, value] of Object.entries(secrets)) {
        const key = envName.trim();
        const val = value.trim();
        if (!key || !val) continue;
        if (!/^[A-Z][A-Z0-9_]*$/.test(key) || !allowedEnv.has(key)) {
          throw Object.assign(new Error(`invalid env name: ${key}`), {
            code: "INVALID_ENV_NAME",
            category: "validation",
            retryable: false,
            message: `invalid env name: ${key}`,
            evidence: [],
          });
        }
        secretEntries.push([key, val]);
      }
    }
    const file = endpointsTemplatePath(this.projectRoot);
    writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    this.endpoints = parsed;
    this.providers?.replace(parsed);
    for (const [key, val] of secretEntries) {
      this.upsertLocalEnv(key, val);
    }
    return this.getEndpointsConfig();
  }

  /** Upsert KEY=value in the local credentials file and process.env. */
  private upsertLocalEnv(key: string, value: string): void {
    process.env[key] = value;
    const envPath = join(workspacePaths(this.projectRoot).root, ".env");
    let lines: string[] = [];
    if (existsSync(envPath)) {
      lines = readFileSync(envPath, "utf8").split("\n");
    }
    const prefix = `${key}=`;
    let found = false;
    const next = lines.map((line) => {
      const t = line.trim();
      if (!t || t.startsWith("#")) return line;
      if (t.startsWith(prefix) || t.startsWith(`${key} =`)) {
        found = true;
        return `${key}=${value}`;
      }
      return line;
    });
    if (!found) next.push(`${key}=${value}`);
    const body = next.filter((l, i, arr) => !(l === "" && i === arr.length - 1));
    writeFileSync(envPath, `${body.join("\n").replace(/\n+$/, "")}\n`, "utf8");
    try {
      chmodSync(envPath, 0o600);
    } catch {
      /* best-effort on platforms without chmod */
    }
  }

  /** Warm local MiniLM in background (serve). */
  warmEmbedder(): void {
    void this.embedder.ready().catch(() => undefined);
  }

  private advanceTaskToInProgress(taskId: string): void {
    const task = this.ledger.getTask(taskId);
    if (!task) return;
    let version = this.ledger.getTaskVersion(taskId);
    if (version == null) return;
    if (task.status === "draft") {
      if (!this.ledger.updateStatus(taskId, "ready", version, "start_run")) return;
      version += 1;
    }
    const next = this.ledger.getTask(taskId);
    if (next?.status === "ready") {
      this.ledger.updateStatus(taskId, "in_progress", version, "start_run");
    }
  }

  private async drainLedger(): Promise<void> {
    await this.outbox.tick();
  }

  recover(): RecoveryReport {
    return recover(this.db);
  }

  async close(): Promise<void> {
    this.outbox.stop();
    await Promise.allSettled(this.startPromises.values());
    if (this.db.open) this.db.close();
  }

  createProject(input: { root_path: string; name: string }): Project {
    const trimmed = input.root_path.trim();
    if (!trimmed) {
      throw Object.assign(new Error("root_path required"), {
        code: "INVALID_ROOT_PATH",
        category: "validation",
        retryable: false,
        message: "请选择项目目录",
        evidence: [],
      });
    }
    const root = resolve(trimmed);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw Object.assign(new Error(`not a directory: ${root}`), {
        code: "NOT_A_DIRECTORY",
        category: "validation",
        retryable: false,
        message: `项目目录不存在或不是文件夹: ${root}`,
        evidence: [],
      });
    }
    if (root !== resolve(this.projectRoot)) {
      throw Object.assign(new Error(`outside workspace: ${root}`), {
        code: "OUTSIDE_WORKSPACE",
        category: "validation",
        retryable: false,
        message: `当前窗口只允许使用工作区目录: ${resolve(this.projectRoot)}`,
        evidence: [],
      });
    }
    const name = input.name.trim() || basename(root) || root;
    return this.ledger.createProject({ root_path: root, name });
  }

  getProject(projectId: string): Project | null {
    return this.listProjects().find((p) => p.project_id === projectId) ?? null;
  }

  listProjects(): Project[] {
    return this.ledger.listProjects();
  }

  listTasks(projectId: string): Task[] {
    return this.ledger.taskTree(projectId);
  }

  getProjectTimeline(
    projectId: string,
    opts?: {
      lane_task_ids?: string[];
      types?: string[];
      from?: number;
      to?: number;
    },
  ) {
    return this.ledger.listTimeline(projectId, opts);
  }

  getTaskLedger(
    taskId: string,
    opts?: {
      types?: string[];
      from?: number;
      to?: number;
    },
  ) {
    return this.ledger.listTaskLedger(taskId, opts);
  }

  splitTask(input: {
    parent_task_id: string;
    parts: Array<{ title: string; aux_kind?: "lane" | "milestone" }>;
  }) {
    return this.ledger.splitTask(input);
  }

  getTask(taskId: string): Task | null {
    return this.ledger.getTask(taskId);
  }

  latestRunIdForTask(taskId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT run_id FROM run_meta
         WHERE json_extract(run_contract, '$.goal_contract.task_id') = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(taskId) as { run_id: string } | undefined;
    return row?.run_id ?? null;
  }

  createTask(input: {
    project_id: string;
    parent_task_id?: string;
    title: string;
    goal?: GoalContract;
    evidence_contract?: EvidenceContract;
    aux_kind?: "lane" | "milestone";
  }): Task {
    return this.ledger.createTask(input);
  }

  getTaskRuntime(taskId: string): TaskRuntimeSettings {
    const key = taskRuntimeSettingKey(taskId);
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(key) as { value_json: string } | undefined;
    if (!row) return defaultTaskRuntime();
    try {
      return TaskRuntimeSettingsSchema.parse(JSON.parse(row.value_json));
    } catch {
      return defaultTaskRuntime();
    }
  }

  setTaskRuntime(
    taskId: string,
    patch: Partial<TaskRuntimeSettings>,
  ): TaskRuntimeSettings {
    if (!this.ledger.getTask(taskId)) {
      throw Object.assign(new Error(`task not found: ${taskId}`), {
        code: "TASK_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `task not found: ${taskId}`,
        evidence: [],
      });
    }
    return this.db.transaction(() => {
      const prev = this.getTaskRuntime(taskId);
      const next = TaskRuntimeSettingsSchema.parse({
        core: patch.core ?? prev.core,
        child: patch.child ?? prev.child,
      });
      this.assertTaskRuntimeResolvable(next);
      this.db
        .prepare(
          `INSERT INTO system_setting (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = excluded.updated_at`,
        )
        .run(taskRuntimeSettingKey(taskId), JSON.stringify(next), Date.now());
      return next;
    })();
  }

  private assertTaskRuntimeResolvable(rt: TaskRuntimeSettings): void {
    if (rt.core.kind === "package") {
      if (!this.packages.get(rt.core.package_id, rt.core.exact_version)) {
        throw Object.assign(
          new Error(
            `core package not found: ${rt.core.package_id}@${rt.core.exact_version}`,
          ),
          {
            code: "PACKAGE_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: `core package not found: ${rt.core.package_id}@${rt.core.exact_version}`,
            evidence: [],
          },
        );
      }
    }
    if (rt.child.enabled && rt.child.preferred === "package") {
      if (!this.packages.get(rt.child.package_id, rt.child.exact_version)) {
        throw Object.assign(
          new Error(
            `child package not found: ${rt.child.package_id}@${rt.child.exact_version}`,
          ),
          {
            code: "PACKAGE_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: `child package not found: ${rt.child.package_id}@${rt.child.exact_version}`,
            evidence: [],
          },
        );
      }
    }
  }

  /** Resolve the single preferred child package for a task (or empty). */
  resolveChildCatalogForTask(
    taskId: string,
  ): import("@xinhuo/contracts").CallableAgentEntry[] {
    const rt = this.getTaskRuntime(taskId);
    if (!rt.child.enabled) return [];
    let ref: AgentPackageRef | null = null;
    if (rt.child.preferred === "package") {
      const c = this.packages.get(rt.child.package_id, rt.child.exact_version);
      if (c) {
        ref = {
          package_id: rt.child.package_id,
          exact_version: rt.child.exact_version,
          content_hash: c.package_content_hash,
        };
      }
    } else {
      // same_as_core
      if (rt.core.kind === "package") {
        const c = this.packages.get(rt.core.package_id, rt.core.exact_version);
        if (c) {
          ref = {
            package_id: rt.core.package_id,
            exact_version: rt.core.exact_version,
            content_hash: c.package_content_hash,
          };
        }
      } else {
        ref = this.ensureMainLoopPackage();
      }
    }
    if (!ref) return [];
    const all = this.callableCatalog();
    const hit = all.find(
      (e) =>
        e.package_id === ref!.package_id &&
        e.exact_package_version === ref!.exact_version,
    );
    return hit
      ? [hit]
      : [
          {
            package_id: ref.package_id,
            exact_package_version: ref.exact_version,
            display_name: ref.package_id,
            purpose: "preferred child agent",
            input_schema: {},
            output_schema: {},
            evidence_schema: {},
            required_capabilities: {
              version: 1,
              allow_tools: [],
              deny_tools: [],
              fs_read: [],
              fs_write: [],
              shell: "deny" as const,
              network: "deny" as const,
              secrets_access: "deny" as const,
            },
            default_budget: { max_tool_calls: 20 },
            package_content_hash: ref.content_hash,
          },
        ];
  }

  /** Publish or refresh the stable main-loop package so same_as_core works. */
  ensureMainLoopPackage(): AgentPackageRef {
    const spec = this.getMainLoop();
    const versions = this.packages.list("xinhuo-main");
    const latest = versions[versions.length - 1];
    if (latest) {
      const snap = this.packages.getLoopSpecSnapshot(
        latest.package_id,
        latest.exact_version,
      );
      if (snap && contentHash(snap) === contentHash(spec)) {
        return latest;
      }
    }
    const published = this.publishAgentPackage({
      package_id: "xinhuo-main",
      spec,
      purpose: "snapshot of current main loop",
      display_name: "主 Loop（当前）",
    });
    return {
      package_id: published.package_id,
      exact_version: published.package_version,
      content_hash: published.package_content_hash,
    };
  }

  /** Materialize contract+plan from current task runtime (startRun / followUp). */
  materializeTaskRun(
    taskId: string,
    model: ModelHandle,
    opts?: { objective?: string; bumpGoal?: boolean },
  ): { contract: RunContract; plan: ExecutionPlan; task: Task } {
    const task = this.ledger.getTask(taskId);
    if (!task) {
      throw Object.assign(new Error(`task not found: ${taskId}`), {
        code: "TASK_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `task not found: ${taskId}`,
        evidence: [],
      });
    }
    const objective = opts?.objective?.trim();
    let taskForRun = task;
    if (objective && opts?.bumpGoal !== false) {
      const prev = task.goal;
      const goal: GoalContract = {
        goal_id: prev?.goal_id ?? `g-${taskId}`,
        task_id: taskId,
        goal_spine_version: (prev?.goal_spine_version ?? 0) + 1,
        objective,
        constraints: prev?.constraints ?? [],
        definition_of_done: prev?.definition_of_done ?? ["done"],
        ...(prev?.kind ? { kind: prev.kind } : {}),
      };
      taskForRun = this.ledger.setTaskGoal(taskId, goal);
    } else if (objective) {
      taskForRun = {
        ...task,
        goal: {
          ...(task.goal ?? {
            goal_id: `g-${taskId}`,
            task_id: taskId,
            goal_spine_version: 1,
            objective: task.title,
            constraints: [],
            definition_of_done: ["done"],
          }),
          objective,
        },
      };
    }

    const runtime = this.getTaskRuntime(taskId);
    this.assertTaskRuntimeResolvable(runtime);
    const childCatalog = this.resolveChildCatalogForTask(taskId);
    if (runtime.child.enabled && childCatalog.length === 0) {
      throw Object.assign(new Error("child agent binding unresolved"), {
        code: "CHILD_PACKAGE_UNRESOLVED",
        category: "validation",
        retryable: false,
        message: "child agent enabled but preferred package could not be resolved",
        evidence: [],
      });
    }
    const contract = buildRunContract(
      taskForRun,
      model,
      this.shellMode,
      childCatalog,
    );

    let plan = minimalPlan();
    let spec: LoopSpec | null = null;
    let package_ref: AgentPackageRef = pkgRef;
    let system_prompt_snapshot_ref = "main";

    if (runtime.core.kind === "package") {
      const pkg = this.packages.get(
        runtime.core.package_id,
        runtime.core.exact_version,
      );
      const snap = this.packages.getLoopSpecSnapshot(
        runtime.core.package_id,
        runtime.core.exact_version,
      );
      if (!pkg || !snap) {
        throw Object.assign(
          new Error(
            `core package not found: ${runtime.core.package_id}@${runtime.core.exact_version}`,
          ),
          {
            code: "PACKAGE_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: `core package not found: ${runtime.core.package_id}@${runtime.core.exact_version}`,
            evidence: [],
          },
        );
      }
      spec = snap as LoopSpec;
      package_ref = {
        package_id: runtime.core.package_id,
        exact_version: runtime.core.exact_version,
        content_hash: pkg.package_content_hash,
      };
      system_prompt_snapshot_ref = pkg.system_prompt_snapshot_ref;
      contract.agent_package_version = package_ref;
    } else {
      spec = this.getMainLoop();
    }

    if (childCatalog.length > 0) {
      spec = ensureInvokeAgentOnSpec(spec);
    } else {
      spec = stripInvokeAgentFromSpec(spec);
    }

    if (spec.nodes.length > 0) {
      grantNodeCapabilities(contract);
      const types = new NodeTypeRegistry();
      registerBuiltinNodeTypes(types);
      const compiled = compileExecutionPlan({
        spec,
        run_contract: contract,
        package_ref,
        types,
        system_prompt_snapshot_ref,
      });
      if (!compiled.ok) {
        throw Object.assign(new Error("LoopSpec compile failed"), {
          code: "PACKAGE_COMPILE_FAILED",
          category: "validation",
          retryable: false,
          message: JSON.stringify(compiled.issues),
          evidence: [],
        });
      }
      plan = compiled.plan;
    }

    return { contract, plan, task: taskForRun };
  }

  private recordRunFailure(runId: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.runFailures.set(runId, { message, retryable: true });

    try {
      this.db
        .prepare(
          `UPDATE run_meta SET status = 'failed', updated_at = ?
           WHERE run_id = ? AND status IN ('created', 'running')`,
        )
        .run(Date.now(), runId);
    } catch (persistError) {
      console.error(
        `[PYRELINE] failed to persist terminal status for ${runId}:`,
        persistError instanceof Error ? persistError.message : String(persistError),
      );
    }

    try {
      this.events.append({
        run_id: runId,
        type: "run_failed",
        payload: {
          error: {
            code: "RUN_START_FAILED",
            category: "transient",
            retryable: true,
            message,
            evidence: [],
          },
        },
      });
    } catch (persistError) {
      console.error(
        `[PYRELINE] failed to persist run error for ${runId}:`,
        persistError instanceof Error ? persistError.message : String(persistError),
      );
    }
  }

  async startRun(
    taskId: string,
    model: ModelHandle,
    opts?: { objective?: string },
  ): Promise<{ run_id: string }> {
    const { contract, plan } = this.materializeTaskRun(taskId, model, {
      objective: opts?.objective,
      bumpGoal: true,
    });

    this.advanceTaskToInProgress(taskId);
    const run_id = this.executor.createRun({
      task_id: taskId,
      run_contract: contract,
      execution_plan: plan,
    });
    this.runTask.set(run_id, taskId);

    const p = this.executor
      .start(run_id)
      .then(() => this.drainLedger())
      .catch((err) => {
        this.recordRunFailure(run_id, err);
      });
    this.startPromises.set(run_id, p);
    return { run_id };
  }

  async awaitStart(runId: string): Promise<void> {
    await this.startPromises.get(runId);
  }

  getRun(runId: string): {
    meta: RunMetaView;
    latest_checkpoint: Checkpoint | null;
  } {
    const row = this.db
      .prepare(
        `SELECT run_id, lineage_id, status, state_version, created_at, updated_at, run_contract
         FROM run_meta WHERE run_id = ?`,
      )
      .get(runId) as
      | {
          run_id: string;
          lineage_id: string;
          status: string;
          state_version: number;
          created_at: number;
          updated_at: number;
          run_contract: string;
        }
      | undefined;
    if (!row) {
      throw Object.assign(new Error(`run not found: ${runId}`), {
        code: "RUN_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `run not found: ${runId}`,
        evidence: [],
      });
    }
    let task_id: string | null = this.runTask.get(runId) ?? null;
    if (!task_id) {
      try {
        const c = JSON.parse(row.run_contract) as RunContract;
        task_id = c.goal_contract.task_id;
      } catch {
        task_id = null;
      }
    }
    return {
      meta: {
        run_id: row.run_id,
        task_id,
        status: row.status,
        lineage_id: row.lineage_id,
          state_version: row.state_version,
          created_at: row.created_at,
          updated_at: row.updated_at,
          failure: this.runFailures.get(runId),
      },
      latest_checkpoint: this.checkpoints.latest(runId),
    };
  }

  listEvents(runId: string, after?: string): RunEvent[] {
    return this.events.listByRun(runId, after);
  }

  steer(runId: string, message: string): void {
    const { meta } = this.getRun(runId);
    if (
      meta.status === "completed" ||
      meta.status === "failed" ||
      meta.status === "cancelled" ||
      meta.status === "superseded"
    ) {
      throw Object.assign(
        new Error("Run 已结束，请用 Follow-up"),
        {
          code: "RUN_TERMINAL",
          category: "validation",
          retryable: false,
          message: "Run 已结束，请用 Follow-up",
          evidence: [],
        },
      );
    }
    this.executor.steer(runId, message);
    this.events.append({
      run_id: runId,
      type: "steer_injected",
      payload: { message, queued: true },
    });
  }

  async followUp(
    runId: string,
    message: string,
    model?: ModelHandle,
  ): Promise<{ run_id?: string }> {
    this.executor.followUp(runId, message, model);
    const taskId =
      this.runTask.get(runId) ??
      (() => {
        const row = this.db
          .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
          .get(runId) as { run_contract: string } | undefined;
        if (!row) return undefined;
        try {
          return (JSON.parse(row.run_contract) as RunContract).goal_contract
            .task_id;
        } catch {
          return undefined;
        }
      })();
    const next = await this.executor.drainFollowUps(
      runId,
      taskId
        ? {
            materialize: ({ message: msg, model: m, oldContract }) => {
              const handle =
                m ??
                (() => {
                  const ref = oldContract.model_config_snapshot_ref;
                  const i = ref.indexOf(":");
                  return {
                    endpoint_id: i >= 0 ? ref.slice(0, i) : "default",
                    model_id: i >= 0 ? ref.slice(i + 1) : ref,
                  };
                })();
              const built = this.materializeTaskRun(taskId, handle, {
                objective: msg,
                bumpGoal: true,
              });
              return { contract: built.contract, plan: built.plan };
            },
          }
        : undefined,
    );
    if (!next) {
      this.events.append({
        run_id: runId,
        type: "followup_queued",
        payload: { message, waiting: true },
      });
      return {};
    }
    if (taskId) {
      this.runTask.set(next, taskId);
      this.advanceTaskToInProgress(taskId);
    }
    const p = this.executor
      .start(next)
      .then(() => this.drainLedger())
      .catch((err) => {
        this.recordRunFailure(next, err);
      });
    this.startPromises.set(next, p);
    return { run_id: next };
  }

  async cancel(runId: string, reason: string): Promise<void> {
    await this.executor.cancel(runId, reason);
  }

  async resume(runId: string): Promise<void> {
    await this.executor.resume(runId);
    await this.drainLedger();
  }

  /**
   * Switch a run's provider/model mid-flight and resume (D3). Rewrites the
   * run_contract's model_config_snapshot_ref, then resumes from the last
   * checkpoint. Offline/local resume continues on the new endpoint.
   */
  async switchEndpoint(runId: string, model: ModelHandle): Promise<void> {
    const row = this.db
      .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
      .get(runId) as { run_contract: string } | undefined;
    if (!row) {
      throw Object.assign(new Error(`run not found: ${runId}`), {
        code: "RUN_NOT_FOUND",
        category: "validation",
        retryable: false,
        message: `run not found: ${runId}`,
        evidence: [],
      });
    }
    const contract = JSON.parse(row.run_contract) as RunContract;
    contract.model_config_snapshot_ref = `${model.endpoint_id}:${model.model_id}`;
    this.db
      .prepare(`UPDATE run_meta SET run_contract = ?, updated_at = ? WHERE run_id = ?`)
      .run(JSON.stringify(contract), Date.now(), runId);
    await this.resume(runId);
  }

  setGitRef(runId: string, ref: string): void {
    this.gitRefs.set(runId, ref);
  }

  async diff(runId: string): Promise<{ diff: string }> {
    const cp = this.checkpoints.latest(runId);
    const ref = this.gitRefs.get(runId) ?? cp?.git_snapshot_ref;
    if (ref && (await this.git.isGitRepo())) {
      return { diff: await this.git.diffSince(ref) };
    }
    const previews = this.events
      .listByRun(runId)
      .filter((event) => event.type === "tool_settled")
      .map((event) => (event.payload as { preview_diff?: unknown }).preview_diff)
      .filter((value): value is string => typeof value === "string" && value.length > 0);
    return { diff: previews.join("\n") };
  }

  listPendingApprovals(): ApprovalEnvelope[] {
    return this.approvals.listPending();
  }

  decideApproval(
    approvalId: string,
    decision: "approved" | "denied",
    decidedBy = "user",
  ): { ok: true; run_id: string } | { ok: false; reason: "not_found_or_decided" } {
    const row = this.db
      .prepare(`SELECT body, decision FROM approval WHERE approval_id = ?`)
      .get(approvalId) as { body: string; decision: string } | undefined;
    if (!row || row.decision !== "pending") {
      return { ok: false, reason: "not_found_or_decided" };
    }
    const body = JSON.parse(row.body) as ApprovalEnvelope;
    const ok = this.approvals.decide(approvalId, decision, decidedBy);
    if (!ok) return { ok: false, reason: "not_found_or_decided" };
    return { ok: true, run_id: body.run_id };
  }

  getMemoryContext(taskId: string, tokenBudget = 2000): MemoryContext {
    const policy = this.getMemoryPolicy(taskId);
    return this.memoryBuilder.build({
      task_id: taskId,
      token_budget: tokenBudget,
      top_k: policy.top_k,
      min_score: policy.min_score,
      intensity: policy.intensity,
    });
  }

  getMemoryPolicy(taskId: string): MemoryPolicy {
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(memoryPolicySettingKey(taskId)) as
      | { value_json: string }
      | undefined;
    if (!row) return { ...DEFAULT_MEMORY_POLICY };
    try {
      return parseMemoryPolicy(JSON.parse(row.value_json));
    } catch {
      return { ...DEFAULT_MEMORY_POLICY };
    }
  }

  setMemoryPolicy(taskId: string, policy: unknown): MemoryPolicy {
    const parsed = parseMemoryPolicy(policy);
    this.db
      .prepare(
        `INSERT INTO system_setting (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(memoryPolicySettingKey(taskId), JSON.stringify(parsed), Date.now());
    return parsed;
  }

  getApprovalPolicy(taskId: string): ApprovalPolicy {
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(approvalPolicySettingKey(taskId)) as
      | { value_json: string }
      | undefined;
    if (!row) return { ...DEFAULT_APPROVAL_POLICY };
    try {
      return parseApprovalPolicy(JSON.parse(row.value_json));
    } catch {
      return { ...DEFAULT_APPROVAL_POLICY };
    }
  }

  setApprovalPolicy(taskId: string, policy: unknown): ApprovalPolicy {
    const parsed = parseApprovalPolicy(policy);
    this.db
      .prepare(
        `INSERT INTO system_setting (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(
        approvalPolicySettingKey(taskId),
        JSON.stringify(parsed),
        Date.now(),
      );
    return parsed;
  }

  listContested(taskId: string): SemanticRecord[] {
    return this.semantic.listContested({ task_id: taskId });
  }

  async listConsolidationCandidates(
    taskId: string,
  ): Promise<ConsolidationCandidate[]> {
    return this.consolidate.proposeFromEpisodesAsync(taskId);
  }

  acceptConsolidationCandidate(candidateId: string, actor = "user"): string {
    return this.consolidate.accept(candidateId, actor);
  }

  rejectConsolidationCandidate(candidateId: string, actor = "user"): void {
    this.consolidate.reject(candidateId, actor);
  }

  rebuildVectors(loader?: () => Array<{
    kind: "episode" | "semantic";
    id: string;
    vector: Float32Array;
    model_ref: string;
  }>): { restored: number } {
    const items = loader ? loader() : this.vectors.loadAll();
    // If wipe then rebuild from provided loader; loadAll before wipe is caller concern.
    // When no loader: no-op restore of current rows (already authoritative).
    if (loader) {
      this.vectors.rebuildFromStore(loader);
    } else {
      const backup = this.vectors.loadAll();
      this.vectors.rebuildFromStore(() => backup);
    }
    return {
      restored: (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM memory_embedding`)
          .get() as { n: number }
      ).n,
    };
  }

  /** Wipe embedding rows then rebuild from loader (AC-014). */
  wipeAndRebuildVectors(
    loader: () => Array<{
      kind: "episode" | "semantic";
      id: string;
      vector: Float32Array;
      model_ref: string;
    }>,
  ): { restored: number } {
    this.vectors.deleteAll();
    this.vectors.rebuildFromStore(loader);
    return {
      restored: (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM memory_embedding`)
          .get() as { n: number }
      ).n,
    };
  }

  listTaskEdges(projectId: string): Array<{
    edge_id: string;
    from_task: string;
    to_task: string;
    kind: string;
    created_at: number;
  }> {
    return this.db
      .prepare(
        `SELECT e.edge_id, e.from_task, e.to_task, e.kind, e.created_at
         FROM task_edge e
         WHERE e.from_task IN (SELECT task_id FROM task WHERE project_id = ?)
            OR e.to_task IN (SELECT task_id FROM task WHERE project_id = ?)
         ORDER BY e.created_at ASC`,
      )
      .all(projectId, projectId) as Array<{
      edge_id: string;
      from_task: string;
      to_task: string;
      kind: string;
      created_at: number;
    }>;
  }

  listPendingApprovalsEnriched(): Array<
    ApprovalEnvelope & {
      task_title: string | null;
      task_id: string | null;
      tool_name: string | null;
      approval_kind: string | null;
      accept_means: string | null;
      deny_means: string | null;
    }
  > {
    return this.listPendingApprovals().map((a) => {
      const run = this.db
        .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
        .get(a.run_id) as { run_contract: string } | undefined;
      let task_id: string | null = null;
      let task_title: string | null = null;
      if (run) {
        try {
          const c = JSON.parse(run.run_contract) as RunContract;
          task_id = c.goal_contract.task_id;
          const t = this.ledger.getTask(task_id);
          task_title = t?.title ?? null;
        } catch {
          /* ignore */
        }
      }
      const ev = this.db
        .prepare(
          `SELECT payload FROM run_event
           WHERE run_id = ? AND type = 'approval_requested'
           ORDER BY event_id DESC LIMIT 20`,
        )
        .all(a.run_id) as Array<{ payload: string }>;
      let tool_name: string | null = null;
      let approval_kind: string | null = null;
      let accept_means: string | null = null;
      let deny_means: string | null = null;
      for (const row of ev) {
        try {
          const p = JSON.parse(row.payload) as {
            approval_id?: string;
            tool_name?: string;
            params?: {
              kind?: string;
              accept_means?: string;
              deny_means?: string;
            };
          };
          if (p.approval_id !== a.approval_id) continue;
          tool_name = p.tool_name ?? null;
          approval_kind =
            typeof p.params?.kind === "string" ? p.params.kind : null;
          accept_means =
            typeof p.params?.accept_means === "string"
              ? p.params.accept_means
              : null;
          deny_means =
            typeof p.params?.deny_means === "string"
              ? p.params.deny_means
              : null;
          break;
        } catch {
          /* ignore */
        }
      }
      return {
        ...a,
        task_id,
        task_title,
        tool_name,
        approval_kind,
        accept_means,
        deny_means,
      };
    });
  }

  getRunInspector(
    runId: string,
    nodeId?: string,
  ): {
    envelopes: Array<{
      envelope_id: string;
      schema_ref: string;
      producer_node_id: string;
      sequence: number;
      created_at: number;
    }>;
    hook_decisions: RunEvent[];
    approvals: ApprovalEnvelope[];
    child_invocations: Array<{
      invocation_id: string;
      status: string;
      child_run_id: string;
      child_agent_package_ref: AgentPackageRef;
    }>;
  } {
    this.getRun(runId);
    const envRows = this.db
      .prepare(
        `SELECT body FROM data_envelope WHERE run_id = ? ORDER BY created_at ASC`,
      )
      .all(runId) as Array<{ body: string }>;
    let envelopes = envRows.map((r) => {
      const e = JSON.parse(r.body) as DataEnvelope;
      return {
        envelope_id: e.envelope_id,
        schema_ref: e.schema_ref,
        producer_node_id: e.producer.node_id,
        sequence: e.sequence,
        created_at: e.created_at,
      };
    });
    if (nodeId) {
      envelopes = envelopes.filter((e) => e.producer_node_id === nodeId);
    }

    const events = this.events.listByRun(runId);
    const hook_decisions = events.filter(
      (e) =>
        e.type === "hook_decision" &&
        (!nodeId || e.node_id === nodeId),
    );

    const approvalRows = this.db
      .prepare(`SELECT body FROM approval ORDER BY created_at ASC`)
      .all() as Array<{ body: string }>;
    let approvals = approvalRows
      .map((r) => JSON.parse(r.body) as ApprovalEnvelope)
      .filter((a) => a.run_id === runId);
    if (nodeId) {
      approvals = approvals.filter((a) => a.node_id === nodeId);
    }

    const childRows = this.db
      .prepare(
        `SELECT invocation_id, status, preallocated_child_run_id, child_agent_package_ref
         FROM child_invocation WHERE parent_run_id = ?
         ORDER BY created_at ASC`,
      )
      .all(runId) as Array<{
      invocation_id: string;
      status: string;
      preallocated_child_run_id: string;
      child_agent_package_ref: string;
    }>;
    const child_invocations = childRows
      .filter((r) => {
        if (!nodeId) return true;
        const intent = this.childRuns.store.getByInvocation(r.invocation_id);
        return intent?.parent_node_id === nodeId;
      })
      .map((r) => ({
        invocation_id: r.invocation_id,
        status: r.status,
        child_run_id: r.preallocated_child_run_id,
        child_agent_package_ref: JSON.parse(
          r.child_agent_package_ref,
        ) as AgentPackageRef,
      }));

    return { envelopes, hook_decisions, approvals, child_invocations };
  }

  listPackages(): Array<
    AgentPackageRef & { purpose: string; display_name?: string }
  > {
    const refs = this.packages.list();
    return refs.map((ref) => {
      const contract = this.packages.get(ref.package_id, ref.exact_version);
      const purpose = String(
        (contract?.invocation_manifest as { purpose?: string } | undefined)
          ?.purpose ??
          contract?.system_prompt_snapshot_ref ??
          "",
      );
      const display_name = String(
        (contract?.invocation_manifest as { display_name?: string } | undefined)
          ?.display_name ?? ref.package_id,
      );
      return { ...ref, purpose, display_name };
    });
  }

  listPackageVersions(packageId: string): Array<
    AgentPackageRef & { purpose: string }
  > {
    return this.listPackages().filter((p) => p.package_id === packageId);
  }

  /** Snapshot published packages as CallableAgentEntry for invoke_agent. */
  callableCatalog(): import("@xinhuo/contracts").CallableAgentEntry[] {
    return this.listPackages().map((ref) => {
      const contract = this.packages.get(ref.package_id, ref.exact_version);
      const loopspec = this.packages.getLoopSpecSnapshot(
        ref.package_id,
        ref.exact_version,
      );
      return {
        package_id: ref.package_id,
        exact_package_version: ref.exact_version,
        display_name: ref.display_name ?? ref.package_id,
        purpose: ref.purpose || "published agent",
        input_schema: (loopspec?.input_schema ?? {}) as Record<string, unknown>,
        output_schema: (loopspec?.output_schema ?? {}) as Record<
          string,
          unknown
        >,
        evidence_schema: {},
        required_capabilities: contract?.capability_ceiling ?? {
          version: 1,
          allow_tools: [],
          deny_tools: [],
          fs_read: [],
          fs_write: [],
          shell: "deny" as const,
          network: "deny" as const,
          secrets_access: "deny" as const,
        },
        default_budget: contract?.budget_defaults ?? { max_tool_calls: 10 },
        package_content_hash: ref.content_hash,
      };
    });
  }

  /** Dry-run compile a draft LoopSpec, returning validation issues only. */
  validateLoopSpec(
    spec: LoopSpec,
  ): import("./compiler/validate-schema.js").ValidationIssue[] {
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const task = draftTask("draft", "draft validation");
    const runContract = buildRunContract(
      task,
      { endpoint_id: "e", model_id: "m" },
      this.shellMode,
      this.callableCatalog(),
    );
    grantNodeCapabilities(runContract);
    const result = compileExecutionPlan({
      spec,
      run_contract: runContract,
      package_ref: pkgRef,
      types,
      system_prompt_snapshot_ref: "draft",
    });
    return result.ok ? [] : result.issues;
  }

  diffLoopSpec(a: LoopSpec, b: LoopSpec): LoopSpecDiff {
    return diffLoopSpec(a, b);
  }

  /** 不可变系统主 Loop 模板（§5.4）。 */
  getMainLoopTemplate(): LoopSpec {
    return mainLoopTemplate();
  }

  /** 读取当前生效的主 Loop：用户保存过则用之，否则回落到模板（供画布默认载入）。 */
  getMainLoop(): LoopSpec {
    return this.getSavedMainLoop() ?? mainLoopTemplate();
  }

  private getSavedMainLoop(): LoopSpec | null {
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = 'main_loop'`)
      .get() as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as LoopSpec;
    } catch {
      return null;
    }
  }

  /** 保存/覆盖主 Agent 的 Loop（先编译校验，通过才落库；全局生效）。 */
  saveMainLoop(spec: LoopSpec): void {
    const issues = this.validateLoopSpec(spec);
    if (issues.length > 0) {
      throw Object.assign(new Error("main loop invalid"), {
        code: "LOOPSPEC_INVALID",
        category: "validation",
        retryable: false,
        message: JSON.stringify(issues),
        evidence: [],
      });
    }
    this.db
      .prepare(
        `INSERT INTO system_setting (key, value_json, updated_at)
         VALUES ('main_loop', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(spec), Date.now());
  }

  /** 恢复模板：删除已保存的主 Loop，回落到系统模板。 */
  resetMainLoop(): void {
    this.db
      .prepare(`DELETE FROM system_setting WHERE key = 'main_loop'`)
      .run();
  }

  private runIdsForTask(taskId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT run_id FROM run_meta
           WHERE json_extract(run_contract, '$.goal_contract.task_id') = ?
           ORDER BY created_at ASC`,
        )
        .all(taskId) as Array<{ run_id: string }>
    ).map((r) => r.run_id);
  }

  /** Extract failure lessons from a task's runs (P0/P1 + P2 short chain). */
  harvestCausalExperiences(
    taskId: string,
    opts?: { countOccurrence?: boolean },
  ): CausalExperience[] {
    const task = this.ledger.getTask(taskId);
    const goal_focus = task?.goal?.objective ?? task?.title;
    const out: CausalExperience[] = [];
    for (const runId of this.runIdsForTask(taskId)) {
      const events = this.events.listByRun(runId);
      const candidates = extractCausalCandidates(events, {
        scope: "task",
        scope_ref: taskId,
        goal_focus,
      });
      const writeChain = opts?.countOccurrence !== false;
      for (const c of candidates) {
        const lesson = this.causal.put(lessonsFromCluster(c), {
          countOccurrence: opts?.countOccurrence !== false,
        });
        // Only materialize short chains on real harvest — not Inspector refresh.
        const already =
          (lesson.evidence?.episode_ids?.length ?? 0) >= 2;
        if (writeChain && !already) {
          const chain = extractFailureChain(
            events,
            (step) => {
              const existing = this.db
                .prepare(
                  `SELECT episode_id FROM episode
                   WHERE task_id = ? AND summary = ? LIMIT 1`,
                )
                .get(taskId, step.summary) as
                | { episode_id: string }
                | undefined;
              if (existing) return existing.episode_id;
              const ep = this.episodic.write({
                scope: "task",
                task_id: taskId,
                run_id: runId,
                kind: step.kind === "failure" ? "failure" : "observation",
                summary: step.summary,
                salience: 0.8,
                goal_relevance: 0.85,
                goal_spine_version: 1,
                provenance: [
                  {
                    origin_type: "run_event",
                    origin_ref: runId,
                    produced_at: Date.now(),
                  },
                ],
              });
              return (
                ep?.episode_id ?? `ep-missing-${step.summary.slice(0, 16)}`
              );
            },
            { anchorAction: c.action, stateDigest: c.state_digest },
          );
          if (chain.steps.length >= 2) {
            persistChain(
              this.graph,
              this.causal,
              lesson.experience_id,
              chain,
              taskId,
            );
          }
        }
        out.push(this.causal.get(lesson.experience_id) ?? lesson);
      }
    }
    if (opts?.countOccurrence !== false) this.maybeAutoPrune(taskId);
    return out;
  }

  getCausalChain(experienceId: string): {
    experience_id: string;
    steps: Array<{ episode_id: string; summary: string }>;
    edges: Array<{ from_id: string; to_id: string; rel: string }>;
  } | null {
    const exp = this.causal.get(experienceId);
    if (!exp) return null;
    const episodeIds = Array.from(
      new Set(exp.evidence?.episode_ids ?? []),
    ).slice(0, 32);
    const steps = episodeIds.map((id) => {
      const row = this.db
        .prepare(`SELECT summary FROM episode WHERE episode_id = ?`)
        .get(id) as { summary: string } | undefined;
      return { episode_id: id, summary: row?.summary ?? id };
    });
    if (episodeIds.length === 0) {
      return { experience_id: experienceId, steps, edges: [] };
    }
    const ph = episodeIds.map(() => "?").join(",");
    const edges = this.db
      .prepare(
        `SELECT from_id, to_id, rel FROM memory_edge
         WHERE rel IN ('precedes','causes')
           AND (from_id IN (${ph}) OR to_id IN (${ph}))`,
      )
      .all(...episodeIds, ...episodeIds) as Array<{
      from_id: string;
      to_id: string;
      rel: string;
    }>;
    return { experience_id: experienceId, steps, edges };
  }

  getMemoryPruneSettings(): MemoryPruneSettings {
    return this.prune.getSettings();
  }

  setMemoryPruneSettings(raw: unknown): MemoryPruneSettings {
    return this.prune.setSettings(raw);
  }

  listPruneCandidates(): PruneCandidate[] {
    return this.prune.listCandidates("pending_human");
  }

  async runMemoryPrune(taskId: string): Promise<{
    proposed: number;
    applied: number;
    queued: number;
  }> {
    return this.prune.runPruneManual(taskId);
  }

  applyPruneCandidate(candidateId: string): boolean {
    return this.prune.applyCandidate(candidateId);
  }

  rejectPruneCandidate(candidateId: string): boolean {
    return this.prune.rejectCandidate(candidateId);
  }

  private maybeAutoPrune(taskId: string): void {
    if (this.prune.getSettings().mode !== "auto") return;
    void this.prune.runPrune(taskId).catch(() => undefined);
  }

  listCausalCandidates(taskId: string): CausalExperience[] {
    // Refresh without inflating hit/confidence on duplicates.
    this.harvestCausalExperiences(taskId, { countOccurrence: false });
    return this.causal.listCandidates("task", taskId);
  }

  confirmCausalExperience(experienceId: string): boolean {
    return this.causal.confirm(experienceId);
  }

  promoteCausalScope(experienceId: string, to: "project" | "user"): boolean {
    const row = this.causal.get(experienceId);
    if (!row) return false;
    let scopeRef = "user";
    if (to === "project") {
      if (row.scope === "task") {
        const task = this.ledger.getTask(row.scope_ref);
        scopeRef = task?.project_id ?? row.scope_ref;
      } else {
        scopeRef = row.scope_ref;
      }
    }
    return this.causal.promoteScope(experienceId, to, scopeRef);
  }

  /**
   * Matched lesson recall (P0).
   * `recordHit` default false (inspector/API); runtime harness passes true.
   */
  recallCausal(
    taskId: string,
    policy: CausalRecallPolicy,
    scopeRefs?: Partial<Record<CausalScope, string>>,
    opts?: { recordHit?: boolean },
  ): Array<{ experience: CausalExperience; selection_reason: string }> {
    if (!policy.enabled) return [];
    const task = this.ledger.getTask(taskId);
    const refs: Record<CausalScope, string> = {
      task: scopeRefs?.task ?? taskId,
      project: scopeRefs?.project ?? task?.project_id ?? "project",
      user: scopeRefs?.user ?? "user",
    };
    const pool: CausalExperience[] = [];
    for (const scope of policy.scopes) {
      pool.push(
        ...this.causal.listConfirmed(
          scope,
          refs[scope],
          policy.min_confidence,
        ),
      );
    }
    const query = this.buildCausalRecallQuery(taskId);
    const hits = recallCausalLessons(pool, query, {
      ...DEFAULT_CAUSAL_RECALL_POLICY,
      ...policy,
      min_score: policy.min_score ?? 0.35,
      top_k: policy.top_k ?? 5,
    });
    if (opts?.recordHit) {
      for (const h of hits) this.causal.bumpHit(h.experience.experience_id);
    }
    return hits.map(({ experience, selection_reason }) => ({
      experience,
      selection_reason,
    }));
  }

  private buildCausalRecallQuery(taskId: string): CausalRecallQuery {
    const task = this.ledger.getTask(taskId);
    const query: CausalRecallQuery = {
      goal_focus: task?.goal?.objective ?? task?.title,
      recent_tools: [],
      error_signatures: [],
    };
    const runId = this.runIdsForTask(taskId).at(-1);
    if (!runId) return query;
    for (const ev of this.events.listByRun(runId).slice(-40)) {
      if (ev.type === "tool_settled") {
        const p = ev.payload as { tool_name?: string; ok?: boolean };
        if (p.tool_name && p.ok === false) {
          query.recent_tools!.push(p.tool_name);
          query.error_signatures!.push("err:tool_failed");
        }
      } else if (ev.type === "node_failed") {
        const p = ev.payload as { error?: { code?: string } };
        if (p.error?.code) query.error_signatures!.push(`err:${p.error.code}`);
      } else if (ev.type === "deviation_flagged") {
        query.error_signatures!.push("kind:deviation");
      }
    }
    return query;
  }

  getMemoryEvalSettings(): MemoryEvalSettings {
    return this.lifecycle.getSettings();
  }

  setMemoryEvalSettings(raw: unknown): MemoryEvalSettings {
    return this.lifecycle.setSettings(raw);
  }

  runMemoryEvalTick(opts?: { max_ms?: number }): MemoryEvalTickResult {
    return this.lifecycle.runTick(opts);
  }

  listCleanupReminders(includeDismissed = false): CleanupReminder[] {
    return this.lifecycle.listCleanupReminders(includeDismissed);
  }

  dismissCleanupReminder(reminderId: string): boolean {
    return this.lifecycle.dismissReminder(reminderId);
  }

  /** Debug: run one node of a draft spec with mock inputs (B3). */
  async runSingleNode(input: {
    spec: LoopSpec;
    node_id: string;
    mock_inputs: Record<string, unknown>;
    model: ModelHandle;
  }): Promise<{ outputs: unknown[]; status: string }> {
    const draftTaskId = `draft-${newId()}`;
    const task = draftTask(draftTaskId, "single-node debug");
    const runContract = buildRunContract(
      task,
      input.model,
      this.shellMode,
      this.callableCatalog(),
    );
    grantNodeCapabilities(runContract);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const compiled = compileExecutionPlan({
      spec: input.spec,
      run_contract: runContract,
      package_ref: pkgRef,
      types,
      system_prompt_snapshot_ref: "draft",
    });
    if (!compiled.ok) {
      throw Object.assign(new Error("draft loopspec invalid"), {
        code: "LOOPSPEC_INVALID",
        category: "validation",
        retryable: false,
        message: JSON.stringify(compiled.issues),
        evidence: [],
      });
    }
    return this.executor.runSingleNode({
      node_id: input.node_id,
      mock_inputs: input.mock_inputs,
      run_contract: runContract,
      plan: compiled.plan,
    });
  }

  /**
   * Try-run a draft LoopSpec as a throwaway run. The run's goal points at a
   * non-existent draft task id, so any completion_proposal is rejected by the
   * ledger ("task not found") and NO real Task is transitioned (B1 / R-39).
   */
  async startDraftRun(input: {
    spec: LoopSpec;
    model: ModelHandle;
    input_fixture?: Record<string, unknown>;
  }): Promise<{ run_id: string }> {
    const draftTaskId = `draft-${newId()}`;
    const objective =
      typeof input.input_fixture?.goal === "string"
        ? (input.input_fixture.goal as string)
        : "draft try-run";
    const task = draftTask(draftTaskId, objective);

    const runContract = buildRunContract(
      task,
      input.model,
      this.shellMode,
      this.callableCatalog(),
    );
    grantNodeCapabilities(runContract);

    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    let plan = minimalPlan();
    if (input.spec.nodes.length > 0) {
      const compiled = compileExecutionPlan({
        spec: input.spec,
        run_contract: runContract,
        package_ref: pkgRef,
        types,
        system_prompt_snapshot_ref: "draft",
      });
      if (!compiled.ok) {
        throw Object.assign(new Error("draft loopspec invalid"), {
          code: "LOOPSPEC_INVALID",
          category: "validation",
          retryable: false,
          message: JSON.stringify(compiled.issues),
          evidence: [],
        });
      }
      plan = compiled.plan;
    }

    const run_id = this.executor.createRun({
      task_id: draftTaskId,
      run_contract: runContract,
      execution_plan: plan,
    });

    const p = this.executor
      .start(run_id)
      .then(() => this.drainLedger())
      .catch((err) => {
        this.db
          .prepare(
            `UPDATE run_meta SET status = 'failed', updated_at = ?
             WHERE run_id = ? AND status IN ('created', 'running')`,
          )
          .run(Date.now(), run_id);
        this.events.append({
          run_id,
          type: "run_failed",
          payload: {
            error: {
              code: "DRAFT_RUN_FAILED",
              category: "transient",
              retryable: true,
              message: err instanceof Error ? err.message : String(err),
              evidence: [],
            },
          },
        });
      });
    this.startPromises.set(run_id, p);
    return { run_id };
  }

  publishAgentPackage(input: {
    package_id: string;
    spec: LoopSpec;
    system_prompt_ref?: string;
    purpose?: string;
    display_name?: string;
  }): PublishAgentPackageResult {
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const runner = new DefaultPackageTestRunner(types);
    const pub = new AgentPackagePublisher(this.db, types, runner);
    const draft = pub.saveDraft({
      package_id: input.package_id,
      spec: input.spec,
    });
    const ceiling = capabilityCeilingForSpec(input.spec, types);
    const resourceBudget = input.spec.policy_requirements.resource_budget as
      | { max_tool_calls?: number }
      | undefined;
    const maxToolCalls =
      typeof resourceBudget?.max_tool_calls === "number"
        ? resourceBudget.max_tool_calls
        : 200;
    return pub.publish({
      draft_id: draft.draft_id,
      expected_draft_version: draft.draft_version,
      system_prompt_ref: input.system_prompt_ref ?? "prompt_v1",
      invocation_manifest: {
        purpose: input.purpose ?? "agent package",
        display_name: input.display_name ?? input.package_id,
      },
      node_type_versions: input.spec.nodes.map((n) => ({
        type_id: n.type_ref.type_id,
        contract_version: n.type_ref.contract_version,
      })),
      tool_catalog_version: String(
        input.spec.policy_requirements.tool_catalog_version ?? "tc-1",
      ),
      capability_ceiling: ceiling,
      model_capability_policy: {},
      recall_policy_defaults: {},
      budget_defaults: { max_tool_calls: maxToolCalls },
      required_test_suite_ref: "suite_ok",
      published_by: "facade",
    });
  }

  getPackageContract(
    packageId: string,
    exactVersion: string,
  ): AgentPackageContract | null {
    return this.packages.get(packageId, exactVersion);
  }

  async startRunWithPackage(
    taskId: string,
    opts: {
      package_id: string;
      exact_version: string;
      model: ModelHandle;
    },
  ): Promise<{ run_id: string }> {
    // Bind core to the package, then honor task child settings via startRun.
    this.setTaskRuntime(taskId, {
      core: {
        kind: "package",
        package_id: opts.package_id,
        exact_version: opts.exact_version,
      },
    });
    return this.startRun(taskId, opts.model);
  }

  async invokeAgentDebug(
    parentRunId: string,
    body: {
      child_agent_package_ref: AgentPackageRef;
      goal: GoalContract;
      parent_node_id?: string;
      source_key?: string;
      budget_request?: Record<string, number>;
    },
  ): Promise<{ invocation_id: string; child_run_id: string }> {
    const meta = this.getRun(parentRunId).meta;
    const lineage = this.db
      .prepare(
        `SELECT fencing_token, epoch FROM lineage_control WHERE lineage_id = ?`,
      )
      .get(meta.lineage_id) as
      | { fencing_token: string; epoch: number }
      | undefined;
    if (!lineage) {
      throw Object.assign(new Error("lineage missing"), {
        code: "LINEAGE_MISSING",
        category: "validation",
        retryable: false,
        message: `lineage missing for run ${parentRunId}`,
        evidence: [],
      });
    }
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: parentRunId,
      parent_node_id: body.parent_node_id ?? "model",
      parent_execution_id: newId(),
      source_key: body.source_key ?? `debug:${newId()}`,
      child_agent_package_ref: body.child_agent_package_ref,
      goal: body.goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: body.budget_request ?? { max_tool_calls: 20 },
      mode: "await",
    };
    return this.childRuns.invoke(req, {
      run_id: parentRunId,
      fencing_token: lineage.fencing_token,
      lineage_epoch: lineage.epoch,
      state_version: meta.state_version,
    });
  }
}

export function createCoreFacade(opts: CoreFacadeOptions): CoreFacade {
  return CoreFacade.create(opts);
}

export function endpointsTemplatePath(projectRoot: string): string {
  return join(workspacePaths(projectRoot).root, "endpoints.json");
}

export function endpointsTemplateExists(projectRoot: string): boolean {
  return existsSync(endpointsTemplatePath(projectRoot));
}
