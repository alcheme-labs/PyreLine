/** Cosine similarity for equal-ish length vectors. */
export function cosineSim(a: Float32Array, b: Float32Array): number {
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

/**
 * Union-Find clustering on pairs with cosine >= threshold.
 * Drops singleton clusters.
 */
export function clusterByCosine(
  items: Array<{ id: string; vector: Float32Array }>,
  threshold: number,
): string[][] {
  if (items.length === 0) return [];
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x) ?? x;
    if (p !== x) {
      p = find(p);
      parent.set(x, p);
    }
    return p;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const it of items) parent.set(it.id, it.id);
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!;
      const b = items[j]!;
      if (cosineSim(a.vector, b.vector) >= threshold) union(a.id, b.id);
    }
  }
  const groups = new Map<string, string[]>();
  for (const it of items) {
    const r = find(it.id);
    const g = groups.get(r) ?? [];
    g.push(it.id);
    groups.set(r, g);
  }
  return [...groups.values()].filter((g) => g.length >= 2);
}
