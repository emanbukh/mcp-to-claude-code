import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import { DelegationManager } from "../../src/delegation.js";
import { HermesAdapter } from "../../src/adapters/hermes-adapter.js";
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
    // Parent must be RUNNING for delegation
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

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
    // Verify child inherits parent's trace_id
    expect(child.trace_id).toBe(parent.trace_id);
  });

  it("enforces max delegation depth", () => {
    // Create parent with depth 0
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
      execution_mode: "mock",
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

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

    // Set child to RUNNING so we can attempt delegation from it
    store.updateStatus(child.task_id, TaskStatus.RUNNING);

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
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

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
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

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
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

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

  it("rejects delegation when parent is not RUNNING", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
    });
    // Parent is CREATED, not RUNNING
    expect(() =>
      delegation.delegate({
        parent_task_id: parent.task_id,
        project_id: "proj-1",
        trace_id: parent.trace_id,
        objective: "Child",
        instructions: "Child",
        timeout: 60,
      })
    ).toThrow("Cannot delegate: parent is CREATED, must be RUNNING");
  });

  it("enforces max children per parent limit", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent",
      instructions: "Parent",
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    // Create 5 children (the limit)
    for (let i = 0; i < 5; i++) {
      delegation.delegate({
        parent_task_id: parent.task_id,
        project_id: "proj-1",
        trace_id: parent.trace_id,
        objective: `Child ${i}`,
        instructions: `Child ${i}`,
        timeout: 60,
      });
    }

    // 6th should fail
    expect(() =>
      delegation.delegate({
        parent_task_id: parent.task_id,
        project_id: "proj-1",
        trace_id: parent.trace_id,
        objective: "Child 6",
        instructions: "Child 6",
        timeout: 60,
      })
    ).toThrow("Max children per parent (5) exceeded");
  });

  // P4: Delegation token — valid token works
  it("createDelegationToken returns a valid token for a RUNNING parent", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Token test parent",
      instructions: "Parent",
      timeout: 60,
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    const token = delegation.createDelegationToken(parent.task_id);
    expect(token).toMatch(/^dtkn_/);

    const data = delegation.validateDelegationToken(token);
    expect(data).not.toBeNull();
    expect(data!.parentTaskId).toBe(parent.task_id);
    expect(data!.projectId).toBe("proj-1");
    expect(data!.traceId).toBe(parent.trace_id);
  });

  // P4: Delegation token — rejected for non-RUNNING parent
  it("createDelegationToken rejects non-RUNNING parent", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Not running",
      instructions: "Parent",
    });
    // Parent is CREATED, not RUNNING
    expect(() => delegation.createDelegationToken(parent.task_id))
      .toThrow("Invalid parent");
  });

  // P4: Delegation token — expired token rejected
  it("validateDelegationToken rejects expired token", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Expired token test",
      instructions: "Parent",
      timeout: 1, // 1 second timeout
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    const token = delegation.createDelegationToken(parent.task_id);

    // Manually expire the token by modifying internals
    const tokens = (delegation as any).delegationTokens as Map<string, any>;
    const entry = tokens.get(token);
    entry.expiresAt = Date.now() - 1000; // expired 1 second ago

    const data = delegation.validateDelegationToken(token);
    expect(data).toBeNull();
  });

  // P4: Delegation token — revoked token rejected
  it("revokeDelegationToken invalidates the token", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Revoke test",
      instructions: "Parent",
      timeout: 60,
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    const token = delegation.createDelegationToken(parent.task_id);
    expect(delegation.validateDelegationToken(token)).not.toBeNull();

    delegation.revokeDelegationToken(token);
    expect(delegation.validateDelegationToken(token)).toBeNull();
  });

  // P4: Delegation token — rejected when parent completes
  it("validateDelegationToken rejects token when parent is no longer RUNNING", () => {
    const { task: parent } = store.createTask({
      project_id: "proj-1",
      objective: "Parent completes",
      instructions: "Parent",
      timeout: 60,
    });
    store.updateStatus(parent.task_id, TaskStatus.RUNNING);

    const token = delegation.createDelegationToken(parent.task_id);

    // Complete the parent
    store.updateStatus(parent.task_id, TaskStatus.EXECUTION_COMPLETED, { summary: "done" });

    const data = delegation.validateDelegationToken(token);
    expect(data).toBeNull();
  });
});

describe("HermesAdapter workspace enforcement", () => {
  it("buildArgs includes --in with workspace directory", () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/hermes",
      model: "deepseek",
      maxTurns: 10,
      workspaceDir: "/tmp/test-workspace",
    });

    const fakeTask = {
      task_id: "task-1",
      trace_id: "trace-1",
      instructions: "test instructions",
      timeout: 30,
      execution_mode: "hermes",
    } as any;

    const args = adapter.buildArgs(fakeTask);
    expect(args).toContain("--in");
    const inIdx = args.indexOf("--in");
    expect(args[inIdx + 1]).toBe("/tmp/test-workspace");
  });

  it("buildArgs without workspace does not include --in", () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/hermes",
      model: "deepseek",
      maxTurns: 10,
    });

    const fakeTask = {
      task_id: "task-1",
      trace_id: "trace-1",
      instructions: "test instructions",
      timeout: 30,
      execution_mode: "hermes",
    } as any;

    const args = adapter.buildArgs(fakeTask);
    expect(args).not.toContain("--in");
  });
});
