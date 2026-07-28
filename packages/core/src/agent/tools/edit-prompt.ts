/** Operational manual for the PYRELINE `edit` tool. */

export function buildEditToolPrompt(): string {
  return `Performs exact string replacements in files (prefer over sed/awk via bash).

Usage:
- You should use the read tool at least once on a file before editing it in this conversation when practical. Prefer knowing current contents.
- When matching text from a prior read, preserve exact indentation (tabs/spaces). Do not invent whitespace.
- ALWAYS prefer editing existing files. NEVER write new files unless explicitly required.
- Only use emojis in files if the user explicitly requests it.
- The edit will FAIL if oldStr is not unique in the file (unless all=true). Provide a larger oldStr with more surrounding context to make it unique, or set all=true to replace every occurrence.
- Use the smallest oldStr that is clearly unique — usually a few adjacent lines is enough; avoid dumping huge unique contexts when less will do.
- Use all=true for renaming a symbol across the file.
- PYRELINE dry-runs uniqueness before write; if dry-run fails, re-read and fix the patch — do not force a bad replace.`;
}

export function resolveEditToolDescription(detail: "full" | "short" = "full"): string {
  if (detail === "short") {
    return "Exact string replace in a file. Prefer over sed/awk. Read first; keep oldStr unique unless all=true.";
  }
  return buildEditToolPrompt();
}
