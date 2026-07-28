import { describe, expect, it } from "vitest";
import {
  TaskStatusSchema,
  TaskEdgeKindSchema,
  EvidenceRequirementSchema,
  GoalContractSchema,
  EvidenceContractSchema,
  TaskSchema,
} from "../src/ledger.js";

describe("TaskStatusSchema", () => {
  it("accepts done", () => {
    expect(TaskStatusSchema.parse("done")).toBe("done");
  });
  it("rejects unknown", () => {
    expect(() => TaskStatusSchema.parse("finished")).toThrow();
  });
});

describe("TaskEdgeKindSchema", () => {
  it("accepts depends_on", () => {
    expect(TaskEdgeKindSchema.parse("depends_on")).toBe("depends_on");
  });
  it("rejects unknown", () => {
    expect(() => TaskEdgeKindSchema.parse("next")).toThrow();
  });
});

describe("EvidenceRequirementSchema", () => {
  it("accepts valid requirement with defaults", () => {
    const v = EvidenceRequirementSchema.parse({
      requirement_id: "r1",
      description: "tests pass",
      evidence_type: "test_pass",
      required: true,
    });
    expect(v.mandatory_for_descendants).toBe(false);
    expect(v.min_count).toBe(1);
  });
  it("rejects invalid evidence_type", () => {
    expect(() =>
      EvidenceRequirementSchema.parse({
        requirement_id: "r1",
        description: "x",
        evidence_type: "screenshot",
        required: true,
      }),
    ).toThrow();
  });
});

describe("GoalContractSchema", () => {
  it("accepts valid goal", () => {
    const v = GoalContractSchema.parse({
      goal_id: "g1",
      task_id: "t1",
      goal_spine_version: 1,
      objective: "ship",
      definition_of_done: ["done"],
    });
    expect(v.constraints).toEqual([]);
  });
  it("rejects missing objective", () => {
    expect(() =>
      GoalContractSchema.parse({
        goal_id: "g1",
        task_id: "t1",
        goal_spine_version: 1,
        definition_of_done: [],
      }),
    ).toThrow();
  });
});

describe("EvidenceContractSchema", () => {
  it("accepts valid contract", () => {
    const v = EvidenceContractSchema.parse({
      contract_id: "c1",
      requirements: [],
      contract_hash: "sha256:abc",
    });
    expect(v.contract_id).toBe("c1");
  });
  it("rejects missing contract_hash", () => {
    expect(() =>
      EvidenceContractSchema.parse({ contract_id: "c1", requirements: [] }),
    ).toThrow();
  });
});

describe("TaskSchema", () => {
  it("accepts valid task", () => {
    const v = TaskSchema.parse({
      task_id: "t1",
      project_id: "p1",
      parent_task_id: null,
      depth: 0,
      title: "root",
      status: "draft",
      created_at: 1,
      updated_at: 1,
    });
    expect(v.depth).toBe(0);
  });
  it("rejects negative depth", () => {
    expect(() =>
      TaskSchema.parse({
        task_id: "t1",
        project_id: "p1",
        parent_task_id: null,
        depth: -1,
        title: "root",
        status: "draft",
        created_at: 1,
        updated_at: 1,
      }),
    ).toThrow();
  });
});
