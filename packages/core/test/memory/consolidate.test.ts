import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { SemanticStore } from "../../src/memory/semantic-store.js";
import { ConsolidationService } from "../../src/memory/consolidate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const episodic = new EpisodicStore(db);
  const semantic = new SemanticStore(db);
  const consolidate = new ConsolidationService(db, episodic, semantic);
  return { db, episodic, semantic, consolidate };
}

describe("ConsolidationService", () => {
  it("clusters similar high-relevance episodes but does not auto-write semantic", () => {
    const { db, episodic, semantic, consolidate } = setup();
    for (const s of [
      "auth token refresh fails on 401",
      "auth token refresh fails on expiry",
      "unrelated noise about weather",
    ]) {
      episodic.write({
        scope: "task",
        task_id: "t1",
        kind: "failure",
        summary: s,
        salience: 0.9,
        goal_relevance: 0.9,
        goal_spine_version: 1,
        provenance: [
          { origin_type: "run_event", origin_ref: s, produced_at: 1 },
        ],
      });
    }

    const candidates = consolidate.proposeFromEpisodes("t1");
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates.every((c) => c.status === "pending_human")).toBe(true);
    const n = (
      db.prepare(`SELECT COUNT(*) AS n FROM memory_semantic`).get() as {
        n: number;
      }
    ).n;
    expect(n).toBe(0);
    void semantic;
  });

  it("accept writes semantic + evidence_for edges; reject does not", () => {
    const { db, episodic, consolidate } = setup();
    episodic.write({
      scope: "task",
      task_id: "t1",
      kind: "decision",
      summary: "use backoff for retries always",
      salience: 0.9,
      goal_relevance: 0.95,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e1", produced_at: 1 },
      ],
    });
    episodic.write({
      scope: "task",
      task_id: "t1",
      kind: "decision",
      summary: "use backoff for retries on 429",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e2", produced_at: 2 },
      ],
    });

    const [cand] = consolidate.proposeFromEpisodes("t1");
    expect(cand).toBeTruthy();
    const semantic_id = consolidate.accept(cand!.candidate_id, "human");
    expect(semantic_id).toBeTruthy();
    const edges = db
      .prepare(
        `SELECT * FROM memory_edge WHERE to_id = ? AND rel = 'evidence_for'`,
      )
      .all(semantic_id) as unknown[];
    expect(edges.length).toBeGreaterThanOrEqual(2);

    episodic.write({
      scope: "task",
      task_id: "t2",
      kind: "failure",
      summary: "disk full when writing logs xyz",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e3", produced_at: 3 },
      ],
    });
    episodic.write({
      scope: "task",
      task_id: "t2",
      kind: "failure",
      summary: "disk full when writing logs abc",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e4", produced_at: 4 },
      ],
    });
    const rejected = consolidate.proposeFromEpisodes("t2");
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    consolidate.reject(rejected[0]!.candidate_id, "human");
    const semCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM memory_semantic WHERE task_id = 't2'`,
        )
        .get() as { n: number }
    ).n;
    expect(semCount).toBe(0);
  });
});
