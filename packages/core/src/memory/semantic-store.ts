import type Database from "better-sqlite3";
import type { Provenance } from "@xinhuo/contracts";
import { newId, now } from "../kernel/ids.js";

export type SemanticStatus = "active" | "contested" | "deprecated";

export interface SemanticRecord {
  semantic_id: string;
  scope: "user" | "project" | "task";
  task_id?: string;
  statement: string;
  confidence: number;
  status: SemanticStatus;
  origin_type: string;
  origin_ref: string;
  goal_spine_version?: number;
  provenance: Provenance[];
  created_at: number;
  updated_at: number;
}

type SemanticRow = {
  semantic_id: string;
  scope: SemanticRecord["scope"];
  task_id: string | null;
  statement: string;
  confidence: number;
  status: SemanticStatus;
  origin_type: string;
  origin_ref: string;
  goal_spine_version: number | null;
  provenance: string;
  created_at: number;
  updated_at: number;
};

export function normalizeStatement(statement: string): string {
  return statement.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Fact key: text before first `:` / `=` / `：`, else full normalized statement. */
export function statementKey(statement: string): string {
  const n = normalizeStatement(statement);
  const m = n.match(/^(.+?)\s*[=:：]\s*(.+)$/);
  return m ? m[1]!.trim() : n;
}

function rowToRecord(row: SemanticRow): SemanticRecord {
  const r: SemanticRecord = {
    semantic_id: row.semantic_id,
    scope: row.scope,
    statement: row.statement,
    confidence: row.confidence,
    status: row.status,
    origin_type: row.origin_type,
    origin_ref: row.origin_ref,
    provenance: JSON.parse(row.provenance) as Provenance[],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.task_id) r.task_id = row.task_id;
  if (row.goal_spine_version != null) r.goal_spine_version = row.goal_spine_version;
  return r;
}

export class SemanticStore {
  constructor(private readonly db: Database.Database) {}

  insert(input: {
    scope: "user" | "project" | "task";
    task_id?: string;
    statement: string;
    confidence: number;
    origin_type: string;
    origin_ref: string;
    goal_spine_version?: number;
    provenance: Provenance[];
  }): { semantic_id: string; status: "active" | "contested" } {
    if (!input.origin_type || !input.origin_ref) {
      throw Object.assign(new Error("origin_type/origin_ref required"), {
        code: "ORIGIN_REQUIRED",
        category: "validation",
        retryable: false,
        message: "origin_type/origin_ref required",
        evidence: [],
      });
    }

    const key = statementKey(input.statement);
    const norm = normalizeStatement(input.statement);
    const ts = now();

    const peers = this.findPeers(input.scope, input.task_id);
    const conflicts = peers.filter(
      (p) =>
        (p.status === "active" || p.status === "contested") &&
        statementKey(p.statement) === key &&
        normalizeStatement(p.statement) !== norm,
    );

    let status: "active" | "contested" = "active";
    if (conflicts.length > 0) {
      status = "contested";
      const mark = this.db.prepare(
        `UPDATE memory_semantic SET status = 'contested', updated_at = ? WHERE semantic_id = ?`,
      );
      for (const c of conflicts) mark.run(ts, c.semantic_id);
    }

    const semantic_id = newId();
    this.db
      .prepare(
        `INSERT INTO memory_semantic (
           semantic_id, scope, task_id, statement, confidence, status,
           origin_type, origin_ref, goal_spine_version, provenance, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        semantic_id,
        input.scope,
        input.task_id ?? null,
        input.statement,
        input.confidence,
        status,
        input.origin_type,
        input.origin_ref,
        input.goal_spine_version ?? null,
        JSON.stringify(input.provenance),
        ts,
        ts,
      );

    this.db
      .prepare(
        `INSERT INTO memory_evidence (evidence_id, semantic_id, origin_type, origin_ref, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(newId(), semantic_id, input.origin_type, input.origin_ref, ts);

    if (status === "contested") {
      for (const c of conflicts) {
        this.db
          .prepare(
            `INSERT INTO memory_edge (edge_id, from_id, from_kind, to_id, to_kind, rel, created_at)
             VALUES (?, ?, 'semantic', ?, 'semantic', 'contradicts', ?)`,
          )
          .run(newId(), semantic_id, c.semantic_id, ts);
      }
    }

    return { semantic_id, status };
  }

  markDeprecated(semantic_id: string, reason: string): void {
    const ts = now();
    const row = this.get(semantic_id);
    if (!row) return;
    this.db
      .prepare(
        `UPDATE memory_semantic SET status = 'deprecated', updated_at = ? WHERE semantic_id = ?`,
      )
      .run(ts, semantic_id);
    this.db
      .prepare(
        `INSERT INTO memory_evidence (evidence_id, semantic_id, origin_type, origin_ref, created_at)
         VALUES (?, ?, 'user_input', ?, ?)`,
      )
      .run(newId(), semantic_id, `deprecate:${reason}`, ts);
  }

  get(id: string): SemanticRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM memory_semantic WHERE semantic_id = ?`)
      .get(id) as SemanticRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  listContested(scope: {
    task_id?: string;
    project_id?: string;
  }): SemanticRecord[] {
    let rows: SemanticRow[];
    if (scope.task_id) {
      rows = this.db
        .prepare(
          `SELECT * FROM memory_semantic WHERE status = 'contested' AND task_id = ?`,
        )
        .all(scope.task_id) as SemanticRow[];
    } else if (scope.project_id) {
      rows = this.db
        .prepare(
          `SELECT s.* FROM memory_semantic s
           LEFT JOIN task t ON s.task_id = t.task_id
           WHERE s.status = 'contested'
             AND (t.project_id = ? OR (s.scope = 'project' AND s.task_id IS NULL))`,
        )
        .all(scope.project_id) as SemanticRow[];
    } else {
      rows = this.db
        .prepare(`SELECT * FROM memory_semantic WHERE status = 'contested'`)
        .all() as SemanticRow[];
    }
    return rows.map(rowToRecord);
  }

  listByTask(taskId: string): SemanticRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_semantic
         WHERE task_id = ? AND status IN ('active', 'contested')
         ORDER BY created_at ASC`,
      )
      .all(taskId) as SemanticRow[];
    return rows.map(rowToRecord);
  }

  private findPeers(
    scope: SemanticRecord["scope"],
    taskId?: string,
  ): SemanticRecord[] {
    if (scope === "task" && taskId) {
      return this.db
        .prepare(
          `SELECT * FROM memory_semantic WHERE scope = 'task' AND task_id = ?`,
        )
        .all(taskId)
        .map((r) => rowToRecord(r as SemanticRow));
    }
    return this.db
      .prepare(
        `SELECT * FROM memory_semantic WHERE scope = ? AND (task_id IS NULL OR task_id = ?)`,
      )
      .all(scope, taskId ?? null)
      .map((r) => rowToRecord(r as SemanticRow));
  }
}
