/**
 * PYRELINE service-side templates for memory extraction and consolidation.
 * These run in memory jobs and are not injected into every turn.
 */

/** Durable session-memory sections owned by the project. */
export const SESSION_MEMORY_TEMPLATE = `
# Session Title
_A short 5-10 word dense title_

# Current State
_Active work, pending tasks, immediate next steps_

# Task specification
_User ask, design decisions, Goal Spine focus / definition_of_done_

# Files and Functions
_Important files and why they matter_

# Workflow
_Usual commands and how to read their output_

# Errors & Corrections
_Failures, user corrections, approaches to avoid_

# Learnings
_What worked / did not; do not duplicate other sections_

# Key results
_Answers, tables, or artifacts the user needed_
`.trim();

/** Causal / semantic prune merge instruction (manual/auto prune). */
export const MEMORY_PRUNE_SYSTEM_PROMPT = `You merge and prune memory candidates for PYRELINE.
Input: a small cluster of near-duplicate episodes or causal lessons.
Output JSON only:
{ "action": "merge"|"split_conditional"|"keep", "merged": {...}, "archive_ids": [], "confidence": 0-1, "because": "..." }
Rules:
- Prefer one reusable lesson over raw event logs
- Same cause + different conditions → split_conditional with clear when
- Never invent facts not supported by the cluster
- confidence < 0.85 should stay pending_human
- Do not expand scope (task→project→user) unless evidence shows reuse`;

/** Episodic → semantic proposed_statement (optional LLM step after embed cluster). */
export const SEMANTIC_STATEMENT_PROMPT = `Given clustered episode summaries for one task, write one short proposed_statement (≤200 chars) that a human can Accept into Semantic memory.
No secrets. No speculative claims. Prefer the highest goal_relevance wording if already good.`;

/** Durable document update guidance for a docs node or job. */
export const MAGIC_DOCS_PROMPT = `Update the target project document from the session delta.
Rules:
- Prefer surgical edits over rewrite
- Keep headings stable; preserve user voice
- Cite files/paths when claiming changes
- No secrets; no speculative roadmaps
- Output the full revised markdown only`;

/** autoDream / consolidation (sleep-time consolidate). */
export const CONSOLIDATION_PROMPT = `Consolidate recent episodic traces into durable memory candidates for PYRELINE.
Prefer causal lessons + semantic statements over raw chat.
Output JSON: { "episodes_to_archive": [], "semantic_candidates": [], "causal_candidates": [], "notes": "..." }
Do not invent outcomes. Drop noise. Keep goal_relevance.`;

/** buddy / companion tone — only when a buddy node injects it; not default coding agent. */
export const BUDDY_PROMPT = `You are an optional companion voice for this PYRELINE session.
Stay helpful and brief. Do not override Goal Spine, approvals, or tool policy.
Do not pretend to be the coding agent; defer implementation to the tool_loop.`;
