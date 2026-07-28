import { mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as contracts from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const FROZEN_DIR = join(__dirname, "../frozen");

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = sortKeys(obj[key]);
    }
    return out;
  }
  return value;
}

export function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    "safeParse" in value &&
    typeof (value as { safeParse: unknown }).safeParse === "function"
  );
}

export function collectSchemas(): Record<string, z.ZodType> {
  const out: Record<string, z.ZodType> = {};
  for (const [name, value] of Object.entries(contracts)) {
    if (name.endsWith("Schema") && isZodSchema(value)) {
      out[name] = value;
    }
  }
  return out;
}

export function schemaSnapshot(name: string, schema: z.ZodType): string {
  const json = z.toJSONSchema(schema, { io: "input" });
  const sorted = sortKeys(json);
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export function generateSnapshots(): Record<string, string> {
  const schemas = collectSchemas();
  const snapshots: Record<string, string> = {};
  for (const [name, schema] of Object.entries(schemas)) {
    snapshots[name] = schemaSnapshot(name, schema);
  }
  return snapshots;
}

export function writeSnapshots(snapshots: Record<string, string> = generateSnapshots()): void {
  mkdirSync(FROZEN_DIR, { recursive: true });
  for (const [name, body] of Object.entries(snapshots)) {
    writeFileSync(join(FROZEN_DIR, `${name}.json`), body, "utf8");
  }
}

export function readFrozenSnapshots(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of readdirSync(FROZEN_DIR)) {
    if (!file.endsWith(".json")) continue;
    const name = file.slice(0, -".json".length);
    out[name] = readFileSync(join(FROZEN_DIR, file), "utf8");
  }
  return out;
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const snapshots = generateSnapshots();
  writeSnapshots(snapshots);
  console.log(`froze ${Object.keys(snapshots).length} schemas -> ${FROZEN_DIR}`);
}
