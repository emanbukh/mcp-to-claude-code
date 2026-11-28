import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner, type ExecutionRunner } from "../../src/task-runner.js";
import { DelegationManager } from "../../src/delegation.js";
import { ProjectAuth } from "../../src/auth.js";
import { registerAllTools } from "../../src/register-tools.js";
import { mockRunner } from "../../src/mock-runner.js";
import { TaskStatus } from "../../src/schemas.js";
import type { Config } from "../../src/config.js";
import fs from "fs";
import path from "path";

type ToolContent = Array<{ type: string; text: string }>;

function parseResult(result: { content?: unknown }): unknown {
  return JSON.parse((result.content as ToolContent)[0].text);
}

describe("Production E2E: delegation through MCP", () => {
  let db: Database.Database;
  let store: TaskStore;
  let auth: ProjectAuth;
  let runner: TaskRunner;
  let delegation: DelegationManager;
  let client: Client;
  let mcpServer: McpServer;
  let runtimeDir: string;

  beforeEach(async () => {
    db = new Database(":memory:");
    initDatabase(db);
    store = new TaskStore(db);
    auth = new ProjectAuth(db, "test-token", true); // liveExec enabled, with auth token
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });

    runtimeDir = `/tmp/mcp-e2e-test-${Date.now()}`;
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(path.join(runtimeDir, "artifacts"), { recursive: true });

    const fakeClaude = path.join(runtimeDir, "claude");
    fs.writeFileSync(fakeClaude, '#!/bin/sh\necho "1.0.0 (Claude Code)"\n');
    fs.chmodSync(fakeClaude, 0o755);
  });

  function setupStack(orchestratorRunner: ExecutionRunner) {
    const runners = new Map<string, ExecutionRunner>([
      ["mock", mockRunner],
      ["hermes", mockRunner],
      ["claude", orchestratorRunner],
    ]);
    runner = new TaskRunner(store, runners, 5);
    delegation = new DelegationManager(store, runner, auth);

    const config: Config = {
      port: 0,
      claudePath: path.join(runtimeDir, "claude"),
      hermesPath: "/usr/bin/false",
      runtimeDir,
      maxConcurrent: 5,
      defaultTimeout: 300,
      logLevel: "info",
      liveExecutionEnabled: true,
      authToken: "test-token",
    };

    mcpServer = new McpServer({ name: "mcp-e2e-test", version: "0.1.0" });
    registerAllTools(mcpServer, config, store, runner, auth);
  }

  async function connectClient(): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    client = new Client({ name: "e2e-test-client", version: "0.1.0" });
    await client.connect(clientTransport);
    return client;
  }

  afterEach(async () => {
    if (client) await client.close().catch(() => {});
    if (mcpServer) await mcpServer.close().catch(() => {});
    db.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  it("full chain: claude task delegates to hermes, result consolidated via MCP", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      // Delegate to hermes via DelegationManager
      const childResult = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: `Hermes extraction for: ${task.objective}`,
        instructions: `Extract structured data: ${task.instructions}`,
        timeout: 30,
      });

      const completedChild = await delegation.executeChild(childResult.task.task_id);
      const childData = completedChild.result ? JSON.parse(completedChild.result) : null;

      return {
        success: true,
        summary: `Orchestration complete: ${task.objective}`,
        result: {
          claude_verification: "passed",
          hermes_child_id: completedChild.task_id,
          hermes_result: childData,
        },
        usage: { input_tokens: 150, output_tokens: 75, cost_usd: 0.002, duration_ms: 1000 },
      };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    // Submit task via MCP tool
    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Extract metadata from documents",
        instructions: "Read 3 test files and extract summaries",
        execution_mode: "claude",
        timeout: 30,
      },
    });
    const created = parseResult(createResult) as { task_id: string; trace_id: string };
    expect(created.task_id).toBeTruthy();

    // Wait for execution
    await new Promise((r) => setTimeout(r, 3000));

    // Verify via claude_result MCP tool
    const resultResp = await client.callTool({
      name: "claude_result",
      arguments: { task_id: created.task_id },
    });
    const data = parseResult(resultResp) as { status: string; result: { claude_verification: string; hermes_child_id: string } };
    expect(data.status).toBe("EXECUTION_COMPLETED");
    expect(data.result.claude_verification).toBe("passed");
    expect(data.result.hermes_child_id).toBeTruthy();

    // Verify via claude_progress MCP tool
    const progressResp = await client.callTool({
      name: "claude_progress",
      arguments: { task_id: created.task_id },
    });
    const progress = parseResult(progressResp) as {
      children: Array<{ task_id: string; trace_id: string; status: string; execution_mode: string }>;
      cost: { total_cost: number };
      trace_id: string;
    };
    expect(progress.children).toHaveLength(1);
    expect(progress.children[0].execution_mode).toBe("hermes");
    expect(progress.children[0].status).toBe("EXECUTION_COMPLETED");
    // Verify parent-child trace_id equality
    expect(progress.children[0].trace_id).toBe(progress.trace_id);
    expect(progress.cost.total_cost).toBeGreaterThan(0);
  });

  it("rejection + correction: first child wrong, second child corrected", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      // First attempt
      const child1 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "First extraction attempt",
        instructions: "Extract data",
        timeout: 15,
      });
      await delegation.executeChild(child1.task.task_id);

      // Log rejection
      store.appendLog(task.task_id, "warn", "Hermes result incorrect, requesting correction");

      // Correction attempt
      const child2 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Correction: fix extraction errors",
        instructions: "Re-extract with corrections",
        timeout: 15,
      });
      await delegation.executeChild(child2.task.task_id);

      return {
        success: true,
        summary: "Corrected after initial rejection",
        result: { attempts: 2, correction_applied: true },
        usage: { input_tokens: 200, output_tokens: 100, cost_usd: 0.003, duration_ms: 2000 },
      };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Extract with correction",
        instructions: "test correction flow",
        execution_mode: "claude",
        timeout: 60,
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    await new Promise((r) => setTimeout(r, 4000));

    const progressResp = await client.callTool({
      name: "claude_progress",
      arguments: { task_id: created.task_id },
    });
    const progress = parseResult(progressResp) as {
      status: string;
      children: Array<{ task_id: string; status: string }>;
      result: { attempts: number; correction_applied: boolean };
      logs: Array<{ message: string }>;
    };
    expect(progress.status).toBe("EXECUTION_COMPLETED");
    expect(progress.children).toHaveLength(2);
    expect(progress.result.attempts).toBe(2);
    expect(progress.result.correction_applied).toBe(true);

    // Verify rejection was logged
    const rejectLog = progress.logs.find((l) => l.message.includes("incorrect"));
    expect(rejectLog).toBeTruthy();
  });

  it("parent-child trace_id equality through full chain", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Trace test child",
        instructions: "Test trace propagation",
        timeout: 15,
      });
      await delegation.executeChild(child.task.task_id);
      return { success: true, summary: "Trace test done", result: { child_id: child.task.task_id } };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Trace ID test",
        instructions: "verify trace propagation",
        execution_mode: "claude",
        timeout: 30,
      },
    });
    const created = parseResult(createResult) as { task_id: string; trace_id: string };

    await new Promise((r) => setTimeout(r, 2000));

    const children = store.getChildTasks(created.task_id);
    expect(children).toHaveLength(1);
    expect(children[0].trace_id).toBe(created.trace_id);
  });

  it("cancellation propagates to children", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, signal) => {
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Long running child",
        instructions: "slow work",
        timeout: 30,
      });
      // Don't execute child — wait for cancel signal
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 10000);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); });
      });
      return { success: true, summary: "Should not reach" };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Cancel propagation test",
        instructions: "test",
        execution_mode: "claude",
        timeout: 2, // 2s timeout triggers cancellation
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    await new Promise((r) => setTimeout(r, 4000));

    const parent = store.getTask(created.task_id);
    expect([TaskStatus.INTERRUPTED, TaskStatus.CANCELLED].includes(parent?.status as TaskStatus)).toBe(true);

    // Child should also be cancelled
    const children = store.getChildTasks(created.task_id);
    if (children.length > 0) {
      const childStatuses = new Set([TaskStatus.CANCELLED, TaskStatus.FAILED, TaskStatus.INTERRUPTED]);
      expect(childStatuses.has(children[0].status as TaskStatus)).toBe(true);
    }
  });

  it("unauthorized project rejected via MCP", async () => {
    setupStack(mockRunner);
    await connectClient();

    const result = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "evil-project",
        objective: "hack",
        instructions: "x",
      },
    });
    expect(result.isError).toBe(true);
    const parsed = parseResult(result) as { error: string };
    expect(parsed.error).toContain("not authorized");
  });

  it("direct hermes mode rejected via MCP", async () => {
    setupStack(mockRunner);
    await connectClient();

    const result = await client.callTool({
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
  });

  it("claude_progress returns full parent+child tree", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      const child1 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Child A",
        instructions: "Work A",
        timeout: 15,
      });
      await delegation.executeChild(child1.task.task_id);

      const child2 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Child B",
        instructions: "Work B",
        timeout: 15,
      });
      await delegation.executeChild(child2.task.task_id);

      return {
        success: true,
        summary: "Multi-child orchestration",
        result: { children_completed: 2 },
        usage: { cost_usd: 0.005 },
      };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Multi-child progress test",
        instructions: "test progress tool",
        execution_mode: "claude",
        timeout: 60,
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    await new Promise((r) => setTimeout(r, 4000));

    const progressResp = await client.callTool({
      name: "claude_progress",
      arguments: { task_id: created.task_id },
    });
    const progress = parseResult(progressResp) as {
      task_id: string;
      status: string;
      children: Array<{ task_id: string; status: string; objective: string }>;
      progress_events: Array<{ event_type: string }>;
      state_transitions: Array<{ to_status: string }>;
      cost: { claude_cost: number; hermes_cost: number; total_cost: number };
    };

    expect(progress.status).toBe("EXECUTION_COMPLETED");
    expect(progress.children).toHaveLength(2);
    expect(progress.children[0].objective).toBe("Child A");
    expect(progress.children[1].objective).toBe("Child B");
    expect(progress.progress_events.length).toBeGreaterThan(0);
    expect(progress.state_transitions.length).toBeGreaterThan(0);
    expect(progress.cost.claude_cost).toBe(0.005);
    expect(progress.cost.total_cost).toBeGreaterThan(0);
  });

  it("claude_progress shows delegation_requested and delegation_completed events", async () => {
    const orchestratorRunner: ExecutionRunner = async (task, _signal) => {
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Progress event test child",
        instructions: "Verify events",
        timeout: 15,
      });
      await delegation.executeChild(child.task.task_id);
      return {
        success: true,
        summary: "Progress event test done",
        result: { child_id: child.task.task_id },
        usage: { cost_usd: 0.001 },
      };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Delegation progress events",
        instructions: "test progress events",
        execution_mode: "claude",
        timeout: 30,
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    await new Promise((r) => setTimeout(r, 3000));

    const progressResp = await client.callTool({
      name: "claude_progress",
      arguments: { task_id: created.task_id },
    });
    const progress = parseResult(progressResp) as {
      status: string;
      progress_events: Array<{ event_type: string; detail: string | null }>;
      children: Array<{ task_id: string; status: string }>;
    };

    expect(progress.status).toBe("EXECUTION_COMPLETED");

    // Verify delegation progress events are present
    const eventTypes = progress.progress_events.map((e) => e.event_type);
    expect(eventTypes).toContain("delegation_requested");
    expect(eventTypes).toContain("delegation_started");
    expect(eventTypes).toContain("delegation_completed");

    // Children should show completion
    expect(progress.children.length).toBeGreaterThan(0);
    expect(progress.children[0].status).toBe("EXECUTION_COMPLETED");
  });

  it("parent cancellation via claude_cancel propagates to children", async () => {
    let parentResolve: (() => void) | undefined;
    const orchestratorRunner: ExecutionRunner = async (task, signal) => {
      // Create a child task (won't execute — just sits there)
      const child = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Long child work",
        instructions: "slow work",
        timeout: 30,
      });
      // Wait for cancellation or long timeout
      await new Promise<void>((resolve, reject) => {
        parentResolve = resolve;
        const timer = setTimeout(resolve, 30000);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); });
      });
      return { success: true, summary: "Should not reach" };
    };

    setupStack(orchestratorRunner);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Cancel propagation via claude_cancel",
        instructions: "test explicit cancel",
        execution_mode: "claude",
        timeout: 60,
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    // Wait until it's RUNNING
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 200));
      const statusResp = await client.callTool({ name: "claude_status", arguments: { task_id: created.task_id } });
      const st = parseResult(statusResp) as { status: string };
      if (st.status === "RUNNING") break;
    }

    // Cancel via claude_cancel
    const cancelResult = await client.callTool({
      name: "claude_cancel",
      arguments: { task_id: created.task_id },
    });
    const cancelData = parseResult(cancelResult) as { cancelled: boolean };
    expect(cancelData.cancelled).toBe(true);

    // Wait for final state
    await new Promise(r => setTimeout(r, 2000));

    const parent = store.getTask(created.task_id);
    expect(parent?.status).toBe(TaskStatus.CANCELLED);

    // Children should also be cancelled
    const children = store.getChildTasks(created.task_id);
    if (children.length > 0) {
      const terminalStatuses = new Set([TaskStatus.CANCELLED, TaskStatus.FAILED, TaskStatus.INTERRUPTED]);
      expect(terminalStatuses.has(children[0].status as TaskStatus)).toBe(true);
    }
  });

  it("parent fails when corrected result is still wrong", async () => {
    // Simulate: orchestrator delegates twice, both children return wrong data
    const alwaysWrongOrchestrator: ExecutionRunner = async (task, _signal) => {
      // First attempt — child returns wrong data
      const child1 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "First extraction",
        instructions: "Extract word count",
        timeout: 15,
      });
      const completed1 = await delegation.executeChild(child1.task.task_id);
      const c1Result = completed1.result ? JSON.parse(completed1.result) : null;
      const wc1 = c1Result?.summary ?? "unknown";

      // Second attempt — still wrong (mock always returns same thing)
      const child2 = delegation.delegate({
        parent_task_id: task.task_id,
        project_id: task.project_id,
        trace_id: task.trace_id,
        objective: "Correction attempt",
        instructions: "Re-extract word count",
        timeout: 15,
      });
      const completed2 = await delegation.executeChild(child2.task.task_id);
      const c2Result = completed2.result ? JSON.parse(completed2.result) : null;
      const wc2 = c2Result?.summary ?? "unknown";

      // Both returned mock data, not word_count=42 — verification fails
      return {
        success: false,
        summary: `Verification failed: first_wc=${wc1}, second_wc=${wc2}, expected=42`,
        errors: ["Corrected result still does not match expected word_count=42"],
        usage: { cost_usd: 0.003 },
      };
    };

    setupStack(alwaysWrongOrchestrator);
    await connectClient();

    const createResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Extract word count (always wrong)",
        instructions: "Both attempts return wrong data",
        execution_mode: "claude",
        timeout: 30,
      },
    });
    const created = parseResult(createResult) as { task_id: string };

    await new Promise((r) => setTimeout(r, 4000));

    const resultResp = await client.callTool({
      name: "claude_result",
      arguments: { task_id: created.task_id },
    });
    const data = parseResult(resultResp) as { status: string; summary: string; errors: string[] };
    expect(data.status).toBe("FAILED");
    expect(data.summary).toContain("Verification failed");
    expect(data.errors).toBeDefined();
    expect(data.errors.some((e: string) => e.includes("word_count=42"))).toBe(true);

    // Verify 2 children were created
    const progressResp = await client.callTool({
      name: "claude_progress",
      arguments: { task_id: created.task_id },
    });
    const progress = parseResult(progressResp) as { children: Array<{ task_id: string }> };
    expect(progress.children).toHaveLength(2);
  });

  it("live execution disabled rejects claude mode via MCP", async () => {
    // Create separate auth with live exec disabled
    const restrictedAuth = new ProjectAuth(db, "test-token", false);
    restrictedAuth.registerProject({ project_id: "restricted", name: "Restricted", owner: "test" });

    const config: Config = {
      port: 0,
      claudePath: path.join(runtimeDir, "claude"),
      hermesPath: "/usr/bin/false",
      runtimeDir,
      maxConcurrent: 5,
      defaultTimeout: 300,
      logLevel: "info",
      liveExecutionEnabled: false,
      authToken: "test-token",
    };

    const runners = new Map<string, ExecutionRunner>([["mock", mockRunner]]);
    const restrictedRunner = new TaskRunner(store, runners, 5);

    const restrictedMcp = new McpServer({ name: "restricted-test", version: "0.1.0" });
    registerAllTools(restrictedMcp, config, store, restrictedRunner, restrictedAuth);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await restrictedMcp.connect(serverTransport);
    const restrictedClient = new Client({ name: "restricted-client", version: "0.1.0" });
    await restrictedClient.connect(clientTransport);

    try {
      const result = await restrictedClient.callTool({
        name: "claude_task",
        arguments: {
          project_id: "restricted",
          objective: "test",
          instructions: "test",
          execution_mode: "claude",
        },
      });
      expect(result.isError).toBe(true);
      const parsed = parseResult(result) as { error: string };
      expect(parsed.error).toContain("Live execution is disabled");
    } finally {
      await restrictedClient.close();
      await restrictedMcp.close();
    }
  });
});
