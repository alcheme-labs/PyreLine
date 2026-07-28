import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapabilityEnvelope, LoopSpec } from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import {
  AgentPackagePublisher,
  type PublishAgentPackageCommand,
} from "../../src/package/publisher.js";
import type { PackageTestRunner } from "../../src/package/package-test-runner.js";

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

function validSpec(): LoopSpec {
  return {
    loopspec_id: "ls1",
    version: "1",
    status: "draft",
    input_schema: { goal: {} },
    output_schema: { result: {} },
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

function baseCmd(
  over: Partial<PublishAgentPackageCommand> &
    Pick<PublishAgentPackageCommand, "draft_id" | "expected_draft_version">,
): PublishAgentPackageCommand {
  return {
    system_prompt_ref: "prompt_v1",
    invocation_manifest: {},
    node_type_versions: [{ type_id: "model.completion", contract_version: "1" }],
    tool_catalog_version: "tc-1",
    capability_ceiling: ceiling,
    model_capability_policy: {},
    recall_policy_defaults: {},
    budget_defaults: { max_tokens: 100 },
    required_test_suite_ref: "suite_ok",
    published_by: "tester",
    ...over,
  };
}

describe("AgentPackagePublisher", () => {
  it("does not publish when validation fails", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const stub: PackageTestRunner = {
      run: () => ({ suite_ref: "s", passed: true, results: [] }),
    };
    const pub = new AgentPackagePublisher(db, types, stub);
    const bad: LoopSpec = {
      ...validSpec(),
      nodes: [
        {
          node_id: "n1",
          type_ref: { type_id: "tool", contract_version: "1" },
          config: {},
          policy_overrides: {},
        },
      ],
      input_schema: {},
    };
    const d = pub.saveDraft({ package_id: "pkg.a", spec: bad });
    expect(() =>
      pub.publish(baseCmd({ draft_id: d.draft_id, expected_draft_version: d.draft_version })),
    ).toThrow(/validation failed/);
    const count = db.prepare(`SELECT COUNT(*) AS c FROM agent_package`).get() as {
      c: number;
    };
    expect(count.c).toBe(0);
  });

  it("content_hash includes loopspec; duplicate version conflicts", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const types = new NodeTypeRegistry();
    registerBuiltinNodeTypes(types);
    const stub: PackageTestRunner = {
      run: () => ({ suite_ref: "s", passed: true, results: [] }),
    };
    const pub = new AgentPackagePublisher(db, types, stub);

    const d1 = pub.saveDraft({ package_id: "pkg.a", spec: validSpec() });
    const r1 = pub.publish(
      baseCmd({ draft_id: d1.draft_id, expected_draft_version: d1.draft_version }),
    );
    expect(r1.package_content_hash).toMatch(/^sha256:/);

    const spec2 = validSpec();
    spec2.version = "2";
    const d2 = pub.saveDraft({ package_id: "pkg.a", spec: spec2 });
    const r2 = pub.publish(
      baseCmd({ draft_id: d2.draft_id, expected_draft_version: d2.draft_version }),
    );
    expect(r2.package_content_hash).not.toBe(r1.package_content_hash);
    expect(r2.package_version).not.toBe(r1.package_version);

    // force same version insert conflict
    expect(() => {
      db.prepare(
        `INSERT INTO agent_package (
          package_id, package_version, content_hash, contract_json, loopspec_json,
          system_prompt_ref, validation_report_json, test_report_json,
          published_at, published_by, registry_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        r1.package_id,
        r1.package_version,
        "sha256:other",
        "{}",
        "{}",
        "p",
        "{}",
        "{}",
        Date.now(),
        "x",
        99,
      );
    }).toThrow();
  });
});
