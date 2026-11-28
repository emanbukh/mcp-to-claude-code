import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner, type ExecutionRunner, type RunnerResult } from "../../src/task-runner.js";
import { mockRunner } from "../../src/mock-runner.js";
import { registerAllTools } from "../../src/register-tools.js";
import { ProjectAuth } from "../../src/auth.js";
import { DelegationManager } from "../../src/delegation.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Server } from "node:http";
import type { Config } from "../../src/config.js";

type ToolContent = Array<{ type: string; text: string }>;
function parseResult(result: { content?: unknown }): unknown {
  return JSON.parse((result.content as ToolContent)[0].text);
}

// A "Claude orchestrator" runner that uses the REAL DelegationManager
function createOrchestratorRunner(delegation: DelegationManager, store: TaskStore): ExecutionRunner {
  return async (task, _signal) => {
    // Delegate to hermes
    const child = delegation.delegate({
      parent_task_id: task.task_id,
      project_id: task.project_id,
      trace_id: task.trace_id,
      objective: `Extract data for: ${task.objective}`,
      instructions: task.instructions,
      timeout: Math.min(task.timeout, 30),
    });

    // Execute and wait
    const completed = await delegation.executeChild(child.task.task_id);
    const childResult = completed.result ? JSON.parse(completed.result) : null;

    return {
      success: true,
      summary: `Orchestration complete: ${task.objective}`,
      result: {
        claude_verified: true,
        child_task_id: completed.task_id,
        child_result: childResult,
        child_status: completed.status,
      },
      usage: { input_tokens: 100, output_tokens: 50, cost_usd: 0.002, duration_ms: 500 },
    };
  };
}

describe("Production HTTP Integration", () => {
  let server: Server;
  let client: Client;
  let port: number;
  let db: Database.Database;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = `/tmp/mcp-prod-test-${Date.now()}`;
    fs.mkdirSync(path.join(tmpDir, "artifacts"), { recursive: true });

    db = new Database(path.join(tmpDir, "test.db"));
    initDatabase(db);

    const store = new TaskStore(db);
    const auth = new ProjectAuth(db, null, true); // liveExec enabled for testing
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });

    const runners = new Map<string, ExecutionRunner>();
    const taskRunner = new TaskRunner(store, runners, 1, 1);
    const delegation = new DelegationManager(store, taskRunner, auth);

    // Register runners AFTER delegation is created
    runners.set("mock", mockRunner);
    runners.set("claude", createOrchestratorRunner(delegation, store));
    runners.set("hermes", mockRunner); // hermes child uses mock

    // Create Express + MCP server
    const app = express();
    app.use(express.json({ limit: "1mb" }));

    const transports = new Map<string, StreamableHTTPServerTransport>();

    const config: Config = {
      port: 0,
      claudePath: "",
      hermesPath: "",
      runtimeDir: tmpDir,
      maxConcurrent: 1,
      defaultTimeout: 300,
      logLevel: "info",
      liveExecutionEnabled: true,
      authToken: null,
    };

    app.post("/mcp", async (req, res) => {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      if (sessionId && transports.has(sessionId)) {
        await transports.get(sessionId)!.handleRequest(req, res, req.body);
        return;
      }
      if (sessionId) { res.status(404).json({ error: "Session not found" }); return; }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
      transport.onclose = () => { if (transport.sessionId) transports.delete(transport.sessionId); };
      const mcpServer = new McpServer({ name: "test", version: "0.1.0" });
      registerAllTools(mcpServer, config, store, taskRunner, auth);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
      if (transport.sessionId) transports.set(transport.sessionId, transport);
    });

    // Internal delegation endpoints
    app.post("/internal/delegate", async (req, res) => {
      try {
        const { parent_task_id, objective, instructions, timeout } = req.body;
        const parent = store.getTask(parent_task_id);
        if (!parent) return res.status(404).json({ error: "Parent not found" });
        const result = delegation.delegate({
          parent_task_id,
          project_id: parent.project_id,
          trace_id: parent.trace_id,
          objective,
          instructions,
          timeout: timeout ?? 30,
        });
        if (result.created) delegation.executeChild(result.task.task_id).catch(() => {});
        res.json({ task_id: result.task.task_id, trace_id: result.task.trace_id, status: result.task.status });
      } catch (err) { res.status(500).json({ error: String(err) }); }
    });

    app.get("/internal/task/:taskId", (req, res) => {
      const task = store.getTask(req.params.taskId);
      if (!task) return res.status(404).json({ error: "Not found" });
      const parse = (s: string | null) => { if (!s) return undefined; try { return JSON.parse(s); } catch { return s; } };
      res.json({ task_id: task.task_id, trace_id: task.trace_id, status: task.status, summary: task.summary, result: parse(task.result) });
    });

    // Start on random port
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    port = (server.address() as { port: number }).port;

    // Connect MCP client
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    client = new Client({ name: "prod-test", version: "1.0.0" });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
    server?.close();
    db?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("full delegation chain through production HTTP path", async () => {
    const result = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Production HTTP delegation test",
        instructions: "Delegate extraction to Hermes",
        execution_mode: "claude",
        timeout: 30,
      },
    });
    const task = parseResult(result) as { task_id: string; was_created: boolean };
    expect(task.task_id).toBeTruthy();
    expect(task.was_created).toBe(true);

    // Wait for chain to complete
    await new Promise(r => setTimeout(r, 3000));

    // Check status
    const statusResult = await client.callTool({ name: "claude_status", arguments: { task_id: task.task_id } });
    const status = parseResult(statusResult) as { status: string };
    expect(status.status).toBe("EXECUTION_COMPLETED");

    // Check progress shows children
    const progressResult = await client.callTool({ name: "claude_progress", arguments: { task_id: task.task_id } });
    const progress = parseResult(progressResult) as {
      children: Array<{ task_id: string; trace_id: string }>;
      trace_id: string;
    };
    expect(progress.children.length).toBeGreaterThan(0);
    expect(progress.children[0].trace_id).toBe(progress.trace_id); // shared trace

    // Check result has child data
    const fullResult = await client.callTool({ name: "claude_result", arguments: { task_id: task.task_id } });
    const resultData = parseResult(fullResult) as { result: { claude_verified: boolean; child_task_id: string } };
    expect(resultData.result.claude_verified).toBe(true);
    expect(resultData.result.child_task_id).toBeTruthy();
  });

  it("rejects unauthorized project through HTTP", async () => {
    const result = await client.callTool({
      name: "claude_task",
      arguments: { project_id: "evil", objective: "hack", instructions: "x" },
    });
    expect(result.isError).toBe(true);
  });

  it("rejects direct hermes through HTTP", async () => {
    const result = await client.callTool({
      name: "claude_task",
      arguments: { project_id: "iucos", objective: "x", instructions: "x", execution_mode: "hermes" },
    });
    expect(result.isError).toBe(true);
  });
}, 30000);
