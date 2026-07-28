import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import type { LedgerStore } from "../ledger/ledger-store.js";

export class MemoryGraph {
  constructor(
    private readonly db: Database.Database,
    private readonly ledger: LedgerStore,
  ) {}

  anchorToTask(
    subject: { kind: "episode" | "semantic" | "causal"; id: string },
    task_id: string,
  ): void {
    const existing = this.db
      .prepare(
        `SELECT edge_id FROM memory_edge
         WHERE from_id = ? AND from_kind = ? AND to_id = ? AND to_kind = 'task' AND rel = 'anchored_to'`,
      )
      .get(subject.id, subject.kind, task_id) as { edge_id: string } | undefined;
    if (existing) return;
    this.db
      .prepare(
        `INSERT INTO memory_edge (edge_id, from_id, from_kind, to_id, to_kind, rel, created_at)
         VALUES (?, ?, ?, ?, 'task', 'anchored_to', ?)`,
      )
      .run(newId(), subject.id, subject.kind, task_id, now());
  }

  /** Idempotent edge insert; returns edge_id (existing or new). */
  link(input: {
    from: { id: string; kind: string };
    to: { id: string; kind: string };
    rel: string;
  }): string {
    const existing = this.db
      .prepare(
        `SELECT edge_id FROM memory_edge
         WHERE from_id = ? AND from_kind = ? AND to_id = ? AND to_kind = ? AND rel = ?`,
      )
      .get(
        input.from.id,
        input.from.kind,
        input.to.id,
        input.to.kind,
        input.rel,
      ) as { edge_id: string } | undefined;
    if (existing) return existing.edge_id;
    const edge_id = newId();
    this.db
      .prepare(
        `INSERT INTO memory_edge (edge_id, from_id, from_kind, to_id, to_kind, rel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        edge_id,
        input.from.id,
        input.from.kind,
        input.to.id,
        input.to.kind,
        input.rel,
        now(),
      );
    return edge_id;
  }

  neighborhood(
    task_id: string,
    opts?: { depth?: number },
  ): {
    episodes: string[];
    semantics: string[];
    edges: Array<{ from_id: string; to_id: string; rel: string }>;
  } {
    const depth = opts?.depth ?? 1;
    const episodes = new Set<string>();
    const semantics = new Set<string>();
    const edges: Array<{ from_id: string; to_id: string; rel: string }> = [];
    const edgeSeen = new Set<string>();

    const seed = this.db
      .prepare(
        `SELECT from_id, from_kind, to_id, to_kind, rel FROM memory_edge
         WHERE to_id = ? AND to_kind = 'task' AND rel = 'anchored_to'`,
      )
      .all(task_id) as Array<{
      from_id: string;
      from_kind: string;
      to_id: string;
      to_kind: string;
      rel: string;
    }>;

    const frontier: Array<{ id: string; kind: string }> = [];
    for (const e of seed) {
      if (e.from_kind === "episode") episodes.add(e.from_id);
      if (e.from_kind === "semantic") semantics.add(e.from_id);
      frontier.push({ id: e.from_id, kind: e.from_kind });
      const k = `${e.from_id}->${e.to_id}:${e.rel}`;
      if (!edgeSeen.has(k)) {
        edgeSeen.add(k);
        edges.push({ from_id: e.from_id, to_id: e.to_id, rel: e.rel });
      }
    }

    // Also include episodes with task_id (implicit anchor)
    const taskEps = this.db
      .prepare(`SELECT episode_id FROM episode WHERE task_id = ?`)
      .all(task_id) as Array<{ episode_id: string }>;
    for (const e of taskEps) {
      if (!episodes.has(e.episode_id)) {
        episodes.add(e.episode_id);
        frontier.push({ id: e.episode_id, kind: "episode" });
      }
    }

    let current = frontier;
    for (let d = 0; d < depth; d++) {
      const next: Array<{ id: string; kind: string }> = [];
      for (const node of current) {
        const linked = this.db
          .prepare(
            `SELECT from_id, from_kind, to_id, to_kind, rel FROM memory_edge
             WHERE (from_id = ? AND from_kind = ?) OR (to_id = ? AND to_kind = ?)`,
          )
          .all(node.id, node.kind, node.id, node.kind) as Array<{
          from_id: string;
          from_kind: string;
          to_id: string;
          to_kind: string;
          rel: string;
        }>;
        for (const e of linked) {
          const k = `${e.from_id}->${e.to_id}:${e.rel}`;
          if (!edgeSeen.has(k)) {
            edgeSeen.add(k);
            edges.push({ from_id: e.from_id, to_id: e.to_id, rel: e.rel });
          }
          for (const side of [
            { id: e.from_id, kind: e.from_kind },
            { id: e.to_id, kind: e.to_kind },
          ]) {
            if (side.kind === "task") continue;
            if (side.kind === "episode" && !episodes.has(side.id)) {
              episodes.add(side.id);
              next.push(side);
            }
            if (side.kind === "semantic" && !semantics.has(side.id)) {
              semantics.add(side.id);
              next.push(side);
            }
          }
        }
      }
      current = next;
    }

    return {
      episodes: [...episodes],
      semantics: [...semantics],
      edges,
    };
  }

  alongSpine(task_id: string): { task_id: string; subject_ids: string[] }[] {
    const chain: string[] = [];
    let id: string | null = task_id;
    while (id) {
      const task = this.ledger.getTask(id);
      if (!task) break;
      chain.push(id);
      id = task.parent_task_id ?? null;
    }
    chain.reverse();
    return chain.map((tid) => {
      const n = this.neighborhood(tid, { depth: 0 });
      const subject_ids = [...n.episodes, ...n.semantics];
      // depth 0 only anchors — re-query anchors only
      const anchors = this.db
        .prepare(
          `SELECT from_id FROM memory_edge
           WHERE to_id = ? AND to_kind = 'task' AND rel = 'anchored_to'`,
        )
        .all(tid) as Array<{ from_id: string }>;
      const epIds = this.db
        .prepare(`SELECT episode_id FROM episode WHERE task_id = ?`)
        .all(tid) as Array<{ episode_id: string }>;
      const ids = new Set<string>([
        ...anchors.map((a) => a.from_id),
        ...epIds.map((e) => e.episode_id),
      ]);
      void subject_ids;
      return { task_id: tid, subject_ids: [...ids] };
    });
  }
}
