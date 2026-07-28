/** Human-readable bits for approval_requested events / UI. */

export type ApprovalAskSummary = {
  summary: string;
  reason_label: string;
};

function truncate(s: string, max = 240): string {
  const t = s.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function looksSecretPath(p: string): boolean {
  const n = p.replace(/\\/g, "/").toLowerCase();
  const base = n.split("/").pop() ?? n;
  return (
    base.startsWith(".env") ||
    base.endsWith(".pem") ||
    base.startsWith("id_rsa") ||
    base.includes("credentials")
  );
}

export function summarizeApprovalAsk(
  tool_name: string,
  params: unknown,
): ApprovalAskSummary {
  const o =
    params && typeof params === "object"
      ? (params as Record<string, unknown>)
      : {};
  const command = typeof o.command === "string" ? o.command : "";
  const path =
    typeof o.path === "string"
      ? o.path
      : typeof o.file === "string"
        ? o.file
        : "";
  const args = Array.isArray(o.args)
    ? o.args.map(String).join(" ")
    : "";

  const askHint = typeof o.ask_hint === "string" ? o.ask_hint : "";

  let summary = "";
  if (command) summary = command;
  else if (tool_name === "git" && args) summary = `git ${args}`;
  else if (path) summary = path;
  else if (askHint) summary = askHint;
  else summary = tool_name;

  let reason_label = "需确认";
  if (tool_name === "ask_user") {
    reason_label = "需确认";
  } else if (tool_name === "bash" || tool_name === "git") {
    reason_label = "shell";
  } else if (path && looksSecretPath(path)) {
    reason_label = "secrets";
  } else if (path) {
    // Absolute or parent traversal → likely outside-project read/write ask
    if (
      path.startsWith("/") ||
      path.startsWith("~") ||
      path.includes("..") ||
      /^[A-Za-z]:[\\/]/.test(path)
    ) {
      reason_label = "路径越界";
    } else {
      reason_label = "文件路径";
    }
  }

  return { summary: truncate(summary), reason_label };
}
