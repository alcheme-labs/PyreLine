import { describe, expect, it } from "vitest";
import type { SymbolDef, SymbolRef } from "../../src/context/symbols.js";
import { buildCodeGraph, repoMapSlice } from "../../src/context/code-graph.js";

function def(file: string, name: string): SymbolDef {
  return { file, name, kind: "function", line: 1 };
}
function ref(file: string, name: string): SymbolRef {
  return { file, name, line: 2 };
}

describe("buildCodeGraph", () => {
  it("ranks A→B→C citation chain with C highest", () => {
    // A refs B's symbol; B refs C's symbol → edges A→B, B→C (citee gains rank)
    const defs = [def("a.ts", "fa"), def("b.ts", "fb"), def("c.ts", "fc")];
    const refs = [ref("a.ts", "fb"), ref("b.ts", "fc")];
    const graph = buildCodeGraph({ defs, refs });
    expect(graph.files.sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(graph.neighbors("a.ts")).toEqual(["b.ts"]);
    expect(graph.neighbors("b.ts")).toEqual(["c.ts"]);
    expect(graph.rank.get("c.ts")!).toBeGreaterThan(graph.rank.get("b.ts")!);
    expect(graph.rank.get("b.ts")!).toBeGreaterThan(graph.rank.get("a.ts")!);
  });

  it("gives isolated files a positive floor rank", () => {
    const graph = buildCodeGraph({
      defs: [def("lonely.ts", "x")],
      refs: [],
    });
    expect(graph.rank.get("lonely.ts")!).toBeGreaterThan(0);
  });
});

describe("repoMapSlice", () => {
  it("puts focus files at the top of the slice", () => {
    const defs = [
      def("a.ts", "fa"),
      def("b.ts", "fb"),
      def("c.ts", "fc"),
      def("d.ts", "fd"),
    ];
    const refs = [ref("a.ts", "fb"), ref("b.ts", "fc"), ref("d.ts", "fc")];
    const graph = buildCodeGraph({ defs, refs });
    const slice = repoMapSlice(graph, {
      focus_files: ["a.ts"],
      token_budget: 10_000,
    });
    const aIdx = slice.indexOf("a.ts");
    const bIdx = slice.indexOf("b.ts");
    expect(aIdx).toBeGreaterThanOrEqual(0);
    expect(aIdx).toBeLessThan(bIdx);
  });

  it("drops low-rank files first when budget shrinks (AC-002)", () => {
    const defs = [
      def("focus.ts", "ff"),
      def("hub.ts", "hh"),
      def("leaf.ts", "ll"),
      def("noise.ts", "nn"),
    ];
    // many files cite hub → hub high rank; noise isolated low rank
    const refs = [
      ref("focus.ts", "hh"),
      ref("leaf.ts", "hh"),
      ref("hub.ts", "ll"),
    ];
    const graph = buildCodeGraph({ defs, refs });
    const generous = repoMapSlice(graph, {
      focus_files: ["focus.ts"],
      token_budget: 10_000,
    });
    expect(generous).toContain("noise.ts");
    const tight = repoMapSlice(graph, {
      focus_files: ["focus.ts"],
      token_budget: 18,
    });
    expect(tight).toContain("focus.ts");
    expect(tight).not.toContain("noise.ts");
  });
});
