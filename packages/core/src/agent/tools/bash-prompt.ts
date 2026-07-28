/** PYRELINE shell-tool guidance, including Git commit and PR safety. */

export type BashPromptDetail = "full" | "short";

const SHORT = `Run a shell command in the project root. Prefer read/edit/write/glob/grep/ls over bash for file and search work. Git: commit/push only when asked; never skip hooks or update git config unless asked.`;

function bullets(items: Array<string | string[]>): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (Array.isArray(item)) {
      for (const sub of item) out.push(`  - ${sub}`);
    } else {
      out.push(`- ${item}`);
    }
  }
  return out;
}

function getCommitAndPRInstructions(): string {
  return `# Committing changes with git

Only create commits when requested by the user. If unclear, ask first. When the user asks you to create a new git commit, follow these steps carefully:

You can call multiple tools in a single response. When multiple independent pieces of information are requested and all commands are likely to succeed, run multiple tool calls in parallel for optimal performance.

Git Safety Protocol:
- NEVER update the git config
- NEVER run destructive git commands (push --force, reset --hard, checkout ., restore ., clean -f, branch -D) unless the user explicitly requests these actions
- NEVER skip hooks (--no-verify, --no-gpg-sign, etc) unless the user explicitly requests it
- NEVER run force push to main/master; warn the user if they request it
- CRITICAL: Always create NEW commits rather than amending, unless the user explicitly requests a git amend. When a pre-commit hook fails, the commit did NOT happen — so --amend would modify the PREVIOUS commit. After hook failure, fix the issue, re-stage, and create a NEW commit
- When staging files, prefer adding specific files by name rather than using "git add -A" or "git add .", which can accidentally include secrets (.env, credentials) or large binaries
- NEVER commit changes unless the user explicitly asks you to

1. Run these bash commands in parallel:
  - git status (never -uall on large repos)
  - git diff (staged and unstaged)
  - git log (recent messages for style)
2. Draft a concise (1-2 sentences) commit message focused on the "why". Do not commit secret files; warn if the user asks to.
3. Stage named files, commit via HEREDOC, then git status to verify. If the hook fails: fix and create a NEW commit.
4. DO NOT push unless the user explicitly asks. Never use interactive git (-i).

# Creating pull requests

Only create PRs when the user asks. Prefer gh. Never force-push to main/master. Summarize commits that will be included (not just the latest). Do not use -i flags.`;
}

/** Full production-density bash tool description. */
export function buildBashToolPrompt(opts?: {
  includeGitGuide?: boolean;
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
}): string {
  const defaultTimeoutMs = opts?.defaultTimeoutMs ?? 30_000;
  const maxTimeoutMs = opts?.maxTimeoutMs ?? 600_000;
  const includeGit = opts?.includeGitGuide !== false;

  const toolPreferenceItems = [
    "File search: Use glob or ls (NOT find)",
    "Content search: Use grep (NOT grep or rg via bash)",
    "Read files: Use read (NOT cat/head/tail)",
    "Edit files: Use edit (NOT sed/awk)",
    "Write files: Use write (NOT echo >/cat <<EOF)",
    "Communication: Output text directly (NOT echo/printf)",
  ];

  const multipleCommandsSubitems = [
    'If the commands are independent and can run in parallel, make multiple bash tool calls in a single message. Example: if you need to run "git status" and "git diff", send a single message with two bash tool calls in parallel.',
    "If the commands depend on each other and must run sequentially, use a single bash call with '&&' to chain them together.",
    "Use ';' only when you need to run commands sequentially but don't care if earlier commands fail.",
    "DO NOT use newlines to separate commands (newlines are ok in quoted strings).",
  ];

  const gitSubitems = [
    "Prefer to create a new commit rather than amending an existing commit.",
    "Before running destructive operations (e.g., git reset --hard, git push --force, git checkout --), consider whether there is a safer alternative. Only use destructive operations when they are truly the best approach.",
    "Never skip hooks (--no-verify) or bypass signing (--no-gpg-sign, -c commit.gpgsign=false) unless the user has explicitly asked for it. If a hook fails, investigate and fix the underlying issue.",
  ];

  const sleepSubitems = [
    "Do not sleep between commands that can run immediately — just run them.",
    "Do not retry failing commands in a sleep loop — diagnose the root cause.",
    "If you must poll an external process, use a check command rather than sleeping first.",
    "If you must sleep, keep the duration short (1-5 seconds) to avoid blocking the user.",
  ];

  const instructionItems: Array<string | string[]> = [
    "If your command will create new directories or files, first run `ls` (via ls tool or bash) to verify the parent directory exists and is the correct location.",
    'Always quote file paths that contain spaces with double quotes (e.g., cd "path with spaces/file.txt")',
    "Try to maintain your current working directory throughout the session by using absolute paths and avoiding usage of `cd`. You may use `cd` if the User explicitly requests it. Note: PYRELINE bash cwd is the project root each call unless your shell wrapper persists otherwise — prefer absolute paths.",
    `You may specify an optional timeout in milliseconds (up to ${maxTimeoutMs}ms). By default, your command will timeout after ${defaultTimeoutMs}ms.`,
    "When issuing multiple commands:",
    multipleCommandsSubitems,
    "For git commands:",
    gitSubitems,
    "Avoid unnecessary `sleep` commands:",
    sleepSubitems,
  ];

  const parts = [
    "Executes a given bash command and returns its output (stdout/stderr/exit_code).",
    "",
    "Shell state (cwd/env vars from prior commands) may not persist between calls — prefer absolute paths.",
    "",
    "IMPORTANT: Avoid using this tool to run `find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo` commands, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task. Instead, use the appropriate dedicated tool as this will provide a much better experience for the user:",
    "",
    ...bullets(toolPreferenceItems),
    "While the bash tool can do similar things, it's better to use the built-in tools as they provide a better user experience and make it easier to review tool calls and give permission.",
    "",
    "# Instructions",
    ...bullets(instructionItems),
  ];

  if (includeGit) {
    parts.push("", getCommitAndPRInstructions());
  }

  return parts.join("\n");
}

export function resolveBashToolDescription(
  detail: BashPromptDetail = "full",
  opts?: { includeGitGuide?: boolean },
): string {
  if (detail === "short") return SHORT;
  return buildBashToolPrompt({ includeGitGuide: opts?.includeGitGuide });
}
