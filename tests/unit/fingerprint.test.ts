import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";

describe("Request Fingerprint Idempotency", () => {
  let db: Database.Database;
  let store: TaskStore;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    store = new TaskStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("identical full requests with same key return same task", () => {
    const input = {
      project_id: "proj-1",
      objective: "Build feature X",
      instructions: "Implement feature X with tests",
      constraints: ["no breaking changes"],
      budget_usd: 5.0,
      timeout: 600,
      idempotency_key: "fp-key-1",
    };

    const { task: task1, created: created1 } = store.createTask(input);
    const { task: task2, created: created2 } = store.createTask(input);

    expect(created1).toBe(true);
    expect(created2).toBe(false);
    expect(task1.task_id).toBe(task2.task_id);
  });

  it("different instructions with same key causes conflict error", () => {
    store.createTask({
      project_id: "proj-1",
      objective: "Build feature X",
      instructions: "Implement feature X with tests",
      idempotency_key: "fp-key-2",
    });

    expect(() =>
      store.createTask({
        project_id: "proj-1",
        objective: "Build feature X",
        instructions: "Implement feature X WITHOUT tests",
        idempotency_key: "fp-key-2",
      })
    ).toThrow(/Idempotency key conflict/);
  });

  it("different budget with same key causes conflict error", () => {
    store.createTask({
      project_id: "proj-1",
      objective: "Build feature X",
      instructions: "Implement it",
      budget_usd: 5.0,
      idempotency_key: "fp-key-3",
    });

    expect(() =>
      store.createTask({
        project_id: "proj-1",
        objective: "Build feature X",
        instructions: "Implement it",
        budget_usd: 10.0,
        idempotency_key: "fp-key-3",
      })
    ).toThrow(/Idempotency key conflict/);
  });

  it("different constraints with same key causes conflict error", () => {
    store.createTask({
      project_id: "proj-1",
      objective: "Build feature X",
      instructions: "Implement it",
      constraints: ["no breaking changes"],
      idempotency_key: "fp-key-4",
    });

    expect(() =>
      store.createTask({
        project_id: "proj-1",
        objective: "Build feature X",
        instructions: "Implement it",
        constraints: ["allow breaking changes"],
        idempotency_key: "fp-key-4",
      })
    ).toThrow(/Idempotency key conflict/);
  });

  it("different timeout with same key causes conflict error", () => {
    store.createTask({
      project_id: "proj-1",
      objective: "Build feature X",
      instructions: "Implement it",
      timeout: 300,
      idempotency_key: "fp-key-5",
    });

    expect(() =>
      store.createTask({
        project_id: "proj-1",
        objective: "Build feature X",
        instructions: "Implement it",
        timeout: 600,
        idempotency_key: "fp-key-5",
      })
    ).toThrow(/Idempotency key conflict/);
  });

  it("stores request_fingerprint and protocol_version on created tasks", () => {
    const { task } = store.createTask({
      project_id: "proj-1",
      objective: "Check fields",
      instructions: "Verify fingerprint stored",
      protocol_version: "1.0",
      idempotency_key: "fp-key-6",
    });

    expect(task.request_fingerprint).toBeTruthy();
    expect(task.protocol_version).toBe("1.0");
  });
});
