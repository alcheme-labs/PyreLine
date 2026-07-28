import type Database from "better-sqlite3";
import type {
  AgentInvocationPolicy,
  ResourceBudget,
} from "@xinhuo/contracts";

type BudgetKey = keyof ResourceBudget;

const BUDGET_KEYS: BudgetKey[] = [
  "max_tokens",
  "max_cost_usd",
  "max_wall_ms",
  "max_tool_calls",
  "max_no_progress_turns",
];

function clampBudget(
  request: ResourceBudget,
  ceiling: ResourceBudget,
): ResourceBudget | null {
  const out: ResourceBudget = {};
  for (const k of BUDGET_KEYS) {
    const req = request[k];
    const ceil = ceiling[k];
    if (req === undefined) {
      if (ceil !== undefined) (out as Record<string, number>)[k] = ceil as number;
      continue;
    }
    if (ceil !== undefined && req > ceil) return null;
    (out as Record<string, number>)[k] = req as number;
  }
  return out;
}

function addBudgets(a: ResourceBudget, b: ResourceBudget): ResourceBudget {
  const out: ResourceBudget = { ...a };
  for (const k of BUDGET_KEYS) {
    const bv = b[k];
    if (bv === undefined) continue;
    const av = out[k];
    (out as Record<string, number>)[k] =
      typeof av === "number" ? (av as number) + (bv as number) : (bv as number);
  }
  return out;
}

function exceedsCeiling(used: ResourceBudget, ceiling: ResourceBudget): boolean {
  for (const k of BUDGET_KEYS) {
    const u = used[k];
    const c = ceiling[k];
    if (u !== undefined && c !== undefined && u > c) return true;
  }
  return false;
}

export class ChildBudgetGuard {
  constructor(private readonly db: Database.Database) {}

  reserveCas(input: {
    parent_run_id: string;
    invocation_id: string;
    policy: AgentInvocationPolicy;
    request: ResourceBudget;
    current_depth: number;
  }):
    | { ok: true; reserved: ResourceBudget; slot: number }
    | { ok: false; code: string } {
    if (input.current_depth + 1 > input.policy.max_child_depth) {
      return { ok: false, code: "max_child_depth_exceeded" };
    }

    const existing = this.db
      .prepare(
        `SELECT reserved_json, slot, released FROM child_budget_reservation
         WHERE invocation_id = ?`,
      )
      .get(input.invocation_id) as
      | { reserved_json: string; slot: number; released: number }
      | undefined;
    if (existing && existing.released === 0) {
      return {
        ok: true,
        reserved: JSON.parse(existing.reserved_json) as ResourceBudget,
        slot: existing.slot,
      };
    }

    const active = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM child_budget_reservation
         WHERE parent_run_id = ? AND released = 0`,
      )
      .get(input.parent_run_id) as { n: number };
    if (active.n >= input.policy.max_active_children) {
      return { ok: false, code: "max_active_children_exceeded" };
    }

    const reserved = clampBudget(
      input.request,
      input.policy.per_child_budget_ceiling,
    );
    if (!reserved) {
      return { ok: false, code: "per_child_budget_exceeded" };
    }

    const rows = this.db
      .prepare(
        `SELECT reserved_json FROM child_budget_reservation
         WHERE parent_run_id = ? AND released = 0`,
      )
      .all(input.parent_run_id) as Array<{ reserved_json: string }>;
    let total: ResourceBudget = { ...reserved };
    for (const row of rows) {
      total = addBudgets(
        total,
        JSON.parse(row.reserved_json) as ResourceBudget,
      );
    }
    if (exceedsCeiling(total, input.policy.total_child_budget_ceiling)) {
      return { ok: false, code: "total_child_budget_exceeded" };
    }

    const usedSlots = new Set(
      (
        this.db
          .prepare(
            `SELECT slot FROM child_budget_reservation
             WHERE parent_run_id = ? AND released = 0`,
          )
          .all(input.parent_run_id) as Array<{ slot: number }>
      ).map((r) => r.slot),
    );
    let slot = 0;
    while (usedSlots.has(slot)) slot += 1;

    try {
      this.db
        .prepare(
          `INSERT INTO child_budget_reservation
           (parent_run_id, invocation_id, reserved_json, slot, released)
           VALUES (?, ?, ?, ?, 0)`,
        )
        .run(
          input.parent_run_id,
          input.invocation_id,
          JSON.stringify(reserved),
          slot,
        );
    } catch {
      return { ok: false, code: "budget_reserve_conflict" };
    }

    return { ok: true, reserved, slot };
  }

  settleUsage(invocation_id: string, _actual: ResourceBudget): void {
    this.db
      .prepare(
        `UPDATE child_budget_reservation SET released = 1 WHERE invocation_id = ?`,
      )
      .run(invocation_id);
  }

  releaseOnFailure(invocation_id: string): void {
    this.db
      .prepare(
        `UPDATE child_budget_reservation SET released = 1 WHERE invocation_id = ?`,
      )
      .run(invocation_id);
  }
}
