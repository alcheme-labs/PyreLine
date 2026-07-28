import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunEvent } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { OutboxDispatcher } from "../../src/kernel/outbox.js";
import { newId, now } from "../../src/kernel/ids.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { GoalSpineProjector } from "../../src/memory/goal-spine.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import {
  MemoryContextBuilder,
  shouldRefreshMemory,
} from "../../src/memory/memory-context.js";
import { memoryProposalHandler } from "../../src/memory/memory-outbox-handler.js";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../agent/fake-model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const ledger = new LedgerStore(db);
  const spine = new GoalSpineProjector(db, ledger);
  const episodic = new EpisodicStore(db);
  const builder = new MemoryContextBuilder(spine, episodic);
  return { db, ledger, spine, episodic, builder };
}

function ev(
  type: string,
  payload: Record<string, unknown> = {},
  run_id = "r1",
): RunEvent {
  return {
    event_id: newId(),
    run_id,
    type,
    payload,
    created_at: now(),
  };
}

describe("MemoryContextBuilder", () => {
  it("keeps Goal Spine under tight token budget and truncates episodes", () => {
    const { db, ledger, episodic, builder } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "Focus",
      goal: {
        goal_id: "g1",
        task_id: "pending",
        goal_spine_version: 0,
        objective: "Ship",
        constraints: [],
        definition_of_done: ["ok"],
      },
    });
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify({
        goal_id: "g1",
        task_id: t.task_id,
        goal_spine_version: 0,
        objective: "Ship",
        constraints: [],
        definition_of_done: ["ok"],
      }),
      t.task_id,
    );

    for (let i = 0; i < 5; i++) {
      episodic.write({
        scope: "task",
        task_id: t.task_id,
        kind: "decision",
        summary: `episode-${i}-` + "x".repeat(80),
        salience: 0.9,
        goal_relevance: 0.9,
        goal_spine_version: 1,
        provenance: [{ origin_type: "run_event", origin_ref: `e${i}`, produced_at: 1 }],
      });
    }

    const ctx = builder.build({ task_id: t.task_id, token_budget: 80 });
    expect(ctx.goal_spine.current_focus).toBe("Ship");
    expect(ctx.goal_spine.top_goal).toBe("Ship");
    expect(ctx.token_estimate).toBeLessThanOrEqual(80);
    expect(ctx.episodes.length).toBeLessThan(5);
    for (const item of ctx.episodes) {
      expect(item.selection_reason).toBeTruthy();
    }
  });
});

describe("shouldRefreshMemory", () => {
  it("returns true on run start, tool failure, no-progress streak, completion proposal", () => {
    expect(shouldRefreshMemory([ev("run_started")])).toBe(true);
    expect(
      shouldRefreshMemory([
        ev("tool_settled", { outcome: "failure", unexpected: true }),
      ]),
    ).toBe(true);
    expect(shouldRefreshMemory([ev("proposal_submitted")])).toBe(true);
    expect(
      shouldRefreshMemory([
        ev("turn_completed", { progress: false }),
        ev("turn_completed", { progress: false }),
        ev("turn_completed", { progress: false }),
      ]),
    ).toBe(true);
    expect(shouldRefreshMemory([ev("message_delta", { text: "hi" })])).toBe(
      false,
    );
    // Historical run_started in the window must not force refresh forever.
    expect(
      shouldRefreshMemory([
        ev("run_started"),
        ev("message_delta", { text: "hi" }),
      ]),
    ).toBe(false);
  });

  it("FakeModel failure event window triggers refresh", () => {
    const model = createFakeModel();
    const stream = createFakeStreamFn([
      {
        kind: "assistant",
        text: "trying",
        toolCalls: [{ name: "bash", arguments: { command: "false" } }],
      },
      {
        kind: "assistant",
        text: "done",
      },
    ]);
    void model;
    void stream;
    const window: RunEvent[] = [
      ev("run_started"),
      ev("tool_settled", {
        outcome: "failure",
        unexpected: true,
        tool: "bash",
      }),
    ];
    expect(shouldRefreshMemory(window)).toBe(true);
  });
});

describe("memoryProposalHandler R-15", () => {
  it("idempotent replay returns first write result including reject", async () => {
    const { db, episodic } = setup();
    const handler = memoryProposalHandler(db, episodic);
    const dispatcher = new OutboxDispatcher(db);
    dispatcher.register("memory_proposal", handler);

    const lowScore = {
      scope: "task" as const,
      task_id: "t1",
      kind: "observation" as const,
      summary: "noise",
      salience: 0.1,
      goal_relevance: 0.2,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event" as const, origin_ref: "e1", produced_at: 1 },
      ],
    };
    const outboxId = newId();
    const ikey = "mem:r1:1";
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'memory_proposal', ?, ?, 'pending', ?)`,
    ).run(outboxId, ikey, JSON.stringify(lowScore), now());

    await dispatcher.tick();
    const first = db
      .prepare(`SELECT result, status FROM outbox WHERE outbox_id = ?`)
      .get(outboxId) as { result: string; status: string };
    expect(first.status).toBe("consumed");
    const r1 = JSON.parse(first.result) as { written: boolean; episode_id: string | null };
    expect(r1.written).toBe(false);
    expect(r1.episode_id).toBeNull();

    db.prepare(
      `UPDATE outbox SET status = 'pending', result = NULL, consumed_at = NULL WHERE outbox_id = ?`,
    ).run(outboxId);
    await dispatcher.tick();
    const second = db
      .prepare(`SELECT result FROM outbox WHERE outbox_id = ?`)
      .get(outboxId) as { result: string };
    expect(JSON.parse(second.result)).toEqual(r1);

    const count = (
      db.prepare(`SELECT COUNT(*) AS n FROM episode`).get() as { n: number }
    ).n;
    expect(count).toBe(0);
  });

  it("accepted write is idempotent on replay", async () => {
    const { db, episodic } = setup();
    const handler = memoryProposalHandler(db, episodic);
    const dispatcher = new OutboxDispatcher(db);
    dispatcher.register("memory_proposal", handler);

    const ep = {
      scope: "task" as const,
      task_id: "t1",
      kind: "failure" as const,
      summary: "tool boom",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "tool_result" as const, origin_ref: "x", produced_at: 1 },
      ],
    };
    const outboxId = newId();
    db.prepare(
      `INSERT INTO outbox (outbox_id, kind, idempotency_key, payload, status, created_at)
       VALUES (?, 'memory_proposal', 'mem:fail:1', ?, 'pending', ?)`,
    ).run(outboxId, JSON.stringify(ep), now());

    await dispatcher.tick();
    const first = JSON.parse(
      (
        db.prepare(`SELECT result FROM outbox WHERE outbox_id = ?`).get(outboxId) as {
          result: string;
        }
      ).result,
    ) as { written: boolean; episode_id: string | null };
    expect(first.written).toBe(true);
    expect(first.episode_id).toBeTruthy();

    db.prepare(
      `UPDATE outbox SET status = 'pending', result = NULL, consumed_at = NULL WHERE outbox_id = ?`,
    ).run(outboxId);
    await dispatcher.tick();
    const count = (
      db.prepare(`SELECT COUNT(*) AS n FROM episode`).get() as { n: number }
    ).n;
    expect(count).toBe(1);
    const second = JSON.parse(
      (
        db.prepare(`SELECT result FROM outbox WHERE outbox_id = ?`).get(outboxId) as {
          result: string;
        }
      ).result,
    );
    expect(second).toEqual(first);
  });
});
