CREATE TABLE agent_package (
  package_id TEXT NOT NULL,
  package_version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  contract_json TEXT NOT NULL,
  loopspec_json TEXT NOT NULL,
  system_prompt_ref TEXT NOT NULL,
  validation_report_json TEXT NOT NULL,
  test_report_json TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  published_by TEXT NOT NULL,
  registry_revision INTEGER NOT NULL,
  PRIMARY KEY (package_id, package_version)
);
CREATE UNIQUE INDEX idx_pkg_hash ON agent_package(package_id, content_hash);
CREATE TABLE agent_package_draft (
  draft_id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  loopspec_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (package_id, draft_version)
);
