import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { extractSymbols, SUPPORTED_LANGS } from "../../src/context/symbols.js";
import { scanRepo } from "../../src/context/repo-scan.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "fixtures");

describe("SUPPORTED_LANGS", () => {
  it("covers planned extensions", () => {
    expect(SUPPORTED_LANGS).toEqual({
      ".ts": "typescript",
      ".tsx": "tsx",
      ".js": "javascript",
      ".py": "python",
      ".rs": "rust",
      ".go": "go",
    });
  });
});

describe("extractSymbols", () => {
  it("extracts defs and refs from typescript fixture", async () => {
    const source = readFileSync(join(FIXTURES, "sample.ts"), "utf8");
    const { defs, refs } = await extractSymbols("sample.ts", source);
    const names = defs.map((d) => `${d.kind}:${d.name}`).sort();
    expect(names).toEqual(
      ["class:Greeter", "const:VERSION", "function:greet", "interface:Person", "method:say"].sort(),
    );
    expect(refs.some((r) => r.name === "helper")).toBe(true);
    expect(refs.some((r) => r.name === "greet")).toBe(true);
    expect(defs.every((d) => d.file === "sample.ts" && d.line >= 1)).toBe(true);
  });

  it("extracts defs and refs from python fixture", async () => {
    const source = readFileSync(join(FIXTURES, "sample.py"), "utf8");
    const { defs, refs } = await extractSymbols("sample.py", source);
    expect(defs.some((d) => d.kind === "function" && d.name === "greet")).toBe(true);
    expect(defs.some((d) => d.kind === "class" && d.name === "Greeter")).toBe(true);
    expect(defs.some((d) => d.kind === "method" && d.name === "say")).toBe(true);
    expect(refs.some((r) => r.name === "helper")).toBe(true);
  });

  it("returns empty sets for syntax-error file without throwing", async () => {
    const source = readFileSync(join(FIXTURES, "broken.ts"), "utf8");
    const result = await extractSymbols("broken.ts", source);
    expect(result).toEqual({ defs: [], refs: [] });
  });
});

describe("scanRepo", () => {
  it("lists tracked supported files, skips binary and oversized", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-scan-"));
    execSync("git init", { cwd: root });
    execSync('git config user.email "t@t.com" && git config user.name "t"', {
      cwd: root,
    });
    mkdirSync(join(root, "src"));
    copyFileSync(join(FIXTURES, "sample.ts"), join(root, "src/sample.ts"));
    copyFileSync(join(FIXTURES, "sample.py"), join(root, "src/sample.py"));
    writeFileSync(join(root, "src/readme.md"), "# hi");
    writeFileSync(join(root, "src/bin.dat"), Buffer.from([0, 1, 2, 0, 3]));
    writeFileSync(join(root, "src/huge.ts"), "x".repeat(1_000_001));
    writeFileSync(join(root, ".gitignore"), "ignored.ts\n");
    writeFileSync(join(root, "ignored.ts"), "export const x = 1;");
    execSync("git add -A && git commit -m init", { cwd: root });

    const files = await scanRepo(root);
    expect(files.sort()).toEqual(["src/sample.py", "src/sample.ts"].sort());
  });
});
