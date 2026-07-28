CREATE TABLE run_event (
  event_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT, execution_id TEXT,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_event_run ON run_event(run_id, event_id);

CREATE TABLE run_state (
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, path)
);

CREATE TABLE run_meta (
  run_id TEXT PRIMARY KEY,
  lineage_id TEXT NOT NULL,
  status TEXT NOT NULL,
  run_contract TEXT NOT NULL,
  execution_plan TEXT NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 0,
  successor_of TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE TABLE lineage_control (
  lineage_id TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL,
  owner_run_id TEXT NOT NULL,
  lease_expires_at INTEGER,
  fencing_token TEXT NOT NULL
);

CREATE TABLE data_envelope (
  envelope_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE execution_settlement (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL, node_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  settled_at INTEGER NOT NULL
);

CREATE TABLE effect_journal (
  effect_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  tool_call_index INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  target TEXT NOT NULL,
  lineage_epoch INTEGER NOT NULL,
  fencing_token TEXT NOT NULL,
  owner_worker_id TEXT, lease_expires_at INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  receipt TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE TABLE outbox (
  outbox_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at INTEGER NOT NULL, consumed_at INTEGER
);

CREATE TABLE approval (
  approval_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pending',
  consumed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, decided_at INTEGER
);

CREATE TABLE checkpoint (
  checkpoint_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  last_event_id TEXT NOT NULL,
  state_version INTEGER NOT NULL,
  git_snapshot_ref TEXT,
  created_at INTEGER NOT NULL
);
