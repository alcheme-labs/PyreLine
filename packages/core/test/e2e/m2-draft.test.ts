import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopSpec } from "@xinhuo/contracts";
import { CoreFacade } from "../../src/facade.js";
import { createFakeModel, createFakeStreamFn } from "../agent/fake-model.js";

function facade() {
  const root = mkdtempSync(join(tmpdir(), "xh-m2-"));
  return CoreFacade.create({
    projectRoot: root,
    dbPath: ":memory:",
    model: createFakeModel(),
    stream_fn: createFakeStreamFn([
      { kind: "assistant", text: "done", stopReason: "stop" },
    ]),
  });
}

function modelSpec(): LoopSpec {
  return {
    loopspec_id: "ls-model",
    version: "1",
    status: "draft",
    input_schema: { goal: {} },
    output_schema: { completion_proposal: {} },
    state_schema: { run: {} },
    nodes: [
      {
        node_id: "m",
        type_ref: { type_id: "model.tool_loop", contract_version: "1" },
        config: {},
        policy_overrides: { recovery: "human_confirm" },
      },
    ],
    edges: [],
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
  };
}

function conditionSpec(): LoopSpec {
  return {
    loopspec_id: "ls-cond",
    version: "1",
    status: "draft",
    input_schema: { value: {} },
    output_schema: { branch: {} },
    state_schema: {},
    nodes: [
      {
        node_id: "c",
        type_ref: { type_id: "condition", contract_version: "1" },
        config: { expression: { op: "exists", path: "text" } },
        policy_overrides: {},
      },
    ],
    edges: [],
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
  };
}

function approvalSpec(): LoopSpec {
  return {
    loopspec_id: "ls-approval",
    version: "1",
    status: "draft",
    input_schema: { approval: {} },
    output_schema: { decision: {} },
    state_schema: {},
    nodes: [
      {
        node_id: "a",
        type_ref: { type_id: "human_approval", contract_version: "1" },
        config: {},
        policy_overrides: { recovery: "human_confirm" },
      },
    ],
    edges: [],
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
  };
}

describe("M2-A3 validateLoopSpec", () => {
  it("valid spec -> no issues", () => {
    const core = facade();
    expect(core.validateLoopSpec(conditionSpec())).toEqual([]);
  });

  it("missing required input -> issue", () => {
    const core = facade();
    const bad = conditionSpec();
    bad.input_schema = {}; // drop `value` source
    const issues = core.validateLoopSpec(bad);
    expect(issues.some((i) => i.code === "missing_required_input")).toBe(true);
  });
});

describe("M2-B1 startDraftRun does not touch ledger", () => {
  it("draft run completes, no real task transitioned", async () => {
    const core = facade();
    const project = core.createProject({ root_path: core.projectRoot, name: "p" });
    const before = core.listTasks(project.project_id).length;

    const { run_id } = await core.startDraftRun({
      spec: modelSpec(),
      model: { endpoint_id: "fake", model_id: "fake-model" },
    });
    await core.awaitStart(run_id);

    const after = core.listTasks(project.project_id).length;
    expect(after).toBe(before); // no new ledger task
    expect(core.getRun(run_id).meta.status).toBe("completed");
  });
});

describe("M2-B3 runSingleNode", () => {
  it("condition node with mock input yields branch envelope", async () => {
    const core = facade();
    const res = await core.runSingleNode({
      spec: conditionSpec(),
      node_id: "c",
      mock_inputs: { value: { text: "hi" } },
      model: { endpoint_id: "fake", model_id: "fake-model" },
    });
    expect(res.status).toBe("completed");
    expect(res.outputs.length).toBe(1);
    expect((res.outputs[0] as { payload: { matched: boolean } }).payload).toEqual(
      { matched: true },
    );
  });

  it("human_approval node suspends (breakpoint)", async () => {
    const core = facade();
    const res = await core.runSingleNode({
      spec: approvalSpec(),
      node_id: "a",
      mock_inputs: { approval: { proposal_hash: "sha256:x" } },
      model: { endpoint_id: "fake", model_id: "fake-model" },
    });
    expect(res.status).toBe("suspended");
  });
});

describe("M2-D3 switchEndpoint mid-run", () => {
  it("suspends on approval, switches endpoint, resumes to completed", async () => {
    const core = facade();
    const { run_id } = await core.startDraftRun({
      spec: approvalSpec(),
      model: { endpoint_id: "fake", model_id: "fake-model" },
    });
    await core.awaitStart(run_id);

    expect(core.getRun(run_id).meta.status).toBe("suspended");
    const pending = core.listPendingApprovals();
    expect(pending.length).toBe(1);
    const v1 = core.getRun(run_id).meta.state_version;

    const dec = core.decideApproval(pending[0].approval_id, "approved");
    expect(dec.ok).toBe(true);

    await core.switchEndpoint(run_id, {
      endpoint_id: "other",
      model_id: "m2",
    });

    const after = core.getRun(run_id).meta;
    expect(after.status).toBe("completed");
    expect(after.state_version).toBeGreaterThanOrEqual(v1);
    const contract = JSON.parse(
      core.db
        .prepare(`SELECT run_contract FROM run_meta WHERE run_id = ?`)
        .get(run_id).run_contract,
    );
    expect(contract.model_config_snapshot_ref).toBe("other:m2");
  });
});

describe("M2-C3 recallCausal policy gate", () => {
  it("disabled policy returns nothing; enabled returns confirmed with reason", () => {
    const core = facade();
    const exp = core.causal.put({
      scope: "task",
      scope_ref: "t1",
      state_digest: "node:x",
      action: "tool:read",
      outcome: "success",
      confidence: 0.9,
      confirmed: true,
      source_run_id: "r1",
    });
    expect(
      core.recallCausal("t1", {
        enabled: false,
        weight: 1,
        min_confidence: 0.5,
        scopes: ["task"],
      }),
    ).toEqual([]);
    const hit = core.recallCausal("t1", {
      enabled: true,
      weight: 2,
      min_confidence: 0.5,
      scopes: ["task"],
    });
    expect(hit).toHaveLength(1);
    expect(hit[0].experience.experience_id).toBe(exp.experience_id);
    expect(hit[0].selection_reason.startsWith("causal:task")).toBe(true);
  });
});

describe("M2-B4 diffLoopSpec", () => {
  it("detects node add/remove/config change, ignores position", () => {
    const core = facade();
    const a = conditionSpec();
    const b = conditionSpec();
    b.nodes[0].position = { x: 500, y: 500 };
    expect(core.diffLoopSpec(a, b)).toEqual({
      nodes: { added: [], removed: [], changed: [] },
      edges: { added: [], removed: [], changed: [] },
      config: [],
    });

    const c = conditionSpec();
    c.nodes[0].config = { expression: { op: "exists", path: "other" } };
    const d = core.diffLoopSpec(a, c);
    expect(d.nodes.changed).toEqual(["c"]);
    expect(d.config.length).toBe(1);
    expect(d.config[0].path).toBe("config.expression");
  });
});
