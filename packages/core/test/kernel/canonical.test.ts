import { describe, expect, it } from "vitest";
import { contentHash, CANONICAL_FORMAT_VERSION } from "../../src/kernel/canonical.js";

describe("contentHash", () => {
  it("is key-order independent", () => {
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
  });

  it("treats 1.0 and 1 as the same number", () => {
    expect(contentHash({ n: 1.0 })).toBe(contentHash({ n: 1 }));
  });

  it("differs for different values", () => {
    expect(contentHash({ n: 1 })).not.toBe(contentHash({ n: 2 }));
  });

  it("returns sha256: prefix with fixed length 71", () => {
    const h = contentHash({ x: true });
    expect(h.startsWith("sha256:")).toBe(true);
    expect(h.length).toBe(71);
  });

  it("exposes canonical format version 1", () => {
    expect(CANONICAL_FORMAT_VERSION).toBe(1);
  });
});
