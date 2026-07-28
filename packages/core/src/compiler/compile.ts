import type { ExecutionPlan, LoopSpec, RunContract } from "@xinhuo/contracts";
import { computePlanHash } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "./node-type-registry.js";
import { validateCapabilityAndEffects } from "./validate-capability.js";
import { validateControlFlow } from "./validate-control.js";
import type { ValidationIssue } from "./validate-schema.js";
import { validatePortSchemas } from "./validate-schema.js";
import { validateStateAccess } from "./validate-state.js";
import { validateSubagentNodes } from "./validate-subagent.js";

export interface CompileInput {
  spec: LoopSpec;
  run_contract: RunContract;
  package_ref: {
    package_id: string;
    exact_version: string;
    content_hash: string;
  };
  types: NodeTypeRegistry;
  system_prompt_snapshot_ref: string;
}

export type CompileResult =
  | { ok: true; plan: ExecutionPlan }
  | { ok: false; issues: ValidationIssue[] };

function entryAndTerminal(spec: LoopSpec): {
  entry: string[];
  terminal: string[];
} {
  const targets = new Set(spec.edges.map((e) => e.transition.target_node));
  const sources = new Set(spec.edges.map((e) => e.transition.source_node));
  const entry = spec.nodes
    .filter((n) => !targets.has(n.node_id))
    .map((n) => n.node_id)
    .sort();
  const terminal = spec.nodes
    .filter((n) => !sources.has(n.node_id))
    .map((n) => n.node_id)
    .sort();
  return { entry, terminal };
}

function materializePlans(spec: LoopSpec, types: NodeTypeRegistry) {
  const state_access_plan: Record<string, unknown> = {};
  for (const n of spec.nodes) {
    const t = types.get(n.type_ref.type_id, n.type_ref.contract_version);
    if (t) state_access_plan[n.node_id] = t.state_access;
  }

  const concurrency_plan: Record<string, unknown> = {
    write_merge: spec.edges.flatMap((e) =>
      e.bindings
        .filter((b) => b.target_state_path)
        .map((b) => ({
          path: b.target_state_path,
          merge_policy: b.merge_policy,
          from: b.source.node_id,
        })),
    ),
  };

  const checkpoint_plan: Record<string, unknown> = {
    on_suspend: true,
    on_effect_boundary: true,
  };

  const error_policies: Record<string, unknown> = {};
  for (const e of spec.edges) {
    if (e.transition.kind === "error") {
      error_policies[e.transition.source_node] = {
        target: e.transition.target_node,
        status: e.transition.source_terminal_status,
      };
    }
  }
  for (const [i, r] of spec.error_routes.entries()) {
    error_policies[`route_${i}`] = r;
  }

  const fallback_targets: Record<string, unknown> = {};
  for (const e of spec.edges) {
    if (e.transition.kind === "cancel") {
      fallback_targets[e.transition.source_node] = e.transition.target_node;
    }
  }

  return {
    state_access_plan,
    concurrency_plan,
    checkpoint_plan,
    error_policies,
    fallback_targets,
  };
}

export function compileExecutionPlan(input: CompileInput): CompileResult {
  const { spec, run_contract, package_ref, types, system_prompt_snapshot_ref } =
    input;

  const issues: ValidationIssue[] = [
    ...validatePortSchemas(spec, types),
    ...validateControlFlow(spec),
    ...validateStateAccess(spec, types),
    ...validateCapabilityAndEffects(
      spec,
      types,
      run_contract.capability_envelope,
    ),
    ...validateSubagentNodes(
      spec,
      run_contract.callable_agent_catalog_snapshot,
    ),
  ];

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const { entry, terminal } = entryAndTerminal(spec);
  const resolved_node_types = [
    ...new Map(
      spec.nodes.map((n) => {
        const key = `${n.type_ref.type_id}@${n.type_ref.contract_version}`;
        return [
          key,
          {
            type_id: n.type_ref.type_id,
            contract_version: n.type_ref.contract_version,
            adapter_hash: types.adapterHash(
              n.type_ref.type_id,
              n.type_ref.contract_version,
            ),
          },
        ] as const;
      }),
    ).values(),
  ].sort((a, b) => {
    const ka = `${a.type_id}@${a.contract_version}`;
    const kb = `${b.type_id}@${b.contract_version}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const resolved_capabilities: Record<string, unknown> = {};
  for (const n of spec.nodes) {
    const t = types.get(n.type_ref.type_id, n.type_ref.contract_version);
    if (t) resolved_capabilities[n.node_id] = t.capability_requirements;
  }

  const hook_pipeline = Array.isArray(spec.policy_requirements.hook_pipeline)
    ? (spec.policy_requirements.hook_pipeline as Record<string, unknown>[])
    : [];

  const materialized = materializePlans(spec, types);

  const withoutHash: Omit<ExecutionPlan, "plan_hash"> = {
    agent_package_version: package_ref,
    loopspec_version: spec.version,
    run_contract_version: run_contract.run_contract_id,
    system_prompt_snapshot_ref,
    model_config_snapshot_ref: run_contract.model_config_snapshot_ref,
    entry_nodes: entry,
    terminal_nodes: terminal,
    resolved_node_instances: spec.nodes.map((n) => ({ ...n })),
    resolved_node_types,
    resolved_schemas: {
      input: spec.input_schema,
      output: spec.output_schema,
      state: spec.state_schema,
    },
    resolved_capabilities,
    resolved_callable_agent_catalog:
      run_contract.callable_agent_catalog_snapshot,
    resolved_agent_invocation_policy: run_contract.agent_invocation_policy,
    resolved_port_bindings: spec.edges.flatMap((e) => e.bindings),
    resolved_mappings: Object.fromEntries(
      spec.edges.flatMap((e) =>
        e.bindings.map((b, i) => [
          `${e.edge_id}:${i}`,
          b.mapping,
        ]),
      ),
    ),
    transition_table: spec.edges.map((e) => e.transition),
    ...materialized,
    hook_pipeline,
    deviation_policy:
      (spec.policy_requirements.deviation_policy as Record<string, unknown>) ??
      {},
    budget_allocation:
      (spec.policy_requirements.resource_budget as Record<string, unknown>) ??
      run_contract.resource_budget,
  };

  const plan_hash = computePlanHash(withoutHash);
  return { ok: true, plan: { ...withoutHash, plan_hash } };
}
