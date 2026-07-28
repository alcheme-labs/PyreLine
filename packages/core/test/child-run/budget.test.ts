import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentInvocationPolicy } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { ChildBudgetGuard } from "../../src/child-run/budget.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, budget: new ChildBudgetGuard(db) };
}

const policy: AgentInvocationPolicy = {
  enabled: true,
  allowed_package_versions: [],
  current_agent_depth: 0,
  max_child_depth: 2,
  max_active_children: 2,
  per_child_budget_ceiling: { max_tool_calls: 10 },
  total_child_budget_ceiling: { max_tool_calls: 15 },
  allowed_delegated_scopes: [],
  invocation_mode_allowlist: ["await"],
};

describe("ChildBudgetGuard", () => {
  it("reserves budget and slot", () => {
    const { budget } = setup();
    const r = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i1",
      policy,
      request: { max_tool_calls: 5 },
      current_depth: 0,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.reserved.max_tool_calls).toBe(5);
      expect(r.slot).toBe(0);
    }
  });

  it("rejects depth > max_child_depth", () => {
    const { budget } = setup();
    const r = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i1",
      policy,
      request: { max_tool_calls: 1 },
      current_depth: 2,
    });
    expect(r).toEqual({ ok: false, code: "max_child_depth_exceeded" });
  });

  it("rejects when active children at cap", () => {
    const { budget } = setup();
    expect(
      budget.reserveCas({
        parent_run_id: "p1",
        invocation_id: "i1",
        policy,
        request: { max_tool_calls: 5 },
        current_depth: 0,
      }).ok,
    ).toBe(true);
    expect(
      budget.reserveCas({
        parent_run_id: "p1",
        invocation_id: "i2",
        policy,
        request: { max_tool_calls: 5 },
        current_depth: 0,
      }).ok,
    ).toBe(true);
    const r = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i3",
      policy,
      request: { max_tool_calls: 1 },
      current_depth: 0,
    });
    expect(r).toEqual({ ok: false, code: "max_active_children_exceeded" });
  });

  it("rejects total ceiling exceeded", () => {
    const { budget } = setup();
    budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i1",
      policy,
      request: { max_tool_calls: 10 },
      current_depth: 0,
    });
    const r = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i2",
      policy,
      request: { max_tool_calls: 10 },
      current_depth: 0,
    });
    expect(r).toEqual({ ok: false, code: "total_child_budget_exceeded" });
  });

  it("idempotent reserve and releaseOnFailure", () => {
    const { budget } = setup();
    const a = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i1",
      policy,
      request: { max_tool_calls: 5 },
      current_depth: 0,
    });
    const b = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i1",
      policy,
      request: { max_tool_calls: 5 },
      current_depth: 0,
    });
    expect(a).toEqual(b);
    budget.releaseOnFailure("i1");
    const c = budget.reserveCas({
      parent_run_id: "p1",
      invocation_id: "i2",
      policy,
      request: { max_tool_calls: 5 },
      current_depth: 0,
    });
    expect(c.ok).toBe(true);
  });
});
