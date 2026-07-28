CREATE TABLE project (
  project_id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL,
  name TEXT NOT NULL,
  max_task_depth INTEGER NOT NULL DEFAULT 3,
  created_at INTEGER NOT NULL
);
CREATE TABLE task (
  task_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id),
  parent_task_id TEXT REFERENCES task(task_id),
  depth INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  goal TEXT,
  evidence_contract TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE task_edge (
  edge_id TEXT PRIMARY KEY,
  from_task TEXT NOT NULL REFERENCES task(task_id),
  to_task TEXT NOT NULL REFERENCES task(task_id),
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (from_task, to_task, kind)
);
CREATE TABLE task_event (
  event_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE evidence (
  evidence_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task(task_id),
  requirement_id TEXT NOT NULL,
  evidence_type TEXT NOT NULL,
  content_ref TEXT NOT NULL,
  provenance TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
