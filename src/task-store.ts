import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import { TaskStatus } from "./schemas.js";

export interface CreateTaskInput {
  project_id: string;
  mission_id?: string;
  parent_task_id?: string;
  trace_id?: string;
  objective: string;
  instructions: string;
  idempotency_key?: string;
  source_references?: string[];
  constraints?: string[];
  acceptance_criteria?: string[];
  required_deliverables?: string[];
  execution_mode?: string;
  timeout?: number;
  retry_limit?: number;
  budget_usd?: number;
  risk_classification?: string;
  protocol_version?: string;
  delegation_depth?: number;
  node_id?: string;
}

export interface TaskRow {
  task_id: string;
  trace_id: string;
  idempotency_key: string | null;
  project_id: string;
  mission_id: string | null;
  parent_task_id: string | null;
  objective: string;
  instructions: string;
  source_references: string | null;
  constraints: string | null;
  acceptance_criteria: string | null;
  required_deliverables: string | null;
  execution_mode: string;
  timeout: number;
  retry_limit: number;
  retry_count: number;
  budget_usd: number | null;
  risk_classification: string;
  status: string;
  executor: string | null;
  summary: string | null;
  result: string | null;
  artifacts: string | null;
  errors: string | null;
  warnings: string | null;
  usage_input_tokens: number | null;
  usage_output_tokens: number | null;
  usage_cache_creation_tokens: number | null;
  usage_cache_read_tokens: number | null;
  usage_cost_usd: number | null;
  usage_duration_ms: number | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  protocol_version: string;
  request_fingerprint: string | null;
  delegation_depth: number;
  node_id: string | null;
}

export interface LogEntry {
  id: number;
  task_id: string;
  level: string;
  message: string;
  timestamp: string;
}

export interface ArtifactRow {
  id: number;
  task_id: string;
  project_id: string;
  filename: string;
  path: string;
  sha256: string;
  size_bytes: number;
  content_type: string;
  registered_at: string;
}

export interface ProgressEvent {
  id: number;
  task_id: string;
  parent_task_id: string | null;
  event_type: string;
  detail: string | null;
  timestamp: string;
}

export interface StateTransitionRow {
  id: number;
  task_id: string;
  from_status: string | null;
  to_status: string;
  reason: string | null;
  timestamp: string;
}

export interface CreateTaskResult {
  task: TaskRow;
  created: boolean;
}

const TERMINAL_STATUSES: Set<string> = new Set([
  TaskStatus.ACCEPTED,
  TaskStatus.FAILED,
  TaskStatus.CANCELLED,
  TaskStatus.INTERRUPTED,
  TaskStatus.EXECUTION_COMPLETED,
]);

export class TaskStore {
  readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  private computeFingerprint(input: CreateTaskInput): string {
    const canonical = JSON.stringify({
      project_id: input.project_id,
      mission_id: input.mission_id ?? null,
      parent_task_id: input.parent_task_id ?? null,
      objective: input.objective,
      instructions: input.instructions,
      source_references: input.source_references ?? null,
      constraints: input.constraints ?? null,
      acceptance_criteria: input.acceptance_criteria ?? null,
      required_deliverables: input.required_deliverables ?? null,
      execution_mode: input.execution_mode ?? "mock",
      timeout: input.timeout ?? 300,
      retry_limit: input.retry_limit ?? 0,
      budget_usd: input.budget_usd ?? null,
      risk_classification: input.risk_classification ?? "low",
      protocol_version: input.protocol_version ?? "1.0",
      delegation_depth: input.delegation_depth ?? 0,
    });
    return createHash("sha256").update(canonical).digest("hex");
  }

  createTask(input: CreateTaskInput): CreateTaskResult {
    // Check idempotency key — project-scoped
    if (input.idempotency_key) {
      const existing = this.db
        .prepare<[string, string], TaskRow>(
          "SELECT * FROM tasks WHERE idempotency_key = ? AND project_id = ?"
        )
        .get(input.idempotency_key, input.project_id);
      if (existing) {
        const newFingerprint = this.computeFingerprint(input);
        if (existing.request_fingerprint && existing.request_fingerprint !== newFingerprint) {
          throw new Error(
            `Idempotency key conflict: key "${input.idempotency_key}" exists with different request parameters`
          );
        }
        return { task: existing, created: false };
      }
    }

    const now = new Date().toISOString();
    const task_id = `task-${uuidv4()}`;
    const trace_id = input.trace_id ?? `trace-${uuidv4()}`;

    const row = {
      task_id,
      trace_id,
      idempotency_key: input.idempotency_key ?? null,
      project_id: input.project_id,
      mission_id: input.mission_id ?? null,
      parent_task_id: input.parent_task_id ?? null,
      objective: input.objective,
      instructions: input.instructions,
      source_references: input.source_references ? JSON.stringify(input.source_references) : null,
      constraints: input.constraints ? JSON.stringify(input.constraints) : null,
      acceptance_criteria: input.acceptance_criteria
        ? JSON.stringify(input.acceptance_criteria)
        : null,
      required_deliverables: input.required_deliverables
        ? JSON.stringify(input.required_deliverables)
        : null,
      execution_mode: input.execution_mode ?? "mock",
      timeout: input.timeout ?? 300,
      retry_limit: input.retry_limit ?? 0,
      retry_count: 0,
      budget_usd: input.budget_usd ?? null,
      risk_classification: input.risk_classification ?? "low",
      protocol_version: input.protocol_version ?? "1.0",
      delegation_depth: input.delegation_depth ?? 0,
      node_id: input.node_id ?? null,
      request_fingerprint: this.computeFingerprint(input),
      status: TaskStatus.CREATED,
      created_at: now,
      updated_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO tasks (
          task_id, trace_id, idempotency_key, project_id, mission_id, parent_task_id,
          objective, instructions, source_references, constraints, acceptance_criteria,
          required_deliverables, execution_mode, timeout, retry_limit, retry_count,
          budget_usd, risk_classification, protocol_version, delegation_depth, node_id, request_fingerprint,
          status, created_at, updated_at
        ) VALUES (
          @task_id, @trace_id, @idempotency_key, @project_id, @mission_id, @parent_task_id,
          @objective, @instructions, @source_references, @constraints, @acceptance_criteria,
          @required_deliverables, @execution_mode, @timeout, @retry_limit, @retry_count,
          @budget_usd, @risk_classification, @protocol_version, @delegation_depth, @node_id, @request_fingerprint,
          @status, @created_at, @updated_at
        )`
      )
      .run(row);

    const task = this.getTask(task_id) as TaskRow;

    // Record initial state transition
    this.recordTransition(task_id, null, TaskStatus.CREATED, "Task created");

    // Record progress event
    this.recordProgress(task_id, "task_created");

    return { task, created: true };
  }

  getTask(taskId: string): TaskRow | undefined {
    return this.db
      .prepare<[string], TaskRow>("SELECT * FROM tasks WHERE task_id = ?")
      .get(taskId);
  }

  listTasks(projectId: string, limit = 100, offset = 0): TaskRow[] {
    return this.db
      .prepare<[string, number, number], TaskRow>(
        "SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(projectId, limit, offset);
  }

  updateStatus(taskId: string, status: TaskStatus, extra?: Partial<TaskRow>): void {
    const now = new Date().toISOString();

    // Get current status for transition recording
    const current = this.getTask(taskId);
    const fromStatus = current?.status ?? null;

    const setClauses: string[] = ["status = @status", "updated_at = @updated_at"];
    const params: Record<string, unknown> = {
      task_id: taskId,
      status,
      updated_at: now,
    };

    if (status === TaskStatus.RUNNING) {
      setClauses.push("started_at = @started_at");
      params.started_at = now;
    }

    if (TERMINAL_STATUSES.has(status)) {
      setClauses.push("completed_at = @completed_at");
      params.completed_at = now;
    }

    const extraFields: Array<keyof TaskRow> = [
      "executor",
      "summary",
      "result",
      "artifacts",
      "errors",
      "warnings",
      "usage_input_tokens",
      "usage_output_tokens",
      "usage_cache_creation_tokens",
      "usage_cache_read_tokens",
      "usage_cost_usd",
      "usage_duration_ms",
    ];

    if (extra) {
      for (const field of extraFields) {
        if (field in extra) {
          setClauses.push(`${field} = @${field}`);
          params[field] = extra[field] as unknown;
        }
      }
    }

    this.db
      .prepare(`UPDATE tasks SET ${setClauses.join(", ")} WHERE task_id = @task_id`)
      .run(params);

    // Record state transition
    this.recordTransition(taskId, fromStatus, status);
  }

  cancelTask(taskId: string, reason?: string): void {
    const current = this.getTask(taskId);
    const fromStatus = current?.status ?? null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tasks
         SET status = @status, updated_at = @now, cancelled_at = @now, cancel_reason = @reason
         WHERE task_id = @task_id`
      )
      .run({
        status: TaskStatus.CANCELLED,
        now,
        reason: reason ?? null,
        task_id: taskId,
      });

    // Record state transition
    this.recordTransition(taskId, fromStatus, TaskStatus.CANCELLED, reason ?? undefined);
  }

  appendLog(taskId: string, level: string, message: string): void {
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO task_logs (task_id, level, message, timestamp) VALUES (?, ?, ?, ?)"
      )
      .run(taskId, level, message, timestamp);
  }

  getLogs(taskId: string, offset = 0, limit = 1000): LogEntry[] {
    return this.db
      .prepare<[string, number, number], LogEntry>(
        "SELECT * FROM task_logs WHERE task_id = ? ORDER BY id ASC LIMIT ? OFFSET ?"
      )
      .all(taskId, limit, offset);
  }

  getActiveTasks(): TaskRow[] {
    return this.db
      .prepare<[], TaskRow>(
        `SELECT * FROM tasks WHERE status IN ('${TaskStatus.RUNNING}', '${TaskStatus.QUEUED}')`
      )
      .all();
  }

  getTimedOutTasks(): TaskRow[] {
    return this.db
      .prepare<[], TaskRow>(
        `SELECT * FROM tasks
         WHERE status = '${TaskStatus.RUNNING}'
           AND started_at IS NOT NULL
           AND CAST((julianday('now') - julianday(started_at)) * 86400 AS INTEGER) > timeout`
      )
      .all();
  }

  getQueuedTasks(): TaskRow[] {
    return this.db
      .prepare<[], TaskRow>(
        `SELECT * FROM tasks WHERE status = '${TaskStatus.QUEUED}' ORDER BY created_at ASC`
      )
      .all();
  }

  getRunningTasks(): TaskRow[] {
    return this.db
      .prepare<[], TaskRow>(
        `SELECT * FROM tasks WHERE status = '${TaskStatus.RUNNING}'`
      )
      .all();
  }

  recordTransition(
    taskId: string,
    fromStatus: string | null,
    toStatus: string,
    reason?: string
  ): void {
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO state_transitions (task_id, from_status, to_status, reason, timestamp) VALUES (?, ?, ?, ?, ?)"
      )
      .run(taskId, fromStatus, toStatus, reason ?? null, timestamp);
  }

  getTransitions(taskId: string): StateTransitionRow[] {
    return this.db
      .prepare<[string], StateTransitionRow>(
        "SELECT * FROM state_transitions WHERE task_id = ? ORDER BY id ASC"
      )
      .all(taskId);
  }

  /**
   * Atomically claim a task for execution using CAS (compare-and-swap).
   * Returns true if the claim succeeded (task was in expected status and is now RUNNING).
   */
  claimTask(taskId: string, fromStatus: TaskStatus, executor?: string): boolean {
    const now = new Date().toISOString();
    const setClauses = ["status = ?", "updated_at = ?", "started_at = ?"];
    const params: unknown[] = [TaskStatus.RUNNING, now, now];
    if (executor) {
      setClauses.push("executor = ?");
      params.push(executor);
    }
    params.push(taskId, fromStatus);
    const result = this.db.prepare(
      `UPDATE tasks SET ${setClauses.join(", ")} WHERE task_id = ? AND status = ?`
    ).run(...params);
    if (result.changes > 0) {
      this.recordTransition(taskId, fromStatus, TaskStatus.RUNNING, "Atomic claim");
      return true;
    }
    return false;
  }

  /**
   * Get tasks in CREATED or VALIDATED status (for startup reconciliation).
   */
  getPreExecutionTasks(): TaskRow[] {
    return this.db
      .prepare<[], TaskRow>(
        `SELECT * FROM tasks WHERE status IN ('${TaskStatus.CREATED}', '${TaskStatus.VALIDATED}') ORDER BY created_at ASC`
      )
      .all();
  }

  // Artifact methods
  registerArtifact(artifact: {
    task_id: string;
    project_id: string;
    filename: string;
    path: string;
    sha256: string;
    size_bytes: number;
    content_type?: string;
  }): ArtifactRow {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO artifacts (task_id, project_id, filename, path, sha256, size_bytes, content_type, registered_at)
         VALUES (@task_id, @project_id, @filename, @path, @sha256, @size_bytes, @content_type, @registered_at)`
      )
      .run({
        task_id: artifact.task_id,
        project_id: artifact.project_id,
        filename: artifact.filename,
        path: artifact.path,
        sha256: artifact.sha256,
        size_bytes: artifact.size_bytes,
        content_type: artifact.content_type ?? "application/octet-stream",
        registered_at: now,
      });

    return this.db
      .prepare<[string, string, string], ArtifactRow>(
        "SELECT * FROM artifacts WHERE task_id = ? AND project_id = ? AND filename = ? ORDER BY id DESC LIMIT 1"
      )
      .get(artifact.task_id, artifact.project_id, artifact.filename) as ArtifactRow;
  }

  getArtifacts(projectId: string, taskId?: string): ArtifactRow[] {
    if (taskId) {
      return this.db
        .prepare<[string, string], ArtifactRow>(
          "SELECT * FROM artifacts WHERE project_id = ? AND task_id = ? ORDER BY registered_at ASC"
        )
        .all(projectId, taskId);
    }
    return this.db
      .prepare<[string], ArtifactRow>(
        "SELECT * FROM artifacts WHERE project_id = ? ORDER BY registered_at ASC"
      )
      .all(projectId);
  }

  getChildTasks(parentTaskId: string): TaskRow[] {
    return this.db
      .prepare<[string], TaskRow>(
        "SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY created_at ASC"
      )
      .all(parentTaskId);
  }

  getArtifactByPath(projectId: string, artifactPath: string): ArtifactRow | undefined {
    return this.db
      .prepare<[string, string], ArtifactRow>(
        "SELECT * FROM artifacts WHERE project_id = ? AND path = ? LIMIT 1"
      )
      .get(projectId, artifactPath);
  }

  recordProgress(taskId: string, eventType: string, detail?: string): void {
    const task = this.getTask(taskId);
    const parentId = task?.parent_task_id ?? null;
    const timestamp = new Date().toISOString();
    this.db.prepare(
      "INSERT INTO progress_events (task_id, parent_task_id, event_type, detail, timestamp) VALUES (?, ?, ?, ?, ?)"
    ).run(taskId, parentId, eventType, detail ?? null, timestamp);
  }

  getTaskCostSummary(taskId: string): { claude_cost: number; hermes_cost: number; total_cost: number } {
    const task = this.getTask(taskId);
    const claudeCost = task?.usage_cost_usd ?? 0;
    const children = this.getChildTasks(taskId);
    const hermesCost = children.reduce((sum, c) => sum + (c.usage_cost_usd ?? 0), 0);
    return { claude_cost: claudeCost, hermes_cost: hermesCost, total_cost: claudeCost + hermesCost };
  }

  getProgress(taskId: string, includeChildren?: boolean): ProgressEvent[] {
    if (includeChildren) {
      return this.db.prepare<[string, string], ProgressEvent>(
        "SELECT * FROM progress_events WHERE task_id = ? OR parent_task_id = ? ORDER BY id ASC"
      ).all(taskId, taskId);
    }
    return this.db.prepare<[string], ProgressEvent>(
      "SELECT * FROM progress_events WHERE task_id = ? ORDER BY id ASC"
    ).all(taskId);
  }
}
