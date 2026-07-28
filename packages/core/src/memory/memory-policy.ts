/** Task / harness memory recall policy (Workbench + Free Loop). */

export type MemoryWhen = "run_start" | "each_turn" | "supervisor_only";
export type MemoryIntensity = "off" | "light" | "full";

export type MemoryPolicy = {
  enabled: boolean;
  top_k: number;
  min_score: number;
  when: MemoryWhen;
  intensity: MemoryIntensity;
};

export const DEFAULT_MEMORY_POLICY: MemoryPolicy = {
  enabled: true,
  top_k: 12,
  min_score: 0,
  when: "each_turn",
  intensity: "full",
};

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asNum(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function parseMemoryPolicy(raw: unknown): MemoryPolicy {
  const base = DEFAULT_MEMORY_POLICY;
  if (!raw || typeof raw !== "object") return { ...base };
  const o = raw as Record<string, unknown>;
  const when =
    o.when === "run_start" ||
    o.when === "each_turn" ||
    o.when === "supervisor_only"
      ? o.when
      : base.when;
  const intensity =
    o.intensity === "off" || o.intensity === "light" || o.intensity === "full"
      ? o.intensity
      : base.intensity;
  return {
    enabled: asBool(o.enabled, base.enabled),
    top_k: Math.max(1, Math.min(50, asNum(o.top_k, base.top_k))),
    min_score: Math.max(0, Math.min(1, asNum(o.min_score, base.min_score))),
    when,
    intensity,
  };
}

export function mergeMemoryPolicy(
  harnessPolicy: unknown,
  taskOverride: unknown,
): MemoryPolicy {
  const fromHarness = parseMemoryPolicy(harnessPolicy);
  if (!taskOverride || typeof taskOverride !== "object") return fromHarness;
  return parseMemoryPolicy({ ...fromHarness, ...taskOverride });
}

export function memoryPolicySettingKey(taskId: string): string {
  return `memory_policy:${taskId}`;
}
