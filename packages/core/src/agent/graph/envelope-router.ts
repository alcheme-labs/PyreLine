import type { DataBinding, DataEnvelope, ExecutionPlan } from "@xinhuo/contracts";
import type { GraphRuntimeState } from "./types.js";

export class EnvelopeMergeConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeMergeConflict";
  }
}

function bindingKey(b: DataBinding): string {
  return `${b.source.node_id}.${b.source.output_port}->${b.target.node_id}.${b.target.input_port}`;
}

function matchesOutput(
  env: DataEnvelope,
  binding: DataBinding,
): boolean {
  if (env.producer.node_id !== binding.source.node_id) return false;
  const ref = env.target_binding_ref;
  // allow port name or full binding key
  if (ref === binding.source.output_port) return true;
  if (ref === bindingKey(binding)) return true;
  // schema_ref mapping match
  const mapped = binding.mapping?.schema_ref;
  if (typeof mapped === "string" && env.schema_ref === mapped) return true;
  return false;
}

export class EnvelopeRouter {
  constructor(private readonly plan: ExecutionPlan) {}

  route(
    source_node: string,
    outputs: DataEnvelope[],
    _runtime: GraphRuntimeState,
  ): Array<{ target_node: string; envelopes: DataEnvelope[] }> {
    const byTarget = new Map<string, DataEnvelope[]>();
    const bindings = this.plan.resolved_port_bindings.filter(
      (b) => b.source.node_id === source_node,
    );

    for (const binding of bindings) {
      const matched = outputs.filter((o) => matchesOutput(o, binding));
      if (matched.length === 0) continue;
      const list = byTarget.get(binding.target.node_id) ?? [];
      for (const env of matched) {
        list.push({
          ...env,
          target_binding_ref: bindingKey(binding),
        });
      }
      byTarget.set(binding.target.node_id, list);
    }

    // stable ordering for collection ports
    const result: Array<{ target_node: string; envelopes: DataEnvelope[] }> = [];
    for (const [target_node, envelopes] of [...byTarget.entries()].sort(
      (a, b) => (a[0] < b[0] ? -1 : 1),
    )) {
      const bindingsForTarget = bindings.filter(
        (b) => b.target.node_id === target_node,
      );
      const orderingOf = (env: DataEnvelope): number => {
        const b = bindingsForTarget.find((x) => matchesOutput(env, x));
        return b?.ordering ?? env.sequence;
      };
      const sorted = [...envelopes].sort((a, b) => {
        const oa = orderingOf(a);
        const ob = orderingOf(b);
        if (oa !== ob) return oa - ob;
        return a.sequence - b.sequence;
      });
      result.push({
        target_node,
        envelopes: sorted,
      });
    }
    return result;
  }

  mergeInputs(target_node: string, incoming: DataEnvelope[]): DataEnvelope[] {
    const bindings = this.plan.resolved_port_bindings.filter(
      (b) => b.target.node_id === target_node,
    );
    const policy =
      bindings[0]?.merge_policy ??
      (bindings.some((b) => b.merge_policy === "collect")
        ? "collect"
        : bindings.some((b) => b.merge_policy === "reject_conflict")
          ? "reject_conflict"
          : "single");

    const seenIds = new Set<string>();
    const hashSet = new Set<string>();
    const accepted: DataEnvelope[] = [];
    for (const env of incoming) {
      // R-5: duplicate envelope_id or same content_hash → idempotent ignore
      if (seenIds.has(env.envelope_id)) continue;
      if (hashSet.has(env.content_hash)) continue;

      if (policy === "reject_conflict" || policy === "single") {
        const pathKey = env.target_binding_ref;
        const existing = accepted.find(
          (a) => a.target_binding_ref === pathKey,
        );
        if (existing && existing.content_hash !== env.content_hash) {
          throw new EnvelopeMergeConflict(
            `merge conflict on ${pathKey}: ${existing.content_hash} vs ${env.content_hash}`,
          );
        }
        if (existing && existing.content_hash === env.content_hash) {
          seenIds.add(env.envelope_id);
          continue;
        }
        // single: at most one envelope total when policy is single
        if (policy === "single" && accepted.length >= 1) {
          const prev = accepted[0]!;
          if (prev.content_hash !== env.content_hash) {
            throw new EnvelopeMergeConflict(
              `single merge reject_conflict: multiple envelopes for ${target_node}`,
            );
          }
          seenIds.add(env.envelope_id);
          continue;
        }
      }

      seenIds.add(env.envelope_id);
      hashSet.add(env.content_hash);
      accepted.push(env);
    }

    if (policy === "collect") {
      const orderingOf = (env: DataEnvelope): number =>
        bindings.find((binding) => bindingKey(binding) === env.target_binding_ref)
          ?.ordering ?? env.sequence;
      return [...accepted].sort((a, b) => {
        const ordering = orderingOf(a) - orderingOf(b);
        if (ordering !== 0) return ordering;
        if (a.sequence !== b.sequence) return a.sequence - b.sequence;
        return a.envelope_id < b.envelope_id ? -1 : 1;
      });
    }

    return accepted;
  }
}
