import { afterEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkspaceFile } from "../src/workspace-files.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("resolveWorkspaceFile", () => {
  it("resolves an existing file inside the workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-workspace-file-"));
    roots.push(root);
    const file = join(root, "index.html");
    writeFileSync(file, "<h1>Hello</h1>");

    expect(resolveWorkspaceFile(root, "index.html")).toEqual({
      relativePath: "index.html",
      absolutePath: realpathSync(file),
    });
  });

  it("rejects traversal, absolute paths, and symlinks outside the workspace", () => {
    const container = mkdtempSync(join(tmpdir(), "xinhuo-workspace-boundary-"));
    roots.push(container);
    const workspace = join(container, "workspace");
    const outside = join(container, "outside.txt");
    mkdirSync(workspace);
    writeFileSync(outside, "private");
    symlinkSync(outside, join(workspace, "linked.txt"));

    expect(resolveWorkspaceFile(workspace, "../outside.txt")).toBeNull();
    expect(resolveWorkspaceFile(workspace, outside)).toBeNull();
    expect(resolveWorkspaceFile(workspace, "linked.txt")).toBeNull();
  });
});
