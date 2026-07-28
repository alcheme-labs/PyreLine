/** Per-task tool approval rule (Workbench composer). */

export type ApprovalPolicyMode = "request" | "assist" | "full";

export type ApprovalPolicy = {
  mode: ApprovalPolicyMode;
};

export const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = {
  mode: "assist",
};

export function parseApprovalPolicy(raw: unknown): ApprovalPolicy {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_APPROVAL_POLICY };
  const o = raw as Record<string, unknown>;
  const mode =
    o.mode === "request" || o.mode === "assist" || o.mode === "full"
      ? o.mode
      : DEFAULT_APPROVAL_POLICY.mode;
  return { mode };
}

export function approvalPolicySettingKey(taskId: string): string {
  return `approval_policy:${taskId}`;
}
