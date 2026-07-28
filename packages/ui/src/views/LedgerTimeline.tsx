import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText, statusLabel, type UiMessages } from "../i18n/messages";
import type { Locale } from "../i18n/nodeCatalog";

export type TimelineEvent = {
  event_id: string;
  at: number;
  task_id: string;
  lane_id: string;
  type: string;
  title: string;
  summary?: string;
  refs?: Record<string, string>;
  payload: unknown;
};

export type TimelineLane = {
  lane_id: string;
  label: string;
  kind: string;
  status: string;
};

function fmtTime(at: number, locale: Locale): string {
  try {
    return new Date(at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US");
  } catch {
    return String(at);
  }
}

function kindLabel(kind: string, ui: UiMessages): string {
  if (kind === "self") return ui.ledger.self;
  if (kind === "lane") return ui.ledger.lane;
  if (kind === "milestone") return ui.ledger.milestone;
  return kind;
}

export function LedgerTimeline(props: {
  focusTaskId: string | null;
  selectedEventId?: string | null;
  onSelectEvent(ev: TimelineEvent | null): void;
  onFocusTask(taskId: string | null): void;
  onAuxCreated?(): void;
  onOpenRun?(runId: string): void;
  onRunHere?(taskId: string): void;
}) {
  const { locale, ui } = useI18n();
  const [taskMeta, setTaskMeta] = useState<{
    task_id: string;
    title: string;
    parent_task_id: string | null;
    status: string;
  } | null>(null);
  const [lanes, setLanes] = useState<TimelineLane[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [auxTitle, setAuxTitle] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!props.focusTaskId) {
      setTaskMeta(null);
      setLanes([]);
      setEvents([]);
      setErr(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const r = await api.getTaskLedger(props.focusTaskId!);
        if (cancelled) return;
        setTaskMeta(r.task);
        setLanes(r.lanes);
        setEvents(r.events);
        setErr(null);
        if (
          props.selectedEventId &&
          !r.events.some((e) => e.event_id === props.selectedEventId)
        ) {
          props.onSelectEvent(null);
        }
      } catch (e) {
        if (!cancelled) {
          setErr(e instanceof Error ? e.message : String(e));
        }
      }
    };
    void load();
    const id = setInterval(() => void load(), 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [props.focusTaskId]);

  const tMin = events[0]?.at ?? Date.now();
  const tMax = events[events.length - 1]?.at ?? tMin + 1;
  const span = Math.max(tMax - tMin, 1);

  const byLane = useMemo(() => {
    const m = new Map<string, TimelineEvent[]>();
    for (const l of lanes) m.set(l.lane_id, []);
    for (const e of events) {
      const list = m.get(e.lane_id);
      if (list) list.push(e);
      else {
        const self = m.get(props.focusTaskId ?? "");
        if (self) self.push(e);
      }
    }
    return m;
  }, [lanes, events, props.focusTaskId]);

  const addAux = async () => {
    const title = auxTitle.trim();
    if (!title || !props.focusTaskId || adding) return;
    setAdding(true);
    try {
      setErr(null);
      await api.splitTask(props.focusTaskId, [
        { title, aux_kind: "lane" },
      ]);
      setAuxTitle("");
      props.onAuxCreated?.();
      const r = await api.getTaskLedger(props.focusTaskId);
      setTaskMeta(r.task);
      setLanes(r.lanes);
      setEvents(r.events);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  if (!props.focusTaskId) {
    return (
      <div className="ledger-timeline empty">
        {ui.ledger.selectTask}
      </div>
    );
  }

  return (
    <div className="ledger-timeline">
      <header className="ledger-timeline-head">
        <strong>{ui.ledger.title}</strong>
        <span className="muted">
          {taskMeta?.title ?? props.focusTaskId} ·{" "}
          {formatMessage(ui.ledger.summary, {
            events: events.length,
            lanes: Math.max(0, lanes.length - 1),
          })}
        </span>
        <span className="ledger-timeline-actions">
          {taskMeta?.parent_task_id && (
            <button
              type="button"
              className="linkish"
              onClick={() => props.onFocusTask(taskMeta.parent_task_id)}
            >
              {ui.ledger.backToParent}
            </button>
          )}
          {props.onRunHere && (
            <button
              type="button"
              className="linkish"
              onClick={() => props.onRunHere!(props.focusTaskId!)}
            >
              {ui.ledger.runHere}
            </button>
          )}
        </span>
      </header>
      <p className="muted ledger-hint">
        {ui.ledger.ruleHint}
      </p>
      {err && <div className="msg-warn">{err}</div>}
      <div className="ledger-aux-form">
        <input
          type="text"
          value={auxTitle}
          placeholder={ui.ledger.auxTitle}
          onChange={(e) => setAuxTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void addAux();
          }}
        />
        <button
          type="button"
          disabled={!auxTitle.trim() || adding}
          onClick={() => void addAux()}
        >
          {ui.ledger.addAux}
        </button>
      </div>
      {events.length === 0 && !err && (
        <div className="ledger-timeline empty">
          {ui.ledger.empty}
        </div>
      )}
      <div className="ledger-lanes">
        {lanes.map((lane) => {
          const laneEvents = byLane.get(lane.lane_id) ?? [];
          const isSelf = lane.kind === "self";
          const drillable = !isSelf;
          return (
            <div
              key={lane.lane_id}
              className={`ledger-lane ${isSelf ? "main" : "aux"}`}
            >
              <div className="ledger-lane-label" title={statusLabel(locale, lane.status)}>
                <span className="lane-kind">{kindLabel(lane.kind, ui)}</span>
                {drillable ? (
                  <button
                    type="button"
                    className="linkish lane-drill"
                    onClick={() => props.onFocusTask(lane.lane_id)}
                  >
                    {localizeRuntimeText(locale, lane.label)}
                  </button>
                ) : (
                  localizeRuntimeText(locale, lane.label)
                )}
              </div>
              <div className="ledger-lane-track">
                <div className="ledger-lane-line" />
                {laneEvents.map((ev) => {
                  const pct = ((ev.at - tMin) / span) * 100;
                  const left = Math.min(98, Math.max(1, pct));
                  const selected = props.selectedEventId === ev.event_id;
                  return (
                    <button
                      key={ev.event_id}
                      type="button"
                      className={`ledger-dot type-${ev.type} ${selected ? "selected" : ""}`}
                      style={{ left: `${left}%` }}
                      title={`${fmtTime(ev.at, locale)}\n${localizeRuntimeText(locale, ev.title)}`}
                      onClick={() =>
                        props.onSelectEvent(selected ? null : ev)
                      }
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="ledger-feed">
        {[...events].reverse().map((ev) => (
          <button
            key={ev.event_id}
            type="button"
            className={`ledger-feed-item ${props.selectedEventId === ev.event_id ? "selected" : ""}`}
            onClick={() =>
              props.onSelectEvent(
                props.selectedEventId === ev.event_id ? null : ev,
              )
            }
          >
            <span className="feed-time">{fmtTime(ev.at, locale)}</span>
            <span className={`feed-type type-${ev.type}`}>{ev.type}</span>
            <span className="feed-title">{localizeRuntimeText(locale, ev.title)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function TimelineEventDetail(props: {
  event: TimelineEvent | null;
  onOpenRun?(runId: string): void;
}) {
  const { locale, ui } = useI18n();
  if (!props.event) {
    return (
      <div className="timeline-detail empty">{ui.ledger.selectEvent}</div>
    );
  }
  const ev = props.event;
  const runId = ev.refs?.run_id;
  return (
    <div className="timeline-detail">
      <h3>{ui.ledger.eventTitle}</h3>
      <p className="muted">{ui.ledger.eventHint}</p>
      <dl>
        <dt>{ui.ledger.time}</dt>
        <dd>{fmtTime(ev.at, locale)}</dd>
        <dt>{ui.ledger.type}</dt>
        <dd>{ev.type}</dd>
        <dt>{ui.ledger.task}</dt>
        <dd>{ev.task_id}</dd>
        <dt>{ui.ledger.laneLabel}</dt>
        <dd>{ev.lane_id}</dd>
        <dt>{ui.ledger.titleLabel}</dt>
        <dd>{localizeRuntimeText(locale, ev.title)}</dd>
        {ev.summary && (
          <>
            <dt>{ui.ledger.summaryLabel}</dt>
            <dd>
              <pre>{localizeRuntimeText(locale, ev.summary)}</pre>
            </dd>
          </>
        )}
      </dl>
      {runId && props.onOpenRun && (
        <button type="button" onClick={() => props.onOpenRun!(runId)}>
          {ui.ledger.openRun}
        </button>
      )}
      <pre className="payload">{JSON.stringify(ev.payload, null, 2)}</pre>
    </div>
  );
}
