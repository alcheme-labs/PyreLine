import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { readFileSync } from "node:fs";
import Parser from "web-tree-sitter";

export const SUPPORTED_LANGS = {
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
} as const;

export type SupportedLang = (typeof SUPPORTED_LANGS)[keyof typeof SUPPORTED_LANGS];

export interface SymbolDef {
  file: string;
  name: string;
  kind: "function" | "class" | "method" | "interface" | "const";
  line: number;
}

export interface SymbolRef {
  file: string;
  name: string;
  line: number;
}

const WASM_FILES: Record<SupportedLang, string> = {
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript.wasm",
  python: "tree-sitter-python.wasm",
  rust: "tree-sitter-rust.wasm",
  go: "tree-sitter-go.wasm",
};

const QUERIES: Record<SupportedLang, string> = {
  typescript: `
(function_declaration name: (identifier) @def.function)
(method_definition name: (property_identifier) @def.method)
(class_declaration name: (type_identifier) @def.class)
(interface_declaration name: (type_identifier) @def.interface)
(lexical_declaration (variable_declarator name: (identifier) @def.const))
(call_expression function: (identifier) @ref)
`,
  tsx: `
(function_declaration name: (identifier) @def.function)
(method_definition name: (property_identifier) @def.method)
(class_declaration name: (type_identifier) @def.class)
(interface_declaration name: (type_identifier) @def.interface)
(lexical_declaration (variable_declarator name: (identifier) @def.const))
(call_expression function: (identifier) @ref)
`,
  javascript: `
(function_declaration name: (identifier) @def.function)
(method_definition name: (property_identifier) @def.method)
(class_declaration name: (identifier) @def.class)
(lexical_declaration (variable_declarator name: (identifier) @def.const))
(call_expression function: (identifier) @ref)
`,
  python: `
(function_definition name: (identifier) @def.function)
(class_definition name: (identifier) @def.class)
(call function: (identifier) @ref)
`,
  rust: `
(function_item name: (identifier) @def.function)
(struct_item name: (type_identifier) @def.class)
(impl_item type: (type_identifier) @def.class)
(call_expression function: (identifier) @ref)
`,
  go: `
(function_declaration name: (identifier) @def.function)
(method_declaration name: (field_identifier) @def.method)
(type_declaration (type_spec name: (type_identifier) @def.class))
(call_expression function: (identifier) @ref)
`,
};

let initPromise: Promise<void> | null = null;
const languageCache = new Map<SupportedLang, Parser.Language>();

function requirePkg(): NodeRequire {
  return createRequire(import.meta.url);
}

async function ensureInit(): Promise<void> {
  if (!initPromise) {
    initPromise = Parser.init();
  }
  await initPromise;
}

async function loadLanguage(lang: SupportedLang): Promise<Parser.Language> {
  const cached = languageCache.get(lang);
  if (cached) return cached;
  await ensureInit();
  const req = requirePkg();
  const wasmsRoot = dirname(req.resolve("tree-sitter-wasms/package.json"));
  const wasmPath = join(wasmsRoot, "out", WASM_FILES[lang]);
  const language = await Parser.Language.load(readFileSync(wasmPath));
  languageCache.set(lang, language);
  return language;
}

function kindFromCapture(
  captureName: string,
  node: Parser.SyntaxNode,
): SymbolDef["kind"] | "ref" | null {
  if (captureName === "ref") return "ref";
  if (captureName === "def.function") {
    // python methods: function_definition nested under class_definition
    let p: Parser.SyntaxNode | null = node.parent;
    while (p) {
      if (p.type === "class_definition" || p.type === "class_declaration") {
        return "method";
      }
      p = p.parent;
    }
    return "function";
  }
  if (captureName === "def.method") return "method";
  if (captureName === "def.class") return "class";
  if (captureName === "def.interface") return "interface";
  if (captureName === "def.const") return "const";
  return null;
}

function hasError(node: Parser.SyntaxNode): boolean {
  if (node.hasError || node.isMissing) return true;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child && hasError(child)) return true;
  }
  return false;
}

export async function extractSymbols(
  file: string,
  source: string,
): Promise<{ defs: SymbolDef[]; refs: SymbolRef[] }> {
  const ext = extname(file).toLowerCase() as keyof typeof SUPPORTED_LANGS;
  const langName = SUPPORTED_LANGS[ext];
  if (!langName) {
    return { defs: [], refs: [] };
  }

  try {
    const language = await loadLanguage(langName);
    const parser = new Parser();
    parser.setLanguage(language);
    const tree = parser.parse(source);
    if (!tree || hasError(tree.rootNode)) {
      console.warn(`[symbols] parse failed or error nodes: ${file}`);
      parser.delete();
      return { defs: [], refs: [] };
    }

    const query = language.query(QUERIES[langName]);
    const defs: SymbolDef[] = [];
    const refs: SymbolRef[] = [];
    for (const cap of query.captures(tree.rootNode)) {
      const mapped = kindFromCapture(cap.name, cap.node);
      if (!mapped) continue;
      const name = cap.node.text;
      const line = cap.node.startPosition.row + 1;
      if (mapped === "ref") {
        refs.push({ file, name, line });
      } else {
        defs.push({ file, name, kind: mapped, line });
      }
    }
    parser.delete();
    return { defs, refs };
  } catch (err) {
    console.warn(
      `[symbols] extract failed for ${file}:`,
      err instanceof Error ? err.message : err,
    );
    return { defs: [], refs: [] };
  }
}
