/** PYRELINE manual for harness.tools.deferred and the load_tool meta-tool. */

export function buildLoadToolPrompt(): string {
  return `Load deferred tool schemas into this session by name so they can be called on later turns.

Until loaded, deferred tools appear only by name (e.g. in SYSTEM_REMINDER DeferredTools). There is no parameter schema yet — you cannot invoke them until load_tool succeeds.

Usage:
- Pass names: exact tool names to fetch (e.g. ["grep", "glob", "invoke_agent"])
- After load, those tools are callable like always-loaded tools for subsequent turns
- Prefer loading only what you need next; do not load the entire catalog every turn
- If a name does not match, it is skipped — check DeferredTools list spelling
- Discovery vs execution: listing deferred names is discovery; load_tool is fetch-schema; then call the real tool

This is PYRELINE's deferred-tools path (canvas: harness.tools.deferred + always_load). It is not a full Skill marketplace — published agents use invoke_agent / CallableAgents.`;
}

export function resolveLoadToolDescription(detail: "full" | "short" = "full"): string {
  if (detail === "short") {
    return "Load deferred tool schemas by name so they can be called on later turns.";
  }
  return buildLoadToolPrompt();
}
