import { useEffect, useState } from "react";
import { DiffPanel } from "./DiffPanel";
import { MemoryPanel } from "./MemoryPanel";
import { RecallInspector } from "./RecallInspector";
import { api, type RunEvent } from "../api";
import { useI18n } from "../i18n/I18nContext";

type Tab = "context" | "memory" | "diff" | "advanced";

type InspectorData = {
  envelopes: Array<{
    envelope_id: string;
    schema_ref: string;
    producer_node_id: string;
    sequence: number;
    created_at: number;
  }>;
  hook_decisions: RunEvent[];
  approvals: Array<{
    approval_id: string;
    run_id: string;
    decision: string;
    node_id: string;
    proposal_hash: string;
  }>;
  child_invocations: Array<{
    invocation_id: string;
    status: string;
    child_run_id: string;
    child_agent_package_ref: {
      package_id: string;
      exact_version: string;
      content_hash: string;
    };
  }>;
};

export function Inspector({
  runId,
  events,
  taskId,
  nodeId,
  canvasMode,
}: {
  runId: string | null;
  events: RunEvent[];
  taskId: string | null;
  nodeId?: string | null;
  canvasMode?: boolean;
}) {
  const { ui } = useI18n();
  const [tab, setTab] = useState<Tab>(canvasMode ? "memory" : "context");
  const [data, setData] = useState<InspectorData | null>(null);

  useEffect(() => {
    if (!runId) {
      setData(null);
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await api.getInspector(runId, nodeId ?? undefined);
        if (!cancelled) setData(r);
      } catch {
        if (!cancelled) setData(null);
      }
    };
    void tick();
    const id = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [runId, nodeId, events.length]);

  const selectedEvents = nodeId
    ? events.filter((e) => e.node_id === nodeId).slice(-12)
    : events.slice(-8);

  const tabs: Array<{ id: Tab; label: string }> = canvasMode
    ? [
        { id: "memory", label: ui.inspector.memory },
        { id: "context", label: ui.inspector.context },
      ]
    : [
        { id: "context", label: ui.inspector.context },
        { id: "memory", label: ui.inspector.memory },
        { id: "diff", label: ui.inspector.changes },
        { id: "advanced", label: ui.inspector.advanced },
      ];

  return (
    <aside className="inspector">
      <div className="inspector-tabs">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? "active" : ""}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="inspector-body">
        {tab === "context" && (
          <div className="inspector-section">
            <h2 className="pane-title">{ui.inspector.selectedContext}</h2>
            {!taskId && <p className="muted">{ui.inspector.noTask}</p>}
            {taskId && (
              <dl className="kv">
                <dt>{ui.inspector.task}</dt>
                <dd>
                  <code>{taskId.slice(0, 12)}…</code>
                </dd>
                <dt>Run</dt>
                <dd>{runId ? <code>{runId.slice(0, 12)}…</code> : ui.inspector.notStarted}</dd>
                <dt>{ui.inspector.node}</dt>
                <dd>{nodeId ?? ui.inspector.all}</dd>
              </dl>
            )}
            <h3 className="pane-subtitle">{ui.inspector.recentEvents}</h3>
            {!selectedEvents.length ? (
              <p className="muted tiny">{ui.inspector.noEvents}</p>
            ) : (
              <ul className="plain-list">
                {selectedEvents.map((e) => (
                  <li key={e.event_id} className="tiny">
                    <code>{e.type}</code>
                    {e.node_id ? ` @${e.node_id}` : ""}{" "}
                    {JSON.stringify(e.payload).slice(0, 100)}
                  </li>
                ))}
              </ul>
            )}
            {data?.approvals?.length ? (
              <>
                <h3 className="pane-subtitle">{ui.inspector.approval}</h3>
                <ul className="plain-list">
                  {data.approvals.slice(0, 5).map((a) => (
                    <li key={a.approval_id} className="tiny">
                      {a.decision} · {a.node_id}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        )}
        {tab === "memory" && <MemoryPanel taskId={taskId} />}
        {tab === "diff" && (
          <DiffPanel runId={runId} events={events} embedded />
        )}
        {tab === "advanced" && (
          <div className="inspector-section">
            <h2 className="pane-title">{ui.inspector.advancedDebug}</h2>
            <h3 className="pane-subtitle">Envelopes</h3>
            {!data?.envelopes.length ? (
              <p className="muted tiny">{ui.common.none}</p>
            ) : (
              <ul className="plain-list">
                {data.envelopes.map((e) => (
                  <li key={e.envelope_id} className="tiny">
                    <code>{e.envelope_id.slice(0, 10)}…</code> {e.schema_ref} @
                    {e.producer_node_id}
                  </li>
                ))}
              </ul>
            )}
            <h3 className="pane-subtitle">Hooks</h3>
            {!data?.hook_decisions.length ? (
              <p className="muted tiny">{ui.common.none}</p>
            ) : (
              <ul className="plain-list">
                {data.hook_decisions.map((e) => (
                  <li key={e.event_id} className="tiny">
                    <code>{e.type}</code>{" "}
                    {JSON.stringify(e.payload).slice(0, 100)}
                  </li>
                ))}
              </ul>
            )}
            <h3 className="pane-subtitle">{ui.inspector.causalRecall}</h3>
            <RecallInspector taskId={taskId} />
          </div>
        )}
      </div>
    </aside>
  );
}
