import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { GoalContract } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { now } from "../../src/kernel/ids.js";
import { LedgerStore } from "../../src/ledger/ledger-store.js";
import { GoalSpineProjector } from "../../src/memory/goal-spine.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  const ledger = new LedgerStore(db);
  const spine = new GoalSpineProjector(db, ledger);
  return { db, ledger, spine };
}

function goal(
  task_id: string,
  objective: string,
  dod: string[],
  constraints: string[] = [],
): GoalContract {
  return {
    goal_id: `g-${task_id}`,
    task_id,
    goal_spine_version: 0,
    objective,
    constraints,
    definition_of_done: dod,
  };
}

describe("GoalSpineProjector", () => {
  it("projects fields from task ancestor chain", () => {
    const { db, ledger, spine } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const root = ledger.createTask({
      project_id: p.project_id,
      title: "Root",
      goal: goal("pending", "Ship product", ["root done"]),
    });
    // fix goal.task_id after create
    const rootGoal = goal(root.task_id, "Ship product", ["root done"]);
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify(rootGoal),
      root.task_id,
    );

    const child = ledger.createTask({
      project_id: p.project_id,
      parent_task_id: root.task_id,
      title: "Auth",
      goal: goal("pending", "Implement auth", ["login works"], ["avoid:hardcode secrets"]),
    });
    const childGoal = goal(child.task_id, "Implement auth", ["login works"], [
      "avoid:hardcode secrets",
      "use oauth",
    ]);
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify(childGoal),
      child.task_id,
    );

    db.prepare(
      `INSERT INTO episode (
         episode_id, scope, task_id, kind, summary, salience, goal_relevance,
         goal_spine_version, provenance, pinned, created_at
       ) VALUES ('ep1', 'task', ?, 'failure', 'auth 401 again', 0.9, 0.8, 1, '[]', 0, ?)`,
    ).run(child.task_id, now());

    const proj = spine.project(child.task_id);
    expect(proj.task_id).toBe(child.task_id);
    expect(proj.top_goal).toBe("Ship product");
    expect(proj.sub_goals).toEqual(["Ship product", "Implement auth"]);
    expect(proj.success_criteria).toEqual(["login works"]);
    expect(proj.failure_modes).toContain("hardcode secrets");
    expect(proj.failure_modes.some((m) => m.includes("auth 401"))).toBe(true);
    expect(proj.current_focus).toBe("Implement auth");
    expect(proj.goal_spine_version).toBe(1);
    expect(spine.currentVersion(child.task_id)).toBe(1);
  });

  it("increments version when goal changes", () => {
    const { db, ledger, spine } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "T",
      goal: goal("pending", "v1 objective", ["a"]),
    });
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify(goal(t.task_id, "v1 objective", ["a"])),
      t.task_id,
    );
    const v1 = spine.project(t.task_id);
    expect(v1.goal_spine_version).toBe(1);

    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify(goal(t.task_id, "v2 objective", ["a", "b"])),
      t.task_id,
    );
    const v2 = spine.project(t.task_id);
    expect(v2.goal_spine_version).toBe(2);
    expect(v2.top_goal).toBe("v2 objective");
    expect(spine.currentVersion(t.task_id)).toBe(2);
  });

  it("projection token estimate stays within 500", () => {
    const { db, ledger, spine } = setup();
    const p = ledger.createProject({ root_path: "/r", name: "p" });
    const t = ledger.createTask({
      project_id: p.project_id,
      title: "Focus",
      goal: goal("pending", "Keep it short", ["done"]),
    });
    db.prepare(`UPDATE task SET goal = ? WHERE task_id = ?`).run(
      JSON.stringify(goal(t.task_id, "Keep it short", ["done"])),
      t.task_id,
    );
    const proj = spine.project(t.task_id);
    const content = JSON.stringify(proj);
    expect(content.length / 4).toBeLessThanOrEqual(500);
  });
});
