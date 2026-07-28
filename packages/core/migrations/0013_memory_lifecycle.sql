-- Causal lesson + memory lifecycle (bypass; no frozen schema change)

ALTER TABLE causal_experience ADD COLUMN policy TEXT NOT NULL DEFAULT 'avoid';
ALTER TABLE causal_experience ADD COLUMN because TEXT NOT NULL DEFAULT '';
ALTER TABLE causal_experience ADD COLUMN signatures_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE causal_experience ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE causal_experience ADD COLUMN last_hit_at INTEGER;
ALTER TABLE causal_experience ADD COLUMN harm_score REAL NOT NULL DEFAULT 0.5;
ALTER TABLE causal_experience ADD COLUMN heat REAL NOT NULL DEFAULT 0;
ALTER TABLE causal_experience ADD COLUMN tier TEXT NOT NULL DEFAULT 'short';
ALTER TABLE causal_experience ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE episode ADD COLUMN harm_score REAL NOT NULL DEFAULT 0.5;
ALTER TABLE episode ADD COLUMN heat REAL NOT NULL DEFAULT 0;
ALTER TABLE episode ADD COLUMN tier TEXT NOT NULL DEFAULT 'short';
ALTER TABLE episode ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE episode ADD COLUMN last_recalled_at INTEGER;

CREATE TABLE IF NOT EXISTS memory_text_backup (
  backup_id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  task_id TEXT,
  body TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_backup_task ON memory_text_backup(task_id, created_at);

CREATE TABLE IF NOT EXISTS memory_cleanup_reminder (
  reminder_id TEXT PRIMARY KEY,
  task_id TEXT,
  backup_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_reminder_open
  ON memory_cleanup_reminder(dismissed, created_at);

CREATE TABLE IF NOT EXISTS memory_eval_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor_kind TEXT NOT NULL DEFAULT 'episode',
  cursor_id TEXT,
  last_run_at INTEGER,
  deferred_reason TEXT,
  processed_in_cycle INTEGER NOT NULL DEFAULT 0,
  cycle_started_at INTEGER
);
INSERT OR IGNORE INTO memory_eval_cursor (id, cursor_kind) VALUES (1, 'episode');
