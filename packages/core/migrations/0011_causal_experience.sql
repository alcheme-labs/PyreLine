CREATE TABLE causal_experience (
  experience_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  scope_ref TEXT NOT NULL,
  state_digest TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  confidence REAL NOT NULL,
  confirmed INTEGER NOT NULL,
  source_run_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_causal_scope ON causal_experience(scope, scope_ref, confirmed);
CREATE UNIQUE INDEX idx_causal_hash ON causal_experience(scope, scope_ref, content_hash);
