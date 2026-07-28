import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LineageManager } from "../../src/kernel/lineage.js";
import { StateTransaction } from "../../src/kernel/state-transaction.js";
import type { ExecutionPlan, RunContract } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

const pkgRef = {
  package_id: "pkg",
  exact_version: "1.0.0",
  content_hash: "sha256:a",
};

const capability = {
  version: 1,
  allow_tools: [],
  fs_read: [],
  fs_write: [],
  shell: "deny" as const,
  network: "deny" as const,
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

function minimalContract(runId: string): RunContract {
  return {
    run_contract_id: `rc-${runId}`,
    run_id: runId,
    agent_package_version: pkgRef,
    model_config_snapshot_ref: "m1",
    goal_contract: {
      goal_id: "g1",
      task_id: "t1",
      goal_spine_version: 1,
      objective: "x",
      definition_of_done: [],
    },
    evidence_contract: {
      contract_id: "ec1",
      requirements: [],
      contract_hash: "sha256:e",
    },
    state_contract_ref: "sc",
    capability_envelope: capability,
    resource_budget: {},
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

function minimalPlan(): ExecutionPlan {
  return {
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

describe("LineageManager", () => {
  it("supersede upgrades epoch and fences old token (R-24/R-18)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const lm = new LineageManager(db);
    const control = lm.createLineage("r1");
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', ?, 'running', '{}', '{}', 5, 1, 1)`,
    ).run(control.lineage_id);

    const result = lm.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: 1,
      old_run_id: "r1",
      new_run_id: "r2",
      new_run_contract: minimalContract("r2"),
      new_execution_plan: minimalPlan(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.control.epoch).toBe(2);
    expect(result.control.owner_run_id).toBe("r2");
    expect(lm.verify(control.lineage_id, 1, control.fencing_token, "r1")).toBe(false);

    const oldMeta = db.prepare(`SELECT status, state_version FROM run_meta WHERE run_id='r1'`).get() as {
      status: string;
      state_version: number;
    };
    expect(oldMeta.status).toBe("superseded");
    const newMeta = db
      .prepare(`SELECT successor_of, state_version FROM run_meta WHERE run_id='r2'`)
      .get() as { successor_of: string; state_version: number };
    expect(newMeta.successor_of).toBe("r1");
    expect(newMeta.state_version).toBe(5);

    const fenced = new StateTransaction(db, {
      run_id: "r1",
      expected_state_version: 5,
      expected_lineage_epoch: 1,
      fencing_token: control.fencing_token,
    })
      .stageStatePatch("local.x", 1)
      .commitCas();
    expect(fenced).toEqual({ ok: false, reason: "fenced" });
  });

  it("concurrent supersede with same epoch conflicts (R-11)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const lm = new LineageManager(db);
    const control = lm.createLineage("r1");
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', ?, 'running', '{}', '{}', 0, 1, 1)`,
    ).run(control.lineage_id);

    const first = lm.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: 1,
      old_run_id: "r1",
      new_run_id: "r2",
      new_run_contract: minimalContract("r2"),
      new_execution_plan: minimalPlan(),
    });
    expect(first.ok).toBe(true);
    const second = lm.supersede({
      lineage_id: control.lineage_id,
      expected_epoch: 1,
      old_run_id: "r1",
      new_run_id: "r3",
      new_run_contract: minimalContract("r3"),
      new_execution_plan: minimalPlan(),
    });
    expect(second).toEqual({ ok: false, reason: "epoch_conflict" });
  });
});
