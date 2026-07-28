import { useEffect, useState } from "react";
import { MessageList } from "../components/MessageList";
import { Composer } from "../components/Composer";
import { NodeTimeline } from "../components/NodeTimeline";
import { ApprovalPanel } from "./ApprovalPanel";
import { api, type ModelHandle, type RunEvent } from "../api";
import { inferRunStatus } from "../components/Composer";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText, statusLabel } from "../i18n/messages";

function isActiveRun(status: string): boolean {
  return (
    status === "running" ||
    status === "suspended" ||
    status === "created"
  );
}

type FailedError = { message?: string; retryable?: boolean };

export function RunFailureNotice({
  events,
  failedError,
  canRetry,
  onRetry,
}: {
  events: RunEvent[];
  failedError: FailedError | undefined;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const { locale, ui } = useI18n();
  const appliedFileChange = events.some(
    (event) =>
      event.type === "tool_settled" &&
      event.payload.ok !== false &&
      (event.payload.tool_name === "write" || event.payload.tool_name === "edit"),
  );
  const blockedHook = [...events]
    .reverse()
    .find(
      (event) =>
        event.type === "hook_decision" && event.payload.decision === "block",
    );
  const reason =
    failedError?.message ??
    (typeof blockedHook?.payload.reason === "string"
      ? blockedHook.payload.reason
      : undefined);

  return (
    <div className="run-failure" role="alert">
      <strong>{appliedFileChange ? ui.run.partialFailed : ui.run.failed}</strong>
      <span>
        {reason ? localizeRuntimeText(locale, reason) : ui.run.failedFallback}
      </span>
      {appliedFileChange && <span>{ui.run.partialFailedHint}</span>}
      {!appliedFileChange && canRetry && (
        <button type="button" onClick={onRetry}>
          {ui.run.retry}
        </button>
      )}
    </div>
  );
}

export function RunView({
  runId,
  taskId,
  taskTitle,
  projectName,
  events,
  connected,
  streamError,
  onRunId,
  onSelectNode,
  selectedNodeId,
  draft,
  onDraftChange,
  onStartWithMessage,
  model,
  onModelChange,
  endpointsEpoch,
  packagesEpoch,
  runtimeEpoch,
  onConfigureEndpoints,
}: {
  runId: string | null;
  taskId: string | null;
  taskTitle?: string | null;
  projectName?: string | null;
  events: RunEvent[];
  connected: boolean;
  streamError: string | null;
  onRunId?: (id: string) => void;
  onSelectNode?: (nodeId: string | null) => void;
  selectedNodeId?: string | null;
  draft: string;
  onDraftChange: (text: string) => void;
  onStartWithMessage: (message: string) => Promise<void>;
  model: ModelHandle;
  onModelChange: (model: ModelHandle) => void;
  endpointsEpoch?: number;
  packagesEpoch?: number;
  runtimeEpoch?: number;
  onConfigureEndpoints?: () => void;
}) {
  const { locale, ui } = useI18n();
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [metaStatus, setMetaStatus] = useState<string | null>(null);
  const [metaFailure, setMetaFailure] = useState<FailedError | undefined>();
  const [view, setView] = useState<"chat" | "nodes">("chat");
  const [starting, setStarting] = useState(false);
  const status = metaStatus ?? inferRunStatus(events);
  const failedEvent = [...events].reverse().find((event) => event.type === "run_failed");
  const failedError =
    (failedEvent?.payload.error as FailedError | undefined) ?? metaFailure;
  const originalMessage = events.find((event) => event.type === "run_created")
    ?.payload.message;

  useEffect(() => {
    setActionMsg(null);
    setMetaStatus(null);
    setMetaFailure(undefined);
    if (!runId) {
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await api.getRun(runId);
        if (!cancelled) {
          setMetaStatus(r.meta.status);
          setMetaFailure(r.meta.failure);
        }
      } catch {
        /* ignore */
      }
    };
    void tick();
    const id = setInterval(tick, 1500);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [runId]);

  if (!taskId) {
    if (projectName) {
      return <div className="run-view empty with-project" />;
    }
    return (
      <div className="run-view empty">
        {ui.run.selectProject}
      </div>
    );
  }

  if (!runId) {
    return (
      <div className="run-main single">
        <div className="run-view">
          <header className="run-view-head">
            <div>
              <strong>{taskTitle ?? ui.run.task}</strong>
              <span className="status-pill status-idle">{ui.run.notStarted}</span>
            </div>
          </header>
          <div className="run-empty-hint muted">
            {ui.run.firstMessage}
          </div>
          {actionMsg && <div className="msg-info">{actionMsg}</div>}
          <Composer
            events={[]}
            status={undefined}
            taskId={taskId}
            draftKey={taskId}
            draft={draft}
            onDraftChange={onDraftChange}
            disabled={starting}
            model={model}
            onModelChange={onModelChange}
            endpointsEpoch={endpointsEpoch}
            packagesEpoch={packagesEpoch}
            runtimeEpoch={runtimeEpoch}
            onConfigureEndpoints={onConfigureEndpoints}
            onSubmit={async (_mode, message) => {
              setStarting(true);
              setActionMsg(null);
              try {
                await onStartWithMessage(message);
              } catch (e) {
                setActionMsg(e instanceof Error ? e.message : String(e));
                throw e;
              } finally {
                setStarting(false);
              }
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="run-main single">
      <ApprovalPanel runId={runId} events={events} />
      <div className="run-view">
        <header className="run-view-head">
          <div>
            <span className="run-id">
              {formatMessage(ui.run.runId, { id: runId.slice(0, 12) })}
            </span>
            <span className={`status-pill status-${status}`}>
              {statusLabel(locale, status)}
            </span>
          </div>
          <div className="run-view-actions">
            <button
              type="button"
              className={view === "chat" ? "active" : ""}
              onClick={() => setView("chat")}
            >
              {ui.run.conversation}
            </button>
            <button
              type="button"
              className={view === "nodes" ? "active" : ""}
              onClick={() => setView("nodes")}
            >
              {ui.run.nodes}
            </button>
            <span className={connected ? "ok" : "muted"}>
              {connected ? ui.run.live : ui.run.reconnecting}
            </span>
          </div>
        </header>
        {streamError && <div className="msg-warn">{streamError}</div>}
        {status === "failed" && (
          <RunFailureNotice
            events={events}
            failedError={failedError}
            canRetry={
              failedError?.retryable !== false &&
              typeof originalMessage === "string"
            }
            onRetry={() => {
              if (typeof originalMessage === "string") {
                void onStartWithMessage(originalMessage);
              }
            }}
          />
        )}
        {actionMsg && <div className="msg-info">{actionMsg}</div>}
        {view === "chat" ? (
          <MessageList events={events} />
        ) : (
          <NodeTimeline
            events={events}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            expanded
          />
        )}
        <Composer
          events={events}
          status={status}
          taskId={taskId}
          draftKey={taskId}
          draft={draft}
          onDraftChange={onDraftChange}
          model={model}
          endpointsEpoch={endpointsEpoch}
          packagesEpoch={packagesEpoch}
          runtimeEpoch={runtimeEpoch}
          onConfigureEndpoints={onConfigureEndpoints}
          onModelChange={(next) => {
            onModelChange(next);
            if (!runId || !isActiveRun(status)) return;
            void api
              .switchEndpoint(runId, next)
              .then(() =>
                setActionMsg(
                  formatMessage(ui.run.modelSwitched, {
                    model: `${next.endpoint_id}/${next.model_id}`,
                  }),
                ),
              )
              .catch((e) =>
                setActionMsg(e instanceof Error ? e.message : String(e)),
              );
          }}
          onSubmit={async (mode, message) => {
            setActionMsg(null);
            try {
              if (mode === "start") {
                await onStartWithMessage(message);
                return;
              }
              if (mode === "steer") {
                await api.steer(runId, message);
                setActionMsg(ui.run.steerInjected);
              } else {
                const res = await api.followUp(runId, message, model);
                if (res.run_id) {
                  setActionMsg(
                    formatMessage(ui.run.followupStarted, {
                      id: res.run_id.slice(0, 10),
                    }),
                  );
                  onRunId?.(res.run_id);
                } else {
                  setActionMsg(ui.run.followupQueued);
                }
              }
            } catch (e) {
              setActionMsg(e instanceof Error ? e.message : String(e));
              throw e;
            }
          }}
        />
      </div>
    </div>
  );
}
