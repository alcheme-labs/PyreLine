import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { HookPipeline } from "../../src/agent/hooks.js";
import { deviationGuardHook } from "../../src/agent/deviation-guard.js";
import { createMemoryNodeAdapter } from "../../src/agent/nodes/memory-node.js";
import { createToolNodeAdapter } from "../../src/agent/nodes/tool-node.js";
import { MemoryContextBuilder } from "../../src/memory/memory-context.js";
import { GoalSpineProjector } from "../../src/memory/goal-spine.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { EffectJournal } from "../../src/kernel/effect-journal.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import { contentHash } from "../../src/kernel/canonical.js";
import type { NodeExecutionContext } from "../../src/agent/model-node.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";
import type { XhTool } from "../../src/agent/tools/index.js";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function baseCtx(over: Partial<{
  run_id: string;
  task_id: string;
  tool_name: string;
  request_hash: string;
  tool_target: string;
  tool_failed: boolean;
}> = {}) {
  return {
    run_id: over.run_id ?? "r1",
    node_id: "n1",
    execution_id: "e1",
    tool_name: over.tool_name ?? "bash",
    request_hash: over.request_hash ?? "sha256:x",
    tool_target: over.tool_target ?? "bash: rm -rf /tmp/x",
    task_id: over.task_id ?? "t1",
    scope: "task",
    tool_failed: over.tool_failed,
  };
}

describe("AC-015 free-loop and LoopSpec hook parity", () => {
  it("same mandatory deviation_guard warns before action on known failure for both paths", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r-free', 'l1', 'running', '{}', '{}', 0, 1, 1),
              ('r-loop', 'l2', 'running', '{}', '{}', 0, 1, 1)`,
    ).run();

    const episodic = new EpisodicStore(db);
    episodic.write({
      scope: "task",
      task_id: "t1",
      kind: "failure",
      summary: "bash: rm -rf /tmp",
      salience: 1,
      goal_relevance: 1,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "seed", produced_at: 1 },
      ],
    });

    const hook = deviationGuardHook({ db, episodic });
    const eventsFree = new EventStore(db);
    const eventsLoop = new EventStore(db);
    const freePipe = new HookPipeline([hook], eventsFree);
    const loopPipe = new HookPipeline([hook], eventsLoop);

    const target = "bash: rm -rf /tmp/x";
    const freeBefore = await freePipe.dispatch(
      "before_tool",
      baseCtx({ run_id: "r-free", tool_target: target }),
    );
    const loopBefore = await loopPipe.dispatch(
      "before_tool",
      baseCtx({ run_id: "r-loop", tool_target: target }),
    );

    expect(freeBefore.decision).toBe("warn");
    expect(loopBefore.decision).toBe("warn");
    expect(freeBefore.reason).toBe(loopBefore.reason);
    expect(hook.mandatory).toBe(true);
    expect(hook.name).toBe("deviation_guard");

    // unexpected failure → episode with provenance (both paths)
    const freeAfter = await freePipe.dispatch(
      "after_tool",
      baseCtx({
        run_id: "r-free",
        tool_target: target,
        tool_failed: true,
        request_hash: "sha256:free",
      }),
    );
    const loopAfter = await loopPipe.dispatch(
      "after_tool",
      baseCtx({
        run_id: "r-loop",
        tool_target: target,
        tool_failed: true,
        request_hash: "sha256:loop",
      }),
    );
    expect(freeAfter.evidence.some((e) => e.startsWith("episode:"))).toBe(true);
    expect(loopAfter.evidence.some((e) => e.startsWith("episode:"))).toBe(true);

    const failures = db
      .prepare(
        `SELECT episode_id, provenance FROM episode WHERE kind = 'failure' AND summary = ?`,
      )
      .all(target) as Array<{ episode_id: string; provenance: string }>;
    expect(failures.length).toBeGreaterThanOrEqual(2);
    for (const f of failures) {
      const prov = JSON.parse(f.provenance) as Array<{ origin_ref: string }>;
      expect(prov[0]!.origin_ref).toMatch(/^r-(free|loop):/);
    }
  });

  it("MemoryNode surfaces known_failures; ToolNode before_tool uses same hook", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const p = ledger.createProject({ root_path: "/tmp", name: "p" });
    const t = ledger.createTask({ project_id: p.project_id, title: "t" });
    const episodic = new EpisodicStore(db);
    episodic.write({
      scope: "task",
      task_id: t.task_id,
      kind: "failure",
      summary: "bash: dangerous",
      salience: 1,
      goal_relevance: 1,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "s", produced_at: 1 },
      ],
    });

    const builder = new MemoryContextBuilder(
      new GoalSpineProjector(db, ledger),
      episodic,
    );
    const mem = createMemoryNodeAdapter({ builder });
    const capability = {
      version: 1,
      allow_tools: ["bash"],
      deny_tools: [] as string[],
      fs_read: [],
      fs_write: [],
      shell: "allow" as const,
      network: "deny" as const,
      secrets_access: "deny" as const,
    };
    const nctx: NodeExecutionContext = {
      run_id: "r1",
      node_id: "mem",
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
      task_id: t.task_id,
      fs: localFsOperations("/tmp"),
      shell: localShellOperations(),
    };
    const memResult = await mem.execute(nctx, []);
    expect(memResult.status).toBe("completed");
    if (memResult.status === "completed") {
      const payload = memResult.outputs[0]!.payload as {
        known_failures: Array<{ summary: string }>;
      };
      expect(payload.known_failures.some((f) => f.summary.includes("dangerous"))).toBe(
        true,
      );
    }

    db.prepare(
      `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
       VALUES ('r1', 'l1', 'running', '{}', '{}', 0, 1, 1)`,
    ).run();
    const events = new EventStore(db);
    const hooks = new HookPipeline([deviationGuardHook({ db, episodic })], events);
    const failingBash: XhTool = {
      name: "bash",
      description: "bash",
      params_schema: z.object({ command: z.string() }).passthrough(),
      effect_profile: "read_only",
      async execute() {
        return { content: "fail", is_error: true };
      },
    };
    const toolAdapter = createToolNodeAdapter({
      tools: new Map([["bash", failingBash]]),
      effects: new EffectJournal(db),
      approvals: new ApprovalStore(db),
      events,
      hooks,
      evaluate: () => ({ decision: "allow" as const }),
    });
    toolAdapter.setConfig?.({ tool_name: "bash" });
    const toolResult = await toolAdapter.execute(
      {
        ...nctx,
        node_id: "tool",
        node_config: { tool_name: "bash" },
      },
      [
        {
          envelope_id: "e1",
          schema_ref: "tool_request",
          schema_version: "1",
          payload: { command: "dangerous" },
          producer: { run_id: "r1", node_id: "m", execution_id: "x" },
          target_binding_ref: "req",
          sequence: 0,
          content_hash: "h",
          provenance: [],
          goal_spine_version: 1,
          created_at: 1,
          sensitivity: "internal",
        },
      ],
    );
    // may fail on tool error after warn — ensure hook fired
    const hookEv = events
      .listByRun("r1")
      .filter((e) => e.type === "hook_decision");
    expect(
      hookEv.some(
        (e) =>
          (e.payload as { hook?: string; point?: string }).hook ===
            "deviation_guard" &&
          (e.payload as { point?: string }).point === "before_tool",
      ),
    ).toBe(true);
    void toolResult;
  });
});
