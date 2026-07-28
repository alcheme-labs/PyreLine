/** PYRELINE context-summary contract used when compacting mid-history. */

/** Prefix + guidance embedded into the synthetic summary user message. */
export const COMPACT_SUMMARY_USER_PREFIX = `[context_summarized]`;

/**
 * What a good compact summary must preserve (for future LLM summarizer).
 * Current runtime uses extractive collapse; this string documents the contract
 * and is prepended so the model still sees the evidence checklist.
 */
export const COMPACT_EVIDENCE_CONTRACT = `Preserve in any context summary:
1. User's explicit requests and acceptance criteria / definition_of_done
2. Files touched and key symbols changed
3. Decisions made and approaches rejected
4. Errors encountered and fixes that worked
5. Pending todos / next steps
6. Secrets must NOT be copied into the summary
Do not invent tool results. Prefer paths and short facts over prose.`;

/** Build the user-visible compact placeholder body. */
export function formatCompactSummaryMessage(
  midCount: number,
  extractiveOutline: string,
): string {
  return [
    `${COMPACT_SUMMARY_USER_PREFIX} ${midCount} msgs collapsed.`,
    COMPACT_EVIDENCE_CONTRACT,
    "",
    "Outline:",
    extractiveOutline.slice(0, 1500),
  ].join("\n");
}
