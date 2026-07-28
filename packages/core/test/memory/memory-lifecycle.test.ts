import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { CausalExperienceStore } from "../../src/memory/causal-experience.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { MemoryLifecycleService } from "../../src/memory/memory-lifecycle.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("MemoryLifecycleService", () => {
  it("promotes high harm, archives cold low-score, respects quota", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const causal = new CausalExperienceStore(db);
    const episodic = new EpisodicStore(db);
    const life = new MemoryLifecycleService(db, causal);

    life.setSettings({
      enabled: true,
      period_hours: 24,
      daily_quota: 10,
      defer_on_overload: true,
      harm_promote: 0.7,
      heat_promote: 0.9,
      cold_harm_max: 0.4,
      cold_heat_max: 0.3,
      cold_age_hours: 0.0001,
    });

    episodic.write({
      scope: "task",
      task_id: "t1",
      kind: "failure",
      summary: "tool bash failed hard",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [],
    });
    // age cold observation
    const obs = episodic.write({
      scope: "task",
      task_id: "t1",
      kind: "observation",
      summary: "noise note",
      salience: 0.5,
      goal_relevance: 0.8,
      goal_spine_version: 1,
      provenance: [],
    });
    expect(obs).not.toBeNull();
    db.prepare(
      `UPDATE episode SET created_at = ?, harm_score = 0.2, heat = 0.05, tier = 'short',
           goal_relevance = 0.2, salience = 0.1
       WHERE episode_id = ?`,
    ).run(Date.now() - 3600_000, obs!.episode_id);

    const r1 = life.runTick({ max_ms: 5000 });
    expect(r1.processed).toBeGreaterThan(0);

    const failRow = db
      .prepare(
        `SELECT tier FROM episode WHERE summary LIKE 'tool bash%'`,
      )
      .get() as { tier: string };
    expect(failRow.tier).toBe("long");

    // force another tick to process cold
    for (let i = 0; i < 5; i++) life.runTick({ max_ms: 5000 });
    const cold = db
      .prepare(`SELECT tier FROM episode WHERE episode_id = ?`)
      .get(obs!.episode_id) as { tier: string };
    expect(cold.tier).toBe("archived");
    expect(life.listCleanupReminders().length).toBeGreaterThan(0);
  });
});
