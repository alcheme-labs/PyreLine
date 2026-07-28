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
import { AgentPackageRegistry } from "../../src/package/registry.js";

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

function validSpec(version: string): LoopSpec {
  return {
    loopspec_id: "ls1",
    version,
    status: "draft",
    input_schema: { goal: {} },
    output_schema: {},
    state_schema: { run: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [],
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

describe("AgentPackageRegistry", () => {
  it("keeps v1 snapshot after v2 publish; getByHash exact (R-17)", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const pub = new AgentPackagePublisher(
      db,
      types,
      new DefaultPackageTestRunner(types),
    );
    const reg = new AgentPackageRegistry(db);

    const d1 = pub.saveDraft({ package_id: "pkg.r", spec: validSpec("1") });
    const r1 = pub.publish({
      draft_id: d1.draft_id,
      expected_draft_version: d1.draft_version,
      system_prompt_ref: "p1",
      invocation_manifest: {},
      node_type_versions: [
        { type_id: "model.completion", contract_version: "1" },
      ],
      tool_catalog_version: "tc-1",
      capability_ceiling: ceiling,
      model_capability_policy: {},
      recall_policy_defaults: {},
      budget_defaults: {},
      required_test_suite_ref: "empty",
      published_by: "t",
    });

    const d2 = pub.saveDraft({ package_id: "pkg.r", spec: validSpec("2") });
    const r2 = pub.publish({
      draft_id: d2.draft_id,
      expected_draft_version: d2.draft_version,
      system_prompt_ref: "p2",
      invocation_manifest: {},
      node_type_versions: [
        { type_id: "model.completion", contract_version: "1" },
      ],
      tool_catalog_version: "tc-1",
      capability_ceiling: ceiling,
      model_capability_policy: { upgraded: true },
      recall_policy_defaults: {},
      budget_defaults: {},
      required_test_suite_ref: "empty",
      published_by: "t",
    });

    const v1 = reg.get("pkg.r", r1.package_version);
    const v2 = reg.get("pkg.r", r2.package_version);
    expect(v1?.system_prompt_snapshot_ref).toBe("p1");
    expect(v2?.system_prompt_snapshot_ref).toBe("p2");
    expect(v1?.package_content_hash).toBe(r1.package_content_hash);

    const byHash = reg.getByHash("pkg.r", r1.package_content_hash);
    expect(byHash?.package_version).toBe(r1.package_version);

    const snap = reg.getLoopSpecSnapshot("pkg.r", r1.package_version);
    expect(snap?.version).toBe("1");

    const listed = reg.list("pkg.r");
    expect(listed).toHaveLength(2);
    expect(listed.map((x) => x.exact_version)).toEqual([
      r1.package_version,
      r2.package_version,
    ]);
  });
});
