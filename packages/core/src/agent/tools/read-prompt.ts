/** Operational manual for the PYRELINE `read` tool. */

export function buildReadToolPrompt(): string {
  return `Reads a file from the project (prefer over cat/head/tail/sed via bash).

Usage:
- path is relative to the project root (or as accepted by the runtime fs layer)
- You can optionally specify offset and limit (line-based) for long files; when you already know which part you need, only read that part
- Prefer reading the whole file when it is reasonably sized
- This tool reads files, not directories — use ls for directories
- If a path does not exist, you get an error; that is okay — adjust and continue
- After a successful read, prefer referring to that content instead of re-reading unchanged files unless you expect edits from another turn/tool`;
}

export function resolveReadToolDescription(detail: "full" | "short" = "full"): string {
  if (detail === "short") {
    return "Read a file relative to the project root. Optional offset/limit for large files.";
  }
  return buildReadToolPrompt();
}
