/** PYRELINE Child Run guidance for the CallableAgents catalog. */

export type InvokeAgentPromptDetail = "full" | "short";

const SHORT = `Invoke a catalog agent as a Child Run (await). Use for parallel research or to keep heavy exploration out of the main context; do not duplicate the child's searches. Parent suspends until the child settles. Brief the child with full context.`;

export function buildInvokeAgentToolPrompt(): string {
  return `Launch a child agent (Child Run) to handle complex, multi-step tasks autonomously.

The invoke_agent tool starts a published agent package from CallableAgents. The parent run suspends until the child settles (await mode). Available agent types are listed in SYSTEM_REMINDER CallableAgents (and/or the catalog) for this turn — only invoke packages listed there with a valid package_id / version / content_hash.

## When to use invoke_agent
- Broad codebase exploration or deep research that would flood the main context with raw search output
- Independent work that can run as a bounded child with its own goal and budget
- Specialized published agents whose when/description matches the task
- Parallelizable independent queries: prefer multiple invoke_agent calls in one turn when the product allows concurrency; otherwise sequence them

## When NOT to use invoke_agent
- If you want to read a specific file path, use the read tool (or glob) instead — faster than a child run
- If you are searching for a specific class/symbol, use grep or glob instead
- If you are searching within 2–3 known files, use read instead
- Trivial one-step lookups that a dedicated tool finishes immediately
- Tasks unrelated to any CallableAgents entry

## Writing the prompt (goal / briefing)
The child receives only the goal and context you provide. Write a self-contained briefing:
- Explain what you're trying to accomplish and why
- Describe what you've already learned or ruled out
- Give enough surrounding context for judgment calls, not only a narrow instruction
- If you need a short response, say so (e.g. "report in under 200 words")
- Lookups: hand over the exact command. Investigations: hand over the question — prescribed steps become dead weight when the premise is wrong
- Terse command-style prompts produce shallow, generic work

**Pass on what you already know.** Don't write "based on your findings, fix the bug" without stating those findings. Include relevant paths, locations, and the exact behavior that needs to change.

## Usage notes
- Always set a clear goal.objective (and definition_of_done when useful) summarizing what the child must accomplish
- Pass budget limits when the canvas/task expects them (max_tool_calls / max_wall_ms / tokens)
- When the child settles, you receive a result the user may not see verbatim — send the user a concise summary
- Clearly tell the child whether you expect it to write code or only research
- Do not duplicate the same searches the child is already doing
- Stay within allow_tools / capability ceiling; do not invent package refs not in the catalog
- Trust child outputs enough to act, but spot-check critical claims before telling the user "done"

## PYRELINE runtime
- Child runs are graph/package-backed, not ad-hoc forks of your exact context
- Supervisor GUARD / MemoryContext / CausalExperience may also be injected into the child depending on its LoopSpec — still brief the goal fully
- Canvas: whether invoke_agent is allowed is controlled by allow_tools; catalog visibility by harness.prompt.dynamic.callable_catalog; prompt detail by harness.tools.invoke_agent_prompt`;
}

export function resolveInvokeAgentToolDescription(
  detail: InvokeAgentPromptDetail = "full",
): string {
  if (detail === "short") return SHORT;
  return buildInvokeAgentToolPrompt();
}
