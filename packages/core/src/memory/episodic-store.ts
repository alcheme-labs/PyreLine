import type Database from "better-sqlite3";
import type { Episode, Provenance } from "@xinhuo/contracts";
import { newId, now } from "../kernel/ids.js";
import { harmScoreForEpisode } from "./memory-lifecycle.js";

export interface NewEpisode {
  scope: "user" | "project" | "task";
  task_id?: string;
  run_id?: string;
  kind: Episode["kind"];
  summary: string;
  detail_ref?: string;
  salience: number;
  goal_relevance: number;
  goal_spine_version: number;
  provenance: Provenance[];
  pinned?: boolean;
}

type EpisodeRow = {
  episode_id: string;
  scope: Episode["scope"];
  task_id: string | null;
  run_id: string | null;
  kind: Episode["kind"];
  summary: string;
  detail_ref: string | null;
  salience: number;
  goal_relevance: number;
  goal_spine_version: number;
  provenance: string;
  pinned: number;
  created_at: number;
};

function rowToEpisode(row: EpisodeRow): Episode {
  const ep: Episode = {
    episode_id: row.episode_id,
    scope: row.scope,
    kind: row.kind,
    summary: row.summary,
    salience: row.salience,
    goal_relevance: row.goal_relevance,
    goal_spine_version: row.goal_spine_version,
    provenance: JSON.parse(row.provenance) as Provenance[],
    created_at: row.created_at,
  };
  if (row.task_id) ep.task_id = row.task_id;
  if (row.run_id) ep.run_id = row.run_id;
  if (row.detail_ref) ep.detail_ref = row.detail_ref;
  return ep;
}

function gateScore(e: NewEpisode): number {
  const surprise = e.kind === "failure" || e.kind === "surprise" || e.kind === "blocker" ? 1 : 0;
  const importance = e.kind === "decision" ? 1 : 0;
  return 0.5 * e.goal_relevance + 0.3 * surprise + 0.2 * importance;
}

export class EpisodicStore {
  private readonly taskBufferSize: number;

  constructor(
    private readonly db: Database.Database,
    opts?: { taskBufferSize?: number },
  ) {
    this.taskBufferSize = opts?.taskBufferSize ?? 200;
  }

  write(e: NewEpisode): Episode | null {
    const score = gateScore(e);
    if (score < 0.35) return null;

    const episode_id = newId();
    const created_at = now();
    const harm = harmScoreForEpisode(e.kind, e.goal_relevance, e.salience);
    const tier =
      harm >= 0.7 || e.kind === "failure" || e.kind === "blocker"
        ? "long"
        : "short";
    this.db
      .prepare(
        `INSERT INTO episode (
           episode_id, scope, task_id, run_id, kind, summary, detail_ref,
           salience, goal_relevance, goal_spine_version, provenance, pinned, created_at,
           harm_score, heat, tier, recall_count
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0)`,
      )
      .run(
        episode_id,
        e.scope,
        e.task_id ?? null,
        e.run_id ?? null,
        e.kind,
        e.summary,
        e.detail_ref ?? null,
        e.salience,
        e.goal_relevance,
        e.goal_spine_version,
        JSON.stringify(e.provenance),
        e.pinned ? 1 : 0,
        created_at,
        harm,
        tier,
      );

    if (e.task_id) this.evictIfNeeded(e.task_id);
    return this.get(episode_id)!;
  }

  pin(episodeId: string): void {
    this.db.prepare(`UPDATE episode SET pinned = 1 WHERE episode_id = ?`).run(episodeId);
  }

  recall(q: {
    task_id: string;
    goal_spine_version: number;
    k: number;
  }): Array<{ episode: Episode; selection_reason: string }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM episode
         WHERE task_id = ? AND IFNULL(tier, 'short') != 'archived'
         ORDER BY created_at ASC`,
      )
      .all(q.task_id) as EpisodeRow[];

    if (rows.length === 0) return [];

    const newest = Math.max(...rows.map((r) => r.created_at));
    const oldest = Math.min(...rows.map((r) => r.created_at));
    const span = Math.max(1, newest - oldest);

    const scored = rows.map((row) => {
      const ep = rowToEpisode(row);
      let recency = (row.created_at - oldest) / span;
      // AC-016: failure/blocker across spine versions are not down-weighted by age
      if (
        (row.kind === "failure" || row.kind === "blocker") &&
        row.goal_spine_version !== q.goal_spine_version
      ) {
        recency = 1;
      }
      const rank =
        ep.goal_relevance * 0.6 + recency * 0.2 + ep.salience * 0.2;
      const selection_reason = `rank=${rank.toFixed(4)};gr=${ep.goal_relevance};rec=${recency.toFixed(4)};sal=${ep.salience};kind=${ep.kind}`;
      return { episode: ep, selection_reason, rank };
    });

    scored.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.episode.episode_id < b.episode.episode_id ? -1 : 1;
    });

    const picked = scored.slice(0, q.k);
    const bump = this.db.prepare(
      `UPDATE episode
       SET recall_count = IFNULL(recall_count, 0) + 1,
           last_recalled_at = ?,
           heat = MIN(1.0, IFNULL(heat, 0) + 0.12)
       WHERE episode_id = ?`,
    );
    const ts = now();
    for (const p of picked) bump.run(ts, p.episode.episode_id);

    return picked.map(({ episode, selection_reason }) => ({
      episode,
      selection_reason,
    }));
  }

  private get(id: string): Episode | null {
    const row = this.db.prepare(`SELECT * FROM episode WHERE episode_id = ?`).get(id) as
      | EpisodeRow
      | undefined;
    return row ? rowToEpisode(row) : null;
  }

  private evictIfNeeded(taskId: string): void {
    const count = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM episode WHERE task_id = ?`)
        .get(taskId) as { n: number }
    ).n;
    if (count <= this.taskBufferSize) return;

    const overflow = count - this.taskBufferSize;
    const victims = this.db
      .prepare(
        `SELECT episode_id,
                (0.5 * goal_relevance
                 + 0.3 * CASE WHEN kind IN ('failure','surprise','blocker') THEN 1.0 ELSE 0.0 END
                 + 0.2 * CASE WHEN kind = 'decision' THEN 1.0 ELSE 0.0 END) AS score
         FROM episode
         WHERE task_id = ? AND pinned = 0 AND kind != 'failure'
           AND IFNULL(tier, 'short') != 'long'
           AND IFNULL(tier, 'short') != 'archived'
         ORDER BY score ASC, created_at ASC
         LIMIT ?`,
      )
      .all(taskId, overflow) as Array<{ episode_id: string }>;

    const del = this.db.prepare(`DELETE FROM episode WHERE episode_id = ?`);
    for (const v of victims) del.run(v.episode_id);
  }
}
