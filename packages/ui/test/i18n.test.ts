import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { displayNodeTitle } from "../src/i18n/nodeCatalog";
import { getUiMessages, localizeRuntimeText } from "../src/i18n/messages";

describe("i18n coverage", () => {
  it("uses the PYRELINE product name in both locales", () => {
    expect(getUiMessages("zh").app.productName).toBe("PYRELINE");
    expect(getUiMessages("en").app.productName).toBe("PYRELINE");
  });

  it("renders persisted Chinese default node labels in English", () => {
    expect(displayNodeTitle("en", "supervisor.clarify", "澄清目标")).toBe(
      "Clarify",
    );
    expect(displayNodeTitle("en", "human_approval", "询问用户")).toBe(
      "Ask User",
    );
    expect(displayNodeTitle("en", "supervisor.scale", "判断规模")).toBe(
      "Scale",
    );
    expect(displayNodeTitle("en", "model.completion", "制定计划")).toBe(
      "Completion",
    );
    expect(displayNodeTitle("en", "model.tool_loop", "编码 Agent")).toBe(
      "Tool Loop",
    );
    expect(displayNodeTitle("en", "ledger", "任务账本")).toBe("Ledger");
  });

  it("provides an English translation for every UI message", () => {
    const english = structuredClone(getUiMessages("en"));
    english.canvasView.chinese = "Chinese";
    expect(JSON.stringify(english)).not.toMatch(/[一-龥]/u);
    expect(Object.keys(getUiMessages("en"))).toEqual(
      Object.keys(getUiMessages("zh")),
    );
  });

  it("localizes persisted system-generated runtime copy without changing user text", () => {
    expect(localizeRuntimeText("en", "路径越界")).toBe("Path outside workspace");
    expect(localizeRuntimeText("en", "证据 AC-01")).toBe("Evidence AC-01");
    expect(localizeRuntimeText("en", "用户写的中文任务")).toBe("用户写的中文任务");
    expect(localizeRuntimeText("zh", "Main Loop (current)")).toBe("主 Loop（当前）");
  });

  it("keeps Chinese UI literals inside i18n modules", () => {
    const roots = [resolve(process.cwd(), "src"), resolve(process.cwd(), "../desktop/src")];
    const findings: string[] = [];
    const visitFile = (file: string) => {
      if (file.includes(`${join("src", "i18n")}`)) return;
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node) => {
        const literal =
          ts.isStringLiteralLike(node) ||
          node.kind === ts.SyntaxKind.TemplateHead ||
          node.kind === ts.SyntaxKind.TemplateMiddle ||
          node.kind === ts.SyntaxKind.TemplateTail ||
          ts.isJsxText(node);
        if (literal && /[一-龥]/u.test(node.getText(source))) {
          const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
          findings.push(`${relative(process.cwd(), file)}:${pos.line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    };
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) visitFile(path);
      }
    };
    roots.forEach(walk);
    expect(findings).toEqual([]);
  });
});
