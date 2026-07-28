import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildInvocationIntent, ChildResultRecord } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { ChildRunStore } from "../../src/child-run/store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, store: new ChildRunStore(db) };
}

function sampleIntent(
  overrides: Partial<ChildInvocationIntent> = {},
): ChildInvocationIntent {
  return {
    invocation_id: "inv1",
    request_hash: "sha256:req",
    source_key: "tool_call:tc1",
    parent_run_id: "pr1",
    parent_node_id: "n1",
    parent_execution_id: "ex1",
    preallocated_child_run_id: "cr1",
    child_lineage_id: "cl1",
    child_owner_run_id: "cr1",
    child_agent_package_ref: {
      package_id: "pkg",
      exact_version: "1.0.0",
      content_hash: "sha256:a",
    },
    normalized_handoff_draft_ref: "draft1",
    reserved_budget: { max_tool_calls: 5 },
    reserved_slot: 0,
    lineage_epoch: 1,
    fencing_token: "ft1",
    child_effect_fence_epoch: 0,
    invocation_settlement_token_ref: "tok1",
    status: "prepared",
    ...overrides,
  };
}

describe("ChildRunStore", () => {
  it("creates child_run tables via migration 0009", () => {
    const { db } = setup();
    for (const table of [
      "child_invocation",
      "child_result",
      "child_credential_issuance",
      "child_budget_reservation",
    ]) {
      const row = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
        )
        .get(table) as { name: string } | undefined;
      expect(row?.name).toBe(table);
    }
  });

  it("inserts and gets intent; casStatus transitions", () => {
    const { store } = setup();
    store.insertIntent(sampleIntent());
    expect(store.getByInvocation("inv1")?.status).toBe("prepared");
    expect(store.casStatus("inv1", "prepared", "dispatchable")).toBe(true);
    expect(store.casStatus("inv1", "prepared", "running")).toBe(false);
    expect(store.getByInvocation("inv1")?.status).toBe("dispatchable");
  });

  it("enforces unique preallocated_child_run_id", () => {
    const { store } = setup();
    store.insertIntent(sampleIntent());
    expect(() =>
      store.insertIntent(sampleIntent({ invocation_id: "inv2" })),
    ).toThrow();
  });

  it("bindPreallocated accepts matching prealloc id", () => {
    const { store } = setup();
    store.insertIntent(sampleIntent());
    expect(store.bindPreallocated("inv1", "cr1")).toBe(true);
    expect(store.bindPreallocated("inv1", "other")).toBe(false);
  });

  it("put/get result", () => {
    const { store } = setup();
    store.insertIntent(sampleIntent());
    const r: ChildResultRecord = {
      invocation_id: "inv1",
      child_run_id: "cr1",
      child_lineage_owner_run_id: "cr1",
      terminal_status: "completed",
      result_envelope_ref: "env1",
      usage_settlement: { max_tool_calls: 2 },
      parent_delivery_status: "pending",
      result_hash: "sha256:r",
    };
    store.putResult(r);
    expect(store.getResult("inv1")?.terminal_status).toBe("completed");
  });
});
