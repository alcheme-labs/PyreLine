import type {
  CallableAgentEntry,
  LoopSpec,
  SubagentNodeConfig,
} from "@xinhuo/contracts";
import { SubagentNodeConfigSchema } from "@xinhuo/contracts";
import type { ValidationIssue } from "./validate-schema.js";

function catalogMatch(
  ref: { package_id: string; exact_version: string; content_hash: string },
  catalog: CallableAgentEntry[],
): boolean {
  return catalog.some(
    (e) =>
      e.package_id === ref.package_id &&
      e.exact_package_version === ref.exact_version &&
      e.package_content_hash === ref.content_hash,
  );
}

function hasIncomingBinding(
  spec: LoopSpec,
  nodeId: string,
  inputPort: string,
): boolean {
  return spec.edges.some((e) =>
    e.bindings.some(
      (b) => b.target.node_id === nodeId && b.target.input_port === inputPort,
    ),
  );
}

function hasOutgoingBinding(
  spec: LoopSpec,
  nodeId: string,
  outputPort: string,
): boolean {
  return spec.edges.some((e) =>
    e.bindings.some(
      (b) => b.source.node_id === nodeId && b.source.output_port === outputPort,
    ),
  );
}

function hasErrorRoute(spec: LoopSpec, nodeId: string): boolean {
  const edgeErr = spec.edges.some(
    (e) => e.transition.source_node === nodeId && e.transition.kind === "error",
  );
  if (edgeErr) return true;
  return hasOutgoingBinding(spec, nodeId, "error");
}

function parseConfig(raw: Record<string, unknown>): SubagentNodeConfig | null {
  const r = SubagentNodeConfigSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export function validateSubagentNodes(
  spec: LoopSpec,
  catalog: CallableAgentEntry[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const n of spec.nodes) {
    if (n.type_ref.type_id !== "subagent") continue;

    const cfg = parseConfig(n.config);
    if (!cfg) {
      issues.push({
        code: "subagent_config_invalid",
        path: `nodes.${n.node_id}.config`,
        message: "invalid SubagentNodeConfig",
      });
      continue;
    }

    if (!catalogMatch(cfg.child_agent_package_ref, catalog)) {
      issues.push({
        code: "catalog_miss",
        path: `nodes.${n.node_id}.config.child_agent_package_ref`,
        message:
          "child_agent_package_ref must exactly match catalog package_id+version+hash",
      });
    }

    const missing: string[] = [];
    if (!hasIncomingBinding(spec, n.node_id, cfg.goal_input_port)) {
      missing.push(`goal:${cfg.goal_input_port}`);
    }
    for (const p of cfg.payload_input_ports) {
      if (!hasIncomingBinding(spec, n.node_id, p)) missing.push(`payload:${p}`);
    }
    for (const p of cfg.artifact_input_ports) {
      if (!hasIncomingBinding(spec, n.node_id, p)) missing.push(`artifact:${p}`);
    }
    if (
      !cfg.delegated_scope_request ||
      Object.keys(cfg.delegated_scope_request).length === 0
    ) {
      missing.push("scope");
    }
    if (
      !cfg.budget_request ||
      Object.keys(cfg.budget_request).length === 0
    ) {
      missing.push("budget");
    }
    if (!hasOutgoingBinding(spec, n.node_id, "result")) {
      missing.push("output:result");
    }
    if (!hasErrorRoute(spec, n.node_id)) {
      missing.push("error_route");
    }

    if (missing.length > 0) {
      issues.push({
        code: "subagent_binding_missing",
        path: `nodes.${n.node_id}`,
        message: `missing SubagentNode bindings: ${missing.join(",")}`,
      });
    }
  }

  return issues;
}
