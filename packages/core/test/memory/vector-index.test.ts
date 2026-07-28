import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { BruteCosineVectorIndex } from "../../src/memory/vector-brute.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, index: new BruteCosineVectorIndex(db) };
}

describe("BruteCosineVectorIndex", () => {
  it("upsert + search by cosine similarity", () => {
    const { index } = setup();
    index.upsert("episode", "e1", new Float32Array([1, 0, 0]), "fake");
    index.upsert("episode", "e2", new Float32Array([0, 1, 0]), "fake");
    index.upsert("semantic", "s1", new Float32Array([0.9, 0.1, 0]), "fake");
    const hits = index.search(new Float32Array([1, 0, 0]), { k: 2 });
    expect(hits[0]!.id).toBe("e1");
    expect(hits[0]!.score).toBeGreaterThan(0.9);
  });

  it("deleteAll + rebuildFromStore restores search (AC-014)", () => {
    const { db, index } = setup();
    const items = [
      {
        kind: "episode" as const,
        id: "e1",
        vector: new Float32Array([1, 0]),
        model_ref: "fake",
      },
      {
        kind: "semantic" as const,
        id: "s1",
        vector: new Float32Array([0, 1]),
        model_ref: "fake",
      },
    ];
    for (const it of items) {
      index.upsert(it.kind, it.id, it.vector, it.model_ref);
    }
    // simulate authoritative backup outside index wipe: keep vectors in memory
    const backup = items;
    index.deleteAll();
    expect(
      (db.prepare(`SELECT COUNT(*) AS n FROM memory_embedding`).get() as {
        n: number;
      }).n,
    ).toBe(0);
    index.rebuildFromStore(() => backup);
    const hits = index.search(new Float32Array([0, 1]), {
      k: 1,
      kind: "semantic",
    });
    expect(hits[0]!.id).toBe("s1");
  });
});
