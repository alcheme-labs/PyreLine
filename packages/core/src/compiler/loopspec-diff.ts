import type { LoopSpec, NodeInstance, EdgeContract } from "@xinhuo/contracts";
import { canonicalJson } from "../kernel/canonical.js";

export interface LoopSpecDiff {
  nodes: { added: string[]; removed: string[]; changed: string[] };
  edges: { added: string[]; removed: string[]; changed: string[] };
  config: Array<{
    node_id: string;
    path: string;
    from: unknown;
    to: unknown;
  }>;
}

/** Structural key of a node, ignoring UI-only position/label/ui. */
function nodeStruct(n: NodeInstance): string {
  const { label: _l, position: _p, ui: _u, ...rest } = n;
  return canonicalJson(rest);
}

function edgeStruct(e: EdgeContract): string {
  return canonicalJson(e);
}

function configPaths(
  a: NodeInstance,
  b: NodeInstance,
): LoopSpecDiff["config"] {
  const out: LoopSpecDiff["config"] = [];
  const keys = new Set([
    ...Object.keys(a.config ?? {}),
    ...Object.keys(b.config ?? {}),
  ]);
  for (const k of keys) {
    const from = (a.config ?? {})[k];
    const to = (b.config ?? {})[k];
    if (canonicalJson(from) !== canonicalJson(to)) {
      out.push({ node_id: a.node_id, path: `config.${k}`, from, to });
    }
  }
  return out;
}

export function diffLoopSpec(a: LoopSpec, b: LoopSpec): LoopSpecDiff {
  const aNodes = new Map(a.nodes.map((n) => [n.node_id, n]));
  const bNodes = new Map(b.nodes.map((n) => [n.node_id, n]));
  const aEdges = new Map(a.edges.map((e) => [e.edge_id, e]));
  const bEdges = new Map(b.edges.map((e) => [e.edge_id, e]));

  const nodesAdded: string[] = [];
  const nodesRemoved: string[] = [];
  const nodesChanged: string[] = [];
  const config: LoopSpecDiff["config"] = [];

  for (const id of bNodes.keys()) if (!aNodes.has(id)) nodesAdded.push(id);
  for (const id of aNodes.keys()) if (!bNodes.has(id)) nodesRemoved.push(id);
  for (const [id, an] of aNodes) {
    const bn = bNodes.get(id);
    if (!bn) continue;
    if (nodeStruct(an) !== nodeStruct(bn)) nodesChanged.push(id);
    config.push(...configPaths(an, bn));
  }

  const edgesAdded: string[] = [];
  const edgesRemoved: string[] = [];
  const edgesChanged: string[] = [];
  for (const id of bEdges.keys()) if (!aEdges.has(id)) edgesAdded.push(id);
  for (const id of aEdges.keys()) if (!bEdges.has(id)) edgesRemoved.push(id);
  for (const [id, ae] of aEdges) {
    const be = bEdges.get(id);
    if (!be) continue;
    if (edgeStruct(ae) !== edgeStruct(be)) edgesChanged.push(id);
  }

  return {
    nodes: {
      added: nodesAdded.sort(),
      removed: nodesRemoved.sort(),
      changed: nodesChanged.sort(),
    },
    edges: {
      added: edgesAdded.sort(),
      removed: edgesRemoved.sort(),
      changed: edgesChanged.sort(),
    },
    config,
  };
}
