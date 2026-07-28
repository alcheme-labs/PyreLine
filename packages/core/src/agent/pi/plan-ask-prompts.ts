/** PYRELINE plan and clarification guidance for coding-agent nodes. */

/** Extra clause for coding agent when plan may run upstream / large work. */
export const PLAN_MODE_DISCIPLINE = `## Plan-then-execute
For non-trivial implementation (new feature, multiple approaches, architectural choice, or 3+ files), prefer an explicit plan the user can approve before large edits — PYRELINE may route large tasks through a plan node. In plan mode: explore with read/glob/grep, design the approach, ask clarifying questions when needed, then implement only after alignment. Do not start large rewrites while still discovering requirements.`;

/** When and how to ask the user for missing decisions. */
export const ASK_USER_DISCIPLINE = `## When to ask the user
Ask during execution when you need preferences, must clarify ambiguity, or need a decision between approaches.
- Prefer concrete options (and mark a Recommended option first when you have one)
- Do not ask as a first response to friction — investigate first
- Do not use questions to dump work ("what should I do?") when the repo already answers
- Plan phase: clarify requirements BEFORE finalizing the plan; after the plan is approved, only ask when blocked
- Approval denials: if you do not understand why a tool was denied, ask`;

export const DEFAULT_CLARIFY_HINT =
  "Ask only for missing slots required to proceed safely. Prefer options over open essays.";
