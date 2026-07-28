import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import {
  EffectJournal,
  EffectOutcomeUnknown,
  runEffect,
} from "../../src/kernel/effect-journal.js";
import type { EffectIntent } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, journal: new EffectJournal(db) };
}

function intent(overrides: Partial<EffectIntent> = {}): EffectIntent {
  return {
    effect_id: "ef1",
    execution_id: "x1",
    tool_call_index: 0,
    request_hash: "sha256:r",
    idempotency_key: "ik-1",
    target: "shell",
    lineage_epoch: 1,
    fencing_token: "ft-1",
    attempt: 0,
    status: "pending",
    ...overrides,
  };
}

describe("EffectJournal", () => {
  it("persists, claims, and settles", async () => {
    const { journal } = setup();
    expect(journal.persistIntentCas(intent()).ok).toBe(true);
    expect(journal.claimIntentCas("ef1", "w1", 1000)).toBe(true);
    expect(
      journal.settleIntentCas("ef1", {
        effect_id: "ef1",
        provider_receipt: {},
        outcome: "success",
        response_hash: "sha256:resp",
        settled_at: 1,
      }),
    ).toBe(true);
    expect(journal.get("ef1")?.status).toBe("settled");
  });

  it("returns existing on duplicate idempotency_key (R-8)", () => {
    const { journal } = setup();
    expect(journal.persistIntentCas(intent()).ok).toBe(true);
    const second = journal.persistIntentCas(
      intent({ effect_id: "ef2", idempotency_key: "ik-1" }),
    );
    expect(second.ok).toBe(false);
    expect(second.existing?.effect_id).toBe("ef1");
    expect(journal.get("ef2")).toBeNull();
  });

  it("cannot claim settled effect", () => {
    const { journal } = setup();
    journal.persistIntentCas(intent());
    journal.claimIntentCas("ef1", "w1", 1000);
    journal.settleIntentCas("ef1", {
      effect_id: "ef1",
      provider_receipt: {},
      outcome: "success",
      response_hash: "sha256:r",
      settled_at: 1,
    });
    expect(journal.claimIntentCas("ef1", "w2", 1000)).toBe(false);
  });

  it("runEffect marks unknown on EffectOutcomeUnknown", async () => {
    const { journal } = setup();
    const result = await runEffect(journal, intent({ effect_id: "efu", idempotency_key: "ik-u" }), async () => {
      throw new EffectOutcomeUnknown("timeout");
    });
    expect(result.status).toBe("unknown");
    expect(journal.get("efu")?.status).toBe("unknown");
    expect(journal.findUnsettled().some((e) => e.effect_id === "efu")).toBe(true);
  });

  it("findUnsettled sees claimed-but-not-settled after restart", () => {
    const { db, journal } = setup();
    journal.persistIntentCas(intent());
    journal.claimIntentCas("ef1", "w1", 1000);
    const restarted = new EffectJournal(db);
    const unsettled = restarted.findUnsettled();
    expect(unsettled).toHaveLength(1);
    expect(unsettled[0]!.status).toBe("executing");
  });
});
