/**
 * PYRELINE progress guidance for Ledger and future structured task tools.
 * Also injected when harness.prompt.progress_hints is enabled.
 */

export const TODO_PROGRESS_SYSTEM_CLAUSE = `## Progress tracking (when work is multi-step)
For complex multi-step work (roughly 3+ distinct steps), keep progress visible:
- State what is in_progress before starting a chunk; prefer one active chunk at a time
- Mark completed as soon as a step is done — do not batch many completions at the end
- Skip formal todo lists for single trivial steps or pure Q&A
Until a dedicated todo tool exists, reflect progress in user-visible status updates and Ledger/evidence when the Loop includes ledger nodes.`;

export const TODO_TOOL_PROMPT_SPEC = `Use a todo/progress tool to create and manage a structured task list for the coding session.

## When to Use
1. Complex multi-step tasks (3+ distinct steps)
2. Non-trivial planning-heavy work
3. User explicitly asks for a todo list
4. User provides multiple tasks
5. After new instructions — capture requirements as todos
6. Mark in_progress BEFORE beginning; ideally one in_progress at a time
7. Mark completed immediately when done; add follow-ups discovered during work

## When NOT to Use
1. Single straightforward task
2. Trivial work with no organizational benefit
3. Fewer than 3 trivial steps
4. Purely conversational / informational

Do not use a todo list for one trivial task — just do the work.`;
