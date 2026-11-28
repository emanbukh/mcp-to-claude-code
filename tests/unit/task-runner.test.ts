import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner, ExecutionRunner } from "../../src/task-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import { DelegationManager } from "../../src/delegation.js";
import { ProjectAuth } from "../../src/auth.js";
import { mockRunner, createSlowMockRunner, createNonCooperativeRunner } from "../../src/mock-runner.js";

function createMemoryStore(): { db: Database.Database; store: TaskStore } {
  const db = new Database(":memory:");
  initDatabase(db);
  const store = new TaskStore(db);
  return { db, store };
}

describe("TaskRunner", () => {
  let db: Database.Database;
  let store: TaskStore;

  beforeEach(() => {
    ({ db, store } = createMemoryStore());
  });

  afterEach(() => {
    db.close();
  });

  // F-002: Runner NOT invoked on duplicate submission
  it("does not execute runner on duplicate task submission", async () => {
    let runCount = 0;
    const countingRunner: ExecutionRunner = async (task, signal) => {
      runCount++;
      return mockRunner(task, signal);
    };

    const runners = new Map([["mock", countingRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task: task1 } = store.createTask({
      project_id: "proj-1",
      objective: "Test",
      instructions: "Do it",
      idempotency_key: "dup-key",
    });

    // Execute the first task
    await runner.execute(task1.task_id);
    expect(runCount).toBe(1);

    // Create duplicate — should return created=false
    const { task: task2, created } = store.createTask({
      project_id: "proj-1",
      objective: "Test",
      instructions: "Do it",
      idempotency_key: "dup-key",
    });

    expect(created).toBe(false);
    expect(task2.task_id).toBe(task1.task_id);
    // If we were to call execute again on a completed task, it would still work
    // but the tool handler should NOT call execute when created=false
    expect(runCount).toBe(1);
  });

  // F-003: Queue dispatcher — all tasks complete
  it("drains queue: 5 tasks with maxConcurrent=1 all complete", async () => {
    const slowRunner = createSlowMockRunner(50);
    const runners = new Map([["mock", slowRunner]]);
    const runner = new TaskRunner(store, runners, 1);

    const taskIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { task } = store.createTask({
        project_id: "proj-q",
        objective: `Task ${i}`,
        instructions: `Do task ${i}`,
      });
      taskIds.push(task.task_id);
    }

    // Execute all tasks — only first should run, rest queued
    const promises = taskIds.map((id) =>
      runner.execute(id).catch(() => {})
    );

    // Wait for all to complete (5 tasks * ~50ms + overhead)
    await Promise.all(promises);

    // Give drain queue time to process all
    await new Promise((r) => setTimeout(r, 1500));

    // Verify all 5 tasks completed
    for (const id of taskIds) {
      const task = store.getTask(id);
      expect(
        task!.status === TaskStatus.EXECUTION_COMPLETED ||
        task!.status === TaskStatus.QUEUED
      ).toBe(true);
    }

    // Count completed
    const completed = taskIds.filter(
      (id) => store.getTask(id)!.status === TaskStatus.EXECUTION_COMPLETED
    );
    expect(completed.length).toBe(5);
  }, 10000);

  // F-003: FIFO order
  it("dispatches queued tasks in FIFO order", async () => {
    const completionOrder: string[] = [];
    const orderTrackingRunner: ExecutionRunner = async (task, signal) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 30);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      }).catch(() => {});
      completionOrder.push(task.task_id);
      return {
        success: true,
        summary: `Done: ${task.objective}`,
      };
    };

    const runners = new Map([["mock", orderTrackingRunner]]);
    const runner = new TaskRunner(store, runners, 1);

    const taskIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { task } = store.createTask({
        project_id: "proj-fifo",
        objective: `FIFO Task ${i}`,
        instructions: `Do task ${i}`,
      });
      taskIds.push(task.task_id);
    }

    // Execute all — first runs, rest queue
    const promises = taskIds.map((id) =>
      runner.execute(id).catch(() => {})
    );
    await Promise.all(promises);

    // Wait for queue to drain
    await new Promise((r) => setTimeout(r, 1000));

    // All should be completed in FIFO order
    expect(completionOrder).toEqual(taskIds);
  }, 10000);

  // F-006: Reconcile on startup — RUNNING → INTERRUPTED
  it("reconcileOnStartup marks RUNNING tasks as INTERRUPTED", () => {
    const { task: t1 } = store.createTask({
      project_id: "proj-r",
      objective: "Running task",
      instructions: "Was running",
    });
    store.updateStatus(t1.task_id, TaskStatus.RUNNING);

    const runners = new Map([["mock", mockRunner]]);
    const newRunner = new TaskRunner(store, runners, 5);
    const result = newRunner.reconcileOnStartup();

    expect(result.interrupted).toContain(t1.task_id);
    const updated = store.getTask(t1.task_id);
    expect(updated!.status).toBe(TaskStatus.INTERRUPTED);
  });

  // F-006: Reconcile on startup — QUEUED get re-dispatched
  it("reconcileOnStartup re-dispatches QUEUED tasks", async () => {
    const slowRunner = createSlowMockRunner(50);
    const { task: t1 } = store.createTask({
      project_id: "proj-rq",
      objective: "Queued task",
      instructions: "Was queued",
    });
    store.updateStatus(t1.task_id, TaskStatus.VALIDATED);
    store.updateStatus(t1.task_id, TaskStatus.QUEUED);

    const runners = new Map([["mock", slowRunner]]);
    const newRunner = new TaskRunner(store, runners, 5);
    const result = newRunner.reconcileOnStartup();

    expect(result.requeued).toContain(t1.task_id);

    // Wait for execution
    await new Promise((r) => setTimeout(r, 500));

    const updated = store.getTask(t1.task_id);
    expect(updated!.status).toBe(TaskStatus.EXECUTION_COMPLETED);
  }, 5000);

  // F-008: Explicit cancellation → CANCELLED
  it("explicit cancellation results in CANCELLED status", async () => {
    const slowRunner = createSlowMockRunner(5000);
    const runners = new Map([["mock", slowRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-cancel",
      objective: "Cancel me",
      instructions: "Takes a while",
    });

    const execPromise = runner.execute(task.task_id);

    // Wait a bit then cancel
    await new Promise((r) => setTimeout(r, 50));
    const cancelled = runner.cancel(task.task_id, "User requested");
    expect(cancelled).toBe(true);

    await execPromise;

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.CANCELLED);
  }, 5000);

  // F-008: Timeout → INTERRUPTED
  it("timeout results in INTERRUPTED status", async () => {
    const slowRunner = createSlowMockRunner(10000);
    const runners = new Map([["mock", slowRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-timeout",
      objective: "Timeout me",
      instructions: "Takes too long",
      timeout: 1, // 1 second timeout
    });

    await runner.execute(task.task_id);

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.INTERRUPTED);
    expect(updated!.summary).toContain("timeout");
  }, 10000);

  // Observability: state transitions are recorded
  it("records state transitions for every status change", async () => {
    const runners = new Map([["mock", mockRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-trans",
      objective: "Transition tracking",
      instructions: "Track me",
    });

    await runner.execute(task.task_id);

    const transitions = store.getTransitions(task.task_id);
    expect(transitions.length).toBeGreaterThanOrEqual(3); // CREATED → VALIDATED → RUNNING → EXECUTION_COMPLETED

    const statuses = transitions.map((t) => t.to_status);
    expect(statuses).toContain(TaskStatus.CREATED);
    expect(statuses).toContain(TaskStatus.VALIDATED);
    expect(statuses).toContain(TaskStatus.RUNNING);
    expect(statuses).toContain(TaskStatus.EXECUTION_COMPLETED);
  });

  // Observability: logs are produced for every phase
  it("produces log entries for every execution phase", async () => {
    const runners = new Map([["mock", mockRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-logs",
      objective: "Log tracking",
      instructions: "Log me",
    });

    await runner.execute(task.task_id);

    const logs = store.getLogs(task.task_id);
    expect(logs.length).toBeGreaterThanOrEqual(3);

    const messages = logs.map((l) => l.message);
    // Runner logs: "Task validated...", "Execution claimed...", "Execution completed..."
    expect(messages.some((m) => m.toLowerCase().includes("validated"))).toBe(true);
    expect(messages.some((m) => m.toLowerCase().includes("claimed") || m.toLowerCase().includes("running"))).toBe(true);
    expect(messages.some((m) => m.toLowerCase().includes("completed"))).toBe(true);
  });

  // R2-002: Runner that returns { invalid: true } → FAILED with validation error
  it("rejects runner result missing success/summary (invalid shape)", async () => {
    const badRunner: ExecutionRunner = async () => {
      return { invalid: true } as unknown as import("../../src/task-runner.js").RunnerResult;
    };

    const runners = new Map([["mock", badRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-bad1",
      objective: "Bad result shape",
      instructions: "Return invalid",
    });

    await runner.execute(task.task_id);

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.FAILED);
    expect(updated!.summary).toContain("Runner produced invalid result");
  });

  // R2-002: Runner that returns wrong types
  it("rejects runner result with wrong types (success='yes', summary=123)", async () => {
    const badRunner: ExecutionRunner = async () => {
      return { success: "yes", summary: 123 } as unknown as import("../../src/task-runner.js").RunnerResult;
    };

    const runners = new Map([["mock", badRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-bad2",
      objective: "Wrong types",
      instructions: "Return wrong types",
    });

    await runner.execute(task.task_id);

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.FAILED);
    expect(updated!.summary).toContain("Runner produced invalid result");
  });

  // R2-002: Runner that returns invalid nested usage
  it("rejects runner result with invalid nested usage (cost_usd='free')", async () => {
    const badRunner: ExecutionRunner = async () => {
      return { success: true, summary: "ok", usage: { cost_usd: "free" } } as unknown as import("../../src/task-runner.js").RunnerResult;
    };

    const runners = new Map([["mock", badRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-bad3",
      objective: "Invalid nested",
      instructions: "Return invalid nested",
    });

    await runner.execute(task.task_id);

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.FAILED);
    expect(updated!.summary).toContain("Runner produced invalid result");
  });

  // R2-002: Valid result still works
  it("valid runner result still reaches EXECUTION_COMPLETED", async () => {
    const runners = new Map([["mock", mockRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-valid",
      objective: "Valid result",
      instructions: "Return valid",
    });

    await runner.execute(task.task_id);

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.EXECUTION_COMPLETED);
  });

  // R2-003: Two simultaneous execute() calls on same task — only one runner invocation
  it("atomic claim prevents double execution of same task", async () => {
    let runCount = 0;
    const countingRunner: ExecutionRunner = async (task, signal) => {
      runCount++;
      return mockRunner(task, signal);
    };

    const runners = new Map([["mock", countingRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-cas",
      objective: "CAS test",
      instructions: "Only run once",
    });

    // Fire two execute calls simultaneously
    await Promise.all([
      runner.execute(task.task_id),
      runner.execute(task.task_id),
    ]);

    // Only one should have actually run the runner
    expect(runCount).toBe(1);
  });

  // R2-003: Execute on a CANCELLED task → skipped
  it("execute on CANCELLED task is skipped", async () => {
    let runCount = 0;
    const countingRunner: ExecutionRunner = async (task, signal) => {
      runCount++;
      return mockRunner(task, signal);
    };

    const runners = new Map([["mock", countingRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-skip1",
      objective: "Skip me",
      instructions: "Already cancelled",
    });
    store.cancelTask(task.task_id, "pre-cancelled");

    await runner.execute(task.task_id);
    // The task is CANCELLED, so execute sets it to VALIDATED which then fails to claim
    // from VALIDATED (since it's CANCELLED)
    expect(runCount).toBe(0);
  });

  // R2-003: Execute on EXECUTION_COMPLETED task → skipped
  it("execute on EXECUTION_COMPLETED task is skipped", async () => {
    let runCount = 0;
    const countingRunner: ExecutionRunner = async (task, signal) => {
      runCount++;
      return mockRunner(task, signal);
    };

    const runners = new Map([["mock", countingRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-skip2",
      objective: "Already done",
      instructions: "Already completed",
    });

    // Execute it once normally
    await runner.execute(task.task_id);
    expect(runCount).toBe(1);

    // Try to execute again - should not run
    await runner.execute(task.task_id);
    expect(runCount).toBe(1);
  });

  // R2-005: Non-cooperative runner → INTERRUPTED within ~6s
  it("non-cooperative runner is hard-timed-out and interrupted", async () => {
    const ncRunner = createNonCooperativeRunner();
    const runners = new Map([["mock", ncRunner]]);
    const runner = new TaskRunner(store, runners, 5);

    const { task } = store.createTask({
      project_id: "proj-nc",
      objective: "Non-cooperative",
      instructions: "Ignores abort",
      timeout: 1, // 1 second timeout
    });

    const start = Date.now();
    await runner.execute(task.task_id);
    const elapsed = Date.now() - start;

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.INTERRUPTED);
    expect(elapsed).toBeLessThan(10000); // Should complete within ~6s (1s + 5s grace)

    // Verify capacity was released
    expect(runner.getActiveCount()).toBe(0);
  }, 15000);

  it("records progress events for full task lifecycle", async () => {
    const runners = new Map<string, ExecutionRunner>([["mock", mockRunner]]);
    const runner = new TaskRunner(store, runners);

    const { task } = store.createTask({
      project_id: "proj-progress",
      objective: "Track lifecycle progress",
      instructions: "Execute and complete",
      execution_mode: "mock",
    });

    await runner.execute(task.task_id);

    const events = store.getProgress(task.task_id);
    const eventTypes = events.map(e => e.event_type);

    // Full lifecycle: task_created → task_validated → execution_claimed → execution_completed
    expect(eventTypes).toContain("task_created");
    expect(eventTypes).toContain("task_validated");
    expect(eventTypes).toContain("execution_claimed");
    expect(eventTypes).toContain("execution_completed");

    // Verify ordering
    const createdIdx = eventTypes.indexOf("task_created");
    const validatedIdx = eventTypes.indexOf("task_validated");
    const claimedIdx = eventTypes.indexOf("execution_claimed");
    const completedIdx = eventTypes.indexOf("execution_completed");
    expect(createdIdx).toBeLessThan(validatedIdx);
    expect(validatedIdx).toBeLessThan(claimedIdx);
    expect(claimedIdx).toBeLessThan(completedIdx);
  });

  it("records execution_failed progress event on failure", async () => {
    const failRunner: ExecutionRunner = async () => ({
      success: false,
      summary: "Something broke",
      errors: ["Error details"],
    });
    const runners = new Map<string, ExecutionRunner>([["mock", failRunner]]);
    const runner = new TaskRunner(store, runners);

    const { task } = store.createTask({
      project_id: "proj-fail",
      objective: "Fail task",
      instructions: "This will fail",
      execution_mode: "mock",
    });

    await runner.execute(task.task_id);

    const events = store.getProgress(task.task_id);
    const eventTypes = events.map(e => e.event_type);
    expect(eventTypes).toContain("execution_failed");
  });

  // P1: Separate parent/child scheduling — no deadlock with maxParents=1, maxChildren=1
  it("parent and child can run concurrently with maxParents=1 maxChildren=1", async () => {
    const auth = new ProjectAuth(db, null, true);
    auth.registerProject({ project_id: "proj-p1", name: "P1", owner: "test" });

    const runners = new Map<string, ExecutionRunner>();
    const runner = new TaskRunner(store, runners, 1, 1); // maxParents=1, maxChildren=1
    const delegation = new DelegationManager(store, runner, auth);

    // Claude orchestrator delegates to hermes
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Child hermes work",
        instructions: "do child stuff",
        timeout: 15,
      });
      const completed = await delegation.executeChild(child.task.task_id);
      return {
        success: true,
        summary: "Parent done",
        result: { child_id: completed.task_id, child_status: completed.status },
      };
    };

    runners.set("mock", mockRunner);
    runners.set("claude", orchestratorRunner);
    runners.set("hermes", mockRunner);

    const { task: parent } = store.createTask({
      project_id: "proj-p1",
      objective: "Deadlock-free delegation",
      instructions: "test",
      execution_mode: "claude",
      timeout: 15,
    });

    await runner.execute(parent.task_id);
    await new Promise(r => setTimeout(r, 2000));

    const result = store.getTask(parent.task_id);
    expect(result?.status).toBe(TaskStatus.EXECUTION_COMPLETED);

    const children = store.getChildTasks(parent.task_id);
    expect(children.length).toBe(1);
    expect(children[0].status).toBe(TaskStatus.EXECUTION_COMPLETED);
  }, 10000);

  // P5: Orphaned children cancelled on reconciliation
  it("reconcileOnStartup cancels orphaned children whose parent is INTERRUPTED", () => {
    // Create parent that will be RUNNING (simulating crash)
    const { task: parent } = store.createTask({
      project_id: "proj-orphan",
      objective: "Parent",
      instructions: "parent",
      execution_mode: "mock",
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    // Create child that is QUEUED (waiting to run when parent crashed)
    const { task: child } = store.createTask({
      project_id: "proj-orphan",
      parent_task_id: parent.task_id,
      objective: "Child",
      instructions: "child",
      execution_mode: "hermes",
    });
    store.updateStatus(child.task_id, TaskStatus.VALIDATED);
    store.updateStatus(child.task_id, TaskStatus.QUEUED);

    // Reconcile — parent should be INTERRUPTED, child should be cancelled as orphan
    const runners = new Map<string, ExecutionRunner>([["mock", mockRunner], ["hermes", mockRunner]]);
    const newRunner = new TaskRunner(store, runners, 1, 1);
    const result = newRunner.reconcileOnStartup();

    expect(result.interrupted).toContain(parent.task_id);

    // Child should be cancelled as orphan (parent is now INTERRUPTED)
    const updatedChild = store.getTask(child.task_id);
    expect(updatedChild!.status).toBe(TaskStatus.CANCELLED);
    expect(result.cancelledOrphans).toContain(child.task_id);
  });

  // P5: Live execution disabled prevents dispatch of paid tasks
  it("reconcileOnStartup logs skip for paid tasks when live execution is disabled", () => {
    const { task } = store.createTask({
      project_id: "proj-paid",
      objective: "Paid task",
      instructions: "test",
      execution_mode: "claude",
    });
    store.updateStatus(task.task_id, TaskStatus.VALIDATED);
    store.updateStatus(task.task_id, TaskStatus.QUEUED);

    const runners = new Map<string, ExecutionRunner>([["mock", mockRunner], ["claude", mockRunner]]);
    const newRunner = new TaskRunner(store, runners, 1, 1);
    newRunner.setLiveExecutionEnabled(false);
    const result = newRunner.reconcileOnStartup();

    // Task should be in requeued list
    expect(result.requeued).toContain(task.task_id);

    // Check that a log entry about skipping was created
    const logs = store.getLogs(task.task_id);
    const skipLog = logs.find(l => l.message.includes("Skipping dispatch"));
    expect(skipLog).toBeTruthy();
  });
});
