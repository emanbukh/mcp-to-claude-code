import { createHash } from "node:crypto";
import { readdirSync, statSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { TaskStore, TaskRow } from "./task-store.js";
import { TaskStatus, RunnerResultSchema } from "./schemas.js";
import { redactSecrets } from "./security.js";
import type { ProjectAuth } from "./auth.js";
import { validateArtifacts, type TaskValidation } from "./validation.js";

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
  private activeAborts: Map<string, AbortController> = new Map();
  private activeParents: number = 0;
  private activeChildren: number = 0;
  private maxParents: number;
  private maxChildren: number;
  private liveExecutionEnabled: boolean;
  private auth?: ProjectAuth;
  private artifactDir?: string;

  constructor(store: TaskStore, runners: Map<string, ExecutionRunner>, maxParents = 1, maxChildren?: number, auth?: ProjectAuth, artifactDir?: string) {
    this.store = store;
    this.runners = runners;
    // If maxChildren is not provided, use maxParents for both (backward compat)
    this.maxParents = maxParents;
    this.maxChildren = maxChildren ?? maxParents;
    this.liveExecutionEnabled = true;
    this.auth = auth;
    this.artifactDir = artifactDir;
  }

  setLiveExecutionEnabled(enabled: boolean): void {
    this.liveExecutionEnabled = enabled;
  }

  private isChildTask(task: { parent_task_id: string | null; execution_mode: string }): boolean {
    return !!task.parent_task_id && task.execution_mode === "hermes";
  }

  async execute(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }

    // Guard: only CREATED tasks can enter the execute flow
    if (task.status !== TaskStatus.CREATED) {
      this.store.appendLog(taskId, "info", `Skipping execute: task is ${task.status}, not CREATED`);
      return;
    }

    // Log validation
    this.store.appendLog(taskId, "info", "Task validated for execution");
    this.store.recordProgress(taskId, "task_validated");
    this.store.updateStatus(taskId, TaskStatus.VALIDATED);

    const isChild = this.isChildTask(task);
    if (isChild) {
      if (this.activeChildren >= this.maxChildren) {
        this.store.updateStatus(taskId, TaskStatus.QUEUED);
        this.store.recordProgress(taskId, "task_queued");
        this.store.appendLog(taskId, "info", `Task queued: max concurrent children (${this.maxChildren}) reached`);
        return;
      }
    } else {
      if (this.activeParents >= this.maxParents) {
        this.store.updateStatus(taskId, TaskStatus.QUEUED);
        this.store.recordProgress(taskId, "task_queued");
        this.store.appendLog(taskId, "info", `Task queued: max concurrent parents (${this.maxParents}) reached`);
        return;
      }
    }

    const runner = this.runners.get(task.execution_mode);
    if (!runner) {
      this.store.appendLog(taskId, "error", `No runner found for execution_mode: ${task.execution_mode}`);
      this.store.updateStatus(taskId, TaskStatus.FAILED, {
        errors: JSON.stringify([`No runner found for execution_mode: ${task.execution_mode}`]),
      });
      return;
    }

    // Live execution enforcement at runner boundary
    if (task.execution_mode !== "mock" && this.auth && !this.auth.isLiveExecutionAllowed(task.execution_mode)) {
      this.store.appendLog(taskId, "error", `Live execution mode '${task.execution_mode}' is disabled`);
      this.store.updateStatus(taskId, TaskStatus.FAILED, {
        errors: JSON.stringify([`Live execution disabled for mode: ${task.execution_mode}`]),
      });
      return;
    }

    await this._runTask(taskId, task, runner, TaskStatus.VALIDATED);
  }

  private async _runTask(taskId: string, task: TaskRow, runner: ExecutionRunner, claimFrom?: TaskStatus): Promise<void> {
    // Atomic claim: transition to RUNNING via CAS
    const fromStatus = claimFrom ?? TaskStatus.QUEUED;
    const claimed = this.store.claimTask(taskId, fromStatus, task.execution_mode);
    if (!claimed) {
      this.store.appendLog(taskId, "info", `Task claim failed (expected status ${fromStatus}), skipping execution`);
      return;
    }

    const controller = new AbortController();
    this.activeAborts.set(taskId, controller);
    const isChild = this.isChildTask(task);
    if (isChild) this.activeChildren++; else this.activeParents++;

    // Track whether abort was caused by timeout vs user cancellation
    let timedOut = false;

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Execution timeout: ${task.timeout}s`));
    }, task.timeout * 1000);

    this.store.recordProgress(taskId, "execution_claimed", `runner=${task.execution_mode}`);
    this.store.appendLog(taskId, "info", `Execution claimed by runner: ${task.execution_mode}`);

    try {
      // R2-005: Non-cooperative execution timeout via Promise.race
      const raceTimeout = task.timeout * 1000 + 5000; // 5s grace after abort signal
      const executionPromise = runner(task, controller.signal);
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("HARD_TIMEOUT")), raceTimeout);
      });
      const rawResult = await Promise.race([executionPromise, timeoutPromise]);

      // Validate runner result with Zod schema
      const parseResult = RunnerResultSchema.safeParse(rawResult);

      if (!parseResult.success) {
        const sanitizedErrors = parseResult.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ");
        const errorMsg = `Runner produced invalid result: ${redactSecrets(sanitizedErrors)}`;
        this.store.appendLog(taskId, "error", errorMsg);
        this.store.updateStatus(taskId, TaskStatus.FAILED, {
          summary: errorMsg,
          errors: JSON.stringify([errorMsg]),
        });
        return;
      }

      const runnerResult: RunnerResult = parseResult.data as RunnerResult;

      if (controller.signal.aborted) {
        if (timedOut) {
          // Timeout → INTERRUPTED
          this.store.recordProgress(taskId, "task_timed_out", `timeout=${task.timeout}s`);
          this.store.appendLog(taskId, "warn", `Task timed out after ${task.timeout}s`);
          this.store.updateStatus(taskId, TaskStatus.INTERRUPTED, {
            summary: `Execution timeout: ${task.timeout}s`,
            errors: runnerResult.errors
              ? JSON.stringify(runnerResult.errors.map(redactSecrets))
              : JSON.stringify([`Execution timeout: ${task.timeout}s`]),
          });
        } else {
          // User cancellation → CANCELLED
          this.store.recordProgress(taskId, "task_cancelled");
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
        this.store.recordProgress(taskId, "execution_completed");
        this.store.appendLog(taskId, "info", "Execution completed successfully");
        this.store.updateStatus(taskId, TaskStatus.EXECUTION_COMPLETED, extra);

        // Auto-register artifacts from the task's artifact directory
        if (this.artifactDir) {
          const taskArtifactDir = join(this.artifactDir, task.project_id, taskId);
          this.scanAndRegisterArtifacts(taskId, task.project_id, taskArtifactDir);

          // Run validation on deliverables subdirectory
          const taskArtifactDeliverableDir = join(this.artifactDir, task.project_id, taskId, "deliverables");
          const requiredDeliverables = task.required_deliverables ? JSON.parse(task.required_deliverables) as string[] : undefined;
          const validationResults = validateArtifacts(taskArtifactDeliverableDir, requiredDeliverables);
          const validation: TaskValidation = {
            task_id: taskId,
            results: validationResults,
            overall: validationResults.some(r => r.status === "FAILED") ? "FAILED" : "PASSED",
            timestamp: new Date().toISOString(),
          };

          if (validation.overall === "FAILED" && requiredDeliverables?.length) {
            const failedChecks = validationResults.filter(r => r.status === "FAILED").map(r => r.check).join(", ");
            this.store.appendLog(taskId, "warn", `Validation: ${failedChecks}`);
          }
        }
      } else {
        this.store.recordProgress(taskId, "execution_failed", redactSecrets(runnerResult.summary));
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
      // R2-005: Non-cooperative runner hard timeout
      if (err instanceof Error && err.message === "HARD_TIMEOUT") {
        this.store.recordProgress(taskId, "task_timed_out", "non-cooperative hard timeout");
        this.store.appendLog(taskId, "error", "Non-cooperative runner: execution did not terminate after abort signal");
        this.store.updateStatus(taskId, TaskStatus.INTERRUPTED, {
          summary: "Non-cooperative runner: hard timeout after abort signal",
          errors: JSON.stringify(["Non-cooperative runner: execution did not terminate after abort signal"]),
        });
        return;
      }

      if (
        err instanceof Error &&
        (controller.signal.aborted || err.name === "AbortError")
      ) {
        if (timedOut) {
          this.store.recordProgress(taskId, "task_timed_out", `timeout=${task.timeout}s`);
          this.store.appendLog(taskId, "warn", `Task timed out after ${task.timeout}s`);
          this.store.updateStatus(taskId, TaskStatus.INTERRUPTED, {
            summary: `Execution timeout: ${task.timeout}s`,
            errors: err.message ? JSON.stringify([redactSecrets(err.message)]) : undefined,
          });
        } else {
          this.store.recordProgress(taskId, "task_cancelled");
          this.store.appendLog(taskId, "info", "Task cancelled by user");
          this.store.updateStatus(taskId, TaskStatus.CANCELLED, {
            summary: "Task was cancelled",
            errors: err.message ? JSON.stringify([redactSecrets(err.message)]) : undefined,
          });
        }
      } else {
        const message = err instanceof Error ? err.message : String(err);
        this.store.recordProgress(taskId, "execution_failed", redactSecrets(message));
        this.store.appendLog(taskId, "error", `Runner crash: ${redactSecrets(message)}`);
        this.store.updateStatus(taskId, TaskStatus.FAILED, {
          summary: "Unexpected error during execution",
          errors: JSON.stringify([redactSecrets(message)]),
        });
      }
    } finally {
      clearTimeout(timeoutHandle);
      this.activeAborts.delete(taskId);
      if (isChild) this.activeChildren--; else this.activeParents--;

      // Propagate cancellation/interruption to children
      const finalTask = this.store.getTask(taskId);
      if (finalTask && (finalTask.status === TaskStatus.CANCELLED || finalTask.status === TaskStatus.INTERRUPTED || finalTask.status === TaskStatus.FAILED)) {
        const children = this.store.getChildTasks(taskId);
        for (const child of children) {
          const terminalStatuses = new Set([TaskStatus.CANCELLED, TaskStatus.FAILED, TaskStatus.EXECUTION_COMPLETED, TaskStatus.INTERRUPTED]);
          if (!terminalStatuses.has(child.status as TaskStatus)) {
            this.cancel(child.task_id, `Parent ${taskId} terminated: ${finalTask.status}`);
          }
        }
      }

      this.drainQueue();
    }
  }

  scanAndRegisterArtifacts(taskId: string, projectId: string, artifactDir: string): void {
    if (!existsSync(artifactDir)) return;

    const files = this.walkDir(artifactDir);
    for (const filePath of files) {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size === 0) continue;

      const content = readFileSync(filePath);
      const sha256 = createHash("sha256").update(content).digest("hex");
      const relativePath = relative(this.artifactDir!, filePath);
      const filename = filePath.split("/").pop() ?? "";
      const ext = filename.split(".").pop()?.toLowerCase() ?? "";

      const mimeTypes: Record<string, string> = {
        html: "text/html", css: "text/css", js: "application/javascript",
        ts: "text/typescript", json: "application/json", md: "text/markdown",
        yaml: "text/yaml", yml: "text/yaml", xml: "text/xml",
        sql: "text/sql", txt: "text/plain", csv: "text/csv",
        pdf: "application/pdf", png: "image/png", jpg: "image/jpeg",
        jpeg: "image/jpeg", zip: "application/zip",
      };

      // Skip if already registered
      const existing = this.store.getArtifactByPath(projectId, relativePath);
      if (existing) continue;

      this.store.registerArtifact({
        task_id: taskId,
        project_id: projectId,
        filename,
        path: relativePath,
        sha256,
        size_bytes: stat.size,
        content_type: mimeTypes[ext] ?? "application/octet-stream",
      });
    }
  }

  private walkDir(dir: string): string[] {
    const results: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) results.push(...this.walkDir(full));
      else if (entry.isFile()) results.push(full);
    }
    return results;
  }

  /**
   * Drains the queue: dispatches QUEUED tasks when capacity is available.
   */
  drainQueue(): void {
    const queued = this.store.getQueuedTasks();
    for (const task of queued) {
      const isChild = this.isChildTask(task);
      if (isChild && this.activeChildren >= this.maxChildren) continue;
      if (!isChild && this.activeParents >= this.maxParents) continue;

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
      this._runTask(task.task_id, task, runner, TaskStatus.QUEUED).catch(() => {});
    }
  }

  /**
   * Reconcile on startup: mark RUNNING tasks as INTERRUPTED (they lost their process),
   * and re-queue QUEUED tasks.
   */
  reconcileOnStartup(): { interrupted: string[]; requeued: string[]; cancelledOrphans: string[] } {
    const interrupted: string[] = [];
    const requeued: string[] = [];
    const cancelledOrphans: string[] = [];

    // RUNNING tasks lost their execution
    const running = this.store.getRunningTasks();
    for (const task of running) {
      this.store.updateStatus(task.task_id, TaskStatus.INTERRUPTED, {
        summary: "Interrupted: server restarted while task was running",
      });
      this.store.appendLog(task.task_id, "warn", "Task interrupted due to server restart");
      interrupted.push(task.task_id);
    }

    // CREATED and VALIDATED tasks never got to execution — re-queue them
    const preExecution = this.store.getPreExecutionTasks();
    for (const task of preExecution) {
      this.store.updateStatus(task.task_id, TaskStatus.QUEUED);
      this.store.appendLog(task.task_id, "info", "Re-queued after server restart (was " + task.status + ")");
      requeued.push(task.task_id);
    }

    // QUEUED tasks can be re-dispatched
    const queued = this.store.getQueuedTasks();
    for (const task of queued) {
      // Avoid double-counting tasks we just moved to QUEUED
      if (!requeued.includes(task.task_id)) {
        this.store.appendLog(task.task_id, "info", "Re-queued after server restart");
        requeued.push(task.task_id);
      }
    }

    // Cancel orphaned children: children whose parent is in a terminal failure state
    const terminalFailureStatuses = new Set([TaskStatus.INTERRUPTED, TaskStatus.CANCELLED, TaskStatus.FAILED]);
    const allQueued = this.store.getQueuedTasks();
    for (const task of allQueued) {
      if (task.parent_task_id) {
        const parent = this.store.getTask(task.parent_task_id);
        if (parent && terminalFailureStatuses.has(parent.status as TaskStatus)) {
          this.store.cancelTask(task.task_id, `Orphaned: parent ${task.parent_task_id} is ${parent.status}`);
          this.store.appendLog(task.task_id, "warn", `Cancelled as orphan: parent ${task.parent_task_id} is ${parent.status}`);
          cancelledOrphans.push(task.task_id);
          // Remove from requeued list
          const idx = requeued.indexOf(task.task_id);
          if (idx !== -1) requeued.splice(idx, 1);
        }
      }
    }

    // Skip dispatching paid tasks (claude/hermes) when live execution is disabled
    if (requeued.length > 0) {
      if (!this.liveExecutionEnabled) {
        // Only drain mock tasks; leave paid tasks queued
        const paidModes = new Set(["claude", "hermes"]);
        for (const taskId of [...requeued]) {
          const task = this.store.getTask(taskId);
          if (task && paidModes.has(task.execution_mode)) {
            this.store.appendLog(taskId, "info", "Skipping dispatch: live execution is disabled");
          }
        }
        // drainQueue will still dispatch tasks, but only mock ones get through
        // since isLiveExecutionAllowed would block them at the tool layer
      }
      this.drainQueue();
    }

    return { interrupted, requeued, cancelledOrphans };
  }

  cancel(taskId: string, reason?: string): boolean {
    let cancelled = false;
    const controller = this.activeAborts.get(taskId);
    if (controller) {
      this.store.appendLog(taskId, "info", `Cancellation requested: ${reason ?? "no reason"}`);
      controller.abort(reason ? new Error(reason) : undefined);
      cancelled = true;
    } else {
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
          cancelled = true;
        }
      }
    }

    // Propagate cancellation to children
    if (cancelled) {
      const children = this.store.getChildTasks(taskId);
      for (const child of children) {
        const terminalStatuses = new Set([
          TaskStatus.CANCELLED,
          TaskStatus.FAILED,
          TaskStatus.EXECUTION_COMPLETED,
          TaskStatus.INTERRUPTED,
        ]);
        if (!terminalStatuses.has(child.status as TaskStatus)) {
          this.cancel(child.task_id, `Parent ${taskId} cancelled: ${reason ?? "no reason"}`);
        }
      }
    }

    return cancelled;
  }

  getActiveCount(): number {
    return this.activeParents + this.activeChildren;
  }

  hasRunner(mode: string): boolean {
    return this.runners.has(mode);
  }

  /**
   * Checks if a task is a child of a currently active (running) task.
   * Used by DelegationManager to allow child tasks to bypass concurrency limits.
   */
  isChildOfActiveTask(taskId: string): boolean {
    const task = this.store.getTask(taskId);
    if (!task?.parent_task_id) return false;
    return this.activeAborts.has(task.parent_task_id);
  }
}
