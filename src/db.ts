import Database from "better-sqlite3";

export function initDatabase(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      task_id                   TEXT PRIMARY KEY,
      trace_id                  TEXT NOT NULL,
      idempotency_key           TEXT UNIQUE,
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
    CREATE INDEX IF NOT EXISTS idx_tasks_idempotency ON tasks (idempotency_key);

    CREATE TABLE IF NOT EXISTS task_logs (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id   TEXT NOT NULL REFERENCES tasks (task_id),
      level     TEXT NOT NULL DEFAULT 'info',
      message   TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_task ON task_logs (task_id);
  `);
}
