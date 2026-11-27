import { TaskStore, TaskRow } from "./task-store.js";
import { TaskStatus } from "./schemas.js";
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

    if (this.activeTasks >= this.maxConcurrent) {
      this.store.updateStatus(taskId, TaskStatus.QUEUED);
      this.store.appendLog(taskId, "info", `Task queued: max concurrent tasks (${this.maxConcurrent}) reached`);
      return;
    }

    const runner = this.runners.get(task.execution_mode);
    if (!runner) {
      this.store.updateStatus(taskId, TaskStatus.FAILED, {
        errors: JSON.stringify([`No runner found for execution_mode: ${task.execution_mode}`]),
      });
      return;
    }

    const controller = new AbortController();
    this.activeAborts.set(taskId, controller);
    this.activeTasks++;

    const timeoutHandle = setTimeout(() => {
      controller.abort(new Error(`Task timed out after ${task.timeout}s`));
    }, task.timeout * 1000);

    this.store.updateStatus(taskId, TaskStatus.RUNNING, {
      executor: task.execution_mode,
    });

    try {
      const runnerResult = await runner(task, controller.signal);

      if (controller.signal.aborted) {
        this.store.updateStatus(taskId, TaskStatus.CANCELLED, {
          summary: redactSecrets(runnerResult.summary),
          errors: runnerResult.errors
            ? JSON.stringify(runnerResult.errors.map(redactSecrets))
            : undefined,
        });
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
        this.store.updateStatus(taskId, TaskStatus.EXECUTION_COMPLETED, extra);
      } else {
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
        this.store.updateStatus(taskId, TaskStatus.CANCELLED, {
          summary: "Task was cancelled",
          errors: err.message ? JSON.stringify([redactSecrets(err.message)]) : undefined,
        });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        this.store.updateStatus(taskId, TaskStatus.FAILED, {
          summary: "Unexpected error during execution",
          errors: JSON.stringify([redactSecrets(message)]),
        });
      }
    } finally {
      clearTimeout(timeoutHandle);
      this.activeAborts.delete(taskId);
      this.activeTasks--;
    }
  }

  cancel(taskId: string, reason?: string): boolean {
    const controller = this.activeAborts.get(taskId);
    if (controller) {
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
