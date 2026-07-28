import type Database from "better-sqlite3";
import type {
  ErrorEnvelope,
  EvidenceContract,
  GoalContract,
  Provenance,
  Task,
  TaskEdgeKind,
  TaskStatus,
} from "@xinhuo/contracts";
import { newId, now } from "../kernel/ids.js";

export interface Project {
  project_id: string;
  root_path: string;
  name: string;
  max_task_depth: number;
  created_at: number;
}

export interface NewEvidence {
  task_id: string;
  requirement_id: string;
  evidence_type: string;
  content_ref: string;
  provenance: Provenance | Provenance[];
}

type TaskRow = {
  task_id: string;
  project_id: string;
  parent_task_id: string | null;
  depth: number;
  title: string;
  status: TaskStatus;
  goal: string | null;
  evidence_contract: string | null;
  version: number;
  created_at: number;
  updated_at: number;
};

const TERMINAL: ReadonlySet<TaskStatus> = new Set(["done", "cancelled"]);

const ALLOWED: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  draft: new Set(["ready", "cancelled"]),
  ready: new Set(["in_progress", "cancelled"]),
  in_progress: new Set(["blocked", "review", "cancelled"]),
  blocked: new Set(["in_progress", "cancelled"]),
  review: new Set(["done", "in_progress", "cancelled"]),
  done: new Set(),
  cancelled: new Set(),
};

function envelope(
  category: ErrorEnvelope["category"],
  code: string,
  message: string,
): ErrorEnvelope {
  return { code, category, retryable: false, message, evidence: [] };
}

function throwEnvelope(env: ErrorEnvelope): never {
  throw Object.assign(new Error(env.message), env);
}

function rowToTask(row: TaskRow): Task {
  const task: Task = {
    task_id: row.task_id,
    project_id: row.project_id,
    parent_task_id: row.parent_task_id,
    depth: row.depth,
    title: row.title,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.goal) task.goal = JSON.parse(row.goal) as GoalContract;
  if (row.evidence_contract) {
    task.evidence_contract = JSON.parse(row.evidence_contract) as EvidenceContract;
  }
  return task;
}

function taskAuxKind(t: Task): "milestone" | "lane" | "task" {
  const k = t.goal?.kind;
  return k === "milestone" || k === "lane" ? k : "task";
}

export type LedgerLane = {
  lane_id: string;
  label: string;
  kind: "project" | "milestone" | "lane" | "task" | "self";
  status: string;
};

export type LedgerTimelineEvent = {
  event_id: string;
  at: number;
  task_id: string;
  lane_id: string;
  type: string;
  title: string;
  summary?: string;
  refs?: Record<string, string>;
  payload: unknown;
};

export class LedgerStore {
  constructor(private readonly db: Database.Database) {}

  createProject(input: {
    root_path: string;
    name: string;
    max_task_depth?: number;
  }): Project {
    const project_id = newId();
    const created_at = now();
    const max_task_depth = input.max_task_depth ?? 3;
    this.db
      .prepare(
        `INSERT INTO project (project_id, root_path, name, max_task_depth, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(project_id, input.root_path, input.name, max_task_depth, created_at);
    return {
      project_id,
      root_path: input.root_path,
      name: input.name,
      max_task_depth,
      created_at,
    };
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare(
        `SELECT project_id, root_path, name, max_task_depth, created_at
         FROM project ORDER BY created_at ASC`,
      )
      .all() as Array<{
      project_id: string;
      root_path: string;
      name: string;
      max_task_depth: number;
      created_at: number;
    }>;
    return rows.map((r) => ({
      project_id: r.project_id,
      root_path: r.root_path,
      name: r.name,
      max_task_depth: r.max_task_depth,
      created_at: r.created_at,
    }));
  }

  createTask(input: {
    project_id: string;
    parent_task_id?: string;
    title: string;
    goal?: GoalContract;
    evidence_contract?: EvidenceContract;
    /** When set, stored as goal.kind (辅账 lane/milestone). */
    aux_kind?: "lane" | "milestone";
  }): Task {
    const project = this.db
      .prepare(`SELECT max_task_depth FROM project WHERE project_id = ?`)
      .get(input.project_id) as { max_task_depth: number } | undefined;
    if (!project) {
      throwEnvelope(
        envelope("validation", "PROJECT_NOT_FOUND", `project not found: ${input.project_id}`),
      );
    }

    let depth = 0;
    if (input.parent_task_id) {
      const parent = this.db
        .prepare(`SELECT depth, project_id FROM task WHERE task_id = ?`)
        .get(input.parent_task_id) as
        | { depth: number; project_id: string }
        | undefined;
      if (!parent) {
        throwEnvelope(
          envelope(
            "validation",
            "PARENT_NOT_FOUND",
            `parent task not found: ${input.parent_task_id}`,
          ),
        );
      }
      if (parent.project_id !== input.project_id) {
        throwEnvelope(
          envelope(
            "validation",
            "PARENT_PROJECT_MISMATCH",
            `parent task belongs to a different project`,
          ),
        );
      }
      depth = parent.depth + 1;
    }

    if (depth > project.max_task_depth) {
      throwEnvelope(
        envelope(
          "validation",
          "MAX_TASK_DEPTH",
          `depth ${depth} exceeds max_task_depth ${project.max_task_depth}`,
        ),
      );
    }

    const task_id = newId();
    const ts = now();
    let goal: GoalContract | undefined = input.goal
      ? { ...input.goal, task_id: input.goal.task_id || task_id }
      : undefined;
    if (input.aux_kind) {
      goal = {
        goal_id: goal?.goal_id ?? `g-${task_id}`,
        task_id,
        goal_spine_version: goal?.goal_spine_version ?? 1,
        objective: goal?.objective ?? input.title,
        constraints: goal?.constraints ?? [],
        definition_of_done: goal?.definition_of_done ?? [],
        kind: input.aux_kind,
      };
    }

    this.db
      .prepare(
        `INSERT INTO task (
           task_id, project_id, parent_task_id, depth, title, status,
           goal, evidence_contract, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?)`,
      )
      .run(
        task_id,
        input.project_id,
        input.parent_task_id ?? null,
        depth,
        input.title,
        goal ? JSON.stringify(goal) : null,
        input.evidence_contract ? JSON.stringify(input.evidence_contract) : null,
        ts,
        ts,
      );

    this.appendEvent(task_id, "created", {
      title: input.title,
      parent_task_id: input.parent_task_id ?? null,
      depth,
      aux_kind: input.aux_kind ?? null,
    });

    return this.getTask(task_id)!;
  }

  /**
   * Split a task into aux ledgers (direct children).
   * Depth limited by project.max_task_depth via createTask.
   */
  splitTask(input: {
    parent_task_id: string;
    parts: Array<{ title: string; aux_kind?: "lane" | "milestone" }>;
  }): Task[] {
    const parent = this.getTask(input.parent_task_id);
    if (!parent) {
      throwEnvelope(
        envelope(
          "validation",
          "TASK_NOT_FOUND",
          `task not found: ${input.parent_task_id}`,
        ),
      );
    }
    if (!input.parts.length) {
      throwEnvelope(
        envelope("validation", "EMPTY_SPLIT", "split requires at least one part"),
      );
    }
    for (const part of input.parts) {
      if (!part.title.trim()) {
        throwEnvelope(
          envelope("validation", "EMPTY_TITLE", "aux ledger title required"),
        );
      }
    }

    const run = this.db.transaction(() => {
      const created: Task[] = [];
      for (const part of input.parts) {
        created.push(
          this.createTask({
            project_id: parent.project_id,
            parent_task_id: parent.task_id,
            title: part.title.trim(),
            aux_kind: part.aux_kind ?? "lane",
          }),
        );
      }

      this.appendEvent(parent.task_id, "split", {
        child_task_ids: created.map((t) => t.task_id),
        titles: created.map((t) => t.title),
      });
      for (const child of created) {
        this.appendEvent(child.task_id, "aux_created", {
          parent_task_id: parent.task_id,
          aux_kind: child.goal?.kind ?? "lane",
        });
      }
      return created;
    });

    return run();
  }

  addEdge(from: string, to: string, kind: TaskEdgeKind): void {
    if (kind === "depends_on" || kind === "blocks") {
      if (this.wouldCycle(from, to, kind)) {
        throwEnvelope(
          envelope("conflict", "CYCLE_DETECTED", `adding ${kind} edge would create a cycle`),
        );
      }
    }
    this.db
      .prepare(
        `INSERT INTO task_edge (edge_id, from_task, to_task, kind, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(newId(), from, to, kind, now());
  }

  updateStatus(
    taskId: string,
    to: TaskStatus,
    expectedVersion: number,
    reason: string,
  ): boolean {
    if (to === "done") {
      throwEnvelope(
        envelope(
          "validation",
          "DONE_VIA_COMPLETION_ONLY",
          "status done only via acceptCompletion",
        ),
      );
    }

    const row = this.db
      .prepare(`SELECT status, version FROM task WHERE task_id = ?`)
      .get(taskId) as { status: TaskStatus; version: number } | undefined;
    if (!row) {
      throwEnvelope(envelope("validation", "TASK_NOT_FOUND", `task not found: ${taskId}`));
    }
    if (row.version !== expectedVersion) return false;

    if (TERMINAL.has(row.status)) {
      throwEnvelope(
        envelope(
          "validation",
          "ILLEGAL_TRANSITION",
          `cannot transition from terminal status ${row.status}`,
        ),
      );
    }

    const allowed = ALLOWED[row.status];
    if (!allowed.has(to)) {
      throwEnvelope(
        envelope(
          "validation",
          "ILLEGAL_TRANSITION",
          `illegal transition ${row.status} → ${to}`,
        ),
      );
    }

    const ts = now();
    const result = this.db
      .prepare(
        `UPDATE task SET status = ?, version = version + 1, updated_at = ?
         WHERE task_id = ? AND version = ?`,
      )
      .run(to, ts, taskId, expectedVersion);
    if (result.changes !== 1) return false;

    this.appendEvent(taskId, "status_changed", {
      from: row.status,
      to,
      reason,
      version: expectedVersion + 1,
    });
    return true;
  }

  /** Persist / update GoalContract on a task (e.g. first-message objective). */
  setTaskGoal(taskId: string, goal: GoalContract): Task {
    const task = this.getTask(taskId);
    if (!task) {
      throwEnvelope(
        envelope("validation", "TASK_NOT_FOUND", `task not found: ${taskId}`),
      );
    }
    const ts = now();
    this.db
      .prepare(
        `UPDATE task SET goal = ?, version = version + 1, updated_at = ?
         WHERE task_id = ?`,
      )
      .run(JSON.stringify(goal), ts, taskId);
    this.appendEvent(taskId, "goal_updated", {
      objective: goal.objective,
      goal_spine_version: goal.goal_spine_version,
    });
    const next = this.getTask(taskId);
    if (!next) {
      throwEnvelope(
        envelope("validation", "TASK_NOT_FOUND", `task not found: ${taskId}`),
      );
    }
    return next;
  }

  /** Internal: used by acceptCompletion (E2). Bypasses done-via-updateStatus guard. */
  applyStatusTransition(
    taskId: string,
    to: TaskStatus,
    expectedVersion: number,
    reason: string,
  ): boolean {
    const row = this.db
      .prepare(`SELECT status, version FROM task WHERE task_id = ?`)
      .get(taskId) as { status: TaskStatus; version: number } | undefined;
    if (!row) {
      throwEnvelope(envelope("validation", "TASK_NOT_FOUND", `task not found: ${taskId}`));
    }
    if (row.version !== expectedVersion) return false;
    const allowed = ALLOWED[row.status];
    if (!allowed.has(to)) {
      throwEnvelope(
        envelope(
          "validation",
          "ILLEGAL_TRANSITION",
          `illegal transition ${row.status} → ${to}`,
        ),
      );
    }
    const ts = now();
    const result = this.db
      .prepare(
        `UPDATE task SET status = ?, version = version + 1, updated_at = ?
         WHERE task_id = ? AND version = ?`,
      )
      .run(to, ts, taskId, expectedVersion);
    if (result.changes !== 1) return false;
    this.appendEvent(taskId, "status_changed", {
      from: row.status,
      to,
      reason,
      version: expectedVersion + 1,
    });
    return true;
  }

  addEvidence(e: NewEvidence): void {
    const task = this.getTask(e.task_id);
    if (!task) {
      throwEnvelope(envelope("validation", "TASK_NOT_FOUND", `task not found: ${e.task_id}`));
    }
    const evidence_id = newId();
    const created_at = now();
    this.db
      .prepare(
        `INSERT INTO evidence (
           evidence_id, task_id, requirement_id, evidence_type, content_ref, provenance, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        evidence_id,
        e.task_id,
        e.requirement_id,
        e.evidence_type,
        e.content_ref,
        JSON.stringify(e.provenance),
        created_at,
      );
    this.appendEvent(e.task_id, "evidence_added", {
      evidence_id,
      requirement_id: e.requirement_id,
      evidence_type: e.evidence_type,
      content_ref: e.content_ref,
    });
  }

  getTask(id: string): Task | null {
    const row = this.db.prepare(`SELECT * FROM task WHERE task_id = ?`).get(id) as
      | TaskRow
      | undefined;
    return row ? rowToTask(row) : null;
  }

  getTaskVersion(id: string): number | null {
    const row = this.db
      .prepare(`SELECT version FROM task WHERE task_id = ?`)
      .get(id) as { version: number } | undefined;
    return row?.version ?? null;
  }

  taskTree(projectId: string): Task[] {
    const rows = this.db
      .prepare(`SELECT * FROM task WHERE project_id = ? ORDER BY depth, created_at`)
      .all(projectId) as TaskRow[];
    return rows.map(rowToTask);
  }

  /** Project timeline: events projected onto lanes (depth-1 children or roots). */
  listTimeline(
    projectId: string,
    opts?: {
      lane_task_ids?: string[];
      types?: string[];
      from?: number;
      to?: number;
    },
  ): {
    lanes: Array<{
      lane_id: string;
      label: string;
      kind: "project" | "milestone" | "lane" | "task";
      status: string;
    }>;
    events: Array<{
      event_id: string;
      at: number;
      task_id: string;
      lane_id: string;
      type: string;
      title: string;
      summary?: string;
      refs?: Record<string, string>;
      payload: unknown;
    }>;
  } {
    const tasks = this.taskTree(projectId);
    const byId = new Map(tasks.map((t) => [t.task_id, t]));

    const roots = tasks.filter((t) => !t.parent_task_id);
    const filtered =
      opts?.lane_task_ids && opts.lane_task_ids.length > 0
        ? opts.lane_task_ids
            .map((id) => byId.get(id))
            .filter((t): t is Task => !!t)
        : null;

    let laneRoots: Task[];
    if (filtered) {
      laneRoots = filtered;
    } else if (roots.length === 1) {
      const children = tasks.filter(
        (t) => t.parent_task_id === roots[0]!.task_id,
      );
      laneRoots = children.length > 0 ? children : roots;
    } else {
      laneRoots = roots.length > 0 ? roots : [];
    }

    const laneIdSet = new Set(laneRoots.map((l) => l.task_id));

    const descendantsOf = (rootId: string): Set<string> => {
      const set = new Set<string>([rootId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const t of tasks) {
          if (
            t.parent_task_id &&
            set.has(t.parent_task_id) &&
            !set.has(t.task_id)
          ) {
            set.add(t.task_id);
            grew = true;
          }
        }
      }
      return set;
    };

    // When filtering lanes, only load events from those subtrees (no spill onto 主轴).
    let queryTaskIds: string[];
    if (filtered) {
      const allowed = new Set<string>();
      for (const r of laneRoots) {
        for (const id of descendantsOf(r.task_id)) allowed.add(id);
      }
      queryTaskIds = [...allowed];
    } else {
      queryTaskIds = tasks.map((t) => t.task_id);
    }

    const laneOf = (taskId: string): string => {
      let cur: Task | undefined = byId.get(taskId);
      while (cur) {
        if (laneIdSet.has(cur.task_id)) return cur.task_id;
        cur = cur.parent_task_id
          ? byId.get(cur.parent_task_id)
          : undefined;
      }
      return "project";
    };

    if (queryTaskIds.length === 0) {
      return {
        lanes: filtered
          ? []
          : [
              {
                lane_id: "project",
                label: "主轴",
                kind: "project",
                status: "ready",
              },
            ],
        events: [],
      };
    }

    const placeholders = queryTaskIds.map(() => "?").join(",");
    let sql = `SELECT event_id, task_id, type, payload, created_at
               FROM task_event WHERE task_id IN (${placeholders})`;
    const params: unknown[] = [...queryTaskIds];
    if (opts?.from != null && Number.isFinite(opts.from)) {
      sql += ` AND created_at >= ?`;
      params.push(opts.from);
    }
    if (opts?.to != null && Number.isFinite(opts.to)) {
      sql += ` AND created_at <= ?`;
      params.push(opts.to);
    }
    sql += ` ORDER BY created_at ASC`;
    const rows = this.db.prepare(sql).all(...params) as Array<{
      event_id: string;
      task_id: string;
      type: string;
      payload: string;
      created_at: number;
    }>;

    const typeFilter =
      opts?.types && opts.types.length > 0 ? new Set(opts.types) : null;

    const events = rows
      .filter((r) => !typeFilter || typeFilter.has(r.type))
      .map((r) => {
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(r.payload) as Record<string, unknown>;
        } catch {
          payload = { raw: r.payload };
        }
        const task = byId.get(r.task_id);
        const title =
          r.type === "status_changed"
            ? `${task?.title ?? r.task_id}: ${String(payload.from ?? "?")} → ${String(payload.to ?? "?")}`
            : r.type === "evidence_added"
              ? `证据 ${String(payload.requirement_id ?? "")}`
              : r.type === "created"
                ? `创建 ${task?.title ?? r.task_id}`
                : `${r.type} · ${task?.title ?? r.task_id}`;
        const refs: Record<string, string> = {};
        if (typeof payload.evidence_id === "string") {
          refs.evidence_id = payload.evidence_id;
        }
        if (typeof payload.run_id === "string") refs.run_id = payload.run_id;
        const summary =
          typeof payload.message === "string"
            ? payload.message
            : JSON.stringify(payload).slice(0, 160);
        return {
          event_id: r.event_id,
          at: r.created_at,
          task_id: r.task_id,
          lane_id: laneOf(r.task_id),
          type: r.type,
          title,
          summary,
          refs: Object.keys(refs).length ? refs : undefined,
          payload,
        };
      })
      // Drop any residual unmapped events when a lane filter is active.
      .filter((e) => !filtered || laneIdSet.has(e.lane_id));

    const laneRows = laneRoots.map((t) => {
      const g = t.goal as { kind?: string } | undefined;
      const kind: "milestone" | "lane" | "task" =
        g?.kind === "milestone" || g?.kind === "lane" ? g.kind : "task";
      return {
        lane_id: t.task_id,
        label: t.title,
        kind,
        status: t.status,
      };
    });

    const lanes = filtered
      ? laneRows
      : [
          {
            lane_id: "project",
            label: "主轴",
            kind: "project" as const,
            status: "ready",
          },
          ...laneRows,
        ];

    return { lanes, events };
  }

  /**
   * Task-centric ledger: self lane + direct children as 辅账.
   * Does not include project 主轴.
   */
  listTaskLedger(
    taskId: string,
    opts?: {
      types?: string[];
      from?: number;
      to?: number;
    },
  ): {
    task: {
      task_id: string;
      title: string;
      parent_task_id: string | null;
      status: string;
      depth: number;
      project_id: string;
    };
    lanes: LedgerLane[];
    events: LedgerTimelineEvent[];
  } {
    const self = this.getTask(taskId);
    if (!self) {
      throwEnvelope(
        envelope("validation", "TASK_NOT_FOUND", `task not found: ${taskId}`),
      );
    }

    const tasks = this.taskTree(self.project_id);
    const byId = new Map(tasks.map((t) => [t.task_id, t]));
    const auxChildren = tasks.filter((t) => t.parent_task_id === taskId);

    const descendantsOf = (rootId: string): Set<string> => {
      const set = new Set<string>([rootId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const t of tasks) {
          if (
            t.parent_task_id &&
            set.has(t.parent_task_id) &&
            !set.has(t.task_id)
          ) {
            set.add(t.task_id);
            grew = true;
          }
        }
      }
      return set;
    };

    const queryTaskIds = [...descendantsOf(taskId)];
    const auxIdSet = new Set(auxChildren.map((c) => c.task_id));

    const laneOf = (id: string): string => {
      if (id === taskId) return taskId;
      let cur: Task | undefined = byId.get(id);
      while (cur) {
        if (auxIdSet.has(cur.task_id)) return cur.task_id;
        if (cur.task_id === taskId) return taskId;
        cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
      }
      return taskId;
    };

    const lanes: LedgerLane[] = [
      {
        lane_id: self.task_id,
        label: self.title,
        kind: "self",
        status: self.status,
      },
      ...auxChildren.map((t) => ({
        lane_id: t.task_id,
        label: t.title,
        kind: taskAuxKind(t) === "task" ? ("lane" as const) : taskAuxKind(t),
        status: t.status,
      })),
    ];

    const placeholders = queryTaskIds.map(() => "?").join(",");
    let sql = `SELECT event_id, task_id, type, payload, created_at
               FROM task_event WHERE task_id IN (${placeholders})`;
    const params: unknown[] = [...queryTaskIds];
    if (opts?.from != null && Number.isFinite(opts.from)) {
      sql += ` AND created_at >= ?`;
      params.push(opts.from);
    }
    if (opts?.to != null && Number.isFinite(opts.to)) {
      sql += ` AND created_at <= ?`;
      params.push(opts.to);
    }
    sql += ` ORDER BY created_at ASC`;
    const rows = this.db.prepare(sql).all(...params) as Array<{
      event_id: string;
      task_id: string;
      type: string;
      payload: string;
      created_at: number;
    }>;

    const typeFilter =
      opts?.types && opts.types.length > 0 ? new Set(opts.types) : null;

    const events: LedgerTimelineEvent[] = rows
      .filter((r) => !typeFilter || typeFilter.has(r.type))
      .map((r) => {
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(r.payload) as Record<string, unknown>;
        } catch {
          payload = { raw: r.payload };
        }
        const task = byId.get(r.task_id);
        const title =
          r.type === "status_changed"
            ? `${task?.title ?? r.task_id}: ${String(payload.from ?? "?")} → ${String(payload.to ?? "?")}`
            : r.type === "evidence_added"
              ? `证据 ${String(payload.requirement_id ?? "")}`
              : r.type === "created"
                ? `创建 ${task?.title ?? r.task_id}`
                : r.type === "split"
                  ? `分账 → ${(payload.titles as string[] | undefined)?.join(", ") ?? ""}`
                  : r.type === "aux_created"
                    ? `辅账 ${task?.title ?? r.task_id}`
                    : `${r.type} · ${task?.title ?? r.task_id}`;
        const refs: Record<string, string> = {};
        if (typeof payload.evidence_id === "string") {
          refs.evidence_id = payload.evidence_id;
        }
        if (typeof payload.run_id === "string") refs.run_id = payload.run_id;
        const summary =
          typeof payload.message === "string"
            ? payload.message
            : JSON.stringify(payload).slice(0, 160);
        return {
          event_id: r.event_id,
          at: r.created_at,
          task_id: r.task_id,
          lane_id: laneOf(r.task_id),
          type: r.type,
          title,
          summary,
          refs: Object.keys(refs).length ? refs : undefined,
          payload,
        };
      });

    return {
      task: {
        task_id: self.task_id,
        title: self.title,
        parent_task_id: self.parent_task_id,
        status: self.status,
        depth: self.depth,
        project_id: self.project_id,
      },
      lanes,
      events,
    };
  }

  private appendEvent(taskId: string, type: string, payload: unknown): void {
    this.db
      .prepare(
        `INSERT INTO task_event (event_id, task_id, type, payload, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(newId(), taskId, type, JSON.stringify(payload), now());
  }

  private wouldCycle(from: string, to: string, kind: "depends_on" | "blocks"): boolean {
    if (from === to) return true;
    const edges = this.db
      .prepare(`SELECT from_task, to_task FROM task_edge WHERE kind = ?`)
      .all(kind) as Array<{ from_task: string; to_task: string }>;
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      const list = adj.get(e.from_task) ?? [];
      list.push(e.to_task);
      adj.set(e.from_task, list);
    }
    const provisional = adj.get(from) ?? [];
    provisional.push(to);
    adj.set(from, provisional);

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const next of adj.get(node) ?? []) {
        if (dfs(next)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };
    for (const node of adj.keys()) {
      if (dfs(node)) return true;
    }
    return false;
  }
}
