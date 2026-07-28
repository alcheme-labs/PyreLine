import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EpisodicStore, type NewEpisode } from "../../src/memory/episodic-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup(opts?: { taskBufferSize?: number }) {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const store = new EpisodicStore(db, opts);
  return { db, store };
}

function base(partial: Partial<NewEpisode> & Pick<NewEpisode, "summary" | "kind">): NewEpisode {
  return {
    scope: "task",
    task_id: "t1",
    kind: partial.kind,
    summary: partial.summary,
    salience: partial.salience ?? 0.5,
    goal_relevance: partial.goal_relevance ?? 0.5,
    goal_spine_version: partial.goal_spine_version ?? 1,
    provenance: partial.provenance ?? [
      { origin_type: "run_event", origin_ref: "e1", produced_at: 1 },
    ],
    run_id: partial.run_id,
    detail_ref: partial.detail_ref,
    pinned: partial.pinned,
  };
}

describe("EpisodicStore", () => {
  it("rejects low gate score writes", () => {
    const { store } = setup();
    // observation: surprise=0 importance=0 → score = 0.5*goal_relevance
    const rejected = store.write(
      base({ kind: "observation", summary: "noise", goal_relevance: 0.5, salience: 0.1 }),
    );
    // score = 0.5*0.5 + 0 + 0 = 0.25 < 0.35
    expect(rejected).toBeNull();
  });

  it("eviction skips pinned and failure episodes", () => {
    const { db, store } = setup({ taskBufferSize: 3 });
    const a = store.write(
      base({
        kind: "failure",
        summary: "fail-old",
        goal_relevance: 1,
        salience: 1,
      }),
    )!;
    const b = store.write(
      base({
        kind: "observation",
        summary: "obs-pinned",
        goal_relevance: 1,
        salience: 0.9,
      }),
    )!;
    store.pin(b.episode_id);
    const c = store.write(
      base({
        kind: "observation",
        summary: "obs-mid",
        goal_relevance: 0.8,
        salience: 0.5,
      }),
    )!;
    expect(a && b && c).toBeTruthy();

    // buffer full (3); next write should evict lowest score among non-pinned non-failure
    store.write(
      base({
        kind: "decision",
        summary: "new-decision",
        goal_relevance: 1,
        salience: 1,
      }),
    );

    const rows = db
      .prepare(`SELECT summary FROM episode WHERE task_id = 't1' ORDER BY created_at`)
      .all() as Array<{ summary: string }>;
    const summaries = rows.map((r) => r.summary);
    expect(summaries).toContain("fail-old");
    expect(summaries).toContain("obs-pinned");
    expect(summaries).not.toContain("obs-mid");
    expect(summaries).toContain("new-decision");
  });

  it("recall ranking is reproducible", () => {
    const { store } = setup();
    store.write(
      base({
        kind: "observation",
        summary: "low",
        goal_relevance: 0.7,
        salience: 0.2,
        goal_spine_version: 1,
      }),
    );
    store.write(
      base({
        kind: "observation",
        summary: "high",
        goal_relevance: 1,
        salience: 1,
        goal_spine_version: 1,
      }),
    );
    const r1 = store.recall({ task_id: "t1", goal_spine_version: 1, k: 2 });
    const r2 = store.recall({ task_id: "t1", goal_spine_version: 1, k: 2 });
    expect(r1.map((x) => x.episode.summary)).toEqual(r2.map((x) => x.episode.summary));
    expect(r1[0]!.episode.summary).toBe("high");
    expect(r1[0]!.selection_reason).toBeTruthy();
  });

  it("old failure outranks newer irrelevant observation (AC-016)", () => {
    const { store } = setup();
    store.write(
      base({
        kind: "failure",
        summary: "old-failure",
        goal_relevance: 0.9,
        salience: 0.9,
        goal_spine_version: 1,
      }),
    );
    // bump created_at artificially later for observation
    const obs = store.write(
      base({
        kind: "observation",
        summary: "new-noise",
        goal_relevance: 0.2,
        salience: 0.2,
        goal_spine_version: 2,
      }),
    );
    expect(obs).toBeNull(); // score = 0.5*0.2 = 0.1 < 0.35

    const kept = store.write(
      base({
        kind: "observation",
        summary: "new-weak",
        goal_relevance: 0.72,
        salience: 0.3,
        goal_spine_version: 2,
      }),
    );
    // score = 0.5*0.72 = 0.36 >= 0.35
    expect(kept).not.toBeNull();

    const recalled = store.recall({ task_id: "t1", goal_spine_version: 2, k: 2 });
    expect(recalled[0]!.episode.summary).toBe("old-failure");
    expect(recalled[0]!.episode.goal_spine_version).toBe(1);
  });
});
