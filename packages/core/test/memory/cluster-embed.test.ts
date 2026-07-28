import { describe, expect, it } from "vitest";
import { clusterByCosine, cosineSim } from "../../src/memory/cluster-embed.js";

describe("clusterByCosine", () => {
  it("clusters near vectors and drops singletons / orthogonals", () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0.99, 0.01, 0]);
    const c = new Float32Array([0, 1, 0]);
    expect(cosineSim(a, b)).toBeGreaterThan(0.9);
    const groups = clusterByCosine(
      [
        { id: "a", vector: a },
        { id: "b", vector: b },
        { id: "c", vector: c },
      ],
      0.9,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sort()).toEqual(["a", "b"]);
  });
});
