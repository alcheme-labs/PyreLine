import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CapabilityEnvelope,
  ExecutionPlan,
  HookDecision,
  LoopSpec,
  NodeTypeContract,
  RunContract,
} from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { validatePortSchemas } from "../../src/compiler/validate-schema.js";
import { validateStateAccess } from "../../src/compiler/validate-state.js";
import { validateCapabilityAndEffects } from "../../src/compiler/validate-capability.js";
import { mergeChildEvidenceContract } from "../../src/compiler/child-evidence.js";
import { validateSubagentNodes } from "../../src/compiler/validate-subagent.js";
import {
  GraphScheduler,
  createInitialGraphState,
} from "../../src/agent/graph/scheduler.js";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { LineageManager } from "../../src/kernel/lineage.js";
import { HookPipeline, type Hook } from "../../src/agent/hooks.js";
import { settleChildResultCas } from "../../src/child-run/settle.js";
import { deliverToParent } from "../../src/child-run/delivery.js";
import { PrincipalIssuer } from "../../src/child-run/principal.js";
import { onParentSupersede } from "../../src/child-run/supersede.js";
import { contentHash } from "../../src/kernel/canonical.js";
import { newId, now } from "../../src/kernel/ids.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { GoalSpineProjector } from "../../src/memory/goal-spine.js";
import { SemanticStore } from "../../src/memory/semantic-store.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { MemoryContextBuilder } from "../../src/memory/memory-context.js";
import {
  setupChildRunEnv,
  pkgRef,
  goal,
  parentContract,
  catalog,
} from "../child-run/fixtures.js";
import type { ChildRunRequest } from "../../src/child-run/normalize.js";
import { createInvokeAgentTool } from "../../src/agent/tools/invoke-agent.js";
import { createSubagentNodeAdapter } from "../../src/agent/nodes/subagent-node.js";
import type { DataEnvelope } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

const ceiling: CapabilityEnvelope = {
  version: 1,
  allow_tools: ["model", "tools", "ledger", "memory", "approval", "child_run"],
  fs_read: ["**/*"],
  fs_write: [],
  shell: "deny",
  network: "deny",
};

function emptySpec(
  over: Partial<LoopSpec> & Pick<LoopSpec, "nodes" | "edges">,
): LoopSpec {
  return {
    loopspec_id: "ls",
    version: "1",
    status: "draft",
    input_schema: {},
    output_schema: {},
    state_schema: { shared: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
    ...over,
  };
}

function writer(type_id: string, write: string[]): NodeTypeContract {
  return {
    type_id,
    contract_version: "1",
    config_schema: {},
    input_ports: [],
    output_ports: [],
    state_access: { read: [], write },
    capability_requirements: [],
    effect_profile: "idempotent_write",
    lifecycle: {
      can_suspend: false,
      can_resume: false,
      can_cancel: true,
      can_compensate: false,
    },
    error_codes: [],
    ui_manifest: {},
  };
}

describe("M1 acceptance regression pack", () => {
  it("compile rejects missing required port (R-4)", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const issues = validatePortSchemas(
      emptySpec({
        nodes: [
          {
            node_id: "t",
            type_ref: { type_id: "tool", contract_version: "1" },
            config: {},
            policy_overrides: {},
          },
        ],
        edges: [],
      }),
      reg,
    );
    expect(issues.some((i) => i.code === "missing_required_input")).toBe(true);
  });

  it("compile rejects stream + parallel writers + non_idempotent (R-5/R-6/R-9)", () => {
    const streamReg = new NodeTypeRegistry();
    streamReg.register({
      type_id: "stream.probe",
      contract_version: "1",
      config_schema: {},
      input_ports: [
        {
          name: "in",
          schema_ref: "json",
          required: true,
          cardinality: "stream",
          sensitivity: "public",
          delivery: "value",
        },
      ],
      output_ports: [],
      state_access: { read: [], write: [] },
      capability_requirements: [],
      effect_profile: "pure",
      lifecycle: {
        can_suspend: false,
        can_resume: false,
        can_cancel: true,
        can_compensate: false,
      },
      error_codes: [],
      ui_manifest: {},
    });
    expect(
      validatePortSchemas(
        emptySpec({
          nodes: [
            {
              node_id: "s",
              type_ref: { type_id: "stream.probe", contract_version: "1" },
              config: {},
              policy_overrides: {},
            },
          ],
          edges: [],
        }),
        streamReg,
      ).some((i) => i.code === "stream_rejected"),
    ).toBe(true);

    const stateReg = new NodeTypeRegistry();
    stateReg.register(writer("w.a", ["shared"]));
    stateReg.register(writer("w.b", ["shared"]));
    expect(
      validateStateAccess(
        emptySpec({
          nodes: [
            {
              node_id: "a",
              type_ref: { type_id: "w.a", contract_version: "1" },
              config: {},
              policy_overrides: {},
            },
            {
              node_id: "b",
              type_ref: { type_id: "w.b", contract_version: "1" },
              config: {},
              policy_overrides: {},
            },
          ],
          edges: [],
        }),
        stateReg,
      ).some((i) => i.code === "parallel_write_no_merge"),
    ).toBe(true);

    const capReg = new NodeTypeRegistry();
    capReg.register({
      type_id: "t.fx",
      contract_version: "1",
      config_schema: {},
      input_ports: [],
      output_ports: [],
      state_access: { read: [], write: [] },
      capability_requirements: [],
      effect_profile: "non_idempotent",
      lifecycle: {
        can_suspend: false,
        can_resume: false,
        can_cancel: true,
        can_compensate: false,
      },
      error_codes: [],
      ui_manifest: {},
    });
    expect(
      validateCapabilityAndEffects(
        emptySpec({
          nodes: [
            {
              node_id: "n1",
              type_ref: { type_id: "t.fx", contract_version: "1" },
              config: {},
              policy_overrides: {},
            },
          ],
          edges: [],
        }),
        capReg,
        ceiling,
      ).some((i) => i.code === "missing_recovery"),
    ).toBe(true);
  });

  it("compile rejects missing subagent bindings + empty evidence intersect (R-40/R-41)", () => {
    const issues = validateSubagentNodes(
      emptySpec({
        nodes: [
          {
            node_id: "sa",
            type_ref: { type_id: "subagent", contract_version: "1" },
            config: {
              child_agent_package_ref: pkgRef,
              goal_input_port: "goal",
              payload_input_ports: ["payload"],
              artifact_input_ports: ["artifacts"],
              delegated_scope_request: { workspace: "repo" },
              budget_request: { max_tokens: 50 },
              mode: "await",
            },
            policy_overrides: { recovery: "human_confirm" },
          },
        ],
        edges: [],
      }),
      catalog,
    );
    expect(issues.some((i) => i.code === "subagent_binding_missing")).toBe(true);

    expect(() =>
      mergeChildEvidenceContract(
        {
          contract_id: "parent",
          requirements: [
            {
              requirement_id: "r1",
              description: "d",
              evidence_type: "diff",
              required: true,
              mandatory_for_descendants: true,
              min_count: 1,
            },
          ],
          contract_hash: "sha256:p",
        },
        {
          requirements: [
            {
              requirement_id: "r1",
              description: "d",
              evidence_type: "test_pass",
              required: true,
              mandatory_for_descendants: false,
              min_count: 1,
            },
          ],
        },
      ),
    ).toThrow(/intersection|empty|evidence/i);
  });

  it("conditional branch producer_skipped (R-22)", () => {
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
    const plan: ExecutionPlan = {
      agent_package_version: {
        package_id: "p",
        exact_version: "1",
        content_hash: "sha256:a",
      },
      loopspec_version: "1",
      run_contract_version: "1",
      system_prompt_snapshot_ref: "p",
      model_config_snapshot_ref: "m",
      entry_nodes: ["C"],
      terminal_nodes: ["T", "F"],
      resolved_node_instances: ["C", "T", "F"].map((node_id) => ({
        node_id,
        type_ref: { type_id: "condition", contract_version: "1" },
        config: {},
        policy_overrides: {},
      })),
      resolved_node_types: [],
      resolved_schemas: {},
      resolved_capabilities: {},
      resolved_callable_agent_catalog: [],
      resolved_agent_invocation_policy: invocationPolicy,
      resolved_port_bindings: [],
      resolved_mappings: {},
      transition_table: [
        {
          source_node: "C",
          source_terminal_status: "completed",
          target_node: "T",
          kind: "conditional",
          condition: { matched: true },
          priority: 0,
        },
        {
          source_node: "C",
          source_terminal_status: "completed",
          target_node: "F",
          kind: "conditional",
          condition: { matched: false },
          priority: 1,
        },
      ],
      state_access_plan: {},
      concurrency_plan: {},
      checkpoint_plan: {},
      hook_pipeline: [],
      deviation_policy: {},
      error_policies: {},
      fallback_targets: {},
      budget_allocation: {},
      plan_hash: "sha256:p",
    };
    const sched = new GraphScheduler(plan);
    const state = createInitialGraphState(plan);
    sched.seedReady(state);
    const { activate, skip } = sched.onNodeTerminal(
      "C",
      {
        status: "completed",
        outputs: [
          {
            envelope_id: "e",
            schema_ref: "branch",
            schema_version: "1",
            payload: { matched: true },
            producer: { run_id: "r", node_id: "C", execution_id: "x" },
            target_binding_ref: "branch",
            sequence: 0,
            content_hash: "h",
            provenance: [],
            goal_spine_version: 1,
            created_at: 1,
            sensitivity: "public",
          },
        ],
        state_patch: {},
        evidence: [],
        effect_receipts: [],
      },
      state,
    );
    expect(activate).toEqual(["T"]);
    expect(skip).toContain("F");
    expect(state.producer_skipped).toContain("F");
  });

  it("two child entries invoke_agent + SubagentNode (R-20/R-25)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const tool = createInvokeAgentTool(svc);
    const dyn = await tool.execute(
      {
        child_agent_package_ref: pkgRef,
        goal,
        budget: { max_tool_calls: 1 },
      },
      {
        fs: {} as never,
        shell: {} as never,
        projectRoot: "/tmp",
        signal: new AbortController().signal,
        childRun: {
          svc,
          parent_run_id: run_id,
          parent_node_id: "model",
          parent_execution_id: "ex1",
          fencing_token: control.fencing_token,
          lineage_epoch: control.epoch,
          state_version: 0,
          tool_call_id: "tc-m1",
        },
      },
    );
    expect(dyn.detail).toMatchObject({ suspend: true });

    const { run_id: run2, control: c2 } = insertParentRun();
    const adapter = createSubagentNodeAdapter(svc);
    const goalEnv: DataEnvelope = {
      envelope_id: "ge",
      schema_ref: "goal",
      schema_version: "1",
      payload: goal,
      producer: { run_id: run2, node_id: "sub", execution_id: "ex-sub" },
      target_binding_ref: "goal",
      sequence: 0,
      content_hash: contentHash(goal),
      provenance: [],
      goal_spine_version: 1,
      created_at: now(),
      sensitivity: "internal",
    };
    const suspended = await adapter.execute(
      {
        run_id: run2,
        node_id: "sub",
        execution_id: "ex-sub",
        execution_plan_hash: "sha256:p",
        run_contract_version: "1",
        state_version: 0,
        lineage_epoch: c2.epoch,
        fencing_token: c2.fencing_token,
        capability_envelope: parentContract().capability_envelope,
        capability_envelope_hash: contentHash(
          parentContract().capability_envelope,
        ),
        budget: {},
        project_root: "/tmp",
        abort_signal: new AbortController().signal,
        goal_spine_version: 1,
        fs: {} as never,
        shell: {} as never,
        node_config: {
          child_agent_package_ref: pkgRef,
          goal_input_port: "goal",
          payload_input_ports: [],
          artifact_input_ports: [],
          delegated_scope_request: {},
          budget_request: { max_tool_calls: 1 },
          mode: "await",
        },
      },
      [goalEnv],
    );
    expect(suspended.status).toBe("suspended");
    await outbox.tick();
    expect(
      store.listActiveByParent(run_id).length +
        store.listActiveByParent(run2).length,
    ).toBeGreaterThan(0);
  });

  it("parent supersede fences child (R-34/R-42)", async () => {
    const { svc, store, outbox, lineage, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    lineage.onAfterSupersede = (input) =>
      onParentSupersede(svc.db, {
        old_run_id: input.old_run_id,
        new_owner_run_id: input.new_run_id,
      });
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex1",
      source_key: "tool_call:tc-fence",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 1 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    await outbox.tick();
    const new_run_id = newId();
    const r = lineage.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: control.epoch,
      old_run_id: run_id,
      new_run_id,
      new_run_contract: parentContract({ run_id: new_run_id }),
      new_execution_plan: {
        agent_package_version: pkgRef,
        loopspec_version: "1",
        run_contract_version: "1",
        system_prompt_snapshot_ref: "p",
        model_config_snapshot_ref: "m",
        entry_nodes: [],
        terminal_nodes: [],
        resolved_node_instances: [],
        resolved_node_types: [],
        resolved_schemas: {},
        resolved_capabilities: {},
        resolved_callable_agent_catalog: [],
        resolved_agent_invocation_policy:
          parentContract().agent_invocation_policy,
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
        plan_hash: "sha256:x",
      },
    });
    expect(r.ok).toBe(true);
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "late_archived",
    );
  });

  it("child capability cannot exceed parent (R-12)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const issuer = new PrincipalIssuer(db);
    const parent: CapabilityEnvelope = {
      version: 1,
      allow_tools: ["read"],
      deny_tools: ["bash"],
      fs_read: ["**/*"],
      fs_write: [],
      shell: "deny",
      network: "deny",
      secrets_access: "deny",
    };
    const p = issuer.issueIdempotent({
      child_run_id: "cr-r12",
      capability_hash: contentHash(parent),
      parent_envelope: parent,
      delegated_scope: {
        allow_tools: ["read", "bash", "write"],
        shell: "allow",
      },
      mode: "trusted_local",
      fencing_token: "ft",
      child_effect_fence_epoch: 0,
    });
    expect(p.capability_envelope.allow_tools).toEqual(["read"]);
    expect(p.capability_envelope.shell).toBe("deny");
    expect(p.capability_envelope.deny_tools).toContain("bash");
  });

  it("after_child_result block holds delivery (R-37)", async () => {
    const { svc, store, outbox, insertParentRun } = setupChildRunEnv();
    const events = new EventStore(svc.db);
    const blockHook: Hook = {
      name: "block_child",
      points: ["after_child_result"],
      mandatory: true,
      timeout_ms: 1000,
      async run(): Promise<HookDecision> {
        return { decision: "block", reason: "held", evidence: ["r37"] };
      },
    };
    const hooks = new HookPipeline([blockHook], events);
    const { run_id, control } = insertParentRun();
    const req: ChildRunRequest = {
      source: "dynamic_tool",
      parent_run_id: run_id,
      parent_node_id: "model",
      parent_execution_id: "ex-r37",
      source_key: "tool_call:tc-r37",
      child_agent_package_ref: pkgRef,
      goal,
      input_envelopes: [],
      artifact_refs: [],
      delegated_scope_request: {},
      budget_request: { max_tool_calls: 1 },
      mode: "await",
    };
    const out = await svc.invoke(req, {
      run_id,
      fencing_token: control.fencing_token,
      lineage_epoch: control.epoch,
      state_version: 0,
    });
    await outbox.tick();
    settleChildResultCas(svc.db, {
      invocation_id: out.invocation_id,
      terminal_status: "completed",
      result_envelope_ref: "env:ok",
      usage: {},
      owner_run_id: out.child_run_id,
    });
    await deliverToParent(
      { db: svc.db, store, hooks },
      { invocation_id: out.invocation_id, source: "dynamic_tool" },
    );
    expect(store.getResult(out.invocation_id)?.parent_delivery_status).toBe(
      "pending",
    );
    const held = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_event WHERE run_id=? AND type='child_delivery_held'`,
      )
      .get(run_id) as { n: number };
    expect(held.n).toBe(1);
    const obs = svc.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_event WHERE run_id=? AND type='tool_observation'`,
      )
      .get(run_id) as { n: number };
    expect(obs.n).toBe(0);
  });

  it("memory origin + old relevant prefer (AC-014/AC-016)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "T",
      goal: {
        goal_id: "g",
        task_id: "pending",
        goal_spine_version: 0,
        objective: "ship auth",
        constraints: [],
        definition_of_done: ["done"],
      },
    });
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify({
        goal_id: "g",
        task_id: t.task_id,
        goal_spine_version: 1,
        objective: "ship auth",
        constraints: [],
        definition_of_done: ["done"],
      }),
      t.task_id,
    );
    const semantic = new SemanticStore(db);
    const { semantic_id } = semantic.insert({
      scope: "task",
      task_id: t.task_id,
      statement: "use oauth",
      confidence: 0.9,
      origin_type: "episode",
      origin_ref: "ep-old",
      goal_spine_version: 1,
      provenance: [
        { origin_type: "episode", origin_ref: "ep-old", produced_at: 1 },
      ],
    });
    expect(semantic.get(semantic_id)?.origin_ref).toBe("ep-old");

    const episodic = new EpisodicStore(db);
    episodic.write({
      scope: "task",
      task_id: t.task_id,
      kind: "failure",
      summary: "oauth 401",
      salience: 0.95,
      goal_relevance: 0.95,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e1", produced_at: 1 },
      ],
    });
    for (let i = 0; i < 6; i++) {
      episodic.write({
        scope: "task",
        task_id: t.task_id,
        kind: "observation",
        summary: `noise-recent-${i}-` + "z".repeat(40),
        salience: 0.4,
        goal_relevance: 0.2,
        goal_spine_version: 2,
        provenance: [
          {
            origin_type: "run_event",
            origin_ref: `n${i}`,
            produced_at: 10 + i,
          },
        ],
      });
    }
    const builder = new MemoryContextBuilder(
      new GoalSpineProjector(db, ledger),
      episodic,
      { semantic },
    );
    const ctx = builder.build({ task_id: t.task_id, token_budget: 400 });
    expect(ctx.episodes.some((e) => e.episode.summary.includes("oauth"))).toBe(
      true,
    );
  });

  it("goal spine bump + successor supersede (AC-017)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const spine = new GoalSpineProjector(db, ledger);
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "T",
      goal: {
        goal_id: "g",
        task_id: "pending",
        goal_spine_version: 0,
        objective: "v1",
        constraints: [],
        definition_of_done: ["a"],
      },
    });
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify({
        goal_id: "g",
        task_id: t.task_id,
        goal_spine_version: 0,
        objective: "v1",
        constraints: [],
        definition_of_done: ["a"],
      }),
      t.task_id,
    );
    const v1 = spine.project(t.task_id);
    expect(v1.goal_spine_version).toBe(1);

    const lineage = new LineageManager(db);
    const oldRun = newId();
    const control = lineage.createLineage(oldRun);
    const baseContract = parentContract({
      run_id: oldRun,
      run_contract_id: `rc-${oldRun}`,
    });
    baseContract.goal_contract = {
      ...baseContract.goal_contract,
      task_id: t.task_id,
      goal_spine_version: v1.goal_spine_version,
      objective: "v1",
    };
    const plan: ExecutionPlan = {
      agent_package_version: baseContract.agent_package_version,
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
      resolved_agent_invocation_policy: baseContract.agent_invocation_policy,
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
    const ts = now();
    db.prepare(
      `INSERT INTO run_meta (
        run_id, lineage_id, status, run_contract, execution_plan,
        state_version, created_at, updated_at
      ) VALUES (?, ?, 'running', ?, ?, 0, ?, ?)`,
    ).run(
      oldRun,
      control.lineage_id,
      JSON.stringify(baseContract),
      JSON.stringify(plan),
      ts,
      ts,
    );

    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify({
        goal_id: "g",
        task_id: t.task_id,
        goal_spine_version: 0,
        objective: "v2",
        constraints: [],
        definition_of_done: ["a", "b"],
      }),
      t.task_id,
    );
    const v2 = spine.project(t.task_id);
    expect(v2.goal_spine_version).toBe(2);

    db.prepare(
      `UPDATE run_meta SET status = 'contract_stale' WHERE run_id = ?`,
    ).run(oldRun);
    const newRun = newId();
    const nextContract: RunContract = {
      ...baseContract,
      run_id: newRun,
      run_contract_id: `rc-${newRun}`,
      goal_contract: {
        ...baseContract.goal_contract,
        objective: "v2",
        goal_spine_version: v2.goal_spine_version,
        definition_of_done: ["a", "b"],
      },
    };
    const r = lineage.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: control.epoch,
      old_run_id: oldRun,
      new_run_id: newRun,
      new_run_contract: nextContract,
      new_execution_plan: plan,
    });
    expect(r.ok).toBe(true);
    const oldMeta = db
      .prepare(`SELECT status FROM run_meta WHERE run_id = ?`)
      .get(oldRun) as { status: string };
    expect(oldMeta.status).toBe("superseded");
    expect(lineage.get(control.lineage_id)!.owner_run_id).toBe(newRun);
    expect(nextContract.goal_contract.goal_spine_version).toBe(2);
  });
});
