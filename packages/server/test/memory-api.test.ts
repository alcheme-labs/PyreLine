import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreFacade } from "@xinhuo/core";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../../core/test/agent/fake-model.js";
import { createApp } from "../src/app.js";
import { EpisodicStore } from "../../core/src/memory/episodic-store.js";
import { SemanticStore } from "../../core/src/memory/semantic-store.js";
import { MemoryGraph } from "../../core/src/memory/memory-graph.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "xinhuo-mem-api-"));
  const core = createCoreFacade({
    projectRoot: root,
    dbPath: ":memory:",
    shell: "allow",
    stream_fn: createFakeStreamFn([
      { kind: "assistant", text: "hello done", stopReason: "stop" },
    ]),
    model: createFakeModel(),
  });
  const app = createApp({ core });
  return { app, core, root };
}

describe("Memory API", () => {
  it("context / contested / candidates + accept/reject + vector rebuild (AC-014)", async () => {
    const { app, core, root } = setup();
    const project = core.createProject({ root_path: root, name: "p" });
    const task = core.createTask({
      project_id: project.project_id,
      title: "mem",
    });

    const episodic = new EpisodicStore(core.db);
    const ep1 = episodic.write({
      scope: "task",
      task_id: task.task_id,
      kind: "decision",
      summary: "prefer idempotent writes always",
      salience: 0.9,
      goal_relevance: 0.95,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e1", produced_at: 1 },
      ],
    })!;
    episodic.write({
      scope: "task",
      task_id: task.task_id,
      kind: "decision",
      summary: "prefer idempotent writes on retry",
      salience: 0.9,
      goal_relevance: 0.9,
      goal_spine_version: 1,
      provenance: [
        { origin_type: "run_event", origin_ref: "e2", produced_at: 2 },
      ],
    });

    const semantic = new SemanticStore(core.db);
    semantic.insert({
      scope: "task",
      task_id: task.task_id,
      statement: "cache_ttl: 60",
      confidence: 0.8,
      origin_type: "episode",
      origin_ref: ep1.episode_id,
      provenance: [
        {
          origin_type: "episode",
          origin_ref: ep1.episode_id,
          produced_at: 1,
        },
      ],
    });
    semantic.insert({
      scope: "task",
      task_id: task.task_id,
      statement: "cache_ttl: 120",
      confidence: 0.7,
      origin_type: "episode",
      origin_ref: ep1.episode_id,
      provenance: [
        {
          origin_type: "episode",
          origin_ref: ep1.episode_id,
          produced_at: 2,
        },
      ],
    });

    const graph = new MemoryGraph(core.db, core.ledger);
    graph.anchorToTask({ kind: "episode", id: ep1.episode_id }, task.task_id);

    core.vectors.upsert(
      "episode",
      ep1.episode_id,
      new Float32Array([1, 0, 0]),
      "fake",
    );
    const backup = core.vectors.loadAll();

    const ctxRes = await app.request(
      `/api/tasks/${task.task_id}/memory/context`,
    );
    expect(ctxRes.status).toBe(200);
    const ctx = (await ctxRes.json()) as { episodes: unknown[] };
    expect(ctx.episodes.length).toBeGreaterThan(0);

    const contestedRes = await app.request(
      `/api/tasks/${task.task_id}/memory/contested`,
    );
    expect(contestedRes.status).toBe(200);
    const contested = (await contestedRes.json()) as {
      contested: unknown[];
    };
    expect(contested.contested.length).toBeGreaterThanOrEqual(2);

    const candRes = await app.request(
      `/api/tasks/${task.task_id}/memory/candidates`,
    );
    expect(candRes.status).toBe(200);
    const cands = (await candRes.json()) as {
      candidates: Array<{ candidate_id: string }>;
    };
    expect(cands.candidates.length).toBeGreaterThanOrEqual(1);

    const acceptRes = await app.request(
      `/api/memory/candidates/${cands.candidates[0]!.candidate_id}/accept`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actor: "tester" }),
      },
    );
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as { semantic_id: string };
    expect(accepted.semantic_id).toBeTruthy();

    // wipe embeddings then rebuild — semantic/graph survive
    core.vectors.deleteAll();
    const rebuildRes = await app.request(`/api/memory/vectors/rebuild`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: backup.map((b) => ({
          kind: b.kind,
          id: b.id,
          vector: Array.from(b.vector),
          model_ref: b.model_ref,
        })),
      }),
    });
    expect(rebuildRes.status).toBe(200);
    const rebuilt = (await rebuildRes.json()) as { restored: number };
    expect(rebuilt.restored).toBeGreaterThanOrEqual(1);

    const hits = core.vectors.search(new Float32Array([1, 0, 0]), { k: 1 });
    expect(hits[0]!.id).toBe(ep1.episode_id);

    const semLeft = (
      core.db
        .prepare(`SELECT COUNT(*) AS n FROM memory_semantic`)
        .get() as { n: number }
    ).n;
    expect(semLeft).toBeGreaterThanOrEqual(2);
    const edgeLeft = (
      core.db
        .prepare(`SELECT COUNT(*) AS n FROM memory_edge`)
        .get() as { n: number }
    ).n;
    expect(edgeLeft).toBeGreaterThanOrEqual(1);
  });
});
