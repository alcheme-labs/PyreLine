import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { GitSnapshot } from "../../src/context/git-snapshot.js";

function gitRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "xinhuo-gs-"));
  execSync("git init", { cwd: root });
  execSync('git config user.email "t@t.com" && git config user.name "t"', {
    cwd: root,
  });
  writeFileSync(join(root, "tracked.txt"), "v1\n");
  execSync("git add tracked.txt && git commit -m init", { cwd: root });
  return root;
}

function head(root: string): string {
  return execSync("git rev-parse HEAD", { cwd: root }).toString().trim();
}

function indexHash(root: string): string {
  // hash of index file if present
  const p = join(root, ".git/index");
  if (!existsSync(p)) return "none";
  return execSync(`shasum "${p}"`, { cwd: root }).toString().trim();
}

describe("GitSnapshot", () => {
  it("isGitRepo detects repos", async () => {
    const root = gitRepo();
    const gs = new GitSnapshot(root);
    expect(await gs.isGitRepo()).toBe(true);
    const bare = mkdtempSync(join(tmpdir(), "xinhuo-nogit-"));
    expect(await new GitSnapshot(bare).isGitRepo()).toBe(false);
  });

  it("capture → mutate → diffSince → restore without polluting HEAD/index", async () => {
    const root = gitRepo();
    // untracked file present at capture time
    writeFileSync(join(root, "untracked.txt"), "u1\n");
    const gs = new GitSnapshot(root);
    const beforeHead = head(root);
    const beforeIndex = indexHash(root);

    const ref = await gs.capture("pre-write");
    expect(ref).toMatch(/^[0-9a-f]{40}$/);

    writeFileSync(join(root, "tracked.txt"), "v2\n");
    writeFileSync(join(root, "untracked.txt"), "u2\n");
    writeFileSync(join(root, "newfile.txt"), "n1\n");

    const diff = await gs.diffSince(ref);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff).toContain("tracked.txt");

    await gs.restore(ref);

    expect(readFileSync(join(root, "tracked.txt"), "utf8")).toBe("v1\n");
    expect(readFileSync(join(root, "untracked.txt"), "utf8")).toBe("u1\n");
    expect(existsSync(join(root, "newfile.txt"))).toBe(false);

    expect(head(root)).toBe(beforeHead);
    expect(indexHash(root)).toBe(beforeIndex);
  });
});
