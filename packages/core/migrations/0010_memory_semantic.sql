CREATE TABLE memory_semantic (
  semantic_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  task_id TEXT,
  statement TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL,
  origin_type TEXT NOT NULL,
  origin_ref TEXT NOT NULL,
  goal_spine_version INTEGER,
  provenance TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE memory_edge (
  edge_id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  from_kind TEXT NOT NULL,
  to_id TEXT NOT NULL,
  to_kind TEXT NOT NULL,
  rel TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE memory_evidence (
  evidence_id TEXT PRIMARY KEY,
  semantic_id TEXT NOT NULL REFERENCES memory_semantic(semantic_id),
  origin_type TEXT NOT NULL,
  origin_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE memory_embedding (
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,
  model_ref TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (subject_kind, subject_id)
);
CREATE TABLE memory_consolidation_candidate (
  candidate_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  episode_ids TEXT NOT NULL,
  proposed_statement TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL,
  semantic_id TEXT,
  decided_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_memory_semantic_scope ON memory_semantic(scope, task_id, status);
CREATE INDEX idx_memory_edge_to ON memory_edge(to_id, to_kind, rel);
CREATE INDEX idx_memory_edge_from ON memory_edge(from_id, from_kind, rel);
