import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import { DelegationManager } from "../../src/delegation.js";
import { mockRunner } from "../../src/mock-runner.js";

describe("DelegationManager", () => {
  let db: Database.Database;
  let store: TaskStore;
  let runner: TaskRunner;
  let delegation: DelegationManager;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    store = new TaskStore(db);
    const runners = new Map([["mock", mockRunner], ["hermes", mockRunner]]);
    runner = new TaskRunner(store, runners, 5);
    delegation = new DelegationManager(store, runner);
  });

  afterEach(() => {
    db.close();
  });

  it("creates child task with correct parent_task_id", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent task",
      instructions: "Do parent work",
      execution_mode: "mock",
    });

    const { task: child, created } = delegation.delegate({
      parent_task_id: parent.task_id,
      project_id: "proj-1",
      trace_id: parent.trace_id,
      objective: "Child task",
      instructions: "Do child work",
      timeout: 60,
    });

    expect(created).toBe(true);
    expect(child.parent_task_id).toBe(parent.task_id);
    expect(child.execution_mode).toBe("hermes");
    expect(child.delegation_depth).toBe(1);
  });

  it("enforces max delegation depth", () => {
    // Create parent with depth 0
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
      execution_mode: "mock",
    });

    // Delegate to create child at depth 1
    const { task: child } = delegation.delegate({
      parent_task_id: parent.task_id,
      project_id: "proj-1",
      trace_id: parent.trace_id,
      objective: "Child",
      instructions: "Child",
      timeout: 60,
    });

    expect(child.delegation_depth).toBe(1);

    // Attempting to delegate from the child (depth 1) should fail
    expect(() =>
      delegation.delegate({
        parent_task_id: child.task_id,
        project_id: "proj-1",
        trace_id: parent.trace_id,
        objective: "Grandchild",
        instructions: "Grandchild",
        timeout: 60,
      })
    ).toThrow("Max delegation depth");
  });

  it("rejects project mismatch", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
    });

    expect(() =>
      delegation.delegate({
        parent_task_id: parent.task_id,
        project_id: "proj-different",
        trace_id: parent.trace_id,
        objective: "Child",
        instructions: "Child",
        timeout: 60,
      })
    ).toThrow("Project mismatch");
  });

  it("rejects when parent task not found", () => {
    expect(() =>
      delegation.delegate({
        parent_task_id: "nonexistent",
        project_id: "proj-1",
        trace_id: "trace-1",
        objective: "Child",
        instructions: "Child",
        timeout: 60,
      })
    ).toThrow("Parent task not found");
  });

  it("getChildTasks returns children", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
    });

    delegation.delegate({
      parent_task_id: parent.task_id,
      project_id: "proj-1",
      trace_id: parent.trace_id,
      objective: "Child 1",
      instructions: "Child 1",
      timeout: 60,
    });

    delegation.delegate({
      parent_task_id: parent.task_id,
      project_id: "proj-1",
      trace_id: parent.trace_id,
      objective: "Child 2",
      instructions: "Child 2",
      timeout: 60,
    });

    const children = delegation.getChildTasks(parent.task_id);
    expect(children).toHaveLength(2);
    expect(children[0].objective).toBe("Child 1");
    expect(children[1].objective).toBe("Child 2");
  });

  it("executeChild completes the child task", async () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
    });

    const { task: child } = delegation.delegate({
      parent_task_id: parent.task_id,
      project_id: "proj-1",
      trace_id: parent.trace_id,
      objective: "Child to execute",
      instructions: "Execute me",
      timeout: 60,
    });

    const completed = await delegation.executeChild(child.task_id);
    expect(completed.status).toBe(TaskStatus.EXECUTION_COMPLETED);
  });
});
