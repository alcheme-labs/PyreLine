import type Database from "better-sqlite3";
import { newId, now } from "../kernel/ids.js";
import type { CausalExperienceStore } from "./causal-experience.js";
import type { ConsolidationService } from "./consolidate.js";

export type MemoryEvalSettings = {
  enabled: boolean;
  period_hours: number;
  daily_quota: number;
  defer_on_overload: boolean;
  harm_promote: number;
  heat_promote: number;
  cold_harm_max: number;
  cold_heat_max: number;
  cold_age_hours: number;
};

export const DEFAULT_MEMORY_EVAL: MemoryEvalSettings = {
  enabled: true,
  period_hours: 24,
  daily_quota: 50,
  defer_on_overload: true,
  harm_promote: 0.7,
  heat_promote: 0.6,
  cold_harm_max: 0.35,
  cold_heat_max: 0.2,
  cold_age_hours: 24 * 14,
};

export type MemoryEvalCursor = {
  cursor_kind: "episode" | "causal";
  cursor_id: string | null;
  last_run_at: number | null;
  deferred_reason: string | null;
  processed_in_cycle: number;
  cycle_started_at: number | null;
};

export type CleanupReminder = {
  reminder_id: string;
  task_id: string | null;
  backup_id: string;
  summary: string;
  dismissed: boolean;
  created_at: number;
};

export type MemoryEvalTickResult = {
  processed: number;
  promoted: number;
  archived: number;
  deferred: boolean;
  deferred_reason: string | null;
};

const SETTINGS_KEY = "memory_eval";

export function parseMemoryEvalSettings(raw: unknown): MemoryEvalSettings {
  const base = { ...DEFAULT_MEMORY_EVAL };
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : base.enabled,
    period_hours: num(o.period_hours, base.period_hours, 1, 24 * 30),
    daily_quota: Math.floor(num(o.daily_quota, base.daily_quota, 1, 500)),
    defer_on_overload:
      typeof o.defer_on_overload === "boolean"
        ? o.defer_on_overload
        : base.defer_on_overload,
    harm_promote: num(o.harm_promote, base.harm_promote, 0, 1),
    heat_promote: num(o.heat_promote, base.heat_promote, 0, 1),
    cold_harm_max: num(o.cold_harm_max, base.cold_harm_max, 0, 1),
    cold_heat_max: num(o.cold_heat_max, base.cold_heat_max, 0, 1),
    cold_age_hours: num(o.cold_age_hours, base.cold_age_hours, 1, 24 * 365),
  };
}

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

/** Harm score from episode kind / salience / goal_relevance. */
export function harmScoreForEpisode(kind: string, goal_relevance: number, salience: number): number {
  const kindW =
    kind === "failure" || kind === "blocker"
      ? 0.85
      : kind === "surprise"
        ? 0.7
        : kind === "decision"
          ? 0.55
          : 0.25;
  return Math.min(1, kindW * 0.7 + goal_relevance * 0.2 + salience * 0.1);
}

export function decayHeat(heat: number, lastAt: number | null, nowMs: number): number {
  if (!lastAt) return heat * 0.95;
  const days = Math.max(0, (nowMs - lastAt) / (24 * 3600_000));
  return Math.max(0, heat * Math.pow(0.9, days));
}

export class MemoryLifecycleService {
  constructor(
    private readonly db: Database.Database,
    private readonly causal: CausalExperienceStore,
    private readonly consolidate?: ConsolidationService,
  ) {}

  getSettings(): MemoryEvalSettings {
    const row = this.db
      .prepare(`SELECT value_json FROM system_setting WHERE key = ?`)
      .get(SETTINGS_KEY) as { value_json: string } | undefined;
    if (!row) return { ...DEFAULT_MEMORY_EVAL };
    try {
      return parseMemoryEvalSettings(JSON.parse(row.value_json));
    } catch {
      return { ...DEFAULT_MEMORY_EVAL };
    }
  }

  setSettings(raw: unknown): MemoryEvalSettings {
    const parsed = parseMemoryEvalSettings(raw);
    this.db
      .prepare(
        `INSERT INTO system_setting (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(SETTINGS_KEY, JSON.stringify(parsed), now());
    return parsed;
  }

  getCursor(): MemoryEvalCursor {
    const row = this.db
      .prepare(`SELECT * FROM memory_eval_cursor WHERE id = 1`)
      .get() as
      | {
          cursor_kind: string;
          cursor_id: string | null;
          last_run_at: number | null;
          deferred_reason: string | null;
          processed_in_cycle: number;
          cycle_started_at: number | null;
        }
      | undefined;
    if (!row) {
      return {
        cursor_kind: "episode",
        cursor_id: null,
        last_run_at: null,
        deferred_reason: null,
        processed_in_cycle: 0,
        cycle_started_at: null,
      };
    }
    return {
      cursor_kind: row.cursor_kind === "causal" ? "causal" : "episode",
      cursor_id: row.cursor_id,
      last_run_at: row.last_run_at,
      deferred_reason: row.deferred_reason,
      processed_in_cycle: row.processed_in_cycle ?? 0,
      cycle_started_at: row.cycle_started_at,
    };
  }

  private saveCursor(c: MemoryEvalCursor): void {
    this.db
      .prepare(
        `INSERT INTO memory_eval_cursor (
           id, cursor_kind, cursor_id, last_run_at, deferred_reason,
           processed_in_cycle, cycle_started_at
         ) VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           cursor_kind = excluded.cursor_kind,
           cursor_id = excluded.cursor_id,
           last_run_at = excluded.last_run_at,
           deferred_reason = excluded.deferred_reason,
           processed_in_cycle = excluded.processed_in_cycle,
           cycle_started_at = excluded.cycle_started_at`,
      )
      .run(
        c.cursor_kind,
        c.cursor_id,
        c.last_run_at,
        c.deferred_reason,
        c.processed_in_cycle,
        c.cycle_started_at,
      );
  }

  listCleanupReminders(includeDismissed = false): CleanupReminder[] {
    const rows = (
      includeDismissed
        ? this.db
            .prepare(
              `SELECT * FROM memory_cleanup_reminder ORDER BY created_at DESC LIMIT 100`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT * FROM memory_cleanup_reminder
               WHERE dismissed = 0 ORDER BY created_at DESC LIMIT 100`,
            )
            .all()
    ) as Array<{
      reminder_id: string;
      task_id: string | null;
      backup_id: string;
      summary: string;
      dismissed: number;
      created_at: number;
    }>;
    return rows.map((r) => ({
      reminder_id: r.reminder_id,
      task_id: r.task_id,
      backup_id: r.backup_id,
      summary: r.summary,
      dismissed: r.dismissed === 1,
      created_at: r.created_at,
    }));
  }

  dismissReminder(reminderId: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE memory_cleanup_reminder SET dismissed = 1 WHERE reminder_id = ?`,
      )
      .run(reminderId);
    return r.changes > 0;
  }

  /**
   * One scheduled slice. Respects period + daily_quota; defers when budget hit.
   */
  runTick(opts?: { max_ms?: number }): MemoryEvalTickResult {
    const settings = this.getSettings();
    const t0 = Date.now();
    const maxMs = opts?.max_ms ?? 2_000;
    if (!settings.enabled) {
      return {
        processed: 0,
        promoted: 0,
        archived: 0,
        deferred: false,
        deferred_reason: null,
      };
    }

    let cursor = this.getCursor();
    const periodMs = settings.period_hours * 3600_000;
    const nowMs = now();

    // New cycle only when never started or period elapsed (prevents mid-period rewind).
    const cycleAge =
      cursor.cycle_started_at != null
        ? nowMs - cursor.cycle_started_at
        : Number.POSITIVE_INFINITY;
    if (cursor.cycle_started_at == null || cycleAge >= periodMs) {
      // Quota/time deferrals must resume; only full cycle_complete restarts from head.
      const resume =
        cursor.deferred_reason === "quota_exhausted" ||
        cursor.deferred_reason === "quota_exhausted_wait_period" ||
        cursor.deferred_reason === "time_budget";
      cursor = {
        cursor_kind: resume ? cursor.cursor_kind : "episode",
        cursor_id: resume ? cursor.cursor_id : null,
        last_run_at: cursor.last_run_at,
        deferred_reason: null,
        processed_in_cycle: 0,
        cycle_started_at: nowMs,
      };
    } else if (
      cursor.processed_in_cycle >= settings.daily_quota ||
      cursor.deferred_reason === "cycle_complete"
    ) {
      // Wait until next period — do not re-scan
      cursor.deferred_reason =
        cursor.deferred_reason === "cycle_complete"
          ? "cycle_complete_wait_period"
          : "quota_exhausted_wait_period";
      cursor.last_run_at = nowMs;
      this.saveCursor(cursor);
      return {
        processed: 0,
        promoted: 0,
        archived: 0,
        deferred: true,
        deferred_reason: cursor.deferred_reason,
      };
    }

    let processed = 0;
    let promoted = 0;
    let archived = 0;
    const budget = Math.max(
      0,
      settings.daily_quota - cursor.processed_in_cycle,
    );

    while (processed < budget) {
      if (Date.now() - t0 > maxMs && settings.defer_on_overload) {
        cursor.deferred_reason = "time_budget";
        cursor.last_run_at = nowMs;
        cursor.processed_in_cycle += processed;
        this.saveCursor(cursor);
        return {
          processed,
          promoted,
          archived,
          deferred: true,
          deferred_reason: "time_budget",
        };
      }

      if (cursor.cursor_kind === "episode") {
        const row = this.nextEpisode(cursor.cursor_id);
        if (!row) {
          cursor.cursor_kind = "causal";
          cursor.cursor_id = null;
          continue;
        }
        const r = this.evalEpisode(row, settings, nowMs);
        promoted += r.promoted;
        archived += r.archived;
        cursor.cursor_id = row.episode_id;
        processed += 1;
      } else {
        const rows = this.causal.listForEval(cursor.cursor_id, 1);
        if (rows.length === 0) {
          // Full pass done — mark cycle complete so we idle until next period.
          cursor.cursor_kind = "episode";
          cursor.cursor_id = null;
          cursor.processed_in_cycle = settings.daily_quota;
          cursor.last_run_at = nowMs;
          cursor.deferred_reason = "cycle_complete";
          this.saveCursor(cursor);
          return {
            processed,
            promoted,
            archived,
            deferred: false,
            deferred_reason: null,
          };
        }
        const e = rows[0]!;
        const r = this.evalCausal(e.experience_id, settings, nowMs);
        promoted += r.promoted;
        archived += r.archived;
        cursor.cursor_id = e.experience_id;
        processed += 1;
      }
    }

    cursor.processed_in_cycle += processed;
    cursor.last_run_at = nowMs;
    if (cursor.processed_in_cycle >= settings.daily_quota) {
      cursor.deferred_reason = "quota_exhausted";
      this.saveCursor(cursor);
      return {
        processed,
        promoted,
        archived,
        deferred: true,
        deferred_reason: "quota_exhausted",
      };
    }
    cursor.deferred_reason = null;
    this.saveCursor(cursor);
    return {
      processed,
      promoted,
      archived,
      deferred: false,
      deferred_reason: null,
    };
  }

  private nextEpisode(afterId: string | null): {
    episode_id: string;
    task_id: string | null;
    kind: string;
    summary: string;
    goal_relevance: number;
    salience: number;
    created_at: number;
    harm_score: number;
    heat: number;
    tier: string;
    recall_count: number;
    last_recalled_at: number | null;
  } | null {
    if (afterId) {
      return (
        (this.db
          .prepare(
            `SELECT episode_id, task_id, kind, summary, goal_relevance, salience,
                    created_at, harm_score, heat, tier, recall_count, last_recalled_at
             FROM episode
             WHERE episode_id > ? AND tier != 'archived'
             ORDER BY episode_id ASC LIMIT 1`,
          )
          .get(afterId) as ReturnType<MemoryLifecycleService["nextEpisode"]>) ??
        null
      );
    }
    return (
      (this.db
        .prepare(
          `SELECT episode_id, task_id, kind, summary, goal_relevance, salience,
                  created_at, harm_score, heat, tier, recall_count, last_recalled_at
           FROM episode
           WHERE tier != 'archived'
           ORDER BY episode_id ASC LIMIT 1`,
        )
        .get() as ReturnType<MemoryLifecycleService["nextEpisode"]>) ?? null
    );
  }

  private evalEpisode(
    row: NonNullable<ReturnType<MemoryLifecycleService["nextEpisode"]>>,
    settings: MemoryEvalSettings,
    nowMs: number,
  ): { promoted: number; archived: number } {
    let harm = harmScoreForEpisode(row.kind, row.goal_relevance, row.salience);
    harm = Math.max(row.harm_score ?? 0, harm);
    // Heat is raised on recall; eval only decays (no re-boost each pass).
    let heat = decayHeat(row.heat ?? 0, row.last_recalled_at, nowMs);

    let tier = row.tier === "long" ? "long" : "short";
    let promoted = 0;
    let archived = 0;

    if (harm >= settings.harm_promote || heat >= settings.heat_promote) {
      if (tier !== "long") {
        tier = "long";
        promoted = 1;
        if (row.task_id && this.consolidate) {
          try {
            this.consolidate.proposeFromEpisodes(row.task_id);
          } catch {
            /* ignore */
          }
        }
      }
    }

    const ageHours = (nowMs - row.created_at) / 3600_000;
    if (
      tier !== "long" &&
      harm <= settings.cold_harm_max &&
      heat <= settings.cold_heat_max &&
      ageHours >= settings.cold_age_hours
    ) {
      this.archiveEpisode(row);
      archived = 1;
      return { promoted, archived };
    }

    this.db
      .prepare(
        `UPDATE episode SET harm_score = ?, heat = ?, tier = ? WHERE episode_id = ?`,
      )
      .run(harm, heat, tier, row.episode_id);
    return { promoted, archived };
  }

  private evalCausal(
    experienceId: string,
    settings: MemoryEvalSettings,
    nowMs: number,
  ): { promoted: number; archived: number } {
    const e = this.causal.get(experienceId);
    if (!e || e.tier === "archived") return { promoted: 0, archived: 0 };
    let heat = decayHeat(e.heat, e.last_hit_at, nowMs);
    let harm = e.harm_score;
    if (e.outcome.startsWith("failure") || e.outcome.startsWith("deviation")) {
      harm = Math.max(harm, 0.7);
    }
    let tier = e.tier;
    let promoted = 0;
    if (harm >= settings.harm_promote || heat >= settings.heat_promote) {
      if (tier !== "long") {
        tier = "long";
        promoted = 1;
      }
    }
    const ageHours = (nowMs - e.created_at) / 3600_000;
    if (
      tier !== "long" &&
      harm <= settings.cold_harm_max &&
      heat <= settings.cold_heat_max &&
      ageHours >= settings.cold_age_hours
    ) {
      this.archiveCausal(e);
      return { promoted, archived: 1 };
    }
    this.causal.updateScores(experienceId, { harm_score: harm, heat, tier });
    return { promoted, archived: 0 };
  }

  private archiveEpisode(row: {
    episode_id: string;
    task_id: string | null;
    kind: string;
    summary: string;
    harm_score: number;
    heat: number;
  }): void {
    const backup_id = newId();
    const ts = now();
    const body = `[episode:${row.kind}] ${row.summary}`;
    this.db
      .prepare(
        `INSERT INTO memory_text_backup (
           backup_id, source_kind, source_id, task_id, body, meta_json, created_at
         ) VALUES (?, 'episode', ?, ?, ?, ?, ?)`,
      )
      .run(
        backup_id,
        row.episode_id,
        row.task_id,
        body,
        JSON.stringify({ harm: row.harm_score, heat: row.heat }),
        ts,
      );
    this.db
      .prepare(`UPDATE episode SET tier = 'archived' WHERE episode_id = ?`)
      .run(row.episode_id);
    this.db
      .prepare(
        `INSERT INTO memory_cleanup_reminder (
           reminder_id, task_id, backup_id, summary, dismissed, created_at
         ) VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .run(
        newId(),
        row.task_id,
        backup_id,
        `冷记忆已备份，可清理: ${row.summary.slice(0, 80)}`,
        ts,
      );
  }

  private archiveCausal(e: {
    experience_id: string;
    scope_ref: string;
    action: string;
    outcome: string;
    because: string;
    harm_score: number;
    heat: number;
  }): void {
    const backup_id = newId();
    const ts = now();
    const body = `[causal] ${e.because || `${e.action} → ${e.outcome}`}`;
    this.db
      .prepare(
        `INSERT INTO memory_text_backup (
           backup_id, source_kind, source_id, task_id, body, meta_json, created_at
         ) VALUES (?, 'causal', ?, ?, ?, ?, ?)`,
      )
      .run(
        backup_id,
        e.experience_id,
        e.scope_ref,
        body,
        JSON.stringify({ harm: e.harm_score, heat: e.heat }),
        ts,
      );
    this.causal.setTier(e.experience_id, "archived");
    this.db
      .prepare(
        `INSERT INTO memory_cleanup_reminder (
           reminder_id, task_id, backup_id, summary, dismissed, created_at
         ) VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .run(
        newId(),
        e.scope_ref,
        backup_id,
        `冷因果记忆已备份: ${(e.because || e.action).slice(0, 80)}`,
        ts,
      );
  }
}
