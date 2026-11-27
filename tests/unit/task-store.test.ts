import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { tmpdir } from "os";
import { join } from "path";
import { unlinkSync, existsSync } from "fs";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskStatus } from "../../src/schemas.js";

function createMemoryStore(): { db: Database.Database; store: TaskStore } {
  const db = new Database(":memory:");
  initDatabase(db);
  const store = new TaskStore(db);
  return { db, store };
}

describe("TaskStore", () => {
  let db: Database.Database;
  let store: TaskStore;

  beforeEach(() => {
    ({ db, store } = createMemoryStore());
  });

  afterEach(() => {
    db.close();
  });

  it("creates a task and retrieves it", () => {
    const { task, created } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
    });

    expect(created).toBe(true);
    expect(task.task_id).toMatch(/^task-/);
    expect(task.trace_id).toMatch(/^trace-/);
    expect(task.status).toBe(TaskStatus.CREATED);
    expect(task.project_id).toBe("proj-1");

    const retrieved = store.getTask(task.task_id);
    expect(retrieved).toBeDefined();
    expect(retrieved!.task_id).toBe(task.task_id);
    expect(retrieved!.trace_id).toBe(task.trace_id);
    expect(retrieved!.status).toBe(TaskStatus.CREATED);
  });

  it("updates task status", () => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
    });

    store.updateStatus(task.task_id, TaskStatus.RUNNING, { executor: "claude" });

    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe(TaskStatus.RUNNING);
    expect(updated!.executor).toBe("claude");
    expect(updated!.started_at).toBeDefined();
  });

  it("prevents duplicate with same idempotency_key and same objective", () => {
    const { task: task1, created: created1 } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
      idempotency_key: "key-abc-123",
    });

    const { task: task2, created: created2 } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
      idempotency_key: "key-abc-123",
    });

    expect(created1).toBe(true);
    expect(created2).toBe(false);
    expect(task2.task_id).toBe(task1.task_id);
    expect(task2.objective).toBe("Test objective");
  });

  it("detects payload conflict on idempotency key reuse with different objective", () => {
    store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
      idempotency_key: "key-abc-123",
    });

    expect(() =>
      store.createTask({
        project_id: "proj-1",
        objective: "Different objective",
        instructions: "Different instructions",
        idempotency_key: "key-abc-123",
      })
    ).toThrow(/Idempotency key conflict/i);
  });

  it("project-scoped idempotency: same key different projects = different tasks", () => {
    const { task: task1 } = store.createTask({
      project_id: "proj-A",
      objective: "Same objective",
      instructions: "Same instructions",
      idempotency_key: "shared-key",
    });

    const { task: task2, created } = store.createTask({
      project_id: "proj-B",
      objective: "Same objective",
      instructions: "Same instructions",
      idempotency_key: "shared-key",
    });

    expect(created).toBe(true);
    expect(task1.task_id).not.toBe(task2.task_id);
    expect(task1.project_id).toBe("proj-A");
    expect(task2.project_id).toBe("proj-B");
  });

  it("lists tasks by project", () => {
    store.createTask({ project_id: "proj-A", objective: "A1", instructions: "i1" });
    store.createTask({ project_id: "proj-A", objective: "A2", instructions: "i2" });
    store.createTask({ project_id: "proj-B", objective: "B1", instructions: "i3" });

    const projA = store.listTasks("proj-A");
    const projB = store.listTasks("proj-B");

    expect(projA).toHaveLength(2);
    expect(projB).toHaveLength(1);
    expect(projA.every((t) => t.project_id === "proj-A")).toBe(true);
  });

  it("cancels a running task", () => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
    });

    store.updateStatus(task.task_id, TaskStatus.RUNNING);
    store.cancelTask(task.task_id, "User requested cancellation");

    const cancelled = store.getTask(task.task_id);
    expect(cancelled!.status).toBe(TaskStatus.CANCELLED);
    expect(cancelled!.cancel_reason).toBe("User requested cancellation");
    expect(cancelled!.cancelled_at).toBeDefined();
  });

  it("appends and retrieves log entries", () => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Test objective",
      instructions: "Do the thing",
    });

    store.appendLog(task.task_id, "info", "Starting up");
    store.appendLog(task.task_id, "warn", "Something suspicious");
    store.appendLog(task.task_id, "error", "Failed badly");

    const logs = store.getLogs(task.task_id);
    expect(logs).toHaveLength(3);
    expect(logs[2].level).toBe("error");
    expect(logs[0].message).toBe("Starting up");
  });

  it("records and retrieves progress events", () => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Test progress",
      instructions: "Track progress events",
    });

    // task_created is recorded automatically in createTask
    store.recordProgress(task.task_id, "task_validated");
    store.recordProgress(task.task_id, "execution_claimed", "runner=mock");
    store.recordProgress(task.task_id, "execution_completed");

    const events = store.getProgress(task.task_id);
    expect(events.length).toBe(4); // task_created + 3 manual
    expect(events[0].event_type).toBe("task_created");
    expect(events[1].event_type).toBe("task_validated");
    expect(events[2].event_type).toBe("execution_claimed");
    expect(events[2].detail).toBe("runner=mock");
    expect(events[3].event_type).toBe("execution_completed");
    expect(events[0].task_id).toBe(task.task_id);
    expect(events[0].timestamp).toBeDefined();
  });

  it("retrieves progress events including children", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent task",
      instructions: "Parent instructions",
    });

    const { task: child } = store.createTask({
      project_id: "proj-1",
      objective: "Child task",
      instructions: "Child instructions",
      parent_task_id: parent.task_id,
    });

    store.recordProgress(parent.task_id, "task_validated");
    store.recordProgress(child.task_id, "execution_claimed");

    // Without children: only parent events
    const parentOnly = store.getProgress(parent.task_id, false);
    const parentEventTypes = parentOnly.map(e => e.event_type);
    expect(parentEventTypes).toContain("task_created");
    expect(parentEventTypes).toContain("task_validated");

    // With children: parent events + child events (child has parent_task_id set)
    const withChildren = store.getProgress(parent.task_id, true);
    const allEventTypes = withChildren.map(e => e.event_type);
    expect(allEventTypes).toContain("task_created");
    expect(allEventTypes).toContain("task_validated");
    expect(allEventTypes).toContain("execution_claimed");
  });

  it("persists data across database open/close", () => {
    const tmpFile = join(tmpdir(), `task-store-test-${Date.now()}.db`);

    try {
      // Create and populate
      const db1 = new Database(tmpFile);
      initDatabase(db1);
      const store1 = new TaskStore(db1);
      const { task } = store1.createTask({
        project_id: "proj-persist",
        objective: "Persist me",
        instructions: "Should survive restart",
      });
      const taskId = task.task_id;
      db1.close();

      // Reopen and verify
      const db2 = new Database(tmpFile);
      initDatabase(db2);
      const store2 = new TaskStore(db2);
      const retrieved = store2.getTask(taskId);
      db2.close();

      expect(retrieved).toBeDefined();
      expect(retrieved!.task_id).toBe(taskId);
      expect(retrieved!.objective).toBe("Persist me");
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });
});
