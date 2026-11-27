import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner, type ExecutionRunner } from "../../src/task-runner.js";
import { DelegationManager } from "../../src/delegation.js";
import { ProjectAuth } from "../../src/auth.js";
import { mockRunner } from "../../src/mock-runner.js";
import { TaskStatus } from "../../src/schemas.js";

describe("End-to-end simulated collaboration", () => {
  let db: Database.Database;
  let store: TaskStore;
  let runner: TaskRunner;
  let auth: ProjectAuth;
  let delegation: DelegationManager;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    store = new TaskStore(db);
    auth = new ProjectAuth(db, null, true); // liveExecutionEnabled for delegation tests
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });

    // Create a "Claude orchestrator" runner that delegates to Hermes
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      // Step 1: Delegate to Hermes
      const childResult = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: `Hermes subtask for: ${task.objective}`,
        instructions: `Extract data as instructed: ${task.instructions}`,
        timeout: Math.min(task.timeout, 30),
      });

      // Step 2: Execute child (this uses mock runner internally)
      const completedChild = await delegation.executeChild(childResult.task.task_id);

      // Step 3: Retrieve and "validate" child result
      const childData = completedChild.result ? JSON.parse(completedChild.result) : null;

      if (!childData) {
        return {
          success: false,
          summary: "Hermes delegation returned no result",
          errors: ["No result from child task"],
        };
      }

      // Step 4: Return consolidated result
      return {
        success: true,
        summary: `Orchestration complete: ${task.objective}`,
        result: {
          claude_verification: "passed",
          hermes_child_id: completedChild.task_id,
          hermes_result: childData,
        },
        usage: {
          input_tokens: 150,
          output_tokens: 75,
          cost_usd: 0.002,
          duration_ms: 1000,
        },
      };
    };

    const runners = new Map<string, ExecutionRunner>([
      ["mock", mockRunner],
      ["hermes", mockRunner],
      ["claude", orchestratorRunner],
    ]);
    // Need concurrency > 1 so child can run while parent holds a slot
    runner = new TaskRunner(store, runners, 3);
    delegation = new DelegationManager(store, runner, auth);
  });

  afterEach(() => {
    db.close();
  });

  it("full collaboration: submit -> delegate -> execute -> verify -> result", async () => {
    // Submit parent task
    const { task: parent } = store.createTask({
      project_id: "iucos",
      objective: "Extract metadata from documents",
      instructions: "Read 3 test files and extract summaries",
      execution_mode: "claude",
      timeout: 30,
    });
    store.appendLog(parent.task_id, "info", "Task created");

    // Execute parent (triggers orchestrator -> delegation -> child mock)
    await runner.execute(parent.task_id);

    // Wait for async completion
    await new Promise((r) => setTimeout(r, 2000));

    // Verify parent completed
    const parentResult = store.getTask(parent.task_id);
    expect(parentResult?.status).toBe(TaskStatus.EXECUTION_COMPLETED);

    // Verify child was created and completed
    const children = store.getChildTasks(parent.task_id);
    expect(children.length).toBe(1);
    expect(children[0].status).toBe(TaskStatus.EXECUTION_COMPLETED);
    expect(children[0].execution_mode).toBe("hermes");

    // Verify parent result contains consolidated data
    const result = JSON.parse(parentResult!.result!);
    expect(result.claude_verification).toBe("passed");
    expect(result.hermes_child_id).toBe(children[0].task_id);

    // Verify trace is shared
    expect(children[0].trace_id).toBeTruthy();

    // Verify progress events recorded (including children)
    const progress = store.getProgress(parent.task_id, true);
    expect(progress.length).toBeGreaterThan(0);

    // Verify parent usage includes Claude cost
    expect(parentResult!.usage_cost_usd).toBe(0.002);

    // Verify cost summary aggregates parent + child
    const costSummary = store.getTaskCostSummary(parent.task_id);
    expect(costSummary.claude_cost).toBe(0.002);
    expect(costSummary.hermes_cost).toBe(0); // mock runner returns cost_usd: 0
    expect(costSummary.total_cost).toBe(0.002);
  });

  it("Hermes returns incorrect result -> Claude rejects -> corrects", async () => {
    // Create a runner that simulates rejection and correction
    let attempt = 0;
    const correctingRunner: ExecutionRunner = async (task, _signal) => {
      attempt++;

      if (attempt === 1) {
        // First attempt: delegate, get "wrong" result, reject it
        const child1 = delegation.delegate({
          parent_task_id: task.task_id,
          project_id: task.project_id,
          trace_id: task.trace_id,
          objective: "First attempt",
          instructions: "Extract data",
          timeout: 15,
        });
        await delegation.executeChild(child1.task.task_id);

        // "Reject" and request correction
        store.appendLog(task.task_id, "warn", "Hermes result incorrect, requesting correction");

        const child2 = delegation.delegate({
          parent_task_id: task.task_id,
          project_id: task.project_id,
          trace_id: task.trace_id,
          objective: "Correction: fix previous extraction errors",
          instructions: "Re-extract with corrections",
          timeout: 15,
        });
        await delegation.executeChild(child2.task.task_id);

        return {
          success: true,
          summary: "Corrected after initial rejection",
          result: {
            attempts: 2,
            first_rejected: true,
            correction_applied: true,
          },
          usage: {
            input_tokens: 200,
            output_tokens: 100,
            cost_usd: 0.003,
            duration_ms: 2000,
          },
        };
      }

      return { success: false, summary: "Unexpected call" };
    };

    // Replace claude runner
    const runners = new Map<string, ExecutionRunner>([
      ["mock", mockRunner],
      ["hermes", mockRunner],
      ["claude", correctingRunner],
    ]);
    const correctingTaskRunner = new TaskRunner(store, runners, 3);
    // Update delegation to use new runner
    delegation = new DelegationManager(store, correctingTaskRunner, auth);

    const { task: parent } = store.createTask({
      project_id: "iucos",
      objective: "Extract with correction",
      instructions: "test correction flow",
      execution_mode: "claude",
      timeout: 60,
    });

    await correctingTaskRunner.execute(parent.task_id);
    await new Promise((r) => setTimeout(r, 3000));

    const parentResult = store.getTask(parent.task_id);
    expect(parentResult?.status).toBe(TaskStatus.EXECUTION_COMPLETED);

    const children = store.getChildTasks(parent.task_id);
    expect(children.length).toBe(2); // First attempt + correction

    const result = JSON.parse(parentResult!.result!);
    expect(result.attempts).toBe(2);
    expect(result.correction_applied).toBe(true);

    // Verify rejection was logged
    const logs = store.getLogs(parent.task_id);
    const rejectLog = logs.find((l) => l.message.includes("incorrect"));
    expect(rejectLog).toBeTruthy();

    // Verify cost summary
    const costSummary = store.getTaskCostSummary(parent.task_id);
    expect(costSummary.claude_cost).toBe(0.003);
    expect(costSummary.total_cost).toBe(0.003); // hermes mock cost is 0
  });

  it("parent-child traceability across full lifecycle", async () => {
    const { task: parent } = store.createTask({
      project_id: "iucos",
      objective: "Traceability test",
      instructions: "test",
      execution_mode: "mock",
      timeout: 10,
    });

    await runner.execute(parent.task_id);
    await new Promise((r) => setTimeout(r, 1000));

    // Verify transitions recorded
    const transitions = store.getTransitions(parent.task_id);
    expect(transitions.length).toBeGreaterThan(2);

    // Verify progress events
    const progress = store.getProgress(parent.task_id);
    expect(progress.length).toBeGreaterThan(0);
  });

  it("unauthorized project access rejected in collaboration", () => {
    expect(() =>
      store.createTask({
        project_id: "evil-project",
        objective: "hack",
        instructions: "x",
      }),
    ).not.toThrow(); // Store doesn't check auth - tool layer does

    // But auth check would reject
    expect(auth.isAuthorized("evil-project")).toBe(false);
    expect(auth.isAuthorized("iucos")).toBe(true);
  });

  it("cancellation during delegation", async () => {
    // Create a slow runner that delegates then gets cancelled via timeout
    const slowOrchestrator: ExecutionRunner = async (task, signal) => {
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Long task",
        instructions: "slow",
        timeout: 30,
      });
      // Wait for cancellation signal (timeout will fire)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 10000);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
      return { success: true, summary: "Should not reach here" };
    };

    const runners = new Map<string, ExecutionRunner>([
      ["mock", mockRunner],
      ["hermes", mockRunner],
      ["claude", slowOrchestrator],
    ]);
    const cancelRunner = new TaskRunner(store, runners, 3);
    delegation = new DelegationManager(store, cancelRunner, auth);

    const { task: parent } = store.createTask({
      project_id: "iucos",
      objective: "Cancel test",
      instructions: "test",
      execution_mode: "claude",
      timeout: 2, // 2 second timeout
    });

    cancelRunner.execute(parent.task_id).catch(() => {});
    await new Promise((r) => setTimeout(r, 4000));

    const parentResult = store.getTask(parent.task_id);
    // Should be interrupted due to timeout
    expect(
      [TaskStatus.INTERRUPTED, TaskStatus.CANCELLED].includes(parentResult?.status as TaskStatus),
    ).toBe(true);
  });

  it("cost summary for task with no children returns zeroed hermes cost", () => {
    const { task } = store.createTask({
      project_id: "iucos",
      objective: "Solo task",
      instructions: "no delegation",
    });

    const summary = store.getTaskCostSummary(task.task_id);
    expect(summary.claude_cost).toBe(0);
    expect(summary.hermes_cost).toBe(0);
    expect(summary.total_cost).toBe(0);
  });

  it("cost summary aggregates multiple children", () => {
    const { task: parent } = store.createTask({
      project_id: "iucos",
      objective: "Multi-child cost test",
      instructions: "test",
    });

    // Simulate parent having cost
    store.updateStatus(parent.task_id, TaskStatus.EXECUTION_COMPLETED, {
      summary: "done",
      usage_cost_usd: 0.005,
    });

    // Create child tasks with costs
    const { task: child1 } = store.createTask({
      project_id: "iucos",
      parent_task_id: parent.task_id,
      objective: "Child 1",
      instructions: "c1",
      execution_mode: "hermes",
    });
    store.updateStatus(child1.task_id, TaskStatus.EXECUTION_COMPLETED, {
      summary: "done",
      usage_cost_usd: 0.001,
    });

    const { task: child2 } = store.createTask({
      project_id: "iucos",
      parent_task_id: parent.task_id,
      objective: "Child 2",
      instructions: "c2",
      execution_mode: "hermes",
    });
    store.updateStatus(child2.task_id, TaskStatus.EXECUTION_COMPLETED, {
      summary: "done",
      usage_cost_usd: 0.002,
    });

    const summary = store.getTaskCostSummary(parent.task_id);
    expect(summary.claude_cost).toBe(0.005);
    expect(summary.hermes_cost).toBeCloseTo(0.003);
    expect(summary.total_cost).toBeCloseTo(0.008);
  });
});
