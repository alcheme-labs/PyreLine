import { describe, expect, it } from "vitest";
import type { NodeTypeContract } from "@xinhuo/contracts";
import { registerBuiltinNodeTypes } from "../../src/compiler/builtin-node-types.js";
import { NodeTypeRegistry } from "../../src/compiler/node-type-registry.js";
import { contentHash } from "../../src/kernel/canonical.js";

const sample: NodeTypeContract = {
  type_id: "custom.probe",
  contract_version: "1",
  config_schema: {},
  input_ports: [],
  output_ports: [],
  state_access: { read: [], write: [] },
  capability_requirements: [],
  effect_profile: "pure",
  lifecycle: {
    can_suspend: false,
    can_resume: false,
    can_cancel: true,
    can_compensate: false,
  },
  error_codes: [],
  ui_manifest: {},
};

describe("NodeTypeRegistry", () => {
  it("rejects duplicate type_id+contract_version", () => {
    const reg = new NodeTypeRegistry();
    reg.register(sample);
    expect(() => reg.register(sample)).toThrow(/conflict/);
  });

  it("returns null for unknown type", () => {
    const reg = new NodeTypeRegistry();
    expect(reg.get("nope", "1")).toBeNull();
  });

  it("adapterHash is stable and matches contentHash", () => {
    const reg = new NodeTypeRegistry();
    reg.register(sample);
    const a = reg.adapterHash("custom.probe", "1");
    const b = reg.adapterHash("custom.probe", "1");
    expect(a).toBe(b);
    expect(a).toBe(contentHash(sample));
  });
});

describe("registerBuiltinNodeTypes", () => {
  it("registers all M1 builtins without conflict", () => {
    const reg = new NodeTypeRegistry();
    registerBuiltinNodeTypes(reg);
    const ids = reg.list().map((t) => t.type_id).sort();
    expect(ids).toEqual([
      "condition",
      "human_approval",
      "ledger",
      "memory",
      "model.completion",
      "model.tool_loop",
      "subagent",
      "supervisor.clarify",
      "supervisor.guard",
      "supervisor.scale",
      "tool",
    ]);
    expect(reg.get("model.tool_loop", "1")?.effect_profile).toBe("non_idempotent");
    expect(reg.get("condition", "1")?.effect_profile).toBe("pure");
  });
});
