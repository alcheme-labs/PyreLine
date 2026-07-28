import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../../src/kernel/db.js";
import { migrate } from "../../../src/kernel/migrate.js";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";
import { EffectJournal } from "../../../src/kernel/effect-journal.js";
import { ApprovalStore } from "../../../src/kernel/approval-store.js";
import { EventStore } from "../../../src/kernel/event-store.js";
import { HookPipeline } from "../../../src/agent/hooks.js";
import { evaluateToolCall } from "../../../src/agent/permission.js";
import { buildToolset } from "../../../src/agent/tools/index.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../../src/agent/operations.js";
import { createToolNodeAdapter } from "../../../src/agent/nodes/tool-node.js";
import type { NodeExecutionContext } from "../../../src/agent/model-node.js";
import { contentHash } from "../../../src/kernel/canonical.js";
import { newId } from "../../../src/kernel/ids.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = pathJoin(__dirname, "../../../migrations");

function ctx(
  root: string,
  over: Partial<NodeExecutionContext> = {},
): NodeExecutionContext {
  const capability = {
    version: 1,
    allow_tools: ["read", "bash"],
    deny_tools: [] as string[],
    fs_read: ["**/*"],
    fs_write: [] as string[],
    shell: "ask" as const,
    network: "deny" as const,
    secrets_access: "deny" as const,
  };
  return {
    run_id: "r1",
    node_id: "t1",
    execution_id: newId(),
    execution_plan_hash: "sha256:p",
    run_contract_version: "1",
    state_version: 0,
    lineage_epoch: 1,
    fencing_token: "f1",
    capability_envelope: capability,
    capability_envelope_hash: contentHash(capability),
    budget: { max_tool_calls: 10 },
    project_root: root,
    abort_signal: new AbortController().signal,
    goal_spine_version: 1,
    task_id: "task1",
    fs: localFsOperations(root),
    shell: localShellOperations(),
    node_config: { tool_name: "read" },
    ...over,
  };
}

describe("ToolNode", () => {
  it("read tool succeeds and emits observation envelope", async () => {
    const root = mkdtempSync(join(tmpdir(), "xh-tool-"));
    writeFileSync(join(root, "a.txt"), "hello");
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const tools = new Map(
      buildToolset({
        fs: localFsOperations(root),
        shell: localShellOperations(),
        projectRoot: root,
      }).map((t) => [t.name, t]),
    );
    const adapter = createToolNodeAdapter({
      tools,
      effects: new EffectJournal(db),
      approvals: new ApprovalStore(db),
      events: new EventStore(db),
      hooks: new HookPipeline([], new EventStore(db)),
      evaluate: evaluateToolCall,
    });
    const result = await adapter.execute(ctx(root), [
      {
        envelope_id: "e1",
        schema_ref: "tool_args",
        schema_version: "1",
        payload: { path: "a.txt" },
        producer: { run_id: "r1", node_id: "x", execution_id: "x" },
        target_binding_ref: "args",
        sequence: 0,
        content_hash: "h",
        provenance: [],
        goal_spine_version: 1,
        created_at: 1,
        sensitivity: "public",
      },
    ]);
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.outputs[0]?.payload).toMatchObject({
        content: expect.stringContaining("hello"),
      });
    }
  });

  it("dangerous shell asks → suspended with approval", async () => {
    const root = mkdtempSync(join(tmpdir(), "xh-tool2-"));
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const tools = new Map(
      buildToolset({
        fs: localFsOperations(root),
        shell: localShellOperations(),
        projectRoot: root,
      }).map((t) => [t.name, t]),
    );
    const approvals = new ApprovalStore(db);
    const adapter = createToolNodeAdapter({
      tools,
      effects: new EffectJournal(db),
      approvals,
      events: new EventStore(db),
      hooks: new HookPipeline([], new EventStore(db)),
      evaluate: evaluateToolCall,
    });
    const result = await adapter.execute(
      ctx(root, { node_config: { tool_name: "bash" } }),
      [
        {
          envelope_id: "e1",
          schema_ref: "tool_args",
          schema_version: "1",
          payload: { command: "rm -rf /" },
          producer: { run_id: "r1", node_id: "x", execution_id: "x" },
          target_binding_ref: "args",
          sequence: 0,
          content_hash: "h",
          provenance: [],
          goal_spine_version: 1,
          created_at: 1,
          sensitivity: "public",
        },
      ],
    );
    expect(result.status).toBe("suspended");
    expect(approvals.listPending().length).toBe(1);
  });
});
