import { TaskStore, TaskRow, CreateTaskInput } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { TaskStatus } from "./schemas.js";

const MAX_DELEGATION_DEPTH = 1;

export interface DelegationRequest {
  parent_task_id: string;
  project_id: string;
  trace_id: string;
  objective: string;
  instructions: string;
  expected_deliverables?: string[];
  timeout: number;
  budget_usd?: number;
}

export class DelegationManager {
  constructor(
    private store: TaskStore,
    private runner: TaskRunner,
  ) {}

  delegate(request: DelegationRequest): { task: TaskRow; created: boolean } {
    const parent = this.store.getTask(request.parent_task_id);
    if (!parent) throw new Error("Parent task not found");
    if (parent.project_id !== request.project_id) throw new Error("Project mismatch");

    const parentDepth = parent.delegation_depth ?? 0;
    if (parentDepth >= MAX_DELEGATION_DEPTH) {
      throw new Error(`Max delegation depth (${MAX_DELEGATION_DEPTH}) exceeded`);
    }

    this.store.recordProgress(request.parent_task_id, "delegation_requested", `objective=${request.objective}`);

    const result = this.store.createTask({
      project_id: request.project_id,
      parent_task_id: request.parent_task_id,
      objective: request.objective,
      instructions: request.instructions,
      required_deliverables: request.expected_deliverables,
      execution_mode: "hermes",
      timeout: request.timeout,
      budget_usd: request.budget_usd,
      risk_classification: "low",
      protocol_version: "1.0",
      delegation_depth: parentDepth + 1,
    });

    if (result.created) {
      this.store.recordProgress(result.task.task_id, "delegation_started", `parent=${request.parent_task_id}`);
      this.store.appendLog(result.task.task_id, "info",
        `Delegated from parent ${request.parent_task_id}`);
    }

    return result;
  }

  async executeChild(taskId: string): Promise<TaskRow> {
    await this.runner.execute(taskId);
    // Wait for completion (poll)
    const maxWait = 60000; // 60s max wait
    const start = Date.now();
    while (Date.now() - start < maxWait) {
      const task = this.store.getTask(taskId);
      if (!task) throw new Error("Task disappeared");
      const terminal = new Set<string>([
        TaskStatus.EXECUTION_COMPLETED,
        TaskStatus.FAILED,
        TaskStatus.CANCELLED,
        TaskStatus.INTERRUPTED,
      ]);
      if (terminal.has(task.status)) {
        const eventType = task.status === TaskStatus.EXECUTION_COMPLETED
          ? "delegation_completed" : "delegation_failed";
        this.store.recordProgress(taskId, eventType, `status=${task.status}`);
        return task;
      }
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error("Child task did not complete within timeout");
  }

  getChildTasks(parentTaskId: string): TaskRow[] {
    return this.store.getChildTasks(parentTaskId);
  }
}
