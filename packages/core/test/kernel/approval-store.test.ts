import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import type { ApprovalEnvelope } from "@xinhuo/contracts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function env(overrides: Partial<ApprovalEnvelope> = {}): ApprovalEnvelope {
  return {
    approval_id: "a1",
    proposal_hash: "sha256:p",
    run_id: "r1",
    node_id: "n1",
    execution_id: "x1",
    execution_plan_hash: "sha256:plan",
    run_contract_version: "1",
    lineage_epoch: 1,
    fencing_token: "ft",
    state_version: 3,
    capability_envelope_hash: "sha256:cap",
    exact_parameters_hash: "sha256:params",
    expires_at: Date.now() + 60_000,
    single_use: true,
    decision: "pending",
    ...overrides,
  };
}

const check = {
  exact_parameters_hash: "sha256:params",
  execution_plan_hash: "sha256:plan",
  state_version: 3,
  capability_envelope_hash: "sha256:cap",
  lineage_epoch: 1,
};

describe("ApprovalStore (R-10)", () => {
  it("consumes once then fails second consume", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const store = new ApprovalStore(db);
    store.create(env());
    expect(store.decide("a1", "approved", "user")).toBe(true);
    expect(store.consumeCas("a1", check)).toBe(true);
    expect(store.consumeCas("a1", check)).toBe(false);
  });

  it("rejects mismatched parameter hash", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const store = new ApprovalStore(db);
    store.create(env());
    store.decide("a1", "approved", "user");
    expect(
      store.consumeCas("a1", { ...check, exact_parameters_hash: "wrong" }),
    ).toBe(false);
  });

  it("rejects expired approval", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const store = new ApprovalStore(db);
    store.create(env({ expires_at: Date.now() - 1 }));
    store.decide("a1", "approved", "user");
    expect(store.consumeCas("a1", check)).toBe(false);
  });

  it("rejects denied approval", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const store = new ApprovalStore(db);
    store.create(env());
    store.decide("a1", "denied", "user");
    expect(store.consumeCas("a1", check)).toBe(false);
  });

  it("listPending returns only pending", () => {
    const db = openDb({ path: ":memory:" });
    migrate(db, MIGRATIONS);
    const store = new ApprovalStore(db);
    store.create(env({ approval_id: "p1" }));
    store.create(env({ approval_id: "p2" }));
    store.decide("p2", "approved", "user");
    expect(store.listPending().map((a) => a.approval_id)).toEqual(["p1"]);
  });
});
