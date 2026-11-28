import Database from "better-sqlite3";

export function initDatabase(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      task_id                   TEXT PRIMARY KEY,
      trace_id                  TEXT NOT NULL,
      idempotency_key           TEXT,
      project_id                TEXT NOT NULL,
      mission_id                TEXT,
      parent_task_id            TEXT,
      objective                 TEXT NOT NULL,
      instructions              TEXT NOT NULL,
      source_references         TEXT,
      constraints               TEXT,
      acceptance_criteria       TEXT,
      required_deliverables     TEXT,
      execution_mode            TEXT NOT NULL DEFAULT 'mock',
      timeout                   INTEGER NOT NULL DEFAULT 300,
      retry_limit               INTEGER NOT NULL DEFAULT 0,
      retry_count               INTEGER NOT NULL DEFAULT 0,
      budget_usd                REAL,
      status                    TEXT NOT NULL DEFAULT 'CREATED',
      executor                  TEXT,
      summary                   TEXT,
      result                    TEXT,
      artifacts                 TEXT,
      errors                    TEXT,
      warnings                  TEXT,
      usage_input_tokens        INTEGER,
      usage_output_tokens       INTEGER,
      usage_cache_creation_tokens INTEGER,
      usage_cache_read_tokens   INTEGER,
      usage_cost_usd            REAL,
      usage_duration_ms         INTEGER,
      created_at                TEXT NOT NULL,
      updated_at                TEXT NOT NULL,
      started_at                TEXT,
      completed_at              TEXT,
      cancelled_at              TEXT,
      cancel_reason             TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_project     ON tasks (project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_status      ON tasks (status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idempotency ON tasks (idempotency_key, project_id);

    CREATE TABLE IF NOT EXISTS task_logs (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id   TEXT NOT NULL REFERENCES tasks (task_id),
      level     TEXT NOT NULL DEFAULT 'info',
      message   TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_task ON task_logs (task_id);

    CREATE TABLE IF NOT EXISTS state_transitions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     TEXT NOT NULL REFERENCES tasks (task_id),
      from_status TEXT,
      to_status   TEXT NOT NULL,
      reason      TEXT,
      timestamp   TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_transitions_task ON state_transitions (task_id);

    CREATE TABLE IF NOT EXISTS artifacts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id       TEXT NOT NULL REFERENCES tasks (task_id),
      project_id    TEXT NOT NULL,
      filename      TEXT NOT NULL,
      path          TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      size_bytes    INTEGER NOT NULL,
      content_type  TEXT NOT NULL DEFAULT 'application/octet-stream',
      registered_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_artifacts_task    ON artifacts (task_id);
    CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts (project_id);

    CREATE TABLE IF NOT EXISTS projects (
      project_id  TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      owner       TEXT NOT NULL DEFAULT 'local',
      created_at  TEXT NOT NULL,
      active      INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS progress_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(task_id),
      parent_task_id TEXT,
      event_type TEXT NOT NULL,
      detail TEXT,
      timestamp TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_progress_task ON progress_events(task_id);
    CREATE INDEX IF NOT EXISTS idx_progress_parent ON progress_events(parent_task_id);

    CREATE TABLE IF NOT EXISTS nodes (
      node_id TEXT PRIMARY KEY,
      machine_name TEXT NOT NULL,
      os TEXT,
      arch TEXT,
      claude_available INTEGER DEFAULT 0,
      claude_version TEXT,
      hermes_available INTEGER DEFAULT 0,
      workspace_path TEXT,
      status TEXT NOT NULL DEFAULT 'OFFLINE',
      last_heartbeat TEXT,
      active_task_ids TEXT,
      registered_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS development_ownership (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      released_at TEXT
    );
  `);

  // Add risk_classification column if missing (migration-safe)
  const cols = db.pragma("table_info(tasks)") as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "risk_classification")) {
    db.exec("ALTER TABLE tasks ADD COLUMN risk_classification TEXT NOT NULL DEFAULT 'low'");
  }
  if (!cols.some((c) => c.name === "request_fingerprint")) {
    db.exec("ALTER TABLE tasks ADD COLUMN request_fingerprint TEXT");
  }
  if (!cols.some((c) => c.name === "protocol_version")) {
    db.exec("ALTER TABLE tasks ADD COLUMN protocol_version TEXT NOT NULL DEFAULT '1.0'");
  }
  if (!cols.some((c) => c.name === "delegation_depth")) {
    db.exec("ALTER TABLE tasks ADD COLUMN delegation_depth INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "node_id")) {
    db.exec("ALTER TABLE tasks ADD COLUMN node_id TEXT");
  }
}
