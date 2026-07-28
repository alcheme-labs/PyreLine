import { describe, expect, it } from "vitest";
import { mkdtempSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspacePaths, ensureWorkspaceDirs } from "../../src/kernel/paths.js";

describe("workspacePaths", () => {
  it("returns expected layout under project root", () => {
    const root = "/tmp/project";
    const p = workspacePaths(root);
    expect(p.root).toBe(join(root, ".xinhuo"));
    expect(p.dbFile).toBe(join(root, ".xinhuo", "xinhuo.db"));
    expect(p.artifacts).toBe(join(root, ".xinhuo", "artifacts"));
    expect(p.logs).toBe(join(root, ".xinhuo", "logs"));
  });
});

describe("ensureWorkspaceDirs", () => {
  it("creates all workspace directories", () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "xinhuo-ws-"));
    const p = workspacePaths(projectRoot);
    ensureWorkspaceDirs(p);
    expect(existsSync(p.root)).toBe(true);
    expect(statSync(p.root).isDirectory()).toBe(true);
    expect(existsSync(p.artifacts)).toBe(true);
    expect(statSync(p.artifacts).isDirectory()).toBe(true);
    expect(existsSync(p.logs)).toBe(true);
    expect(statSync(p.logs).isDirectory()).toBe(true);
  });
});
