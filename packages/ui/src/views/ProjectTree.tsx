import { useEffect, useState } from "react";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage } from "../i18n/messages";

export type TaskRow = {
  task_id: string;
  title: string;
  status: string;
  depth: number;
  parent_task_id: string | null;
  project_id?: string;
};

export type ProjectRow = {
  project_id: string;
  name: string;
  root_path: string;
};

const TASK_PREVIEW = 5;

/** Parent-before-children order for flat list with depth indent. */
function orderProjectTasks(tasks: TaskRow[]): TaskRow[] {
  const byParent = new Map<string | null, TaskRow[]>();
  for (const t of tasks) {
    const key = t.parent_task_id;
    const list = byParent.get(key) ?? [];
    list.push(t);
    byParent.set(key, list);
  }
  const out: TaskRow[] = [];
  const walk = (parentId: string | null) => {
    for (const t of byParent.get(parentId) ?? []) {
      out.push(t);
      walk(t.task_id);
    }
  };
  walk(null);
  // Orphans (parent missing from this project list)
  if (out.length < tasks.length) {
    const seen = new Set(out.map((t) => t.task_id));
    for (const t of tasks) {
      if (!seen.has(t.task_id)) out.push(t);
    }
  }
  return out;
}

export function ProjectTree(props: {
  projects: ProjectRow[];
  selectedProjectId: string | null;
  onSelectProject(projectId: string): void;
  tasks: TaskRow[];
  selectedTaskId: string | null;
  onSelectTask(task: TaskRow): void;
  onNewTask(projectId: string): void;
  composingTaskFor: string | null;
  taskDraft: string;
  onTaskDraftChange(v: string): void;
  onSubmitTask(projectId: string): void;
  onCancelTaskCompose(): void;
}) {
  const { ui } = useI18n();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!props.selectedProjectId) return;
    setExpanded((prev) => {
      if (prev.has(props.selectedProjectId!)) return prev;
      const next = new Set(prev);
      next.add(props.selectedProjectId!);
      return next;
    });
  }, [props.selectedProjectId]);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="nav-projects">
      <header className="nav-projects-head">
        <h2>{ui.project.currentWorkspace}</h2>
      </header>

      {props.projects.length === 0 ? (
        <div className="nav-empty">
          <p>{ui.project.loadingWorkspace}</p>
        </div>
      ) : (
        <ul className="nav-project-list">
          {props.projects.map((p) => {
            const open = expanded.has(p.project_id);
            const projectTasks = orderProjectTasks(
              props.tasks.filter((t) => t.project_id === p.project_id),
            );
            const selectedInProject = projectTasks.some(
              (t) => t.task_id === props.selectedTaskId,
            );
            // Always show full tree when a nested/aux task is selected or user expanded.
            const all =
              showAll[p.project_id] ||
              selectedInProject ||
              projectTasks.some((t) => t.depth > 0);
            const visible = all
              ? projectTasks
              : projectTasks.slice(0, TASK_PREVIEW);
            const hidden = projectTasks.length - visible.length;
            const activeProj = props.selectedProjectId === p.project_id;

            return (
              <li key={p.project_id} className="nav-project">
                <div
                  className={`nav-project-row ${activeProj ? "active" : ""}`}
                >
                  <button
                    type="button"
                    className="nav-project-main"
                    title={p.root_path}
                    onClick={() => {
                      props.onSelectProject(p.project_id);
                      if (activeProj && open) toggle(p.project_id);
                      else if (!open) toggle(p.project_id);
                    }}
                  >
                    <span className="nav-folder-ico" aria-hidden>
                      <FolderGlyph open={open} />
                    </span>
                    <span className="nav-project-name">{p.name}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn ghost nav-add-task"
                    aria-label={ui.project.newTask}
                    title={ui.project.newTask}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!open) toggle(p.project_id);
                      props.onSelectProject(p.project_id);
                      props.onNewTask(p.project_id);
                    }}
                  >
                    +
                  </button>
                </div>

                {open && (
                  <ul className="nav-task-list">
                    {visible.map((t) => (
                      <li key={t.task_id}>
                        <button
                          type="button"
                          className={`nav-task-item ${props.selectedTaskId === t.task_id ? "selected" : ""}`}
                          style={{ paddingLeft: 8 + t.depth * 12 }}
                          onClick={() => props.onSelectTask(t)}
                          title={
                            t.depth > 0
                              ? formatMessage(ui.project.auxLedgerDepth, {
                                  depth: t.depth,
                                })
                              : t.title
                          }
                        >
                          <span className="nav-task-title">
                            {t.depth > 0 ? "↳ " : ""}
                            {t.title}
                          </span>
                        </button>
                      </li>
                    ))}
                    {hidden > 0 && (
                      <li>
                        <button
                          type="button"
                          className="nav-expand-more"
                          onClick={() =>
                            setShowAll((s) => ({
                              ...s,
                              [p.project_id]: true,
                            }))
                          }
                        >
                          {formatMessage(ui.project.showMore, { count: hidden })}
                        </button>
                      </li>
                    )}
                    {props.composingTaskFor === p.project_id && (
                      <li className="nav-task-compose">
                        <input
                          autoFocus
                          value={props.taskDraft}
                          placeholder={ui.project.taskPlaceholder}
                          onChange={(e) =>
                            props.onTaskDraftChange(e.target.value)
                          }
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229)
                              return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              props.onSubmitTask(p.project_id);
                            }
                            if (e.key === "Escape") {
                              props.onCancelTaskCompose();
                            }
                          }}
                        />
                      </li>
                    )}
                    {projectTasks.length === 0 &&
                      props.composingTaskFor !== p.project_id && (
                        <li className="nav-task-empty">{ui.project.noTasks}</li>
                      )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function FolderGlyph({ open }: { open: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      {open ? (
        <path
          d="M3 8.5A2.5 2.5 0 0 1 5.5 6H9l1.2 1.5H18.5A2.5 2.5 0 0 1 21 10v7.5A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5V8.5Z"
          fill="currentColor"
          opacity="0.18"
        />
      ) : null}
      <path
        d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}
