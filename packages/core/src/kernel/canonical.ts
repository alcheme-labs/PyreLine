import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

export const CANONICAL_FORMAT_VERSION = 1;

export function canonicalJson(value: unknown): string {
  const out = canonicalize(value);
  if (out === undefined) {
    throw new Error("canonicalize returned undefined");
  }
  return out;
}

export function contentHash(value: unknown): string {
  const hex = createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
  return `sha256:${hex}`;
}
