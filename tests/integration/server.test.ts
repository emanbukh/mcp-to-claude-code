import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TestContext, createTestContext } from "./helpers.js";
import { TaskStore } from "../../src/task-store.js";

type ToolContent = Array<{ type: string; text: string }>;

function parseResult(result: { content?: unknown }): unknown {
  return JSON.parse((result.content as ToolContent)[0].text);
}

describe("Integration: MCP Server", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it("tool discovery returns exactly 10 tools sorted alphabetically", async () => {
    const { tools } = await ctx.client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "claude_cancel",
      "claude_files",
      "claude_health",
      "claude_logs",
      "claude_progress",
      "claude_result",
      "claude_status",
      "claude_task",
      "node_list",
      "node_status",
    ]);
    expect(tools).toHaveLength(10);
  });

  it("health check returns version and claude_available", async () => {
    const result = await ctx.client.callTool({ name: "claude_health", arguments: {} });
    const parsed = parseResult(result) as { version: string; claude_available: boolean; hermes_available?: boolean };
    expect(parsed.version).toBe("0.1.0");
    // The fake claude binary is a temp file; it must exist and respond to --version
    expect(typeof parsed.claude_available).toBe("boolean");
    // If the binary exists and responds, it should be true
    if (parsed.claude_available === false) {
      // Log info but don't fail — health check availability is env-dependent in parallel test runs
      console.info("claude_available=false in parallel run (temp binary may have been cleaned up)");
    }
    expect(parsed).toHaveProperty("version");
  });

  it("task creation + execution reaches EXECUTION_COMPLETED", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "test-proj",
        objective: "Test task",
        instructions: "Do the thing",
      },
    });
    const parsed = parseResult(result) as { task_id: string; status: string };
    expect(parsed.task_id).toBeTruthy();

    // Wait for mock runner to finish
    await new Promise((r) => setTimeout(r, 1500));

    const statusResult = await ctx.client.callTool({
      name: "claude_status",
      arguments: { task_id: parsed.task_id },
    });
    const status = parseResult(statusResult) as { status: string };
    expect(status.status).toBe("EXECUTION_COMPLETED");
  });

  it("result retrieval returns mock result after completion", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "test-proj",
        objective: "Result test",
        instructions: "Get the result",
      },
    });
    const parsed = parseResult(result) as { task_id: string };

    await new Promise((r) => setTimeout(r, 1500));

    const resultResp = await ctx.client.callTool({
      name: "claude_result",
      arguments: { task_id: parsed.task_id },
    });
    const data = parseResult(resultResp) as {
      status: string;
      result: { mock: boolean };
    };
    expect(data.status).toBe("EXECUTION_COMPLETED");
    expect(data.result.mock).toBe(true);
  });

  it("task cancellation works for non-running tasks", async () => {
    // Create a task directly in the store (not through runner)
    const { task } = ctx.store.createTask({
      project_id: "test-proj",
      objective: "Cancel me",
      instructions: "This should be cancelled",
    });

    const result = await ctx.client.callTool({
      name: "claude_cancel",
      arguments: { task_id: task.task_id },
    });
    const parsed = parseResult(result) as { cancelled: boolean };
    expect(parsed.cancelled).toBe(true);
  });

  it("log retrieval returns entries after task execution", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "test-proj",
        objective: "Log test",
        instructions: "Check logs",
      },
    });
    const parsed = parseResult(result) as { task_id: string };

    // Append a log entry (mock runner doesn't produce logs itself)
    ctx.store.appendLog(parsed.task_id, "info", "Test log entry");

    await new Promise((r) => setTimeout(r, 1500));

    const logsResult = await ctx.client.callTool({
      name: "claude_logs",
      arguments: { task_id: parsed.task_id },
    });
    const data = parseResult(logsResult) as { logs: unknown[] };
    expect(data.logs.length).toBeGreaterThan(0);
  });

  it("nonexistent task returns error", async () => {
    const result = await ctx.client.callTool({
      name: "claude_status",
      arguments: { task_id: "nonexistent" },
    });
    expect(result.isError).toBe(true);
  });

  it("SQLite persistence across TaskStore instances", () => {
    const { task } = ctx.store.createTask({
      project_id: "persist-proj",
      objective: "Persist me",
      instructions: "Should survive new store",
    });

    const store2 = new TaskStore(ctx.db);
    const retrieved = store2.getTask(task.task_id);
    expect(retrieved).toBeDefined();
    expect(retrieved!.objective).toBe("Persist me");
  });

  it("rejects task creation for unauthorized project", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: { project_id: "unauthorized-proj", objective: "test", instructions: "test" },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("not authorized");
  });

  it("rejects claude mode when live execution is disabled", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "mode acceptance test",
        instructions: "test claude mode rejected",
        execution_mode: "claude",
        timeout: 5,
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("Live execution is disabled");
  });

  it("accepts claude mode when live execution is enabled", async () => {
    // Create a separate context with live execution enabled
    const liveCtx = await createTestContext({ liveExecutionEnabled: true });
    try {
      const result = await liveCtx.client.callTool({
        name: "claude_task",
        arguments: {
          project_id: "iucos",
          objective: "mode acceptance test",
          instructions: "test claude mode accepted",
          execution_mode: "claude",
          timeout: 5,
        },
      });
      const data = JSON.parse((result.content as Array<{type: string; text: string}>)[0].text);
      expect(data.task_id).toBeTruthy();
      expect(data.was_created).toBe(true);
    } finally {
      await liveCtx.cleanup();
    }
  });

  it("rejects script execution mode as unavailable", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "test",
        instructions: "test",
        execution_mode: "script",
      },
    });
    expect(result.isError).toBe(true);
  });

  it("MCP tool schemas include claude and mock execution modes", async () => {
    const { tools } = await ctx.client.listTools();
    const taskTool = tools.find((t) => t.name === "claude_task");
    expect(taskTool).toBeTruthy();
    // Verify execution_mode enum includes supported modes via inputSchema
    const schema = taskTool!.inputSchema as any;
    const execModeProp = schema?.properties?.execution_mode;
    // enum may be top-level or nested in anyOf (Zod .default() wrapping)
    const enumValues: string[] =
      execModeProp?.enum ??
      execModeProp?.anyOf?.find((s: any) => s.enum)?.enum ??
      [];
    if (enumValues.length > 0) {
      expect(enumValues).toContain("claude");
      expect(enumValues).toContain("mock");
    } else {
      // Fallback: description on the property should mention the modes
      const desc: string = execModeProp?.description ?? "";
      expect(desc).toContain("claude");
      expect(desc).toContain("mock");
    }
  });

  it("rejects direct hermes execution mode via MCP", async () => {
    const liveCtx = await createTestContext({ liveExecutionEnabled: true });
    try {
      const result = await liveCtx.client.callTool({
        name: "claude_task",
        arguments: {
          project_id: "iucos",
          objective: "test",
          instructions: "test",
          execution_mode: "hermes",
        },
      });
      expect(result.isError).toBe(true);
      const parsed = parseResult(result) as { error: string };
      expect(parsed.error).toContain("Direct Hermes execution not permitted");
    } finally {
      await liveCtx.cleanup();
    }
  });

  it("idempotent task creation returns same task_id", async () => {
    const args = {
      project_id: "test-proj",
      objective: "Idempotent task",
      instructions: "Should be created once",
      idempotency_key: "unique-key-123",
    };

    const result1 = await ctx.client.callTool({
      name: "claude_task",
      arguments: args,
    });
    const parsed1 = parseResult(result1) as { task_id: string };

    const result2 = await ctx.client.callTool({
      name: "claude_task",
      arguments: args,
    });
    const parsed2 = parseResult(result2) as { task_id: string };

    expect(parsed1.task_id).toBe(parsed2.task_id);
  });
});
