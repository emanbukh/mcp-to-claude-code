import { TaskStore, TaskRow } from "./task-store.js";
import { TaskStatus, RunnerResultSchema } from "./schemas.js";
import { redactSecrets } from "./security.js";

export interface RunnerResult {
  success: boolean;
  summary: string;
  result?: unknown;
  artifacts?: string[];
  errors?: string[];
  warnings?: string[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_tokens?: number;
    cache_read_tokens?: number;
    cost_usd?: number;
    duration_ms?: number;
  };
}

export type ExecutionRunner = (task: TaskRow, signal: AbortSignal) => Promise<RunnerResult>;

export class TaskRunner {
  private store: TaskStore;
  private runners: Map<string, ExecutionRunner>;
  private maxConcurrent: number;
  private activeAborts: Map<string, AbortController> = new Map();
  private activeTasks: number = 0;

  constructor(store: TaskStore, runners: Map<string, ExecutionRunner>, maxConcurrent = 1) {
    this.store = store;
    this.runners = runners;
    this.maxConcurrent = maxConcurrent;
  }

  async execute(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }

    // Log validation
    this.store.appendLog(taskId, "info", "Task validated for execution");
    this.store.updateStatus(taskId, TaskStatus.VALIDATED);

    if (this.activeTasks >= this.maxConcurrent) {
      this.store.updateStatus(taskId, TaskStatus.QUEUED);
      this.store.appendLog(taskId, "info", `Task queued: max concurrent tasks (${this.maxConcurrent}) reached`);
      return;
    }

    const runner = this.runners.get(task.execution_mode);
    if (!runner) {
      this.store.appendLog(taskId, "error", `No runner found for execution_mode: ${task.execution_mode}`);
      this.store.updateStatus(taskId, TaskStatus.FAILED, {
        errors: JSON.stringify([`No runner found for execution_mode: ${task.execution_mode}`]),
      });
      return;
    }

    await this._runTask(taskId, task, runner);
  }

  private async _runTask(taskId: string, task: TaskRow, runner: ExecutionRunner): Promise<void> {
    const controller = new AbortController();
    this.activeAborts.set(taskId, controller);
    this.activeTasks++;

    // Track whether abort was caused by timeout vs user cancellation
    let timedOut = false;

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Execution timeout: ${task.timeout}s`));
    }, task.timeout * 1000);

    this.store.updateStatus(taskId, TaskStatus.RUNNING, {
      executor: task.execution_mode,
    });
    this.store.appendLog(taskId, "info", `Execution claimed by runner: ${task.execution_mode}`);

    try {
      const rawResult = await runner(task, controller.signal);

      // Validate runner result with Zod schema
      const parseResult = RunnerResultSchema.safeParse(rawResult);
      const runnerResult: RunnerResult = parseResult.success ? parseResult.data as RunnerResult : rawResult;

      if (!parseResult.success) {
        this.store.appendLog(taskId, "warn", `Runner result failed validation: ${parseResult.error.message}`);
      }

      if (controller.signal.aborted) {
        if (timedOut) {
          // Timeout → INTERRUPTED
          this.store.appendLog(taskId, "warn", `Task timed out after ${task.timeout}s`);
          this.store.updateStatus(taskId, TaskStatus.INTERRUPTED, {
            summary: `Execution timeout: ${task.timeout}s`,
            errors: runnerResult.errors
              ? JSON.stringify(runnerResult.errors.map(redactSecrets))
              : JSON.stringify([`Execution timeout: ${task.timeout}s`]),
          });
        } else {
          // User cancellation → CANCELLED
          this.store.appendLog(taskId, "info", "Task cancelled by user");
          this.store.updateStatus(taskId, TaskStatus.CANCELLED, {
            summary: redactSecrets(runnerResult.summary),
            errors: runnerResult.errors
              ? JSON.stringify(runnerResult.errors.map(redactSecrets))
              : undefined,
          });
        }
      } else if (runnerResult.success) {
        const extra: Partial<TaskRow> = {
          summary: redactSecrets(runnerResult.summary),
        };
        if (runnerResult.result !== undefined) {
          extra.result = redactSecrets(JSON.stringify(runnerResult.result));
        }
        if (runnerResult.artifacts) {
          extra.artifacts = JSON.stringify(runnerResult.artifacts.map(redactSecrets));
        }
        if (runnerResult.errors) {
          extra.errors = JSON.stringify(runnerResult.errors.map(redactSecrets));
        }
        if (runnerResult.warnings) {
          extra.warnings = JSON.stringify(runnerResult.warnings.map(redactSecrets));
        }
        if (runnerResult.usage) {
          if (runnerResult.usage.input_tokens !== undefined) {
            extra.usage_input_tokens = runnerResult.usage.input_tokens;
          }
          if (runnerResult.usage.output_tokens !== undefined) {
            extra.usage_output_tokens = runnerResult.usage.output_tokens;
          }
          if (runnerResult.usage.cache_creation_tokens !== undefined) {
            extra.usage_cache_creation_tokens = runnerResult.usage.cache_creation_tokens;
          }
          if (runnerResult.usage.cache_read_tokens !== undefined) {
            extra.usage_cache_read_tokens = runnerResult.usage.cache_read_tokens;
          }
          if (runnerResult.usage.cost_usd !== undefined) {
            extra.usage_cost_usd = runnerResult.usage.cost_usd;
          }
          if (runnerResult.usage.duration_ms !== undefined) {
            extra.usage_duration_ms = runnerResult.usage.duration_ms;
          }
        }
        this.store.appendLog(taskId, "info", "Execution completed successfully");
        this.store.updateStatus(taskId, TaskStatus.EXECUTION_COMPLETED, extra);
      } else {
        this.store.appendLog(taskId, "error", `Execution failed: ${redactSecrets(runnerResult.summary)}`);
        this.store.updateStatus(taskId, TaskStatus.FAILED, {
          summary: redactSecrets(runnerResult.summary),
          errors: runnerResult.errors
            ? JSON.stringify(runnerResult.errors.map(redactSecrets))
            : undefined,
          warnings: runnerResult.warnings
            ? JSON.stringify(runnerResult.warnings.map(redactSecrets))
            : undefined,
        });
      }
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        (controller.signal.aborted || err.name === "AbortError")
      ) {
        if (timedOut) {
          this.store.appendLog(taskId, "warn", `Task timed out after ${task.timeout}s`);
          this.store.updateStatus(taskId, TaskStatus.INTERRUPTED, {
            summary: `Execution timeout: ${task.timeout}s`,
            errors: err.message ? JSON.stringify([redactSecrets(err.message)]) : undefined,
          });
        } else {
          this.store.appendLog(taskId, "info", "Task cancelled by user");
          this.store.updateStatus(taskId, TaskStatus.CANCELLED, {
            summary: "Task was cancelled",
            errors: err.message ? JSON.stringify([redactSecrets(err.message)]) : undefined,
          });
        }
      } else {
        const message = err instanceof Error ? err.message : String(err);
        this.store.appendLog(taskId, "error", `Runner crash: ${redactSecrets(message)}`);
        this.store.updateStatus(taskId, TaskStatus.FAILED, {
          summary: "Unexpected error during execution",
          errors: JSON.stringify([redactSecrets(message)]),
        });
      }
    } finally {
      clearTimeout(timeoutHandle);
      this.activeAborts.delete(taskId);
      this.activeTasks--;
      this.drainQueue();
    }
  }

  /**
   * Drains the queue: dispatches QUEUED tasks when capacity is available.
   */
  drainQueue(): void {
    if (this.activeTasks >= this.maxConcurrent) return;

    const queued = this.store.getQueuedTasks();
    for (const task of queued) {
      if (this.activeTasks >= this.maxConcurrent) break;

      const runner = this.runners.get(task.execution_mode);
      if (!runner) {
        this.store.appendLog(task.task_id, "error", `No runner for mode: ${task.execution_mode}`);
        this.store.updateStatus(task.task_id, TaskStatus.FAILED, {
          errors: JSON.stringify([`No runner found for execution_mode: ${task.execution_mode}`]),
        });
        continue;
      }

      this.store.appendLog(task.task_id, "info", "Dequeued for execution");
      // Fire-and-forget; errors handled inside _runTask
      this._runTask(task.task_id, task, runner).catch(() => {});
    }
  }

  /**
   * Reconcile on startup: mark RUNNING tasks as INTERRUPTED (they lost their process),
   * and re-queue QUEUED tasks.
   */
  reconcileOnStartup(): { interrupted: string[]; requeued: string[] } {
    const interrupted: string[] = [];
    const requeued: string[] = [];

    // RUNNING tasks lost their execution
    const running = this.store.getRunningTasks();
    for (const task of running) {
      this.store.updateStatus(task.task_id, TaskStatus.INTERRUPTED, {
        summary: "Interrupted: server restarted while task was running",
      });
      this.store.appendLog(task.task_id, "warn", "Task interrupted due to server restart");
      interrupted.push(task.task_id);
    }

    // QUEUED tasks can be re-dispatched
    const queued = this.store.getQueuedTasks();
    for (const task of queued) {
      this.store.appendLog(task.task_id, "info", "Re-queued after server restart");
      requeued.push(task.task_id);
    }

    // Drain queue to dispatch any requeued tasks
    if (requeued.length > 0) {
      this.drainQueue();
    }

    return { interrupted, requeued };
  }

  cancel(taskId: string, reason?: string): boolean {
    const controller = this.activeAborts.get(taskId);
    if (controller) {
      this.store.appendLog(taskId, "info", `Cancellation requested: ${reason ?? "no reason"}`);
      controller.abort(reason ? new Error(reason) : undefined);
      return true;
    }

    const task = this.store.getTask(taskId);
    if (task) {
      const terminalStatuses = new Set([
        TaskStatus.ACCEPTED,
        TaskStatus.FAILED,
        TaskStatus.CANCELLED,
        TaskStatus.INTERRUPTED,
        TaskStatus.EXECUTION_COMPLETED,
      ]);
      if (!terminalStatuses.has(task.status as TaskStatus)) {
        this.store.appendLog(taskId, "info", `Cancellation requested: ${reason ?? "no reason"}`);
        this.store.cancelTask(taskId, reason);
        return true;
      }
    }

    return false;
  }

  getActiveCount(): number {
    return this.activeTasks;
  }
}
