import { describe, it, expect, afterEach } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import { mockRunner, createSlowMockRunner } from "../../src/mock-runner.js";

describe("Process restart reconciliation (R2-006)", () => {
  let tmpDir: string;
  let dbPath: string;

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reconciles RUNNING → INTERRUPTED, QUEUED → executed, CREATED → re-queued on restart", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "restart-test-"));
    dbPath = path.join(tmpDir, "tasks.db");

    // Phase 1: Create tasks in various states, then "crash" (close DB)
    {
      const db1 = new Database(dbPath);
      initDatabase(db1);
      const store1 = new TaskStore(db1);

      // Create a RUNNING task (simulates crash during execution)
      const { task: runningTask } = store1.createTask({
        project_id: "proj-restart",
        objective: "Running task",
        instructions: "Was running when crash happened",
      });
      store1.updateStatus(runningTask.task_id, TaskStatus.VALIDATED);
      store1.updateStatus(runningTask.task_id, TaskStatus.RUNNING, { executor: "mock" });

      // Create a QUEUED task
      const { task: queuedTask } = store1.createTask({
        project_id: "proj-restart",
        objective: "Queued task",
        instructions: "Was queued when crash happened",
      });
      store1.updateStatus(queuedTask.task_id, TaskStatus.VALIDATED);
      store1.updateStatus(queuedTask.task_id, TaskStatus.QUEUED);

      // Create a CREATED task (never got past creation)
      store1.createTask({
        project_id: "proj-restart",
        objective: "Created task",
        instructions: "Was just created when crash happened",
      });

      // Simulate crash
      db1.close();
    }

    // Phase 2: Restart with new DB handle, store, and runner
    const db2 = new Database(dbPath);
    initDatabase(db2);
    const store2 = new TaskStore(db2);

    const slowRunner = createSlowMockRunner(50);
    const runners = new Map([["mock", slowRunner]]);
    const runner2 = new TaskRunner(store2, runners, 5);

    const result = runner2.reconcileOnStartup();

    // RUNNING → INTERRUPTED
    expect(result.interrupted.length).toBe(1);
    const interruptedTask = store2.getTask(result.interrupted[0]);
    expect(interruptedTask!.status).toBe(TaskStatus.INTERRUPTED);
    expect(interruptedTask!.summary).toContain("server restarted");

    // QUEUED and CREATED should be re-queued
    expect(result.requeued.length).toBe(2);

    // Wait for execution to complete
    await new Promise((r) => setTimeout(r, 1500));

    // All requeued tasks should be executed
    for (const taskId of result.requeued) {
      const task = store2.getTask(taskId);
      expect(task!.status).toBe(TaskStatus.EXECUTION_COMPLETED);
    }

    db2.close();
  }, 10000);

  it("protocol_version persists across DB close and reopen", () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "restart-proto-"));
    dbPath = path.join(tmpDir, "tasks.db");

    // Phase 1: Create task and close DB
    let savedTaskId: string;
    {
      const db1 = new Database(dbPath);
      initDatabase(db1);
      const store1 = new TaskStore(db1);
      const { task } = store1.createTask({
        project_id: "proto-test",
        objective: "Protocol version test",
        instructions: "Check that protocol_version survives restart",
      });
      savedTaskId = task.task_id;
      expect(task.protocol_version).toBe("1.0");
      db1.close();
    }

    // Phase 2: Reopen DB and verify protocol_version is still "1.0"
    const db2 = new Database(dbPath);
    initDatabase(db2);
    const store2 = new TaskStore(db2);
    const retrieved = store2.getTask(savedTaskId);
    expect(retrieved).toBeDefined();
    expect(retrieved!.protocol_version).toBe("1.0");
    db2.close();
  });
});
