import { createTwoFilesPatch } from "diff";
import type { FsOperations } from "../agent/operations.js";

export interface EditAttempt {
  file: string;
  old_str?: string;
  new_str: string;
  hypothesis: string;
}

export async function dryRunEdit(
  fs: FsOperations,
  e: EditAttempt,
): Promise<
  | { ok: true; preview_diff: string }
  | {
      ok: false;
      reason:
        | "old_str_not_found"
        | "old_str_ambiguous"
        | "file_missing"
        | "no_change";
    }
> {
  let current: string | null = null;
  try {
    current = await fs.read(e.file);
  } catch {
    if (e.old_str === undefined) {
      current = null;
    } else {
      return { ok: false, reason: "file_missing" };
    }
  }

  if (e.old_str !== undefined) {
    if (current === null) return { ok: false, reason: "file_missing" };
    const parts = current.split(e.old_str);
    const count = parts.length - 1;
    if (count === 0) return { ok: false, reason: "old_str_not_found" };
    if (count > 1) return { ok: false, reason: "old_str_ambiguous" };
    const next = parts.join(e.new_str);
    if (next === current) return { ok: false, reason: "no_change" };
    const preview_diff = createTwoFilesPatch(
      e.file,
      e.file,
      current,
      next,
      "before",
      "after",
    );
    return { ok: true, preview_diff };
  }

  const before = current ?? "";
  if (before === e.new_str) return { ok: false, reason: "no_change" };
  const preview_diff = createTwoFilesPatch(
    e.file,
    e.file,
    before,
    e.new_str,
    "before",
    "after",
  );
  return { ok: true, preview_diff };
}

export class EditRetryLedger {
  private readonly limit: number;
  private readonly counts = new Map<string, number>();

  constructor(limit = 2) {
    this.limit = limit;
  }

  /** 重试必须携带新 hypothesis 或新 evidence_ref，否则拒绝（AC-003）。 */
  admit(
    e: EditAttempt & { evidence_ref?: string },
  ): { ok: boolean; reason?: string } {
    const key = e.evidence_ref
      ? `${e.file}::${e.hypothesis}::ev:${e.evidence_ref}`
      : `${e.file}::${e.hypothesis}`;
    const n = this.counts.get(key) ?? 0;
    if (n >= this.limit) {
      return { ok: false, reason: "retry_limit" };
    }
    this.counts.set(key, n + 1);
    return { ok: true };
  }
}
