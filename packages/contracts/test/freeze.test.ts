import { describe, expect, it } from "vitest";
import {
  generateSnapshots,
  readFrozenSnapshots,
} from "../scripts/freeze.js";

describe("frozen schema snapshots", () => {
  it("match regenerated snapshots exactly", () => {
    const generated = generateSnapshots();
    const frozen = readFrozenSnapshots();
    expect(Object.keys(frozen).sort()).toEqual(Object.keys(generated).sort());
    for (const name of Object.keys(generated)) {
      expect(frozen[name], name).toBe(generated[name]);
    }
  });
});
