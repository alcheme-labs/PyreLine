import type { CapabilityEnvelope, LoopSpec } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "./node-type-registry.js";
import type { ValidationIssue } from "./validate-schema.js";

const RECOVERY = new Set(["human_confirm", "compensate", "mark_unrecoverable"]);

/** Built-in node capability tokens used by main-loop / canvas publish. */
export const BUILTIN_NODE_CAPABILITY_TOKENS = [
  "model",
  "tools",
  "ledger",
  "memory",
  "approval",
  "child_run",
] as const;

/**
 * Ceiling that grants every capability required by nodes in `spec`
 * (plus baseline local FS read). Used by「另存为 Agent」so main-loop
 * graphs with ledger/memory/approval don't fail capability_exceeded.
 */
export function capabilityCeilingForSpec(
  spec: LoopSpec,
  types: NodeTypeRegistry,
): CapabilityEnvelope {
  const allow = new Set<string>(["read"]);
  for (const tok of BUILTIN_NODE_CAPABILITY_TOKENS) allow.add(tok);
  for (const n of spec.nodes) {
    const t = types.get(n.type_ref.type_id, n.type_ref.contract_version);
    if (!t) continue;
    for (const req of t.capability_requirements) allow.add(req);
  }
  return {
    version: 1,
    allow_tools: [...allow],
    deny_tools: [],
    fs_read: ["**/*"],
    fs_write: ["**/*"],
    shell: "ask",
    network: "deny",
    secrets_access: "deny",
  };
}

/** Compile-time: requirement tokens ⊆ ceiling.allow_tools (capability tag allowlist). */
function grants(ceiling: CapabilityEnvelope, req: string): boolean {
  if (ceiling.allow_tools.includes(req)) return true;
  if (req === "shell" && ceiling.shell !== "deny") return true;
  if (req === "network" && ceiling.network !== "deny") return true;
  if (req === "fs_read" && ceiling.fs_read.length > 0) return true;
  if (req === "fs_write" && ceiling.fs_write.length > 0) return true;
  if (
    (req === "secrets" || req === "secrets_access") &&
    ceiling.secrets_access !== "deny"
  ) {
    return true;
  }
  return false;
}

function hasRecoveryDeclaration(
  policy_overrides: Record<string, unknown>,
  lifecycle: {
    can_compensate: boolean;
  },
  ui_manifest: Record<string, unknown>,
): boolean {
  const fromPolicy = policy_overrides.recovery;
  if (typeof fromPolicy === "string" && RECOVERY.has(fromPolicy)) return true;
  if (lifecycle.can_compensate) return true;
  const fromUi = ui_manifest.recovery;
  if (typeof fromUi === "string" && RECOVERY.has(fromUi)) return true;
  return false;
}

export function validateCapabilityAndEffects(
  spec: LoopSpec,
  types: NodeTypeRegistry,
  ceiling: CapabilityEnvelope,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const catalogVer = spec.policy_requirements.tool_catalog_version;
  if (typeof catalogVer !== "string" || catalogVer.length === 0) {
    issues.push({
      code: "tool_catalog_version_empty",
      path: "policy_requirements.tool_catalog_version",
      message: "tool catalog version must be a non-empty string",
    });
  }

  const pipeline = spec.policy_requirements.hook_pipeline;
  if (Array.isArray(pipeline)) {
    pipeline.forEach((raw, idx) => {
      if (!raw || typeof raw !== "object") return;
      const h = raw as Record<string, unknown>;
      const mandatory =
        h.mandatory === true ||
        h.mandatory === "true" ||
        h.kind === "mandatory";
      if (!mandatory) return;
      if (typeof h.timeout_ms !== "number" || !Number.isFinite(h.timeout_ms)) {
        issues.push({
          code: "hook_timeout_missing",
          path: `policy_requirements.hook_pipeline[${idx}]`,
          message: "mandatory hook requires timeout_ms",
        });
      }
    });
  }

  for (const n of spec.nodes) {
    const t = types.get(n.type_ref.type_id, n.type_ref.contract_version);
    if (!t) {
      issues.push({
        code: "unknown_type",
        path: `nodes.${n.node_id}`,
        message: `unknown type ${n.type_ref.type_id}`,
      });
      continue;
    }

    for (const req of t.capability_requirements) {
      if (!grants(ceiling, req)) {
        issues.push({
          code: "capability_exceeded",
          path: `nodes.${n.node_id}.capability_requirements`,
          message: `capability ${req} not granted by ceiling`,
        });
      }
    }

    if (t.effect_profile === "non_idempotent") {
      if (!hasRecoveryDeclaration(n.policy_overrides, t.lifecycle, t.ui_manifest)) {
        issues.push({
          code: "missing_recovery",
          path: `nodes.${n.node_id}`,
          message:
            "non_idempotent node requires recovery (human_confirm|compensate|mark_unrecoverable)",
        });
      }
    }
  }

  return issues;
}
