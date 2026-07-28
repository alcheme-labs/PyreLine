import { describe, expect, it } from "vitest";
import { createConditionNodeAdapter } from "../../../src/agent/nodes/condition-node.js";
import type { NodeExecutionContext } from "../../../src/agent/model-node.js";
import { contentHash } from "../../../src/kernel/canonical.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../../src/agent/operations.js";

function ctx(config: Record<string, unknown>): NodeExecutionContext {
  const capability = {
    version: 1,
    allow_tools: [],
    deny_tools: [] as string[],
    fs_read: [],
    fs_write: [],
    shell: "deny" as const,
    network: "deny" as const,
    secrets_access: "deny" as const,
  };
  return {
    run_id: "r1",
    node_id: "c1",
    execution_id: "x1",
    execution_plan_hash: "sha256:p",
    run_contract_version: "1",
    state_version: 0,
    lineage_epoch: 1,
    fencing_token: "f",
    capability_envelope: capability,
    capability_envelope_hash: contentHash(capability),
    budget: {},
    project_root: "/tmp",
    abort_signal: new AbortController().signal,
    goal_spine_version: 1,
    fs: localFsOperations("/tmp"),
    shell: localShellOperations(),
    node_config: config,
  };
}

const input = {
  envelope_id: "e1",
  schema_ref: "json",
  schema_version: "1",
  payload: { score: 5, flag: true },
  producer: { run_id: "r1", node_id: "x", execution_id: "x" },
  target_binding_ref: "value",
  sequence: 0,
  content_hash: "h",
  provenance: [] as [],
  goal_spine_version: 1,
  created_at: 1,
  sensitivity: "public" as const,
};

describe("ConditionNode", () => {
  it("true and false branches", async () => {
    const adapter = createConditionNodeAdapter();
    const t = await adapter.execute(
      ctx({ expression: { op: "gt", path: "score", value: 3 } }),
      [input],
    );
    expect(t.status).toBe("completed");
    if (t.status === "completed") {
      expect(t.outputs[0]?.payload).toEqual({ matched: true });
    }
    const f = await adapter.execute(
      ctx({ expression: { op: "eq", path: "flag", value: false } }),
      [input],
    );
    expect(f.status).toBe("completed");
    if (f.status === "completed") {
      expect(f.outputs[0]?.payload).toEqual({ matched: false });
    }
  });

  it("illegal path → failed validation", async () => {
    const adapter = createConditionNodeAdapter();
    const r = await adapter.execute(
      ctx({ expression: { op: "eq", path: "../../etc/passwd", value: 1 } }),
      [input],
    );
    expect(r.status).toBe("failed");
    if (r.status === "failed") {
      expect(r.error.category).toBe("validation");
    }
  });
});
