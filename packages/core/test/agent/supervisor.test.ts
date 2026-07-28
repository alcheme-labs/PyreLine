import { describe, expect, it } from "vitest";
import { scoreTaskScale } from "../../src/agent/nodes/scale-node.js";
import { createClarifyNodeAdapter } from "../../src/agent/nodes/clarify-node.js";
import type { NodeExecutionContext } from "../../src/agent/model-node.js";

function ctx(config: Record<string, unknown> = {}): NodeExecutionContext {
  return {
    run_id: "r1",
    node_id: "clarify",
    execution_id: "e1",
    execution_plan_hash: "h",
    run_contract_version: "1",
    state_version: 0,
    lineage_epoch: 0,
    fencing_token: "f",
    capability_envelope: {
      allow_tools: [],
      deny_tools: [],
      max_parallel_tools: 1,
      network: "deny",
      fs_write: "deny",
    },
    capability_envelope_hash: "c",
    budget: {},
    project_root: ".",
    abort_signal: new AbortController().signal,
    goal_spine_version: 0,
    fs: {} as NodeExecutionContext["fs"],
    shell: {} as NodeExecutionContext["shell"],
    node_config: config,
  };
}

describe("supervisor scale", () => {
  it("scores short task low", () => {
    expect(scoreTaskScale("fix typo")).toBeLessThan(0.6);
  });

  it("scores multi-step task high", () => {
    expect(
      scoreTaskScale(
        "先设计架构，然后重构 auth 模块，其次迁移数据库，端到端验证。涉及 a.ts b.ts c.ts",
      ),
    ).toBeGreaterThanOrEqual(0.6);
  });
});

describe("supervisor clarify", () => {
  it("ready when objective present", async () => {
    const adapter = createClarifyNodeAdapter();
    const result = await adapter.execute(ctx(), [
      {
        envelope_id: "1",
        schema_ref: "goal_contract",
        schema_version: "1",
        payload: { objective: "do thing", text: "do thing" },
        producer: { run_id: "r1", node_id: "x", execution_id: "e1" },
        target_binding_ref: "goal",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 0,
        created_at: 0,
        sensitivity: "internal",
      },
    ]);
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      const branch = result.outputs[0]?.payload as { matched: boolean };
      expect(branch.matched).toBe(true);
    }
  });

  it("need_input when objective missing", async () => {
    const adapter = createClarifyNodeAdapter();
    const result = await adapter.execute(
      ctx({ slots: [{ key: "objective", required: true }], on_missing: "ask" }),
      [
        {
          envelope_id: "1",
          schema_ref: "goal_contract",
          schema_version: "1",
          payload: {},
          producer: { run_id: "r1", node_id: "x", execution_id: "e1" },
          target_binding_ref: "goal",
          sequence: 0,
          content_hash: "h",
          provenance: [],
          goal_spine_version: 0,
          created_at: 0,
          sensitivity: "internal",
        },
      ],
    );
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      const branch = result.outputs[0]?.payload as { matched: boolean };
      expect(branch.matched).toBe(false);
    }
  });

  it("ask_hint lands on goal envelope and changes content_hash", async () => {
    const adapter = createClarifyNodeAdapter();
    const baseCfg = {
      slots: [{ key: "objective", required: true }],
      on_missing: "ask" as const,
    };
    const emptyGoal = [
      {
        envelope_id: "1",
        schema_ref: "goal_contract",
        schema_version: "1",
        payload: {},
        producer: { run_id: "r1", node_id: "x", execution_id: "e1" },
        target_binding_ref: "goal",
        sequence: 0,
        content_hash: "h",
        provenance: [] as [],
        goal_spine_version: 0,
        created_at: 0,
        sensitivity: "internal" as const,
      },
    ];
    const a = await adapter.execute(ctx(baseCfg), emptyGoal);
    const b = await adapter.execute(
      ctx({ ...baseCfg, ask_hint: "Prefer options" }),
      emptyGoal,
    );
    expect(a.status).toBe("completed");
    expect(b.status).toBe("completed");
    if (a.status !== "completed" || b.status !== "completed") return;
    const ga = a.outputs[1]!;
    const gb = b.outputs[1]!;
    expect((gb.payload as { ask_hint?: string }).ask_hint).toBe(
      "Prefer options",
    );
    expect(ga.content_hash).not.toBe(gb.content_hash);
  });
});
