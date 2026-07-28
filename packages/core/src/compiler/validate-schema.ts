import type { LoopSpec, NodeInstance, PortContract } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "./node-type-registry.js";

export interface ValidationIssue {
  code: string;
  path: string;
  message: string;
}

function portKey(nodeId: string, portName: string): string {
  return `${nodeId}.${portName}`;
}

function findPort(
  ports: PortContract[],
  name: string,
): PortContract | undefined {
  return ports.find((p) => p.name === name);
}

function mappingProducesSchema(
  mapping: Record<string, unknown>,
  targetSchema: string,
): boolean {
  const out =
    (typeof mapping.output_schema_ref === "string" && mapping.output_schema_ref) ||
    (typeof mapping.schema_ref === "string" && mapping.schema_ref);
  return out === targetSchema;
}

/** Stable order for collection bindings: explicit ordering, else edge declaration index * 1000 + binding index. */
export function resolveCollectionOrders(
  spec: LoopSpec,
): Map<string, number[]> {
  const byTarget = new Map<string, { order: number; edgeIdx: number; bindIdx: number }[]>();
  spec.edges.forEach((edge, edgeIdx) => {
    edge.bindings.forEach((b, bindIdx) => {
      const key = portKey(b.target.node_id, b.target.input_port);
      const list = byTarget.get(key) ?? [];
      list.push({
        order: b.ordering ?? edgeIdx * 1000 + bindIdx,
        edgeIdx,
        bindIdx,
      });
      byTarget.set(key, list);
    });
  });
  const out = new Map<string, number[]>();
  for (const [k, list] of byTarget) {
    out.set(
      k,
      [...list]
        .sort((a, b) => a.order - b.order || a.edgeIdx - b.edgeIdx || a.bindIdx - b.bindIdx)
        .map((x) => x.order),
    );
  }
  return out;
}

export function validatePortSchemas(
  spec: LoopSpec,
  types: NodeTypeRegistry,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const nodeById = new Map<string, NodeInstance>();
  for (const n of spec.nodes) {
    nodeById.set(n.node_id, n);
  }

  const controlTargets = new Set(spec.edges.map((e) => e.transition.target_node));
  const entryIds = spec.nodes
    .filter((n) => !controlTargets.has(n.node_id))
    .map((n) => n.node_id);

  const bindingCount = new Map<string, number>();
  const bindingEdges = new Map<string, LoopSpec["edges"]>();

  for (const edge of spec.edges) {
    for (const [bi, b] of edge.bindings.entries()) {
      const path = `edges.${edge.edge_id}.bindings.${bi}`;
      const srcNode = nodeById.get(b.source.node_id);
      const tgtNode = nodeById.get(b.target.node_id);
      if (!srcNode) {
        issues.push({
          code: "unknown_node",
          path: `${path}.source`,
          message: `unknown source node ${b.source.node_id}`,
        });
        continue;
      }
      if (!tgtNode) {
        issues.push({
          code: "unknown_node",
          path: `${path}.target`,
          message: `unknown target node ${b.target.node_id}`,
        });
        continue;
      }
      const srcType = types.get(
        srcNode.type_ref.type_id,
        srcNode.type_ref.contract_version,
      );
      const tgtType = types.get(
        tgtNode.type_ref.type_id,
        tgtNode.type_ref.contract_version,
      );
      if (!srcType) {
        issues.push({
          code: "unknown_type",
          path: `${path}.source`,
          message: `unknown type ${srcNode.type_ref.type_id}@${srcNode.type_ref.contract_version}`,
        });
        continue;
      }
      if (!tgtType) {
        issues.push({
          code: "unknown_type",
          path: `${path}.target`,
          message: `unknown type ${tgtNode.type_ref.type_id}@${tgtNode.type_ref.contract_version}`,
        });
        continue;
      }

      const outPort = findPort(srcType.output_ports, b.source.output_port);
      const inPort = findPort(tgtType.input_ports, b.target.input_port);
      if (!outPort) {
        issues.push({
          code: "unknown_port",
          path: `${path}.source.output_port`,
          message: `missing output port ${b.source.output_port}`,
        });
        continue;
      }
      if (!inPort) {
        issues.push({
          code: "unknown_port",
          path: `${path}.target.input_port`,
          message: `missing input port ${b.target.input_port}`,
        });
        continue;
      }

      if (outPort.cardinality === "stream" || inPort.cardinality === "stream") {
        issues.push({
          code: "stream_rejected",
          path,
          message: "stream cardinality rejected in MVP",
        });
      }

      const compatible =
        outPort.schema_ref === inPort.schema_ref ||
        mappingProducesSchema(b.mapping, inPort.schema_ref);
      if (!compatible) {
        issues.push({
          code: "schema_incompatible",
          path,
          message: `${outPort.schema_ref} -> ${inPort.schema_ref} incompatible`,
        });
      }

      const tk = portKey(b.target.node_id, b.target.input_port);
      bindingCount.set(tk, (bindingCount.get(tk) ?? 0) + 1);
      const list = bindingEdges.get(tk) ?? [];
      list.push(edge);
      bindingEdges.set(tk, list);
    }
  }

  // Required inputs: exactly one source, or entry from input_schema
  for (const n of spec.nodes) {
    const t = types.get(n.type_ref.type_id, n.type_ref.contract_version);
    if (!t) continue;
    for (const p of t.input_ports) {
      if (!p.required) continue;
      if (p.cardinality === "stream") {
        issues.push({
          code: "stream_rejected",
          path: `nodes.${n.node_id}.input_ports.${p.name}`,
          message: "stream cardinality rejected in MVP",
        });
      }
      const tk = portKey(n.node_id, p.name);
      const count = bindingCount.get(tk) ?? 0;
      const edgesToPort = bindingEdges.get(tk) ?? [];
      const fromInputSchema =
        entryIds.includes(n.node_id) &&
        Object.prototype.hasOwnProperty.call(spec.input_schema, p.name);
      if (fromInputSchema) {
        // Loop-back bindings (e.g. ask→clarify) are ok alongside entry schema
        const onlyLoopback = edgesToPort.every(
          (e) => e.transition.source_node !== n.node_id,
        );
        if (count > 0 && !onlyLoopback) {
          issues.push({
            code: "ambiguous_input",
            path: `nodes.${n.node_id}.input_ports.${p.name}`,
            message: "entry input_schema and binding both provide required port",
          });
        }
        continue;
      }
      if (count === 0) {
        issues.push({
          code: "missing_required_input",
          path: `nodes.${n.node_id}.input_ports.${p.name}`,
          message: `required input ${p.name} has no binding`,
        });
      } else if (
        count > 1 &&
        p.cardinality === "single" &&
        !isExclusiveFanIn(spec, edgesToPort)
      ) {
        issues.push({
          code: "ambiguous_input",
          path: `nodes.${n.node_id}.input_ports.${p.name}`,
          message: `single port ${p.name} has ${count} bindings`,
        });
      }
    }
  }

  return issues;
}

/** True when all inbound binding edges are mutually exclusive branches of one source. */
function isExclusiveFanIn(
  spec: LoopSpec,
  edges: LoopSpec["edges"],
): boolean {
  if (edges.length <= 1) return true;
  const sources = new Set(edges.map((e) => e.transition.source_node));
  // All conditional from same source
  if (
    edges.every((e) => e.transition.kind === "conditional") &&
    sources.size === 1
  ) {
    return true;
  }
  // Conditionals from S plus success from nodes only fed by S's other branches
  const condSources = [
    ...new Set(
      edges
        .filter((e) => e.transition.kind === "conditional")
        .map((e) => e.transition.source_node),
    ),
  ];
  if (condSources.length !== 1) return false;
  const S = condSources[0]!;
  for (const e of edges) {
    if (e.transition.kind === "conditional") {
      if (e.transition.source_node !== S) return false;
      continue;
    }
    // success: producer must be activated only by S
    const inbound = spec.edges.filter(
      (x) => x.transition.target_node === e.transition.source_node,
    );
    if (
      inbound.length === 0 ||
      !inbound.every(
        (x) =>
          x.transition.source_node === S && x.transition.kind === "conditional",
      )
    ) {
      return false;
    }
  }
  return true;
}
