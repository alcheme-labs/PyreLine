import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { api, useRunEvents, type ModelHandle } from "./api";
import { Workbench } from "./layout/Workbench";
import { ProjectTree, type TaskRow } from "./views/ProjectTree";
import { EndpointsSettings } from "./views/EndpointsSettings";
import { AgentRegistry } from "./views/AgentRegistry";
import { RunView } from "./views/RunView";
import { Inspector } from "./views/Inspector";
import {
  LedgerTimeline,
  TimelineEventDetail,
  type TimelineEvent,
} from "./views/LedgerTimeline";
import { useI18n } from "./i18n/I18nContext";
import { formatMessage } from "./i18n/messages";
import { LanguageSwitch } from "./components/LanguageSwitch";
import "./app.css";

const CanvasView = lazy(async () => ({
  default: (await import("./views/CanvasView")).CanvasView,
}));

const DEFAULT_MODEL: ModelHandle = {
  endpoint_id: "openrouter",
  model_id: "qwen/qwen3.6-flash",
};

const MODEL_STORAGE_KEY = "xinhuo.model";

function loadStoredModel(): ModelHandle {
  try {
    const raw = localStorage.getItem(MODEL_STORAGE_KEY);
    if (!raw) return DEFAULT_MODEL;
    const parsed = JSON.parse(raw) as Partial<ModelHandle>;
    if (
      typeof parsed.endpoint_id === "string" &&
      parsed.endpoint_id &&
      typeof parsed.model_id === "string" &&
      parsed.model_id
    ) {
      return {
        endpoint_id: parsed.endpoint_id,
        model_id: parsed.model_id,
      };
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_MODEL;
}

type ProjectRow = {
  project_id: string;
  name: string;
  root_path: string;
};

function Collapsible({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`left-collapse ${open ? "open" : ""}`}>
      <button
        type="button"
        className="left-collapse-head"
        onClick={() => setOpen((v) => !v)}
      >
        <span>{open ? "▾" : "▸"}</span> {title}
      </button>
      {/* Keep mounted when collapsed so fetch/state is not cancelled/lost. */}
      <div
        className="left-collapse-body"
        hidden={!open}
        aria-hidden={!open}
      >
        {children}
      </div>
    </section>
  );
}

export default function App() {
  const { ui } = useI18n();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [mainView, setMainView] = useState<"run" | "canvas" | "ledger">(
    "run",
  );
  const [timelineEvent, setTimelineEvent] = useState<TimelineEvent | null>(
    null,
  );
  const [ledgerFocusTaskId, setLedgerFocusTaskId] = useState<string | null>(
    null,
  );
  const [model, setModel] = useState<ModelHandle>(loadStoredModel);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const selectModel = (next: ModelHandle) => {
    setModel(next);
    try {
      localStorage.setItem(MODEL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const [bootError, setBootError] = useState<string | null>(null);
  const [endpointsOpen, setEndpointsOpen] = useState(false);
  const [endpointsEpoch, setEndpointsEpoch] = useState(0);
  const [packagesEpoch, setPackagesEpoch] = useState(0);
  const [runtimeEpoch, setRuntimeEpoch] = useState(0);
  const [composingTaskFor, setComposingTaskFor] = useState<string | null>(
    null,
  );
  const [taskDraft, setTaskDraft] = useState("");
  const { events, error: streamError, connected } = useRunEvents(runId);

  const refreshProjects = async () => {
    const list = await api.listProjects();
    setProjects(list);
    return list;
  };

  const refreshAllTasks = async (list: ProjectRow[]) => {
    if (list.length === 0) {
      setTasks([]);
      return;
    }
    const chunks = await Promise.all(
      list.map(async (p) => {
        const rows = await api.listTasks(p.project_id).catch(() => []);
        return rows.map((t) => ({ ...t, project_id: t.project_id ?? p.project_id }));
      }),
    );
    setTasks(chunks.flat());
  };

  useEffect(() => {
    const boot = async () => {
      const list = await refreshProjects();
      if (list.length === 0) {
        setProjectId(null);
        setTasks([]);
        return;
      }
      const stored = localStorage.getItem("xinhuo.project_id");
      const pick =
        list.find((p) => p.project_id === stored)?.project_id ??
        list[0]!.project_id;
      setProjectId(pick);
      localStorage.setItem("xinhuo.project_id", pick);
      await refreshAllTasks(list);
    };
    void boot().catch((e) =>
      setBootError(e instanceof Error ? e.message : String(e)),
    );
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      void refreshProjects()
        .then((list) => refreshAllTasks(list))
        .catch(() => undefined);
    }, 4000);
    return () => clearInterval(id);
  }, [projectId]);

  const selectProject = async (pid: string) => {
    setProjectId(pid);
    localStorage.setItem("xinhuo.project_id", pid);
  };

  const selectTask = async (t: TaskRow) => {
    if (t.project_id) {
      setProjectId(t.project_id);
      localStorage.setItem("xinhuo.project_id", t.project_id);
    }
    setTaskId(t.task_id);
    setLedgerFocusTaskId(t.task_id);
    setNodeId(null);
    setMainView("run");
    setComposingTaskFor(null);
    try {
      const latest = await api.latestRun(t.task_id).catch(() => null);
      setRunId(latest?.run_id ?? null);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
    }
  };

  const createTask = async (pid: string) => {
    const name = taskDraft.trim();
    if (!name) return;
    try {
      setBootError(null);
      const t = await api.createTask({ project_id: pid, title: name });
      setTaskDraft("");
      setComposingTaskFor(null);
      setTaskId(t.task_id);
      setLedgerFocusTaskId(t.task_id);
      setRunId(null);
      setProjectId(pid);
      localStorage.setItem("xinhuo.project_id", pid);
      setMainView("run");
      await refreshAllTasks(await refreshProjects());
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
    }
  };

  const taskTitle =
    tasks.find((t) => t.task_id === taskId)?.title ?? null;
  const draft = taskId ? (drafts[taskId] ?? "") : "";
  const activeProject = projects.find((p) => p.project_id === projectId);

  return (
    <>
      <Workbench
        left={
          <div className="left-stack nav-left">
            <div className="brand compact">
              <p className="brand-mark">{ui.app.brandMark}</p>
              <h1>{ui.app.productName}</h1>
              <div className="brand-actions">
                <LanguageSwitch />
                <button
                  type="button"
                  className="brand-settings"
                  onClick={() => setEndpointsOpen(true)}
                >
                  {ui.app.configureEndpoints}
                </button>
              </div>
            </div>
            {bootError && <div className="msg-warn">{bootError}</div>}
            <ProjectTree
              projects={projects}
              selectedProjectId={projectId}
              onSelectProject={(id) => void selectProject(id)}
              tasks={tasks}
              selectedTaskId={
                mainView === "ledger" ? ledgerFocusTaskId : taskId
              }
              onSelectTask={(t) => {
                if (mainView === "ledger") {
                  setLedgerFocusTaskId(t.task_id);
                  if (t.project_id) {
                    setProjectId(t.project_id);
                    localStorage.setItem("xinhuo.project_id", t.project_id);
                  }
                  setTimelineEvent(null);
                  return;
                }
                void selectTask(t);
              }}
              onNewTask={(pid) => {
                setComposingTaskFor(pid);
                setTaskDraft("");
              }}
              composingTaskFor={composingTaskFor}
              taskDraft={taskDraft}
              onTaskDraftChange={setTaskDraft}
              onSubmitTask={(pid) => void createTask(pid)}
              onCancelTaskCompose={() => {
                setComposingTaskFor(null);
                setTaskDraft("");
              }}
            />
            <Collapsible title={ui.app.agentPackages}>
              <AgentRegistry
                taskId={taskId}
                refreshEpoch={packagesEpoch}
                onSetCore={() => setRuntimeEpoch((n) => n + 1)}
              />
            </Collapsible>
          </div>
        }
        main={
          <div className="main-stack">
            <div className="main-tabs">
              <button
                type="button"
                className={mainView === "run" ? "active" : ""}
                onClick={() => setMainView("run")}
              >
                {ui.app.run}
              </button>
              <button
                type="button"
                className={mainView === "canvas" ? "active" : ""}
                onClick={() => setMainView("canvas")}
              >
                {ui.app.canvas}
              </button>
              <button
                type="button"
                className={mainView === "ledger" ? "active" : ""}
                onClick={() => {
                  setMainView("ledger");
                  setLedgerFocusTaskId((f) => f ?? taskId);
                }}
              >
                {ui.app.ledger}
              </button>
            </div>
            {mainView === "run" ? (
              <>
                {!taskId && activeProject && (
                  <div className="run-hero">
                    <h2>
                      {formatMessage(ui.app.heroTitle, {
                        project: activeProject.name,
                      })}
                    </h2>
                    <p className="muted">{activeProject.root_path}</p>
                    <p className="run-hero-hint">
                      {ui.app.heroHint}
                    </p>
                  </div>
                )}
                <RunView
                  runId={runId}
                  taskId={taskId}
                  taskTitle={taskTitle}
                  projectName={activeProject?.name ?? null}
                  events={events}
                  connected={connected}
                  streamError={streamError}
                  onRunId={setRunId}
                  selectedNodeId={nodeId}
                  onSelectNode={setNodeId}
                  draft={draft}
                  onDraftChange={(text) => {
                    if (!taskId) return;
                    setDrafts((d) => ({ ...d, [taskId]: text }));
                  }}
                  model={model}
                  onModelChange={selectModel}
                  endpointsEpoch={endpointsEpoch}
                  packagesEpoch={packagesEpoch}
                  runtimeEpoch={runtimeEpoch}
                  onConfigureEndpoints={() => setEndpointsOpen(true)}
                  onStartWithMessage={async (message) => {
                    if (!taskId) return;
                    const { run_id } = await api.startRun(taskId, model, {
                      objective: message,
                    });
                    setRunId(run_id);
                    void refreshProjects().then((list) =>
                      refreshAllTasks(list),
                    );
                  }}
                />
              </>
            ) : mainView === "canvas" ? (
              <Suspense fallback={<div className="view-loading">{ui.app.loadingCanvas}</div>}>
                <CanvasView
                  endpointsEpoch={endpointsEpoch}
                  onConfigureEndpoints={() => setEndpointsOpen(true)}
                  onPackagePublished={() => setPackagesEpoch((n) => n + 1)}
                />
              </Suspense>
            ) : (
              <LedgerTimeline
                focusTaskId={ledgerFocusTaskId}
                selectedEventId={timelineEvent?.event_id ?? null}
                onSelectEvent={setTimelineEvent}
                onFocusTask={(id) => {
                  setLedgerFocusTaskId(id);
                  setTimelineEvent(null);
                }}
                onAuxCreated={() => {
                  void refreshProjects().then((list) => refreshAllTasks(list));
                }}
                onRunHere={(id) => {
                  setTaskId(id);
                  setLedgerFocusTaskId(id);
                  setMainView("run");
                  void api
                    .latestRun(id)
                    .then((r) => setRunId(r.run_id))
                    .catch(() => setRunId(null));
                }}
                onOpenRun={(id) => {
                  setRunId(id);
                  setMainView("run");
                  void api.getRun(id).then((r) => {
                    if (r.meta.task_id) setTaskId(r.meta.task_id);
                  });
                }}
              />
            )}
          </div>
        }
        right={
          mainView === "ledger" ? (
            <TimelineEventDetail
              event={timelineEvent}
              onOpenRun={(id) => {
                setRunId(id);
                setMainView("run");
                void api.getRun(id).then((r) => {
                  if (r.meta.task_id) setTaskId(r.meta.task_id);
                });
              }}
            />
          ) : mainView === "canvas" ? (
            <Inspector
              runId={runId}
              events={events}
              taskId={taskId}
              nodeId={nodeId}
              canvasMode
            />
          ) : (
            <Inspector
              runId={runId}
              events={events}
              taskId={taskId}
              nodeId={nodeId}
            />
          )
        }
      />
      <EndpointsSettings
        open={endpointsOpen}
        onClose={() => setEndpointsOpen(false)}
        onSaved={() => setEndpointsEpoch((n) => n + 1)}
      />
    </>
  );
}
