import { describe, expect, it } from "vitest";
import {
  SensitivitySchema,
  ProvenanceSchema,
  ErrorEnvelopeSchema,
  ResourceBudgetSchema,
  CapabilityEnvelopeSchema,
} from "../src/primitives.js";

describe("SensitivitySchema", () => {
  it("accepts public", () => {
    expect(SensitivitySchema.parse("public")).toBe("public");
  });
  it("rejects unknown", () => {
    expect(() => SensitivitySchema.parse("topsecret")).toThrow();
  });
});

describe("ProvenanceSchema", () => {
  it("accepts valid provenance", () => {
    const v = ProvenanceSchema.parse({
      origin_type: "user_input",
      origin_ref: "msg_1",
      produced_at: 1,
    });
    expect(v.origin_type).toBe("user_input");
  });
  it("rejects missing origin_ref", () => {
    expect(() =>
      ProvenanceSchema.parse({ origin_type: "user_input", produced_at: 1 }),
    ).toThrow();
  });
});

describe("ErrorEnvelopeSchema", () => {
  it("accepts valid envelope and defaults evidence", () => {
    const v = ErrorEnvelopeSchema.parse({
      code: "E_PERM",
      category: "permission",
      retryable: false,
      message: "denied",
    });
    expect(v.evidence).toEqual([]);
  });
  it("rejects invalid category", () => {
    expect(() =>
      ErrorEnvelopeSchema.parse({
        code: "E",
        category: "fatal",
        retryable: false,
        message: "x",
      }),
    ).toThrow();
  });
});

describe("ResourceBudgetSchema", () => {
  it("accepts empty budget", () => {
    expect(ResourceBudgetSchema.parse({})).toEqual({});
  });
  it("rejects non-positive max_tokens", () => {
    expect(() => ResourceBudgetSchema.parse({ max_tokens: 0 })).toThrow();
  });
});

describe("CapabilityEnvelopeSchema", () => {
  it("accepts valid envelope with defaults", () => {
    const v = CapabilityEnvelopeSchema.parse({
      version: 1,
      allow_tools: ["read_file"],
      fs_read: ["**/*"],
      fs_write: [],
      shell: "deny",
      network: "deny",
    });
    expect(v.deny_tools).toEqual([]);
    expect(v.secrets_access).toBe("deny");
  });
  it("rejects invalid shell", () => {
    expect(() =>
      CapabilityEnvelopeSchema.parse({
        version: 1,
        allow_tools: [],
        fs_read: [],
        fs_write: [],
        shell: "maybe",
        network: "deny",
      }),
    ).toThrow();
  });
});
