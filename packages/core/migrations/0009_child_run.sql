CREATE TABLE child_invocation (
  invocation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  source_key TEXT NOT NULL,
  parent_run_id TEXT NOT NULL,
  parent_node_id TEXT NOT NULL,
  parent_execution_id TEXT NOT NULL,
  preallocated_child_run_id TEXT NOT NULL,
  child_lineage_id TEXT NOT NULL,
  child_owner_run_id TEXT NOT NULL,
  child_agent_package_ref TEXT NOT NULL,
  normalized_handoff_draft_ref TEXT NOT NULL,
  reserved_budget TEXT NOT NULL,
  reserved_slot INTEGER NOT NULL,
  lineage_epoch INTEGER NOT NULL,
  fencing_token TEXT NOT NULL,
  child_effect_fence_epoch INTEGER NOT NULL,
  invocation_settlement_token_ref TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_child_prealloc ON child_invocation(preallocated_child_run_id);

CREATE TABLE child_result (
  invocation_id TEXT PRIMARY KEY REFERENCES child_invocation(invocation_id),
  child_run_id TEXT NOT NULL,
  child_lineage_owner_run_id TEXT NOT NULL,
  terminal_status TEXT NOT NULL,
  result_envelope_ref TEXT NOT NULL,
  usage_settlement TEXT NOT NULL,
  parent_delivery_status TEXT NOT NULL,
  result_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE child_credential_issuance (
  issuance_id TEXT PRIMARY KEY,
  child_run_id TEXT NOT NULL,
  intent_json TEXT NOT NULL,
  receipt_json TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE child_budget_reservation (
  parent_run_id TEXT NOT NULL,
  invocation_id TEXT PRIMARY KEY,
  reserved_json TEXT NOT NULL,
  slot INTEGER NOT NULL,
  released INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE child_handoff_draft (
  draft_ref TEXT PRIMARY KEY,
  draft_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE child_settlement_token (
  token_ref TEXT PRIMARY KEY,
  invocation_id TEXT NOT NULL,
  allowed_ops TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
