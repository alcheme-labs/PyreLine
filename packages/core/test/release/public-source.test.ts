import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

function exportAttribute(path: string): string {
  return execFileSync("git", ["check-attr", "export-ignore", "--", path], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

describe("public source snapshot", () => {
  it("excludes internal documents but retains user documentation", () => {
    for (const path of [
      "docs/notes",
      "docs/plans",
      "docs/research",
    ]) {
      expect(exportAttribute(path).endsWith("export-ignore: set")).toBe(true);
    }

    expect(
      exportAttribute("docs/user-guide.md").endsWith(
        "export-ignore: unspecified",
      ),
    ).toBe(true);
    expect(
      exportAttribute("README.zh-CN.md").endsWith(
        "export-ignore: unspecified",
      ),
    ).toBe(true);
  });

  it("uses English by default and links both README languages", () => {
    const english = readFileSync(
      new URL("../../../../README.md", import.meta.url),
      "utf8",
    );
    const chinese = readFileSync(
      new URL("../../../../README.zh-CN.md", import.meta.url),
      "utf8",
    );

    expect(english).toContain("[English](README.md) | [简体中文](README.zh-CN.md)");
    expect(english).toContain("## Run the desktop demo");
    expect(chinese).toContain("[English](README.md) | [简体中文](README.zh-CN.md)");
    expect(chinese).toContain("## 运行桌面 Demo");
  });

  it("provides a history-free archive command", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"),
    ) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.["public:archive"]).toBe(
      "node scripts/create-public-archive.mjs",
    );
    expect(
      existsSync(new URL("../../../../scripts/create-public-archive.mjs", import.meta.url)),
    ).toBe(true);
  });

  it("ships the required public-release policy files", () => {
    for (const path of [
      "LICENSE",
      "NOTICE",
      "SECURITY.md",
      "PRIVACY.md",
      "CONTRIBUTING.md",
      "CODE_OF_CONDUCT.md",
      "TRADEMARKS.md",
      "THIRD_PARTY_NOTICES.md",
    ]) {
      expect(existsSync(new URL(`../../../../${path}`, import.meta.url))).toBe(true);
      expect(exportAttribute(path).endsWith("export-ignore: unspecified")).toBe(true);
    }
  });
});
