import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { extractFailureChain, persistChain } from "../../src/memory/causal-chain.js";
import { CausalExperienceStore } from "../../src/memory/causal-experience.js";
import { MemoryGraph } from "../../src/memory/memory-graph.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { lessonsFromCluster } from "../../src/memory/causal-lesson.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

describe("extractFailureChain", () => {
  it("builds 2–5 step chain and persist is idempotent", () => {
    const events = [
      {
        event_id: "1",
        run_id: "r",
        type: "tool_settled",
        payload: { tool_name: "read", ok: true },
        created_at: 1,
      },
      {
        event_id: "2",
        run_id: "r",
        type: "tool_settled",
        payload: { tool_name: "bash", ok: false, error: "ENOENT" },
        created_at: 2,
      },
    ];
    let n = 0;
    const chain = extractFailureChain(events, (step) => {
      n += 1;
      return `ep-${n}-${step.kind}`;
    });
    expect(chain.steps.length).toBeGreaterThanOrEqual(2);
    expect(chain.edges.length).toBeGreaterThanOrEqual(1);
    expect(chain.edges.length).toBeLessThanOrEqual(4);

    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const ledger = new LedgerStore(db);
    const graph = new MemoryGraph(db, ledger);
    const causal = new CausalExperienceStore(db);
    const lesson = causal.put(
      lessonsFromCluster({
        scope: "task",
        scope_ref: "t1",
        state_digest: "tool=bash",
        action: "tool:bash",
        outcome: "failure",
        confidence: 0.8,
        source_run_id: "r",
        policy: "avoid",
        because: "x",
        signatures: ["tool:bash"],
        harm_score: 0.7,
      }),
    );
    // seed episodes referenced by chain
    for (const s of chain.steps) {
      db.prepare(
        `INSERT INTO episode (
           episode_id, scope, task_id, kind, summary, salience, goal_relevance,
           goal_spine_version, provenance, pinned, created_at
         ) VALUES (?, 'task', 't1', 'failure', ?, 0.8, 0.9, 1, '[]', 0, ?)`,
      ).run(s.episode_id, s.label, Date.now());
    }
    persistChain(graph, causal, lesson.experience_id, chain, "t1");
    persistChain(graph, causal, lesson.experience_id, chain, "t1");
    const edges = db
      .prepare(
        `SELECT COUNT(*) AS n FROM memory_edge WHERE rel IN ('precedes','causes')`,
      )
      .get() as { n: number };
    expect(edges.n).toBe(chain.edges.length);
    expect(causal.get(lesson.experience_id)!.evidence.episode_ids.length).toBe(
      chain.steps.length,
    );
  });
});
