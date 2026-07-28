import { useMemo, useState } from "react";
import type { RunEvent } from "../api";
import { useI18n } from "../i18n/I18nContext";
import { statusLabel } from "../i18n/messages";

type NodeRow = {
  node_id: string;
  type: string;
  status: string;
  started_at: number | null;
  ended_at: number | null;
  events: RunEvent[];
  tools: Array<{
    key: string;
    name: string;
    status: string;
    at: number;
  }>;
};

function deriveNodes(events: RunEvent[]): NodeRow[] {
  const map = new Map<string, NodeRow>();

  const ensure = (id: string): NodeRow => {
    let row = map.get(id);
    if (!row) {
      row = {
        node_id: id,
        type: "node",
        status: "pending",
        started_at: null,
        ended_at: null,
        events: [],
        tools: [],
      };
      map.set(id, row);
    }
    return row;
  };

  for (const e of events) {
    const node_id =
      e.node_id ??
      (e.type.startsWith("node_") || e.type.startsWith("tool_")
        ? "model"
        : "");
    if (!node_id) continue;
    const row = ensure(node_id);
    row.events.push(e);

    if (e.type === "node_started") {
      row.status = "running";
      row.started_at = e.created_at;
      const mode = e.payload.mode ?? e.payload.type_id ?? e.payload.type;
      if (mode != null) row.type = String(mode);
    }
    if (e.type === "node_completed") {
      row.status = "completed";
      row.ended_at = e.created_at;
    }
    if (e.type === "node_failed") {
      row.status = "failed";
      row.ended_at = e.created_at;
    }
    if (e.type === "node_suspended") {
      row.status = "suspended";
      row.ended_at = e.created_at;
    }

    const toolName = String(
      e.payload.tool_name ?? e.payload.name ?? e.payload.tool ?? "",
    );
    if (
      e.type === "tool_call" ||
      e.type === "tool_requested" ||
      e.type === "approval_requested"
    ) {
      row.tools.push({
        key: e.event_id,
        name: toolName || "tool",
        status: e.type === "approval_requested" ? "suspended" : "running",
        at: e.created_at,
      });
    }
    if (
      e.type === "tool_result" ||
      e.type === "tool_completed" ||
      e.type === "tool_failed" ||
      e.type === "tool_settled" ||
      e.type === "tool_denied"
    ) {
      const ok = e.payload.ok !== false && e.type !== "tool_failed" && e.type !== "tool_denied";
      const last = [...row.tools].reverse().find(
        (t) =>
          t.status === "running" ||
          t.status === "suspended" ||
          (toolName && t.name === toolName && t.status !== "completed"),
      );
      if (last) {
        last.status = ok ? "completed" : "failed";
      } else {
        row.tools.push({
          key: e.event_id,
          name: toolName || "tool",
          status: ok ? "completed" : "failed",
          at: e.created_at,
        });
      }
    }
  }

  // Stable order by first event time
  return [...map.values()].sort(
    (a, b) => (a.started_at ?? a.events[0]?.created_at ?? 0) -
      (b.started_at ?? b.events[0]?.created_at ?? 0),
  );
}

function fmtDuration(ms: number | null): string {
  if (ms == null || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function NodeTimeline({
  events,
  selectedNodeId,
  onSelectNode,
  expanded = false,
}: {
  events: RunEvent[];
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string | null) => void;
  /** Fill main pane (节点 tab) */
  expanded?: boolean;
}) {
  const { locale, ui } = useI18n();
  const nodes = useMemo(() => deriveNodes(events), [events]);
  const [open, setOpen] = useState<string | null>(null);

  if (nodes.length === 0) {
    return (
      <div className={`node-timeline ${expanded ? "node-timeline-fill" : ""} muted tiny`}>
        {ui.nodeTimeline.empty}
      </div>
    );
  }

  return (
    <div className={`node-timeline ${expanded ? "node-timeline-fill" : ""}`}>
      <div className="node-timeline-head">
        {ui.nodeTimeline.title}
        <span className="muted tiny">（{nodes.length}）</span>
      </div>
      <ul className="node-timeline-list">
        {nodes.map((n) => {
          const dur =
            n.started_at != null && n.ended_at != null
              ? n.ended_at - n.started_at
              : n.started_at != null
                ? Date.now() - n.started_at
                : null;
          const isOpen = open === n.node_id || (expanded && open === null && nodes.length === 1);
          return (
            <li
              key={n.node_id}
              className={`node-row ${selectedNodeId === n.node_id ? "selected" : ""}`}
            >
              <button
                type="button"
                className="node-row-btn"
                onClick={() => {
                  setOpen(open === n.node_id ? null : n.node_id);
                  onSelectNode?.(n.node_id);
                }}
              >
                <span className="node-id">{n.node_id}</span>
                <span className="badge">{n.type}</span>
                <span className={`status-pill status-${n.status}`}>
                  {statusLabel(locale, n.status)}
                </span>
                <span className="muted tiny">{fmtDuration(dur)}</span>
                {n.tools.length > 0 && (
                  <span className="badge muted">{n.tools.length} tools</span>
                )}
                <span className="tool-chev">{isOpen ? "▾" : "▸"}</span>
              </button>
              {isOpen && (
                <div className="node-detail">
                  {n.tools.length > 0 && (
                    <ul className="node-tools">
                      {n.tools.map((t) => (
                        <li key={t.key} className="tiny">
                          <code>{t.name}</code>{" "}
                          <span className={`status-pill status-${t.status}`}>
                            {statusLabel(locale, t.status)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <ul className="node-events">
                    {n.events.map((e) => (
                      <li key={e.event_id} className="tiny">
                        <code>{e.type}</code>{" "}
                        <span className="muted">
                          {new Date(e.created_at).toLocaleTimeString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
