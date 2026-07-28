import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapabilityEnvelope, LoopSpec } from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { DefaultPackageTestRunner } from "../../src/package/package-test-runner.js";
import { AgentPackagePublisher } from "../../src/package/publisher.js";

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

function validSpec(cases: LoopSpec["test_cases"] = []): LoopSpec {
  return {
    loopspec_id: "ls1",
    version: "1",
    status: "draft",
    input_schema: { goal: {} },
    output_schema: {},
    state_schema: { run: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: cases,
    nodes: [
      {
        node_id: "n1",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
    ],
    edges: [],
  };
}

describe("DefaultPackageTestRunner + publish gate", () => {
  it("failing suite blocks publish (R-21)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const runner = new DefaultPackageTestRunner(types);
    const pub = new AgentPackagePublisher(db, types, runner);

    const spec = validSpec([
      { name: "want_fail", suite_ref: "gate", expect: "compile_fail" },
    ]);
    // validSpec compiles ok → compile_fail expectation fails suite
    const d = pub.saveDraft({ package_id: "pkg.t", spec });
    expect(() =>
      pub.publish({
        draft_id: d.draft_id,
        expected_draft_version: d.draft_version,
        system_prompt_ref: "p",
        invocation_manifest: {},
        node_type_versions: [
          { type_id: "model.completion", contract_version: "1" },
        ],
        tool_catalog_version: "tc-1",
        capability_ceiling: ceiling,
        model_capability_policy: {},
        recall_policy_defaults: {},
        budget_defaults: {},
        required_test_suite_ref: "gate",
        published_by: "t",
      }),
    ).toThrow(/package test failed/);
    const count = db.prepare(`SELECT COUNT(*) AS c FROM agent_package`).get() as {
      c: number;
    };
    expect(count.c).toBe(0);
  });

  it("passing suite allows publish", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const runner = new DefaultPackageTestRunner(types);
    const pub = new AgentPackagePublisher(db, types, runner);

    const spec = validSpec([
      { name: "ok", suite_ref: "gate", expect: "compile_ok" },
    ]);
    const d = pub.saveDraft({ package_id: "pkg.t", spec });
    const r = pub.publish({
      draft_id: d.draft_id,
      expected_draft_version: d.draft_version,
      system_prompt_ref: "p",
      invocation_manifest: {},
      node_type_versions: [
        { type_id: "model.completion", contract_version: "1" },
      ],
      tool_catalog_version: "tc-1",
      capability_ceiling: ceiling,
      model_capability_policy: {},
      recall_policy_defaults: {},
      budget_defaults: {},
      required_test_suite_ref: "gate",
      published_by: "t",
    });
    expect(r.package_version).toBe("1.0.0");
    const count = db.prepare(`SELECT COUNT(*) AS c FROM agent_package`).get() as {
      c: number;
    };
    expect(count.c).toBe(1);
  });
});
