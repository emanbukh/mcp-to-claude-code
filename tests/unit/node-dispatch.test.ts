import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import { DelegationManager } from "../../src/delegation.js";
import { mockRunner } from "../../src/mock-runner.js";
import { claimTaskForNode, ownsTask } from "../../src/node-dispatch.js";

describe("node dispatch", () => {
  let db: Database.Database;
  let store: TaskStore;
  let delegation: DelegationManager;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    store = new TaskStore(db);
    const runner = new TaskRunner(store, new Map([["mock", mockRunner], ["hermes", mockRunner]]), 5);
    delegation = new DelegationManager(store, runner);
  });

  afterEach(() => db.close());

  const queueClaudeTask = (nodeId?: string) => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Node task",
      instructions: "Do work",
      execution_mode: "claude",
      node_id: nodeId,
    });
    store.updateStatus(task.task_id, TaskStatus.QUEUED);
    return task.task_id;
  };

  it("claims a queued task, assigns the node and marks it RUNNING", () => {
    const id = queueClaudeTask();
    const claimed = claimTaskForNode(store, "macbook");
    expect(claimed?.task_id).toBe(id);
    const row = store.getTask(id)!;
    expect(row.status).toBe(TaskStatus.RUNNING);
    expect(row.node_id).toBe("macbook");
    expect(row.started_at).toBeTruthy();
  });

  it("does not hand the same task out twice", () => {
    queueClaudeTask();
    expect(claimTaskForNode(store, "macbook")).not.toBeNull();
    expect(claimTaskForNode(store, "mac-mini")).toBeNull();
    expect(claimTaskForNode(store, "macbook")).toBeNull();
  });

  it("does not let another node take a task assigned to a specific node", () => {
    queueClaudeTask("mac-mini");
    expect(claimTaskForNode(store, "macbook")).toBeNull();
    expect(claimTaskForNode(store, "mac-mini")).not.toBeNull();
  });

  it("ignores non-claude tasks", () => {
    const { task } = store.createTask({ project_id: "proj-1", objective: "x", instructions: "y", execution_mode: "mock" });
    store.updateStatus(task.task_id, TaskStatus.QUEUED);
    expect(claimTaskForNode(store, "macbook")).toBeNull();
  });

  it("lets a claimed task obtain a delegation token that validates", () => {
    const id = queueClaudeTask();
    claimTaskForNode(store, "macbook");
    const token = delegation.createDelegationToken(id);
    expect(delegation.validateDelegationToken(token)?.parentTaskId).toBe(id);
  });

  it("invalidates the delegation token once the node reports a result", () => {
    const id = queueClaudeTask();
    claimTaskForNode(store, "macbook");
    const token = delegation.createDelegationToken(id);
    store.updateStatus(id, TaskStatus.EXECUTION_COMPLETED);
    expect(delegation.validateDelegationToken(token)).toBeNull();
  });

  it("only the claiming node owns the task", () => {
    const id = queueClaudeTask();
    claimTaskForNode(store, "macbook");
    expect(ownsTask(store, "macbook", id)).toBe(true);
    expect(ownsTask(store, "intruder", id)).toBe(false);
    expect(ownsTask(store, "macbook", "task-missing")).toBe(false);
  });
});
