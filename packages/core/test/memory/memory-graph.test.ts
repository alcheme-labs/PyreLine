import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { EpisodicStore } from "../../src/memory/episodic-store.js";
import { SemanticStore } from "../../src/memory/semantic-store.js";
import { MemoryGraph } from "../../src/memory/memory-graph.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const ledger = new LedgerStore(db);
  const graph = new MemoryGraph(db, ledger);
  const episodic = new EpisodicStore(db);
  const semantic = new SemanticStore(db);
  return { db, ledger, graph, episodic, semantic };
}

describe("MemoryGraph", () => {
  it("anchors subjects to tasks and returns neighborhood", () => {
    const { ledger, graph, episodic, semantic } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({ project_id: p.project_id, title: "root" });
    const ep = episodic.write({
      scope: "task",
      task_id: t.task_id,
      kind: "failure",
      summary: "boom",
      salience: 1,
      goal_relevance: 1,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e", produced_at: 1 },
      ],
    })!;
    const sem = semantic.insert({
      scope: "task",
      task_id: t.task_id,
      statement: "rule: retry",
      confidence: 0.8,
      origin_type: "episode",
      origin_ref: ep.episode_id,
      provenance: [
        {
          origin_type: "episode",
          origin_ref: ep.episode_id,
          produced_at: 1,
        },
      ],
    });
    graph.anchorToTask({ kind: "episode", id: ep.episode_id }, t.task_id);
    graph.anchorToTask({ kind: "semantic", id: sem.semantic_id }, t.task_id);
    // multi-anchor: same episode to another task keeps origin
    const t2 = ledger.createTask({
      project_id: p.project_id,
      title: "child",
      parent_task_id: t.task_id,
    });
    graph.anchorToTask({ kind: "episode", id: ep.episode_id }, t2.task_id);

    const n = graph.neighborhood(t.task_id);
    expect(n.episodes).toContain(ep.episode_id);
    expect(n.semantics).toContain(sem.semantic_id);
    expect(n.edges.some((e) => e.rel === "anchored_to")).toBe(true);
  });

  it("alongSpine collects anchors up the parent chain", () => {
    const { ledger, graph, episodic } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const root = ledger.createTask({ project_id: p.project_id, title: "root" });
    const child = ledger.createTask({
      project_id: p.project_id,
      title: "child",
      parent_task_id: root.task_id,
    });
    const epRoot = episodic.write({
      scope: "task",
      task_id: root.task_id,
      kind: "decision",
      summary: "root decision",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "r", produced_at: 1 },
      ],
    })!;
    const epChild = episodic.write({
      scope: "task",
      task_id: child.task_id,
      kind: "decision",
      summary: "child decision",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "c", produced_at: 1 },
      ],
    })!;
    graph.anchorToTask({ kind: "episode", id: epRoot.episode_id }, root.task_id);
    graph.anchorToTask(
      { kind: "episode", id: epChild.episode_id },
      child.task_id,
    );

    const spine = graph.alongSpine(child.task_id);
    expect(spine.map((s) => s.task_id)).toEqual([root.task_id, child.task_id]);
    expect(spine[0]!.subject_ids).toContain(epRoot.episode_id);
    expect(spine[1]!.subject_ids).toContain(epChild.episode_id);
  });
});
