import type { LoopSpec } from "@xinhuo/contracts";
import type { NodeTypeRegistry } from "./node-type-registry.js";
import type { ValidationIssue } from "./validate-schema.js";

function pathAllowed(path: string, schema: Record<string, unknown>): boolean {
  if (path === "*" || path.endsWith(".*")) {
    const prefix = path === "*" ? "" : path.slice(0, -2);
    if (!prefix) return Object.keys(schema).length >= 0;
    return prefix.split(".").every(() => true) && Object.keys(schema).some((k) => {
      // top-level key match: "run.*" → schema has "run"
      return k === prefix.split(".")[0];
    });
  }
  const top = path.split(".")[0]!;
  return Object.prototype.hasOwnProperty.call(schema, top) || Object.keys(schema).length === 0;
}

/** Nodes that can be co-active: share a common ancestor via branching (approx: no success-path order between them). */
function potentiallyParallelPairs(spec: LoopSpec): Array<[string, string]> {
  const ids = spec.nodes.map((n) => n.node_id);
  const pairs: Array<[string, string]> = [];
  // Heuristic: if neither is reachable from the other via success/conditional, treat as parallel candidates.
  const adj = new Map<string, string[]>();
  for (const id of ids) adj.set(id, []);
  for (const e of spec.edges) {
    const t = e.transition;
    if (t.kind === "success" || t.kind === "conditional") {
      adj.get(t.source_node)?.push(t.target_node);
    }
  }
  function reaches(from: string, to: string): boolean {
    const seen = new Set<string>();
    const q = [from];
    while (q.length) {
      const u = q.pop()!;
      if (u === to) return true;
      if (seen.has(u)) continue;
      seen.add(u);
      for (const v of adj.get(u) ?? []) q.push(v);
    }
    return false;
  }
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      if (!reaches(a, b) && !reaches(b, a)) pairs.push([a, b]);
    }
  }
  return pairs;
}

export function validateStateAccess(
  spec: LoopSpec,
  types: NodeTypeRegistry,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const schema = spec.state_schema;

  const writePaths = new Map<string, string[]>(); // node -> paths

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
    for (const p of [...t.state_access.read, ...t.state_access.write]) {
      if (!pathAllowed(p, schema)) {
        issues.push({
          code: "state_path_undeclared",
          path: `nodes.${n.node_id}.state_access`,
          message: `path ${p} not in state_schema`,
        });
      }
    }
    writePaths.set(n.node_id, t.state_access.write);
  }

  const mergeByPath = new Map<string, Set<string>>();
  for (const e of spec.edges) {
    for (const b of e.bindings) {
      if (!b.target_state_path) continue;
      const set = mergeByPath.get(b.target_state_path) ?? new Set();
      set.add(b.merge_policy);
      mergeByPath.set(b.target_state_path, set);
    }
  }

  for (const [a, b] of potentiallyParallelPairs(spec)) {
    const wa = writePaths.get(a) ?? [];
    const wb = writePaths.get(b) ?? [];
    for (const pa of wa) {
      for (const pb of wb) {
        const same =
          pa === pb ||
          pa.startsWith(pb.replace(/\.\*$/, "")) ||
          pb.startsWith(pa.replace(/\.\*$/, ""));
        if (!same && pa !== pb) continue;
        const path = pa === pb ? pa : pa.length <= pb.length ? pa : pb;
        // Require merge_policy on bindings targeting this path, or node-level write conflict
        const policies = mergeByPath.get(path);
        if (!policies || policies.size === 0) {
          // Also accept if any binding declares merge for exact path used by either
          const any =
            mergeByPath.has(pa) ||
            mergeByPath.has(pb) ||
            [...mergeByPath.keys()].some((k) => k === path);
          if (!any) {
            issues.push({
              code: "parallel_write_no_merge",
              path: `nodes.${a}|${b}`,
              message: `parallel writers ${a},${b} on ${path} lack merge_policy`,
            });
          }
        } else if (policies.size > 1) {
          issues.push({
            code: "merge_policy_conflict",
            path,
            message: `inconsistent merge_policy on ${path}`,
          });
        }
      }
    }
  }

  return issues;
}
