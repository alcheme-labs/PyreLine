import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { CausalExperienceStore } from "../../src/memory/causal-experience.js";
import { extractCausalCandidates } from "../../src/memory/causal-extractor.js";
import {
  lessonsFromCluster,
  recallCausalLessons,
} from "../../src/memory/causal-lesson.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function store() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return new CausalExperienceStore(db);
}

describe("CausalExperienceStore", () => {
  it("merges duplicates, auto-confirms high confidence, lists and promotes", () => {
    const s = store();
    const base = {
      scope: "task" as const,
      scope_ref: "t1",
      state_digest: "tool=bash;err=fail",
      action: "tool:bash",
      outcome: "failure",
      confidence: 0.8,
      confirmed: false,
      source_run_id: "r1",
      policy: "avoid" as const,
      because: "Avoid repeating failed tool bash",
      signatures: ["tool:bash", "err:fail"],
      hit_count: 0,
      last_hit_at: null,
      harm_score: 0.7,
      heat: 0,
      tier: "short" as const,
      recall_count: 0,
    };
    const a = s.put(base);
    expect(a.confirmed).toBe(true); // auto ≥0.75
    const b = s.put({ ...base, confidence: 0.55, source_run_id: "r2" });
    expect(a.experience_id).toBe(b.experience_id);
    expect(b.hit_count).toBeGreaterThanOrEqual(1);
    expect(s.listCandidates("task", "t1")).toHaveLength(0);
    expect(s.listConfirmed("task", "t1", 0.5)).toHaveLength(1);

    s.promoteScope(a.experience_id, "project", "p1");
    expect(s.get(a.experience_id)?.scope).toBe("project");
    expect(s.get(a.experience_id)?.scope_ref).toBe("p1");
    expect(s.listConfirmed("project", "p1", 0.5)).toHaveLength(1);

    const before = s.get(a.experience_id)!.hit_count;
    s.put({ ...base, scope: "project", scope_ref: "p1" }, { countOccurrence: false });
    expect(s.get(a.experience_id)!.hit_count).toBe(before);
  });
});

describe("extractCausalCandidates", () => {
  it("only extracts failures, never run_completed or ok tools", () => {
    const events = [
      {
        event_id: "1",
        run_id: "r",
        type: "tool_settled",
        node_id: "m",
        payload: { tool_name: "write", ok: true },
        created_at: 1,
      },
      {
        event_id: "2",
        run_id: "r",
        type: "tool_settled",
        node_id: "m",
        payload: { tool_name: "bash", ok: false, error: "ENOENT" },
        created_at: 2,
      },
      {
        event_id: "3",
        run_id: "r",
        type: "run_completed",
        payload: {},
        created_at: 3,
      },
      {
        event_id: "4",
        run_id: "r",
        type: "run_failed",
        payload: {},
        created_at: 4,
      },
    ];
    const out = extractCausalCandidates(events, {
      scope: "task",
      scope_ref: "t1",
      goal_focus: "fix slug",
    });
    expect(out.some((c) => c.action === "tool:write")).toBe(false);
    expect(out.some((c) => c.action === "tool:bash")).toBe(true);
    expect(out.some((c) => c.action === "run" && c.outcome === "success")).toBe(
      false,
    );
    expect(out.some((c) => c.action === "run" && c.outcome === "failure")).toBe(
      true,
    );
    expect(out.every((c) => !c.state_digest.startsWith("run:"))).toBe(true);
  });
});

describe("recallCausalLessons", () => {
  it("matches by tool signature and skips unrelated", () => {
    const s = store();
    const lesson = s.put(
      lessonsFromCluster({
        scope: "task",
        scope_ref: "t1",
        state_digest: "goal_focus=fix;tool=bash;err=ENOENT",
        action: "tool:bash",
        outcome: "failure",
        confidence: 0.8,
        source_run_id: "r1",
        policy: "avoid",
        because: "",
        signatures: ["tool:bash", "err:ENOENT"],
        harm_score: 0.8,
      }),
    );
    const hits = recallCausalLessons(
      [lesson],
      { recent_tools: ["bash"], error_signatures: ["err:ENOENT"] },
      {
        enabled: true,
        weight: 1,
        min_confidence: 0.5,
        min_score: 0.3,
        top_k: 5,
        scopes: ["task"],
      },
    );
    expect(hits.length).toBe(1);
    expect(hits[0]!.selection_reason).toContain("causal:task");

    const miss = recallCausalLessons(
      [lesson],
      { recent_tools: ["glob"], error_signatures: ["err:other"] },
      {
        enabled: true,
        weight: 1,
        min_confidence: 0.5,
        min_score: 0.45,
        top_k: 5,
        scopes: ["task"],
      },
    );
    expect(miss.length).toBe(0);
  });
});
