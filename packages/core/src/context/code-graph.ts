import type { SymbolDef, SymbolRef } from "./symbols.js";

export interface CodeGraph {
  files: string[];
  rank: Map<string, number>;
  neighbors(file: string): string[];
  /** defs keyed by file for repoMapSlice signatures */
  defsByFile: Map<string, SymbolDef[]>;
}

const DAMPING = 0.85;
const ITERATIONS = 20;

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function buildCodeGraph(input: {
  defs: SymbolDef[];
  refs: SymbolRef[];
}): CodeGraph {
  const defsByFile = new Map<string, SymbolDef[]>();
  const defOwners = new Map<string, Set<string>>(); // symbol name → files

  for (const d of input.defs) {
    const list = defsByFile.get(d.file) ?? [];
    list.push(d);
    defsByFile.set(d.file, list);
    const owners = defOwners.get(d.name) ?? new Set();
    owners.add(d.file);
    defOwners.set(d.name, owners);
  }

  const fileSet = new Set<string>();
  for (const d of input.defs) fileSet.add(d.file);
  for (const r of input.refs) fileSet.add(r.file);
  const files = [...fileSet].sort();

  // edge: citingFile → citedFile (rank flows to cited)
  const outEdges = new Map<string, Set<string>>();
  const inEdges = new Map<string, Set<string>>();
  for (const f of files) {
    outEdges.set(f, new Set());
    inEdges.set(f, new Set());
  }

  for (const r of input.refs) {
    const owners = defOwners.get(r.name);
    if (!owners) continue;
    for (const owner of owners) {
      if (owner === r.file) continue;
      outEdges.get(r.file)!.add(owner);
      inEdges.get(owner)!.add(r.file);
    }
  }

  const N = files.length || 1;
  const rank = new Map<string, number>();
  for (const f of files) rank.set(f, 1 / N);

  for (let iter = 0; iter < ITERATIONS; iter++) {
    const next = new Map<string, number>();
    for (const f of files) {
      let sum = 0;
      for (const src of inEdges.get(f) ?? []) {
        const outDeg = outEdges.get(src)!.size || 1;
        sum += (rank.get(src) ?? 0) / outDeg;
      }
      next.set(f, (1 - DAMPING) / N + DAMPING * sum);
    }
    for (const f of files) rank.set(f, next.get(f)!);
  }

  // floor: ensure every file has at least min positive weight
  const minFloor = 1 / (N * 100);
  for (const f of files) {
    if ((rank.get(f) ?? 0) < minFloor) rank.set(f, minFloor);
  }

  return {
    files,
    rank,
    defsByFile,
    neighbors(file: string): string[] {
      return [...(outEdges.get(file) ?? [])].sort();
    },
  };
}

function formatDef(d: SymbolDef): string {
  return `${d.kind} ${d.name}`;
}

export function repoMapSlice(
  graph: CodeGraph,
  opts: { focus_files: string[]; token_budget: number },
): string {
  const sections: Array<{ file: string; body: string; priority: number }> = [];
  const included = new Set<string>();

  const focusSet = new Set(opts.focus_files);
  const neighborSet = new Set<string>();
  for (const f of opts.focus_files) {
    for (const n of graph.neighbors(f)) neighborSet.add(n);
  }

  function defsFor(file: string, limit?: number): string {
    const defs = graph.defsByFile.get(file) ?? [];
    const sorted = [...defs].sort((a, b) => a.line - b.line);
    const slice = limit !== undefined ? sorted.slice(0, limit) : sorted;
    return slice.map(formatDef).join(", ");
  }

  // priority: focus=0, neighbor=1, rest by -rank
  for (const file of opts.focus_files) {
    if (!graph.files.includes(file) && !graph.defsByFile.has(file)) continue;
    const sigs = defsFor(file);
    sections.push({
      file,
      body: `## ${file}\n${sigs || "(no symbols)"}`,
      priority: 0,
    });
    included.add(file);
  }

  for (const file of [...neighborSet].sort()) {
    if (included.has(file)) continue;
    sections.push({
      file,
      body: `## ${file}\n${defsFor(file, 5)}`,
      priority: 1,
    });
    included.add(file);
  }

  const rest = graph.files
    .filter((f) => !included.has(f))
    .sort((a, b) => (graph.rank.get(b) ?? 0) - (graph.rank.get(a) ?? 0));

  for (const file of rest) {
    sections.push({
      file,
      body: `## ${file}\n${defsFor(file, 3)}`,
      priority: 2 + (1 - (graph.rank.get(file) ?? 0)),
    });
  }

  sections.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    // within same band, higher rank first (except focus keeps input order via priority 0)
    return (graph.rank.get(b.file) ?? 0) - (graph.rank.get(a.file) ?? 0);
  });

  // Always keep focus first in document order
  const focusSections = sections.filter((s) => focusSet.has(s.file));
  const otherSections = sections.filter((s) => !focusSet.has(s.file));

  const parts: string[] = ["# RepoMap"];
  let used = estimateTokens(parts[0]!);

  for (const s of focusSections) {
    const cost = estimateTokens(s.body);
    if (used + cost > opts.token_budget && parts.length > 1) break;
    parts.push(s.body);
    used += cost;
  }

  // neighbors then rest already ordered in otherSections by priority/rank
  for (const s of otherSections) {
    const cost = estimateTokens(s.body);
    if (used + cost > opts.token_budget) continue; // drop low-priority
    parts.push(s.body);
    used += cost;
  }

  return parts.join("\n\n");
}
