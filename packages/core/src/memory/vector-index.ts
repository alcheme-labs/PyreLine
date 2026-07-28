export interface VectorIndex {
  upsert(
    subject_kind: "episode" | "semantic",
    subject_id: string,
    vector: Float32Array,
    model_ref: string,
  ): void;
  search(
    query: Float32Array,
    opts: { k: number; kind?: "episode" | "semantic" },
  ): Array<{ id: string; score: number }>;
  deleteAll(): void;
  rebuildFromStore(
    loader: () => Array<{
      kind: "episode" | "semantic";
      id: string;
      vector: Float32Array;
      model_ref: string;
    }>,
  ): void;
}
