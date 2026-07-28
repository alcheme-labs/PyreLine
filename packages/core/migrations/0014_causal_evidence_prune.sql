-- Causal lesson evidence + LLM prune candidates
ALTER TABLE causal_experience ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '{"episode_ids":[],"edge_ids":[]}';

CREATE TABLE IF NOT EXISTS memory_prune_candidate (
  candidate_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_ids_json TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prune_status ON memory_prune_candidate(status, kind);
