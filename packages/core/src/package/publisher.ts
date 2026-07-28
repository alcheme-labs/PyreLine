import type Database from "better-sqlite3";
import type {
  AgentPackageContract,
  CapabilityEnvelope,
  LoopSpec,
  ResourceBudget,
} from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { newId, now } from "../kernel/ids.js";
import type { NodeTypeRegistry } from "../compiler/node-type-registry.js";
import { validateCapabilityAndEffects } from "../compiler/validate-capability.js";
import { validateControlFlow } from "../compiler/validate-control.js";
import { validatePortSchemas } from "../compiler/validate-schema.js";
import { validateStateAccess } from "../compiler/validate-state.js";
import { validateSubagentNodes } from "../compiler/validate-subagent.js";
import type { PackageTestRunner } from "./package-test-runner.js";
import { runSelfCheck } from "./loop-selfcheck.js";

export interface PublishAgentPackageCommand {
  draft_id: string;
  expected_draft_version: number;
  system_prompt_ref: string;
  invocation_manifest: Record<string, unknown>;
  node_type_versions: Array<{ type_id: string; contract_version: string }>;
  tool_catalog_version: string;
  capability_ceiling: CapabilityEnvelope;
  model_capability_policy: Record<string, unknown>;
  recall_policy_defaults: Record<string, unknown>;
  budget_defaults: ResourceBudget;
  required_test_suite_ref: string;
  published_by: string;
}

export interface PublishAgentPackageResult {
  package_id: string;
  package_version: string;
  package_content_hash: string;
  validation_report_ref: string;
  test_report_ref: string;
  published_at: number;
  published_by: string;
  registry_revision: number;
}

function nextPackageVersion(db: Database.Database, package_id: string): string {
  const row = db
    .prepare(
      `SELECT package_version FROM agent_package WHERE package_id = ? ORDER BY registry_revision DESC LIMIT 1`,
    )
    .get(package_id) as { package_version: string } | undefined;
  if (!row) return "1.0.0";
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(row.package_version);
  if (!m) return `${row.package_version}.1`;
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

function nextRevision(db: Database.Database, package_id: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(registry_revision), 0) AS r FROM agent_package WHERE package_id = ?`,
    )
    .get(package_id) as { r: number };
  return Number(row.r) + 1;
}

export class AgentPackagePublisher {
  constructor(
    private readonly db: Database.Database,
    private readonly types: NodeTypeRegistry,
    private readonly tests: PackageTestRunner,
  ) {}

  saveDraft(input: {
    package_id: string;
    spec: LoopSpec;
  }): { draft_id: string; draft_version: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(draft_version), 0) AS v FROM agent_package_draft WHERE package_id = ?`,
      )
      .get(input.package_id) as { v: number };
    const draft_version = Number(row.v) + 1;
    const draft_id = newId();
    this.db
      .prepare(
        `INSERT INTO agent_package_draft (draft_id, package_id, draft_version, loopspec_json, meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        draft_id,
        input.package_id,
        draft_version,
        JSON.stringify(input.spec),
        JSON.stringify({}),
        now(),
      );
    return { draft_id, draft_version };
  }

  publish(cmd: PublishAgentPackageCommand): PublishAgentPackageResult {
    const run = this.db.transaction(() => {
      const draft = this.db
        .prepare(
          `SELECT * FROM agent_package_draft WHERE draft_id = ?`,
        )
        .get(cmd.draft_id) as
        | {
            draft_id: string;
            package_id: string;
            draft_version: number;
            loopspec_json: string;
          }
        | undefined;
      if (!draft) {
        throw new Error(`draft not found: ${cmd.draft_id}`);
      }
      if (draft.draft_version !== cmd.expected_draft_version) {
        throw new Error(
          `draft version conflict: expected ${cmd.expected_draft_version} got ${draft.draft_version}`,
        );
      }

      const spec = JSON.parse(draft.loopspec_json) as LoopSpec;
      const issues = [
        ...validatePortSchemas(spec, this.types),
        ...validateControlFlow(spec),
        ...validateStateAccess(spec, this.types),
        ...validateCapabilityAndEffects(
          spec,
          this.types,
          cmd.capability_ceiling,
        ),
        ...validateSubagentNodes(spec, []),
      ];
      const validation_report = { issues };
      if (issues.length > 0) {
        throw new Error(
          `validation failed: ${issues
            .map((i) => `${i.code}${i.message ? ` (${i.message})` : ""}`)
            .join("; ")}`,
        );
      }

      const test_report = this.tests.run(spec, cmd.required_test_suite_ref);
      if (!test_report.passed) {
        throw new Error(`package test failed: ${cmd.required_test_suite_ref}`);
      }

      const budgetCap =
        typeof cmd.budget_defaults?.max_tool_calls === "number"
          ? cmd.budget_defaults.max_tool_calls
          : 50;
      const selfCheck = runSelfCheck(spec, this.types, {
        suite_ref: cmd.required_test_suite_ref,
        ceiling_tool_calls: Math.max(50, budgetCap),
      });
      if (!selfCheck.passed) {
        const codes = selfCheck.loop_heuristics
          .filter((h) => h.severity === "critical")
          .map((h) => h.code);
        throw new Error(
          `self-check failed: ${
            selfCheck.budget_simulation.over_ceiling ? "over_ceiling," : ""
          }${codes.join(",")}`,
        );
      }

      const nodeTypeSnapshots = cmd.node_type_versions.map((v) => {
        const t = this.types.get(v.type_id, v.contract_version);
        if (!t) {
          throw new Error(`unknown node type ${v.type_id}@${v.contract_version}`);
        }
        return t;
      });

      const package_content_hash = contentHash({
        loopspec: spec,
        system_prompt_ref: cmd.system_prompt_ref,
        node_types: nodeTypeSnapshots,
        tool_catalog_version: cmd.tool_catalog_version,
        capability_ceiling: cmd.capability_ceiling,
        model_capability_policy: cmd.model_capability_policy,
        recall_policy_defaults: cmd.recall_policy_defaults,
        budget_defaults: cmd.budget_defaults,
        invocation_manifest: cmd.invocation_manifest,
      });

      const package_version = nextPackageVersion(this.db, draft.package_id);
      const registry_revision = nextRevision(this.db, draft.package_id);
      const published_at = now();

      const contract: AgentPackageContract = {
        package_id: draft.package_id,
        package_version,
        invocation_manifest: cmd.invocation_manifest,
        loopspec_version: spec.version,
        system_prompt_snapshot_ref: cmd.system_prompt_ref,
        node_type_allowlist: cmd.node_type_versions.map(
          (v) => `${v.type_id}@${v.contract_version}`,
        ),
        tool_catalog_version: cmd.tool_catalog_version,
        capability_ceiling: cmd.capability_ceiling,
        agent_invocation_defaults: {},
        model_capability_policy: cmd.model_capability_policy,
        recall_policy_defaults: cmd.recall_policy_defaults,
        budget_defaults: cmd.budget_defaults,
        input_schema: spec.input_schema,
        output_schema: spec.output_schema,
        evidence_schema: {},
        package_content_hash,
      };

      const validation_report_ref = `validation:${package_content_hash}`;
      const test_report_ref = `test:${test_report.suite_ref}:${package_content_hash}`;

      try {
        this.db
          .prepare(
            `INSERT INTO agent_package (
              package_id, package_version, content_hash, contract_json, loopspec_json,
              system_prompt_ref, validation_report_json, test_report_json,
              published_at, published_by, registry_revision
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            draft.package_id,
            package_version,
            package_content_hash,
            JSON.stringify(contract),
            draft.loopspec_json,
            cmd.system_prompt_ref,
            JSON.stringify(validation_report),
            JSON.stringify(test_report),
            published_at,
            cmd.published_by,
            registry_revision,
          );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("UNIQUE") || msg.includes("PRIMARY")) {
          throw new Error(`package version conflict: ${draft.package_id}@${package_version}`);
        }
        throw e;
      }

      return {
        package_id: draft.package_id,
        package_version,
        package_content_hash,
        validation_report_ref,
        test_report_ref,
        published_at,
        published_by: cmd.published_by,
        registry_revision,
      } satisfies PublishAgentPackageResult;
    });

    return run();
  }
}
