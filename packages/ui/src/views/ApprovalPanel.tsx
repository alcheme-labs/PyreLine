import { useEffect, useMemo, useRef, useState } from "react";
import { api, type RunEvent } from "../api";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText } from "../i18n/messages";
import { localizeGoalMeaning } from "./ApprovalCenter";

type Pending = {
  approval_id: string;
  run_id: string;
  proposal_hash: string;
  decision: string;
  task_title?: string | null;
  tool_name?: string | null;
  approval_kind?: string | null;
};

function isGoalCheckPending(
  pending: Pending,
  askMeta: {
    kind: string | null;
    tool_name: string;
  } | null,
): boolean {
  return (
    askMeta?.kind === "goal_check" ||
    askMeta?.tool_name === "__goal_check__" ||
    pending.tool_name === "__goal_check__" ||
    pending.approval_kind === "goal_check"
  );
}

export function ApprovalPanel({
  runId,
  events,
  onDecided,
}: {
  runId: string | null;
  events: RunEvent[];
  onDecided?: () => void;
}) {
  const { locale, ui } = useI18n();
  const [pending, setPending] = useState<Pending | null>(null);
  const [paramsOpen, setParamsOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const deciding = useRef(false);

  const askMeta = useMemo(() => {
    if (!pending) return null;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (
        e.type === "approval_requested" &&
        e.payload.approval_id === pending.approval_id
      ) {
        const params =
          e.payload.params ?? e.payload.arguments ?? e.payload;
        const p =
          params && typeof params === "object"
            ? (params as Record<string, unknown>)
            : null;
        return {
          tool_name: String(e.payload.tool_name ?? "tool"),
          params,
          summary:
            typeof e.payload.summary === "string" ? e.payload.summary : null,
          reason_label:
            typeof e.payload.reason_label === "string"
              ? e.payload.reason_label
              : null,
          ask_hint: typeof p?.ask_hint === "string" ? p.ask_hint : null,
          missing_slots: Array.isArray(p?.missing_slots)
            ? (p.missing_slots as unknown[]).map(String)
            : null,
          kind: typeof p?.kind === "string" ? p.kind : null,
          reason: typeof p?.reason === "string" ? p.reason : null,
          objective: typeof p?.objective === "string" ? p.objective : null,
          next_milestone:
            typeof p?.next_milestone === "string" ? p.next_milestone : null,
          accept_means:
            typeof p?.accept_means === "string" ? p.accept_means : null,
          deny_means: typeof p?.deny_means === "string" ? p.deny_means : null,
        };
      }
    }
    return null;
  }, [events, pending]);

  const goalCheck = pending
    ? isGoalCheckPending(pending, askMeta)
    : false;

  useEffect(() => {
    if (!runId) {
      setPending(null);
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const list = await api.listPendingApprovals();
        if (cancelled) return;
        setPending(list.find((a) => a.run_id === runId) ?? null);
      } catch {
        if (!cancelled) setPending(null);
      }
    };
    void tick();
    const id = setInterval(tick, 800);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [runId]);

  useEffect(() => {
    setParamsOpen(false);
    deciding.current = false;
    if (pending && !goalCheck) {
      panelRef.current?.focus();
    }
  }, [pending?.approval_id, goalCheck]);

  const decide = async (decision: "approved" | "denied") => {
    if (!pending || deciding.current) return;
    deciding.current = true;
    try {
      await api.decideApproval(pending.approval_id, decision);
      setPending(null);
      onDecided?.();
    } catch {
      deciding.current = false;
    }
  };

  useEffect(() => {
    if (!pending || goalCheck) return;
    const approvalId = pending.approval_id;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      if (e.key === "Enter" && (e.shiftKey || e.isComposing)) return;

      const root = panelRef.current;
      const active = document.activeElement;
      // Only when focus is inside the panel — never steal from composer.
      if (!root || !active || !root.contains(active)) return;

      // Let focused buttons use native Enter activation (deny/toggle must not become approve).
      if (
        e.key === "Enter" &&
        active instanceof HTMLElement &&
        active.closest("button")
      ) {
        return;
      }

      e.preventDefault();
      if (deciding.current) return;
      deciding.current = true;
      const decision = e.key === "Enter" ? "approved" : "denied";
      void api
        .decideApproval(approvalId, decision)
        .then(() => {
          setPending(null);
          onDecided?.();
        })
        .catch(() => {
          deciding.current = false;
        });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending?.approval_id, goalCheck, onDecided]);

  if (!pending) return null;

  const paramsText = JSON.stringify(
    askMeta?.params ?? { proposal_hash: pending.proposal_hash },
    null,
    2,
  );
  const pathOrCmd = (() => {
    if (askMeta?.summary) return askMeta.summary;
    const p = askMeta?.params;
    if (!p || typeof p !== "object") return "";
    const o = p as Record<string, unknown>;
    return String(o.command ?? o.path ?? o.file ?? "");
  })();

  const reasonHint = (() => {
    if (goalCheck) return askMeta?.reason
      ? localizeRuntimeText(locale, askMeta.reason)
      : null;
    if (askMeta?.reason_label) {
      return localizeRuntimeText(locale, askMeta.reason_label);
    }
    const t = askMeta?.tool_name ?? pending.tool_name ?? "";
    if (t === "bash" || t === "git") return "shell";
    return null;
  })();

  const approveLabel = goalCheck
    ? localizeGoalMeaning(askMeta?.accept_means, "accept-goal", ui)
    : ui.approvals.approveExecution;
  const denyLabel = goalCheck
    ? localizeGoalMeaning(askMeta?.deny_means, "deny-direction", ui)
    : ui.approvals.deny;

  return (
    <div className="approval-panel">
      <div
        className="approval-panel-inner"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-panel-title"
      >
        <h2 id="approval-panel-title">
          {goalCheck ? ui.approvals.driftTitle : ui.approvals.requestTitle}
        </h2>
        {pending.task_title && (
          <p className="muted tiny">
            {formatMessage(ui.approvals.task, { task: pending.task_title })}
          </p>
        )}
        {!goalCheck && (
          <p className="approval-tool-row">
            {ui.approvals.tool} <strong>{askMeta?.tool_name ?? `(${ui.common.unknown})`}</strong>
            {reasonHint && (
              <span className="approval-reason-badge">{reasonHint}</span>
            )}
          </p>
        )}
        {goalCheck && askMeta?.objective && (
          <p>
            {ui.approvals.objective}<strong>{askMeta.objective}</strong>
          </p>
        )}
        {goalCheck && askMeta?.reason && (
          <p className="muted">{askMeta.reason}</p>
        )}
        {goalCheck && askMeta?.next_milestone && (
          <p className="approval-highlight">
            {ui.approvals.nextMilestone}<code>{askMeta.next_milestone}</code>
          </p>
        )}
        {askMeta?.ask_hint && <p className="muted">{askMeta.ask_hint}</p>}
        {askMeta?.missing_slots && askMeta.missing_slots.length > 0 && (
          <p className="muted tiny">
            {formatMessage(ui.approvals.missing, {
              slots: askMeta.missing_slots.join(", "),
            })}
          </p>
        )}
        {!goalCheck && pathOrCmd && (
          <p className="approval-highlight approval-focus">
            <code>{pathOrCmd}</code>
          </p>
        )}
        {!goalCheck && (
          <div className="approval-params-wrap">
            <button
              type="button"
              className="approval-params-toggle"
              onClick={() => setParamsOpen((v) => !v)}
            >
              {paramsOpen
                ? ui.approvals.collapseParams
                : ui.approvals.expandParams}
            </button>
            {paramsOpen && <pre className="approval-params">{paramsText}</pre>}
          </div>
        )}
        <div className="approval-actions">
          <button
            type="button"
            className="approve"
            onClick={() => void decide("approved")}
          >
            {approveLabel}
            {!goalCheck && <span className="approval-kbd">Enter</span>}
          </button>
          <button
            type="button"
            className="deny"
            onClick={() => void decide("denied")}
          >
            {denyLabel}
            {!goalCheck && <span className="approval-kbd">Esc</span>}
          </button>
        </div>
      </div>
    </div>
  );
}
