import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";
import { buildToolset } from "../../src/agent/tools/index.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "xinhuo-tools-"));
  const fs = localFsOperations(root);
  const shell = localShellOperations();
  const tools = buildToolset({ fs, shell, projectRoot: root });
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  const signal = new AbortController().signal;
  const ctx = { fs, shell, projectRoot: root, signal };
  return { root, tools, byName, ctx };
}

describe("buildToolset", () => {
  it("exposes eight tools with correct effect profiles", () => {
    const { tools, byName } = setup();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["bash", "edit", "git", "glob", "grep", "ls", "read", "write"].sort(),
    );
    expect(byName.read!.effect_profile).toBe("read_only");
    expect(byName.ls!.effect_profile).toBe("read_only");
    expect(byName.glob!.effect_profile).toBe("read_only");
    expect(byName.grep!.effect_profile).toBe("read_only");
    expect(byName.write!.effect_profile).toBe("idempotent_write");
    expect(byName.edit!.effect_profile).toBe("idempotent_write");
    expect(byName.bash!.effect_profile).toBe("non_idempotent");
    expect(byName.git!.effect_profile).toBe("non_idempotent");
  });
});

describe("read", () => {
  it("reads file content", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "a.txt"), "hello");
    const out = await byName.read!.execute({ path: "a.txt" }, ctx);
    expect(out.is_error).toBeFalsy();
    expect(out.content).toBe("hello");
  });

  it("out-of-range offset returns empty without throw", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "a.txt"), "hi");
    const out = await byName.read!.execute(
      { path: "a.txt", offset: 100, limit: 10 },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(out.content).toBe("");
  });
});

describe("write", () => {
  it("writes file content", async () => {
    const { byName, ctx, root } = setup();
    const out = await byName.write!.execute(
      { path: "w.txt", content: "data" },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(await ctx.fs.read("w.txt")).toBe("data");
    void root;
  });
});

describe("edit", () => {
  it("replaces oldStr", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "e.txt"), "hello world");
    const out = await byName.edit!.execute(
      { path: "e.txt", oldStr: "world", newStr: "xinhuo" },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(await ctx.fs.read("e.txt")).toBe("hello xinhuo");
  });

  it("missing oldStr returns is_error without throw", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "e.txt"), "hello");
    const out = await byName.edit!.execute(
      { path: "e.txt", oldStr: "missing", newStr: "x" },
      ctx,
    );
    expect(out.is_error).toBe(true);
    expect(await ctx.fs.read("e.txt")).toBe("hello");
  });
});

describe("ls", () => {
  it("lists directory entries", async () => {
    const { root, byName, ctx } = setup();
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "a.txt"), "1");
    const out = await byName.ls!.execute({ path: "." }, ctx);
    expect(out.is_error).toBeFalsy();
    expect(out.content).toContain("a.txt");
    expect(out.content).toContain("sub");
  });
});

describe("glob", () => {
  it("matches files by pattern", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "a.ts"), "1");
    writeFileSync(join(root, "b.js"), "2");
    const out = await byName.glob!.execute({ pattern: "*.ts", cwd: "." }, ctx);
    expect(out.is_error).toBeFalsy();
    expect(out.content).toContain("a.ts");
    expect(out.content).not.toContain("b.js");
  });
});

describe("grep", () => {
  it("finds matching lines", async () => {
    const { root, byName, ctx } = setup();
    writeFileSync(join(root, "g.txt"), "foo\nbar\nfoo2\n");
    const out = await byName.grep!.execute(
      { pattern: "foo", cwd: "." },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(out.content).toContain("foo");
    expect(out.detail).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "g.txt", line: 1 }),
      ]),
    );
  });
});

describe("bash", () => {
  it("runs command and returns stdout", async () => {
    const { byName, ctx } = setup();
    const out = await byName.bash!.execute(
      { command: "echo hi", timeoutMs: 5000 },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(out.content).toContain("hi");
  });

  it("timeout returns is_error", async () => {
    const { byName, ctx } = setup();
    const out = await byName.bash!.execute(
      { command: "sleep 5", timeoutMs: 200 },
      ctx,
    );
    expect(out.is_error).toBe(true);
  });
});

describe("git", () => {
  it("allows whitelisted status", async () => {
    const { root, byName, ctx } = setup();
    await ctx.shell.exec("git init", { cwd: root, timeoutMs: 5000 });
    const out = await byName.git!.execute({ args: ["status"] }, ctx);
    expect(out.is_error).toBeFalsy();
    expect(out.content.length).toBeGreaterThan(0);
  });

  it("rejects non-whitelist commands", async () => {
    const { byName, ctx } = setup();
    const out = await byName.git!.execute({ args: ["push"] }, ctx);
    expect(out.is_error).toBe(true);
    expect(out.content).toMatch(/whitelist|not allowed|denied/i);
  });

  it("allows checkout -- path only", async () => {
    const { root, byName, ctx } = setup();
    await ctx.shell.exec("git init", { cwd: root, timeoutMs: 5000 });
    writeFileSync(join(root, "f.txt"), "v1");
    await ctx.shell.exec("git add f.txt", { cwd: root, timeoutMs: 5000 });
    await ctx.shell.exec('git -c user.email=t@t.com -c user.name=t commit -m init', {
      cwd: root,
      timeoutMs: 5000,
    });
    writeFileSync(join(root, "f.txt"), "v2");
    const bad = await byName.git!.execute(
      { args: ["checkout", "HEAD"] },
      ctx,
    );
    expect(bad.is_error).toBe(true);
    const ok = await byName.git!.execute(
      { args: ["checkout", "--", "f.txt"] },
      ctx,
    );
    expect(ok.is_error).toBeFalsy();
  });
});
