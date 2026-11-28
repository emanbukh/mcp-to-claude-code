import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { initDatabase } from "../../src/db.js";
import { ProjectAuth } from "../../src/auth.js";

type ToolContent = Array<{ type: string; text: string }>;
function parseResult(result: { content?: unknown }): unknown {
  return JSON.parse((result.content as ToolContent)[0].text);
}

describe("Production Process-Level E2E", () => {
  let serverProcess: ChildProcess;
  let client: Client;
  const PORT = 13579;
  let tmpDir: string;
  let dbPath: string;

  beforeAll(async () => {
    tmpDir = `/tmp/mcp-prod-process-${Date.now()}`;
    fs.mkdirSync(path.join(tmpDir, "artifacts"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "tasks"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "logs"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "workspaces", "hermes"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "workspaces", "iucos"), { recursive: true });
    // Create fake hermes profile directory so profile check passes
    fs.mkdirSync(path.join(tmpDir, ".hermes", "profiles", "iucos-executor"), { recursive: true });
    dbPath = path.join(tmpDir, "tasks.db");

    // Pre-create DB and register project
    const db = new Database(dbPath);
    initDatabase(db);
    const auth = new ProjectAuth(db, "test-token-123", true);
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });
    db.close();

    // Clean up any stale hermes state file
    const hermesState = path.join(tmpDir, "hermes-mock-state");
    if (fs.existsSync(hermesState)) fs.unlinkSync(hermesState);

    // Build first
    const projectRoot = path.resolve(".");
    await new Promise<void>((resolve, reject) => {
      const build = spawn("npx", ["tsc"], { cwd: projectRoot, stdio: "pipe" });
      build.on("close", (code) => code === 0 ? resolve() : reject(new Error(`tsc exited ${code}`)));
    });

    // Start actual production server as child process
    const scriptsDir = path.resolve("scripts");
    serverProcess = spawn("node", ["dist/index.js"], {
      cwd: projectRoot,
      env: {
        PATH: process.env.PATH,
        HOME: tmpDir, // so hermes profile check finds our fake profile
        LANG: process.env.LANG,
        TMPDIR: process.env.TMPDIR,
        MCP_PORT: String(PORT),
        RUNTIME_DIR: tmpDir,
        CLAUDE_PATH: path.join(scriptsDir, "mock-claude-delegating.sh"),
        HERMES_PATH: path.join(scriptsDir, "mock-hermes-extraction.sh"),
        MCP_AUTH_TOKEN: "test-token-123",
        LIVE_EXECUTION_ENABLED: "true",
        MAX_CONCURRENT: "1",
        HERMES_STATE_DIR: tmpDir, // won't reach hermes subprocess, mock uses /tmp
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    // Wait for server to start
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Server start timeout")), 15000);
      let stderr = "";
      serverProcess.stdout?.on("data", (data: Buffer) => {
        const msg = data.toString();
        if (msg.includes("MCP server listening")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      serverProcess.stderr?.on("data", (data: Buffer) => {
        stderr += data.toString();
      });
      serverProcess.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      serverProcess.on("close", (code) => {
        if (code !== null && code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`Server exited with code ${code}: ${stderr}`));
        }
      });
    });

    // Connect MCP client with auth
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${PORT}/mcp`),
      { requestInit: { headers: { "Authorization": "Bearer test-token-123" } } }
    );
    client = new Client({ name: "prod-process-test", version: "1.0.0" });
    await client.connect(transport);
  }, 30000);

  afterAll(async () => {
    try { await client?.close(); } catch { /* ignore */ }
    if (serverProcess) {
      serverProcess.kill("SIGTERM");
      await new Promise(r => setTimeout(r, 1000));
      if (!serverProcess.killed) serverProcess.kill("SIGKILL");
    }
    // Clean hermes mock state from /tmp (the default location used by the mock)
    try { fs.unlinkSync("/tmp/hermes-mock-state"); } catch { /* ignore */ }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 10000);

  it("demonstrates full production delegation chain with correction", async () => {
    // Submit task via MCP
    const taskResult = await client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Extract word count from test.txt (expected: 42)",
        instructions: "Delegate to Hermes for extraction. Verify word_count equals 42.",
        execution_mode: "claude",
        timeout: 60,
        risk_classification: "low",
      },
    });
    const task = parseResult(taskResult) as { task_id: string; was_created: boolean };
    expect(task.task_id).toBeTruthy();
    expect(task.was_created).toBe(true);

    // Poll for completion (up to 45s), verify progress is accessible while RUNNING
    let finalStatus = "";
    let progressSeenWhileRunning = false;
    for (let i = 0; i < 180; i++) {
      await new Promise(r => setTimeout(r, 250));
      const statusResult = await client.callTool({ name: "claude_status", arguments: { task_id: task.task_id } });
      const status = parseResult(statusResult) as { status: string };
      finalStatus = status.status;

      // Correction 7: verify claude_progress returns data while RUNNING
      if (finalStatus === "RUNNING" && !progressSeenWhileRunning) {
        const midProgress = await client.callTool({ name: "claude_progress", arguments: { task_id: task.task_id } });
        const mp = parseResult(midProgress) as { status: string; progress_events: Array<{ event_type: string }> };
        if (mp.progress_events && mp.progress_events.length > 0) {
          progressSeenWhileRunning = true;
        }
      }

      if (["EXECUTION_COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(finalStatus)) break;
    }

    // Note: in process-level tests, the task may complete between polls,
    // so we verify progress after completion if we missed the RUNNING window
    if (!progressSeenWhileRunning) {
      const postProgress = await client.callTool({ name: "claude_progress", arguments: { task_id: task.task_id } });
      const pp = parseResult(postProgress) as { progress_events: Array<{ event_type: string }> };
      // The execution_claimed event proves the task was running and progress was recorded
      const hasRunningEvidence = pp.progress_events.some(e => e.event_type === "execution_claimed");
      expect(hasRunningEvidence).toBe(true);
    }

    expect(finalStatus).toBe("EXECUTION_COMPLETED");

    // Get full result
    const resultRes = await client.callTool({ name: "claude_result", arguments: { task_id: task.task_id } });
    const result = parseResult(resultRes) as { status: string; result: unknown; summary: string };
    expect(result.status).toBe("EXECUTION_COMPLETED");
    // The claude adapter puts the parsed.result text into summary
    expect(result.summary).toContain("word_count=42");

    // Get progress with children
    const progressRes = await client.callTool({ name: "claude_progress", arguments: { task_id: task.task_id } });
    const progress = parseResult(progressRes) as {
      task_id: string;
      trace_id: string;
      status: string;
      children: Array<{ task_id: string; trace_id: string; status: string; execution_mode: string }>;
      progress_events: Array<{ event_type: string }>;
      cost: { claude_cost: number; hermes_cost: number; total_cost: number };
    };

    // Verify parent-child traceability
    expect(progress.trace_id).toBeTruthy();
    // Correction scenario: first child returns word_count=99, second returns word_count=42
    expect(progress.children.length).toBe(2);
    for (const child of progress.children) {
      expect(child.trace_id).toBe(progress.trace_id);
      expect(child.execution_mode).toBe("hermes");
    }

    // Verify first child result contains word_count: 99 and second contains word_count: 42
    const child1Status = await client.callTool({ name: "claude_result", arguments: { task_id: progress.children[0].task_id } });
    const child1 = parseResult(child1Status) as { result: string; summary: string };
    expect(child1.summary).toContain("99");

    const child2Status = await client.callTool({ name: "claude_result", arguments: { task_id: progress.children[1].task_id } });
    const child2 = parseResult(child2Status) as { result: string; summary: string };
    expect(child2.summary).toContain("42");

    // Verify final parent result contains word_count=42
    expect(result.summary).toContain("word_count=42");

    // Verify progress events captured delegation
    const eventTypes = progress.progress_events.map(e => e.event_type);
    expect(eventTypes).toContain("delegation_requested");
  }, 60000);

  it("rejects unauthorized project through production server", async () => {
    const result = await client.callTool({
      name: "claude_task",
      arguments: { project_id: "evil", objective: "hack", instructions: "x" },
    });
    expect(result.isError).toBe(true);
  });

  it("blocks direct hermes execution through production server", async () => {
    const result = await client.callTool({
      name: "claude_task",
      arguments: { project_id: "iucos", objective: "x", instructions: "x", execution_mode: "hermes" },
    });
    expect(result.isError).toBe(true);
  });
}, 120000);
