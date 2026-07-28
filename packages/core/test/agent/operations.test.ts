import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";

describe("localFsOperations", () => {
  it("reads writes and replaces", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-fs-"));
    const fs = localFsOperations(root);
    await fs.write("a.txt", "hello world");
    expect(await fs.read("a.txt")).toBe("hello world");
    const r = await fs.replace("a.txt", "world", "xinhuo");
    expect(r.replaced).toBe(1);
    expect(await fs.read("a.txt")).toBe("hello xinhuo");
    writeFileSync(join(root, "b.txt"), "x".repeat(100));
    expect((await fs.read("b.txt", { offset: 10, limit: 5 })).length).toBe(5);
  });

  it("lists and globs", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-fs-"));
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "a.ts"), "1");
    writeFileSync(join(root, "sub", "b.ts"), "2");
    const fs = localFsOperations(root);
    expect((await fs.list(".")).sort()).toEqual(["a.ts", "sub"]);
    const files = (await fs.glob("**/*.ts", ".")).sort();
    expect(files).toContain("a.ts");
    expect(files).toContain(join("sub", "b.ts"));
  });

  it("greps files", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-fs-"));
    writeFileSync(join(root, "a.txt"), "foo\nbar\nfoo again\n");
    const fs = localFsOperations(root);
    const hits = await fs.grep("foo", ".");
    expect(hits.length).toBe(2);
    expect(hits[0]!.file).toBe("a.txt");
  });
});

describe("localShellOperations", () => {
  it("runs command and returns exit code", async () => {
    const sh = localShellOperations();
    const r = await sh.exec("echo hi", { cwd: tmpdir(), timeoutMs: 5000 });
    expect(r.exit_code).toBe(0);
    expect(r.stdout.trim()).toBe("hi");
    expect(r.truncated).toBe(false);
  });

  it("kills on timeout", async () => {
    const sh = localShellOperations();
    const startedAt = Date.now();
    const r = await sh.exec("sleep 5", { cwd: tmpdir(), timeoutMs: 200 });
    expect(r.exit_code).not.toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("marks truncated output", async () => {
    const sh = localShellOperations();
    const r = await sh.exec(`python3 -c "print('x'*50000)"`, {
      cwd: tmpdir(),
      timeoutMs: 5000,
    });
    expect(r.truncated).toBe(true);
    expect(r.stdout.length).toBeLessThan(50_000);
  });
});
