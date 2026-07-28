import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { GoalSpineProjector } from "../../src/memory/goal-spine.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { SemanticStore } from "../../src/memory/semantic-store.js";
import { MemoryGraph } from "../../src/memory/memory-graph.js";
import { BruteCosineVectorIndex } from "../../src/memory/vector-brute.js";
import { MemoryContextBuilder } from "../../src/memory/memory-context.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const ledger = new LedgerStore(db);
  const spine = new GoalSpineProjector(db, ledger);
  const episodic = new EpisodicStore(db);
  const semantic = new SemanticStore(db);
  const graph = new MemoryGraph(db, ledger);
  const vectors = new BruteCosineVectorIndex(db);
  const builder = new MemoryContextBuilder(spine, episodic, {
    semantic,
    graph,
    vectors,
    embed: (text) => {
      // deterministic fake embed: first char code vs length
      const a = text.length % 7;
      const b = (text.charCodeAt(0) || 0) % 5;
      return new Float32Array([a, b, 1]);
    },
  });
  return { db, ledger, spine, episodic, semantic, graph, vectors, builder };
}

describe("MemoryContextBuilder M1", () => {
  it("keeps old relevant episode over recent noise and tags contested (AC-016)", () => {
    const { ledger, episodic, semantic, builder } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "Ship auth",
      goal: {
        goal_id: "g1",
        task_id: "pending",
        goal_spine_version: 0,
        objective: "Ship auth",
        constraints: [],
        definition_of_done: ["ok"],
      },
    });
    const old = episodic.write({
      scope: "task",
      task_id: t.task_id,
      kind: "failure",
      summary: "auth token refresh fails",
      salience: 0.95,
      goal_relevance: 0.95,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "old", produced_at: 1 },
      ],
    })!;
    for (let i = 0; i < 8; i++) {
      episodic.write({
        scope: "task",
        task_id: t.task_id,
        kind: "observation",
        summary: `noise-recent-${i}-` + "z".repeat(40),
        salience: 0.4,
        goal_relevance: 0.72,
        goal_spine_version: 2,
        provenance: [
          { origin_type: "run_event", origin_ref: `n${i}`, produced_at: 2 + i },
        ],
      });
    }

    const a = semantic.insert({
      scope: "task",
      task_id: t.task_id,
      statement: "retry_policy: exponential",
      confidence: 0.8,
      origin_type: "episode",
      origin_ref: old.episode_id,
      provenance: [
        {
          origin_type: "episode",
          origin_ref: old.episode_id,
          produced_at: 1,
        },
      ],
    });
    semantic.insert({
      scope: "task",
      task_id: t.task_id,
      statement: "retry_policy: linear",
      confidence: 0.7,
      origin_type: "episode",
      origin_ref: old.episode_id,
      provenance: [
        {
          origin_type: "episode",
          origin_ref: old.episode_id,
          produced_at: 2,
        },
      ],
    });
    void a;

    const ctx = builder.build({ task_id: t.task_id, token_budget: 400 });
    expect(ctx.episodes.some((e) => e.episode.summary.includes("auth token"))).toBe(
      true,
    );
    expect(
      ctx.episodes.some((e) => e.selection_reason.includes("contested_group:")),
    ).toBe(true);
    for (const item of ctx.episodes) {
      expect(item.selection_reason).toBeTruthy();
    }
    const bypass = builder.listSemanticsBypass(t.task_id);
    expect(bypass.contested.length).toBeGreaterThanOrEqual(2);
  });
});
