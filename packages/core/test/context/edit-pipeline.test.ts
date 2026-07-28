import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localFsOperations } from "../../src/agent/operations.js";
import {
  dryRunEdit,
  EditRetryLedger,
} from "../../src/context/edit-pipeline.js";
import { createEditTool } from "../../src/agent/tools/edit.js";
import { createWriteTool } from "../../src/agent/tools/write.js";
import { localShellOperations } from "../../src/agent/operations.js";

describe("dryRunEdit", () => {
  it("rejects incomplete old_str without mutating file", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    writeFileSync(join(root, "a.ts"), "const alpha = 1;\nconst beta = 2;\n");
    const fs = localFsOperations(root);
    const before = await fs.read("a.ts");
    const result = await dryRunEdit(fs, {
      file: "a.ts",
      old_str: "const gamma = 9",
      new_str: "const gamma = 10",
      hypothesis: "partial match",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("old_str_not_found");
    expect(await fs.read("a.ts")).toBe(before);
  });

  it("rejects ambiguous old_str", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    writeFileSync(join(root, "a.ts"), "foo\nfoo\n");
    const fs = localFsOperations(root);
    const result = await dryRunEdit(fs, {
      file: "a.ts",
      old_str: "foo",
      new_str: "bar",
      hypothesis: "ambiguous",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("old_str_ambiguous");
    expect(await fs.read("a.ts")).toBe("foo\nfoo\n");
  });

  it("returns preview_diff on success", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    writeFileSync(join(root, "a.ts"), "hello world\n");
    const fs = localFsOperations(root);
    const result = await dryRunEdit(fs, {
      file: "a.ts",
      old_str: "world",
      new_str: "xinhuo",
      hypothesis: "rename",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.preview_diff).toContain("xinhuo");
    expect(await fs.read("a.ts")).toBe("hello world\n");
  });
});

describe("EditRetryLedger", () => {
  it("rejects same hypothesis on 3rd attempt (AC-003)", () => {
    const ledger = new EditRetryLedger(2);
    const base = {
      file: "a.ts",
      old_str: "x",
      new_str: "y",
      hypothesis: "h1",
    };
    expect(ledger.admit(base).ok).toBe(true);
    expect(ledger.admit(base).ok).toBe(true);
    const third = ledger.admit(base);
    expect(third.ok).toBe(false);
  });

  it("allows retry with new evidence_ref", () => {
    const ledger = new EditRetryLedger(2);
    const base = {
      file: "a.ts",
      old_str: "x",
      new_str: "y",
      hypothesis: "h1",
    };
    ledger.admit(base);
    ledger.admit(base);
    const again = ledger.admit({ ...base, evidence_ref: "ev-1" });
    expect(again.ok).toBe(true);
  });
});

describe("edit/write tools wire dryRun", () => {
  it("edit refuses write on dry-run failure", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    writeFileSync(join(root, "e.ts"), "abc abc\n");
    const fs = localFsOperations(root);
    const shell = localShellOperations();
    const tool = createEditTool();
    const out = await tool.execute(
      { path: "e.ts", oldStr: "abc", newStr: "xyz" },
      { fs, shell, projectRoot: root, signal: new AbortController().signal },
    );
    expect(out.is_error).toBe(true);
    expect(readFileSync(join(root, "e.ts"), "utf8")).toBe("abc abc\n");
  });

  it("edit applies and returns preview_diff on success", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    writeFileSync(join(root, "e.ts"), "hello world\n");
    const fs = localFsOperations(root);
    const shell = localShellOperations();
    const tool = createEditTool();
    const out = await tool.execute(
      { path: "e.ts", oldStr: "world", newStr: "xinhuo" },
      { fs, shell, projectRoot: root, signal: new AbortController().signal },
    );
    expect(out.is_error).toBeFalsy();
    expect(await fs.read("e.ts")).toBe("hello xinhuo\n");
    expect((out.detail as { preview_diff?: string })?.preview_diff).toBeTruthy();
  });

  it("write dry-runs before disk write", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-edit-"));
    const fs = localFsOperations(root);
    const shell = localShellOperations();
    const tool = createWriteTool();
    const out = await tool.execute(
      { path: "w.ts", content: "data" },
      { fs, shell, projectRoot: root, signal: new AbortController().signal },
    );
    expect(out.is_error).toBeFalsy();
    expect(await fs.read("w.ts")).toBe("data");
    expect((out.detail as { preview_diff?: string })?.preview_diff).toBeTruthy();
  });
});
