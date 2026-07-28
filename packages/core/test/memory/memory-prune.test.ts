import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { CausalExperienceStore } from "../../src/memory/causal-experience.js";
import {
  heuristicCausalPrune,
  MemoryPruneService,
} from "../../src/memory/memory-prune.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function base(partial: Record<string, unknown> = {}) {
  return {
    scope: "task" as const,
    scope_ref: "t1",
    state_digest: "tool=bash;err=fail",
    action: "tool:bash",
    outcome: "failure",
    confidence: 0.7,
    confirmed: true,
    source_run_id: "r1",
    policy: "avoid" as const,
    because: "Avoid bash fail",
    signatures: ["tool:bash", "err:fail"],
    hit_count: 0,
    last_hit_at: null,
    harm_score: 0.7,
    heat: 0,
    tier: "short" as const,
    recall_count: 0,
    ...partial,
  };
}

describe("MemoryPruneService", () => {
  it("manual mode does nothing until force; low conf queues", async () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const causal = new CausalExperienceStore(db);
    const a = causal.put(base({ because: "A" }));
    causal.put(
      base({
        state_digest: "tool=bash;err=fail2",
        because: "B longer because text here",
        signatures: ["tool:bash", "err:fail", "err:enoent"],
        source_run_id: "r2",
      }),
    );
    // force distinct content_hash via digest but overlapping sigs
    void a;
    const prune = new MemoryPruneService(db, causal);
    expect(prune.getSettings().mode).toBe("manual");
    const idle = await prune.runPrune("t1");
    expect(idle.proposed).toBe(0);

    const forced = await prune.runPruneManual("t1");
    expect(forced.queued).toBeGreaterThan(0);
    expect(forced.applied).toBe(0);
    expect(prune.listCandidates().length).toBeGreaterThan(0);
  });

  it("heuristic merges overlapping signatures", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const causal = new CausalExperienceStore(db);
    const a = causal.put(base());
    const b = causal.put(
      base({
        state_digest: "tool=bash;err=other",
        signatures: ["tool:bash", "err:fail", "err:other"],
        source_run_id: "r2",
        confidence: 0.6,
      }),
    );
    const p = heuristicCausalPrune([a, b]);
    expect(p.action).toBe("merge");
    expect(p.archive_ids.length).toBe(1);
  });
});
