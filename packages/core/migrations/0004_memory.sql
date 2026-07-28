CREATE TABLE goal_spine_projection (
  task_id TEXT NOT NULL, version INTEGER NOT NULL,
  body TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, version)
);
CREATE TABLE episode (
  episode_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL, task_id TEXT, run_id TEXT,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL, detail_ref TEXT,
  salience REAL NOT NULL, goal_relevance REAL NOT NULL,
  goal_spine_version INTEGER NOT NULL,
  provenance TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_episode_scope ON episode(scope, task_id, created_at);
