import { describe, expect, it, vi } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { HookDecision } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import {
  HookPipeline,
  type Hook,
  type HookContext,
  type HookPoint,
} from "../../src/agent/hooks.js";
import { deviationGuardHook } from "../../src/agent/deviation-guard.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  db.prepare(
    `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
     VALUES ('r1', 'l1', 'running', '{}', '{}', 0, 1, 1)`,
  ).run();
  const events = new EventStore(db);
  return { db, events };
}

function allowHook(
  name: string,
  points: HookPoint[],
  decision: HookDecision,
  opts?: { mandatory?: boolean; timeout_ms?: number; delay_ms?: number; throw?: boolean },
): Hook {
  return {
    name,
    points,
    mandatory: opts?.mandatory ?? false,
    timeout_ms: opts?.timeout_ms ?? 1000,
    async run() {
      if (opts?.throw) throw new Error("boom");
      if (opts?.delay_ms) {
        await new Promise((r) => setTimeout(r, opts.delay_ms));
      }
      return decision;
    },
  };
}

const baseCtx = (over: Partial<HookContext> = {}): HookContext => ({
  run_id: "r1",
  node_id: "n1",
  execution_id: "e1",
  ...over,
});

describe("HookPipeline", () => {
  it("concatenates equal-rank steer messages", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook("goal", ["before_turn"], {
          decision: "steer",
          steer_message: "GOAL recover",
          evidence: ["g"],
        }),
        allowHook("sup", ["before_turn"], {
          decision: "steer",
          steer_message: "GUARD memory",
          evidence: ["s"],
        }),
      ],
      events,
    );
    const d = await pipe.dispatch("before_turn", baseCtx());
    expect(d.decision).toBe("steer");
    expect(d.steer_message).toContain("GOAL recover");
    expect(d.steer_message).toContain("GUARD memory");
  });

  it("folds warn into steer so goal_check warn is not dropped", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook("goal", ["before_turn"], {
          decision: "warn",
          reason: "疑似偏离",
          evidence: ["g"],
        }),
        allowHook("sup", ["before_turn"], {
          decision: "steer",
          steer_message: "GUARD memory",
          evidence: ["s"],
        }),
      ],
      events,
    );
    const d = await pipe.dispatch("before_turn", baseCtx());
    expect(d.decision).toBe("steer");
    expect(d.steer_message).toContain("GUARD memory");
    expect(d.steer_message).toContain("WARN:");
    expect(d.steer_message).toContain("疑似偏离");
  });

  it("ask keeps attached steer_message for pre-suspend inject", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook("goal", ["before_turn"], {
          decision: "ask",
          reason: "drift?",
          evidence: ["g"],
        }),
        allowHook("sup", ["before_turn"], {
          decision: "steer",
          steer_message: "GUARD memory",
          evidence: ["s"],
        }),
      ],
      events,
    );
    const d = await pipe.dispatch("before_turn", baseCtx());
    expect(d.decision).toBe("ask");
    expect(d.steer_message).toContain("GUARD memory");
  });

  it("merges decisions block > ask > steer > warn > allow", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook("a", ["before_tool"], { decision: "allow", evidence: [] }),
        allowHook("w", ["before_tool"], {
          decision: "warn",
          reason: "w",
          evidence: ["w"],
        }),
        allowHook("s", ["before_tool"], {
          decision: "steer",
          steer_message: "fix it",
          evidence: ["s"],
        }),
        allowHook("k", ["before_tool"], {
          decision: "ask",
          reason: "need human",
          evidence: ["k"],
        }),
      ],
      events,
    );
    const d = await pipe.dispatch("before_tool", baseCtx());
    expect(d.decision).toBe("ask");

    const pipe2 = new HookPipeline(
      [
        allowHook("k", ["before_tool"], { decision: "ask", evidence: [] }),
        allowHook("b", ["before_tool"], {
          decision: "block",
          reason: "no",
          evidence: ["b"],
        }),
      ],
      events,
    );
    expect((await pipe2.dispatch("before_tool", baseCtx())).decision).toBe(
      "block",
    );
  });

  it("mandatory timeout becomes block (R-16)", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook(
          "slow",
          ["before_tool"],
          { decision: "allow", evidence: [] },
          { mandatory: true, timeout_ms: 50, delay_ms: 200 },
        ),
      ],
      events,
    );
    const d = await pipe.dispatch("before_tool", baseCtx());
    expect(d.decision).toBe("block");
    const ev = events.listByRun("r1").filter((e) => e.type === "hook_decision");
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(ev.some((e) => (e.payload as { decision?: string }).decision === "block")).toBe(
      true,
    );
  });

  it("mandatory throw becomes block", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook(
          "bad",
          ["before_tool"],
          { decision: "allow", evidence: [] },
          { mandatory: true, throw: true },
        ),
      ],
      events,
    );
    expect((await pipe.dispatch("before_tool", baseCtx())).decision).toBe(
      "block",
    );
  });

  it("optional failure becomes warn", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [
        allowHook(
          "opt",
          ["before_tool"],
          { decision: "allow", evidence: [] },
          { mandatory: false, throw: true },
        ),
      ],
      events,
    );
    expect((await pipe.dispatch("before_tool", baseCtx())).decision).toBe(
      "warn",
    );
  });

  it("every dispatch writes hook_decision event", async () => {
    const { events } = setup();
    const pipe = new HookPipeline(
      [allowHook("a", ["before_run"], { decision: "allow", evidence: [] })],
      events,
    );
    await pipe.dispatch("before_run", baseCtx());
    const ev = events.listByRun("r1").filter((e) => e.type === "hook_decision");
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(ev.some((e) => (e.payload as { decision?: string }).decision === "allow")).toBe(
      true,
    );
    expect(ev.some((e) => (e.payload as { point?: string }).point === "before_run")).toBe(
      true,
    );
  });

  it("does not misreport event persistence failure as a hook block", async () => {
    const append = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("database or disk is full");
      });
    const events = { append } as unknown as EventStore;
    const pipe = new HookPipeline(
      [allowHook("guard", ["before_completion"], { decision: "allow", evidence: [] }, { mandatory: true })],
      events,
    );

    await expect(
      pipe.dispatch("before_completion", baseCtx({ evidence_refs: ["ev1"] })),
    ).rejects.toThrow("database or disk is full");
    expect(append).toHaveBeenCalledTimes(1);
  });
});

describe("deviationGuardHook", () => {
  function seedFailures(
    events: EventStore,
    n: number,
    tool_name = "bash",
    request_hash = "sha256:x",
  ) {
    for (let i = 0; i < n; i++) {
      events.append({
        run_id: "r1",
        type: "tool_settled",
        payload: { tool_name, request_hash, ok: false },
      });
    }
  }

  it("consecutive same-hash failures: 2→ask, 3→block", async () => {
    const { db, events } = setup();
    const hook = deviationGuardHook({ db });
    const pipe = new HookPipeline([hook], events);

    seedFailures(events, 2);
    const ask = await pipe.dispatch(
      "before_tool",
      baseCtx({ tool_name: "bash", request_hash: "sha256:x" }),
    );
    expect(ask.decision).toBe("ask");

    seedFailures(events, 1);
    const block = await pipe.dispatch(
      "before_tool",
      baseCtx({ tool_name: "bash", request_hash: "sha256:x" }),
    );
    expect(block.decision).toBe("block");
  });

  it("budget overrun blocks", async () => {
    const { db, events } = setup();
    db.prepare(
      `INSERT INTO run_state (run_id, path, value, version, updated_at)
       VALUES ('r1', 'control.usage', ?, 1, 1)`,
    ).run(JSON.stringify({ tokens: 100, tool_calls: 5 }));
    const hook = deviationGuardHook({ db });
    const pipe = new HookPipeline([hook], events);
    const d = await pipe.dispatch(
      "before_tool",
      baseCtx({
        tool_name: "read",
        request_hash: "sha256:a",
        budget: { max_tokens: 50, max_tool_calls: 10 },
      }),
    );
    expect(d.decision).toBe("block");
    expect(d.reason).toMatch(/budget/i);
  });

  it("known failure episode summary prefix → warn", async () => {
    const { db, events } = setup();
    db.prepare(
      `INSERT INTO episode (episode_id, scope, task_id, kind, summary, salience, goal_relevance, goal_spine_version, provenance, created_at)
       VALUES ('ep1', 'project', 't1', 'failure', 'bash: rm failed on /tmp', 1, 1, 1, '[]', 1)`,
    ).run();
    const hook = deviationGuardHook({ db });
    const pipe = new HookPipeline([hook], events);
    const d = await pipe.dispatch(
      "before_tool",
      baseCtx({
        tool_name: "bash",
        request_hash: "sha256:new",
        tool_target: "bash: rm failed on /tmp/x",
        scope: "project",
      }),
    );
    expect(d.decision).toBe("warn");
    expect(d.evidence.some((e) => e.includes("ep1"))).toBe(true);
  });

  it("before_completion asks when evidence_refs empty", async () => {
    const { db, events } = setup();
    const hook = deviationGuardHook({ db });
    const pipe = new HookPipeline([hook], events);
    const empty = await pipe.dispatch(
      "before_completion",
      baseCtx({ evidence_refs: [] }),
    );
    expect(empty.decision).toBe("ask");
    const ok = await pipe.dispatch(
      "before_completion",
      baseCtx({ evidence_refs: ["ev1"] }),
    );
    expect(ok.decision).toBe("allow");
  });
});
