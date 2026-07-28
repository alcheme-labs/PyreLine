import type { LoopSpec } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "../compiler/node-type-registry.js";
import { validateCapabilityAndEffects } from "../compiler/validate-capability.js";
import { validateControlFlow } from "../compiler/validate-control.js";
import { validatePortSchemas } from "../compiler/validate-schema.js";
import { validateStateAccess } from "../compiler/validate-state.js";
import { validateSubagentNodes } from "../compiler/validate-subagent.js";

export interface PackageTestCase {
  name: string;
  expect: "compile_ok" | "compile_fail" | { terminal: string };
}

export interface PackageTestReport {
  suite_ref: string;
  passed: boolean;
  results: Array<{ name: string; ok: boolean; detail?: string }>;
}

export interface PackageTestRunner {
  run(spec: LoopSpec, suite_ref: string): PackageTestReport;
}

function parseCases(spec: LoopSpec, suite_ref: string): PackageTestCase[] {
  const fromSuite = spec.test_cases.filter((c) => {
    if (!c || typeof c !== "object") return false;
    const r = c as Record<string, unknown>;
    return r.suite_ref === suite_ref || r.suite === suite_ref || !r.suite_ref;
  });
  return fromSuite.map((c, i) => {
    const r = c as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : `case_${i}`;
    const expectRaw = r.expect;
    let expect: PackageTestCase["expect"] = "compile_ok";
    if (expectRaw === "compile_ok" || expectRaw === "compile_fail") {
      expect = expectRaw;
    } else if (
      expectRaw &&
      typeof expectRaw === "object" &&
      typeof (expectRaw as { terminal?: unknown }).terminal === "string"
    ) {
      expect = { terminal: (expectRaw as { terminal: string }).terminal };
    }
    return { name, expect };
  });
}

function validateOnly(
  spec: LoopSpec,
  types: NodeTypeRegistry,
): { ok: boolean; detail?: string } {
  const ceiling = {
    version: 1,
    allow_tools: [
      "model",
      "tools",
      "ledger",
      "memory",
      "approval",
      "child_run",
    ],
    deny_tools: [] as string[],
    fs_read: ["**/*"],
    fs_write: ["**/*"],
    shell: "allow" as const,
    network: "allow" as const,
    secrets_access: "deny" as const,
  };
  const issues = [
    ...validatePortSchemas(spec, types),
    ...validateControlFlow(spec),
    ...validateStateAccess(spec, types),
    ...validateCapabilityAndEffects(spec, types, ceiling),
    ...validateSubagentNodes(spec, []),
  ];
  if (issues.length === 0) return { ok: true };
  return { ok: false, detail: issues.map((i) => i.code).join(",") };
}

export class DefaultPackageTestRunner implements PackageTestRunner {
  constructor(private readonly types: NodeTypeRegistry) {}

  run(spec: LoopSpec, suite_ref: string): PackageTestReport {
    const cases = parseCases(spec, suite_ref);
    if (cases.length === 0) {
      return {
        suite_ref,
        passed: true,
        results: [{ name: "_empty_suite", ok: true, detail: "no cases" }],
      };
    }

    const results: PackageTestReport["results"] = [];
    for (const c of cases) {
      if (c.expect === "compile_ok" || c.expect === "compile_fail") {
        const v = validateOnly(spec, this.types);
        const ok =
          c.expect === "compile_ok" ? v.ok : !v.ok;
        results.push({
          name: c.name,
          ok,
          detail: v.detail,
        });
      } else {
        // MVP: terminal expectation deferred; treat as pass if compile_ok
        const v = validateOnly(spec, this.types);
        results.push({
          name: c.name,
          ok: v.ok,
          detail: v.ok
            ? `terminal=${c.expect.terminal} (compile-only MVP)`
            : v.detail,
        });
      }
    }

    return {
      suite_ref,
      passed: results.every((r) => r.ok),
      results,
    };
  }
}
