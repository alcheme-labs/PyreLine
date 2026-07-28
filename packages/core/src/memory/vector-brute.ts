import type Database from "better-sqlite3";
import { now } from "../kernel/ids.js";
import type { VectorIndex } from "./vector-index.js";

function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : dot / d;
}

function blobToFloat32(buf: Buffer): Float32Array {
  return new Float32Array(
    buf.buffer,
    buf.byteOffset,
    buf.byteLength / Float32Array.BYTES_PER_ELEMENT,
  );
}

function float32ToBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export class BruteCosineVectorIndex implements VectorIndex {
  constructor(private readonly db: Database.Database) {}

  upsert(
    subject_kind: "episode" | "semantic",
    subject_id: string,
    vector: Float32Array,
    model_ref: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO memory_embedding (subject_kind, subject_id, dim, vector, model_ref, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(subject_kind, subject_id) DO UPDATE SET
           dim = excluded.dim,
           vector = excluded.vector,
           model_ref = excluded.model_ref,
           updated_at = excluded.updated_at`,
      )
      .run(
        subject_kind,
        subject_id,
        vector.length,
        float32ToBlob(vector),
        model_ref,
        now(),
      );
  }

  search(
    query: Float32Array,
    opts: { k: number; kind?: "episode" | "semantic" },
  ): Array<{ id: string; score: number }> {
    let sql = `SELECT subject_kind, subject_id, vector FROM memory_embedding`;
    const params: unknown[] = [];
    if (opts.kind) {
      sql += ` WHERE subject_kind = ?`;
      params.push(opts.kind);
    }
    const rows = this.db.prepare(sql).all(...params) as Array<{
      subject_kind: string;
      subject_id: string;
      vector: Buffer;
    }>;
    const scored = rows.map((r) => ({
      id: r.subject_id,
      score: cosine(query, blobToFloat32(r.vector)),
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, opts.k);
  }

  deleteAll(): void {
    this.db.prepare(`DELETE FROM memory_embedding`).run();
  }

  rebuildFromStore(
    loader: () => Array<{
      kind: "episode" | "semantic";
      id: string;
      vector: Float32Array;
      model_ref: string;
    }>,
  ): void {
    this.deleteAll();
    for (const item of loader()) {
      this.upsert(item.kind, item.id, item.vector, item.model_ref);
    }
  }

  /** Load all embeddings currently in the authoritative SQLite table. */
  loadAll(): Array<{
    kind: "episode" | "semantic";
    id: string;
    vector: Float32Array;
    model_ref: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT subject_kind, subject_id, vector, model_ref FROM memory_embedding`,
      )
      .all() as Array<{
      subject_kind: "episode" | "semantic";
      subject_id: string;
      vector: Buffer;
      model_ref: string;
    }>;
    return rows.map((r) => ({
      kind: r.subject_kind,
      id: r.subject_id,
      vector: blobToFloat32(r.vector),
      model_ref: r.model_ref,
    }));
  }
}
