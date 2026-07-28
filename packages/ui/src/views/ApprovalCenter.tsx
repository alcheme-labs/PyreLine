import { useEffect, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n/I18nContext";
import { isBuiltInGoalMeaning, type UiMessages } from "../i18n/messages";

type Pending = {
  approval_id: string;
  run_id: string;
  proposal_hash: string;
  decision: string;
  task_title?: string | null;
  task_id?: string | null;
  tool_name?: string | null;
  approval_kind?: string | null;
  accept_means?: string | null;
  deny_means?: string | null;
};

export function localizeGoalMeaning(
  value: string | null | undefined,
  kind: "accept" | "accept-goal" | "deny" | "deny-direction",
  ui: UiMessages,
): string {
  if (value && !isBuiltInGoalMeaning(value)) return value;
  if (kind === "accept-goal") return ui.approvals.driftAcceptGoal;
  if (kind === "deny-direction") return ui.approvals.driftDenyDirection;
  if (kind === "accept") return ui.approvals.driftAccept;
  return ui.approvals.driftDeny;
}

export function ApprovalCenter({
  onJumpRun,
}: {
  onJumpRun: (runId: string) => void;
}) {
  const { ui } = useI18n();
  const [list, setList] = useState<Pending[]>([]);

  const refresh = async () => {
    try {
      setList(await api.listPendingApprovals(true));
    } catch {
      setList([]);
    }
  };

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 1500);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="approval-center">
      <h2 className="pane-title">{ui.approvals.center}</h2>
      {!list.length ? (
        <p className="muted tiny">{ui.approvals.noPending}</p>
      ) : (
        <ul className="plain-list">
          {list.map((a) => {
            const isGoalCheck =
              a.tool_name === "__goal_check__" ||
              a.approval_kind === "goal_check";
            const approveLabel = isGoalCheck
              ? localizeGoalMeaning(a.accept_means, "accept", ui)
              : ui.approvals.approve;
            const denyLabel = isGoalCheck
              ? localizeGoalMeaning(a.deny_means, "deny", ui)
              : ui.approvals.deny;
            return (
              <li key={a.approval_id} className="approval-center-row">
                <button
                  type="button"
                  className="linkish"
                  onClick={() => onJumpRun(a.run_id)}
                >
                  {isGoalCheck ? ui.approvals.driftPrefix : ""}
                  {a.task_title ?? "untitled"} · {a.run_id.slice(0, 10)}…
                </button>
                <div className="approval-actions">
                  <button
                    type="button"
                    className="approve"
                    onClick={async () => {
                      await api.decideApproval(a.approval_id, "approved");
                      await refresh();
                    }}
                  >
                    {approveLabel}
                  </button>
                  <button
                    type="button"
                    className="deny"
                    onClick={async () => {
                      await api.decideApproval(a.approval_id, "denied");
                      await refresh();
                    }}
                  >
                    {denyLabel}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
