import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopSpec } from "@xinhuo/contracts";
import { CoreFacade } from "../../src/facade.js";
import { createFakeModel, createFakeStreamFn } from "../agent/fake-model.js";

/**
 * D2 long-task / noise evaluation (lightweight, runs in CI).
 * A large noisy goal must still converge to a terminal state within budget
 * (no runaway loop, context膨胀 controlled by the assembler's trimming).
 */
function facadeWithScript(turns: number) {
  const root = mkdtempSync(join(tmpdir(), "xh-eval-"));
  const script = Array.from({ length: turns }, (_, i) => ({
    kind: "assistant" as const,
    text: `step ${i}`,
    stopReason: (i === turns - 1 ? "stop" : "stop") as const,
  }));
  return CoreFacade.create({
    projectRoot: root,
    dbPath: ":memory:",
    model: createFakeModel(),
    stream_fn: createFakeStreamFn(script),
  });
}

function modelSpec(): LoopSpec {
  return {
    loopspec_id: "ls-eval",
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

describe("long-task eval", () => {
  it("converges to terminal with long noisy goal", async () => {
    const core = facadeWithScript(1);
    const noise = "lorem ipsum ".repeat(4000); // ~large context
    const { run_id } = await core.startDraftRun({
      spec: modelSpec(),
      model: { endpoint_id: "fake", model_id: "fake-model" },
      input_fixture: { goal: `refactor auth module. ${noise}` },
    });
    await core.awaitStart(run_id);
    const status = core.getRun(run_id).meta.status;
    expect(["completed", "failed"]).toContain(status);
    // convergence: terminal reached, event count bounded (no runaway)
    expect(core.listEvents(run_id).length).toBeLessThan(200);
  });
});
