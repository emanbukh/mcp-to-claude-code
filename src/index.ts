import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import Database from "better-sqlite3";
import { randomUUID, createHash } from "node:crypto";
import fs from "fs";
import path from "path";
import net from "net";

import { loadConfig } from "./config.js";
import { initDatabase } from "./db.js";
import { TaskStore } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { mockRunner } from "./mock-runner.js";
import { registerAllTools } from "./register-tools.js";
import { ProjectAuth, requireNodeToken } from "./auth.js";
import { DelegationManager } from "./delegation.js";
import { isAllowedOrigin, isAllowedHost, redactSecrets } from "./security.js";
import type { Config } from "./config.js";
import { ClaudeAdapter } from "./adapters/claude-adapter.js";
import { HermesAdapter } from "./adapters/hermes-adapter.js";
import { HermesApiAdapter } from "./adapters/hermes-api-adapter.js";
import { NodeRegistry } from "./node-registry.js";

function checkPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => {
      resolve(false);
    });
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

// Track active transports by session ID
const MAX_SESSIONS = 100;
const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const transports = new Map<string, StreamableHTTPServerTransport>();
const sessionLastActivity = new Map<string, number>();

function createMcpServer(
  config: Config,
  store: TaskStore,
  taskRunner: TaskRunner,
  auth: ProjectAuth,
  registry: NodeRegistry,
): McpServer {
  const mcpServer = new McpServer({ name: "mcp-to-claude-code", version: "0.1.0" });
  registerAllTools(mcpServer, config, store, taskRunner, auth, registry);
  return mcpServer;
}

async function main(): Promise<void> {
  const config = loadConfig();

  // R2-F02: Require auth when live execution is enabled
  // Auth can be provided via MCP_AUTH_TOKEN (bearer) or TUNNEL_AUTH=true (OpenAI Secure Tunnel)
  if (config.liveExecutionEnabled && !config.authToken && !config.tunnelAuth) {
    console.error("FATAL: LIVE_EXECUTION_ENABLED=true requires MCP_AUTH_TOKEN or TUNNEL_AUTH=true");
    process.exit(1);
  }
  if (config.liveExecutionEnabled && !config.authToken) {
    console.warn("WARNING: /mcp has no MCP_AUTH_TOKEN; only safe when reachable solely through the tunnel");
  }
  if (config.liveExecutionEnabled && !config.nodeToken) {
    console.warn("WARNING: /internal/node/* has no NODE_RUNNER_TOKEN; anyone who can reach it can register or post results");
  }

  const available = await checkPortAvailable(config.port);
  if (!available) {
    console.error(`Port ${config.port} is already in use. Exiting.`);
    process.exit(1);
  }

  // Create runtime directories
  for (const dir of ["tasks", "logs", "artifacts"]) {
    fs.mkdirSync(path.join(config.runtimeDir, dir), { recursive: true });
  }

  // Init SQLite
  const dbPath = path.join(config.runtimeDir, "tasks.db");
  const db = new Database(dbPath);
  initDatabase(db);

  // Create TaskStore, auth, registry, and runners
  const store = new TaskStore(db);
  const auth = new ProjectAuth(db, config.authToken, config.liveExecutionEnabled);
  const registry = new NodeRegistry(db);
  if (!auth.getProject("iucos")) {
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });
  }
  const hermesWorkspace = path.join(config.runtimeDir, "workspaces", "hermes");
  fs.mkdirSync(hermesWorkspace, { recursive: true });
  const hermesAdapter = new HermesAdapter({
    hermesPath: config.hermesPath,
    model: "deepseek-v4-flash",
    maxTurns: 30,
    requiredProfile: "iucos-executor",
    workspaceDir: hermesWorkspace,
  });

  // Create runners map, task runner, and delegation manager
  // Note: claude adapter needs delegation reference, so we create it after delegation
  const runners = new Map<string, import("./task-runner.js").ExecutionRunner>([
    ["mock", mockRunner],
    ["hermes", hermesAdapter.toRunner()],
  ]);

  // Override hermes runner with HTTP API adapter when HERMES_API_URL is set
  if (config.hermesApiUrl && config.hermesApiKey) {
    const hermesApi = new HermesApiAdapter({
      apiUrl: config.hermesApiUrl,
      apiKey: config.hermesApiKey,
      model: "deepseek-v4-flash",
    });
    runners.set("hermes", hermesApi.toRunner());
    console.log(`Hermes API adapter: ${config.hermesApiUrl}`);
  }
  const artifactDir = path.join(config.runtimeDir, "artifacts");
  const taskRunner = new TaskRunner(store, runners, 1, 1, auth, artifactDir);
  taskRunner.setLiveExecutionEnabled(config.liveExecutionEnabled);

  const delegation = new DelegationManager(store, taskRunner, auth);

  // Now create Claude adapter with delegation support and add to runners
  const claudeAdapter = new ClaudeAdapter({
    claudePath: config.claudePath,
    model: "haiku",
    maxTurns: 10,
    runtimeDir: config.runtimeDir,
    claudeMdPath: path.join("config", "CLAUDE.md"),
    port: config.port,
    authToken: config.authToken,
    delegationManager: delegation,
  });
  // Without a local Claude CLI (e.g. on Coolify), claude tasks queue for node runners
  if (fs.existsSync(config.claudePath)) {
    runners.set("claude", claudeAdapter.toRunner());
  } else {
    console.log(`Claude CLI not found at ${config.claudePath}; claude tasks will queue for node runners`);
  }

  // Reconcile tasks from previous run
  const reconciled = taskRunner.reconcileOnStartup();
  if (reconciled.interrupted.length > 0) {
    console.log(`Reconciled: ${reconciled.interrupted.length} tasks marked INTERRUPTED`);
  }
  if (reconciled.requeued.length > 0) {
    console.log(`Reconciled: ${reconciled.requeued.length} queued tasks re-dispatched`);
  }

  // Register existing kuih-raya artifact if the file exists
  const kuihPath = path.join(config.runtimeDir, "..", "kuih-raya-storefront", "index.html");
  if (fs.existsSync(kuihPath)) {
    const kuihArtifactDir = path.join(config.runtimeDir, "artifacts", "iucos", "task-a3026c84-81dc-41be-a1b4-74849aea5a3a", "deliverables");
    const destPath = path.join(kuihArtifactDir, "index.html");
    if (!fs.existsSync(destPath)) {
      fs.mkdirSync(kuihArtifactDir, { recursive: true });
      fs.copyFileSync(kuihPath, destPath);
    }
    const relPath = path.relative(path.join(config.runtimeDir, "artifacts"), destPath);
    const existing = store.getArtifactByPath("iucos", relPath);
    if (!existing) {
      const content = fs.readFileSync(destPath);
      const sha256 = createHash("sha256").update(content).digest("hex");
      store.registerArtifact({
        task_id: "task-a3026c84-81dc-41be-a1b4-74849aea5a3a",
        project_id: "iucos",
        filename: "index.html",
        path: relPath,
        sha256,
        size_bytes: content.length,
        content_type: "text/html",
      });
      console.log("Registered existing kuih-raya artifact");
    }
  }

  // Create Express app
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Host validation middleware for /mcp
  app.use("/mcp", (req, res, next) => {
    const host = req.headers.host;
    if (!isAllowedHost(host)) {
      res.status(403).json({ error: "Forbidden: non-localhost host" });
      return;
    }
    next();
  });

  // Origin validation middleware for /mcp
  app.use("/mcp", (req, res, next) => {
    const origin = req.headers.origin as string | undefined;
    if (!isAllowedOrigin(origin)) {
      res.status(403).json({ error: "Forbidden: non-localhost origin" });
      return;
    }
    next();
  });

  // Token authentication middleware for /mcp
  app.use("/mcp", (req, res, next) => {
    if (config.authToken) {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (!auth.validateToken(token)) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
    }
    next();
  });

  // GET /mcp → 405 Method Not Allowed
  app.get("/mcp", (_req, res) => {
    res.status(405).json({ error: "Method Not Allowed" });
  });

  // POST /mcp handler
  app.post("/mcp", async (req, res) => {
    try {
      // Check for existing session
      const sessionId = req.headers["mcp-session-id"] as string | undefined;

      if (sessionId && transports.has(sessionId)) {
        // Route to existing session transport
        const transport = transports.get(sessionId)!;
        sessionLastActivity.set(sessionId, Date.now());
        await transport.handleRequest(req, res, req.body);
        return;
      }

      // If session ID was provided but not found, reject
      if (sessionId) {
        res.status(404).json({ error: "Session not found" });
        return;
      }

      // Check session limit before creating new session
      if (transports.size >= MAX_SESSIONS) {
        res.status(503).json({ error: "Too many active sessions" });
        return;
      }

      // New session: create transport + server (only when no session header)
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
      });

      // Track transport by session ID once it's available
      transport.onclose = () => {
        if (transport.sessionId) {
          transports.delete(transport.sessionId);
          sessionLastActivity.delete(transport.sessionId);
        }
      };

      const mcpServer = createMcpServer(config, store, taskRunner, auth, registry);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);

      // Store the transport after handling (session ID is set during initialize)
      if (transport.sessionId) {
        transports.set(transport.sessionId, transport);
        sessionLastActivity.set(transport.sessionId, Date.now());
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("MCP request error:", redactSecrets(errMsg));
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
      }
    }
  });

  // DELETE /mcp handler — session termination
  app.delete("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId) {
      res.status(400).json({ error: "Missing Mcp-Session-Id header" });
      return;
    }
    if (transports.has(sessionId)) {
      const transport = transports.get(sessionId)!;
      await transport.close();
      transports.delete(sessionId);
      sessionLastActivity.delete(sessionId);
      res.status(200).end();
    } else {
      res.status(404).json({ error: "Session not found" });
    }
  });

  // Internal delegation API — used by Claude Code subprocess
  // All internal endpoints require a delegation token (no shared-token bypass)
  app.post("/internal/delegate", async (req, res) => {
    const token = req.headers["x-delegation-token"] as string | undefined;
    if (!token) { res.status(401).json({ error: "Missing X-Delegation-Token header" }); return; }
    const tokenData = delegation.validateDelegationToken(token);
    if (!tokenData) { res.status(403).json({ error: "Invalid or expired delegation token" }); return; }

    try {
      // All identifiers come from token, not request body
      const { parentTaskId, projectId, traceId } = tokenData;
      const { objective, instructions, timeout, budget_usd } = req.body;
      if (!objective || !instructions) {
        res.status(400).json({ error: "Missing objective or instructions" }); return;
      }

      const parent = store.getTask(parentTaskId);
      if (!parent) { res.status(404).json({ error: "Parent task not found" }); return; }
      if (!auth.isAuthorized(parent.project_id)) { res.status(403).json({ error: "Project not authorized" }); return; }
      if (parent.status !== "RUNNING") { res.status(409).json({ error: "Parent task is not running" }); return; }

      const result = delegation.delegate({
        parent_task_id: parentTaskId,
        project_id: projectId,
        trace_id: traceId,
        objective,
        instructions,
        timeout: timeout ?? 60,
        budget_usd,
      });

      if (result.created) {
        delegation.executeChild(result.task.task_id).catch(() => {});
      }

      res.json({ task_id: result.task.task_id, trace_id: result.task.trace_id, status: result.task.status, created: result.created });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/internal/task/:taskId", (req, res) => {
    const token = req.headers["x-delegation-token"] as string | undefined;
    if (!token) { res.status(401).json({ error: "Missing delegation token" }); return; }
    const tokenData = delegation.validateDelegationToken(token);
    if (!tokenData) { res.status(403).json({ error: "Invalid token" }); return; }

    const task = store.getTask(req.params.taskId);
    if (!task) { res.status(404).json({ error: "Task not found" }); return; }
    // Verify task belongs to this parent
    if (task.parent_task_id !== tokenData.parentTaskId && task.task_id !== tokenData.parentTaskId) {
      res.status(403).json({ error: "Task does not belong to this parent" }); return;
    }

    const safeJsonParse = (s: string | null) => { if (!s) return undefined; try { return JSON.parse(s); } catch { return s; } };
    res.json({
      task_id: task.task_id, trace_id: task.trace_id, status: task.status,
      summary: task.summary, result: safeJsonParse(task.result),
      errors: safeJsonParse(task.errors), usage_cost_usd: task.usage_cost_usd,
      usage_duration_ms: task.usage_duration_ms,
    });
  });

  app.post("/internal/task/:taskId/cancel", (req, res) => {
    const token = req.headers["x-delegation-token"] as string | undefined;
    if (!token) { res.status(401).json({ error: "Missing delegation token" }); return; }
    const tokenData = delegation.validateDelegationToken(token);
    if (!tokenData) { res.status(403).json({ error: "Invalid token" }); return; }

    const task = store.getTask(req.params.taskId);
    if (!task) { res.status(404).json({ error: "Task not found" }); return; }
    // Verify task belongs to this parent
    if (task.parent_task_id !== tokenData.parentTaskId && task.task_id !== tokenData.parentTaskId) {
      res.status(403).json({ error: "Task does not belong to this parent" }); return;
    }
    taskRunner.cancel(task.task_id, req.body?.reason ?? "Cancelled via delegation API");
    res.json({ cancelled: true });
  });

  // POST /internal/node/register — nodes call this on startup
  // Node runner endpoints require X-Node-Token when NODE_RUNNER_TOKEN is set
  app.use("/internal/node", requireNodeToken(config.nodeToken));

  app.post("/internal/node/register", express.json(), async (req, res) => {
    try {
      const { node_id, machine_name, os, arch, claude_available, claude_version, hermes_available, workspace_path } = req.body;
      if (!node_id || !machine_name) return void res.status(400).json({ error: "Missing node_id or machine_name" });
      const node = registry.register({ node_id, machine_name, os, arch, claude_available, claude_version, hermes_available, workspace_path });
      res.json({ registered: true, node });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // POST /internal/node/heartbeat
  app.post("/internal/node/heartbeat", express.json(), async (req, res) => {
    const { node_id } = req.body;
    if (!node_id) return void res.status(400).json({ error: "Missing node_id" });
    const ok = registry.heartbeat(node_id);
    res.json({ ok });
  });

  // GET /internal/node/poll — node runner polls for assigned tasks
  app.get("/internal/node/poll", async (req, res) => {
    const nodeId = req.query.node_id as string;
    if (!nodeId) return void res.status(400).json({ error: "Missing node_id" });

    // Find a QUEUED or CREATED task assigned to this node (or any node if unassigned)
    const task = store.db.prepare(`
      SELECT * FROM tasks
      WHERE status IN ('CREATED', 'QUEUED', 'VALIDATED')
        AND execution_mode IN ('claude')
        AND (node_id = ? OR node_id IS NULL)
      ORDER BY created_at ASC LIMIT 1
    `).get(nodeId) as import("./task-store.js").TaskRow | undefined;

    if (!task) return void res.json({ task: null });

    // Claim the task for this node
    store.db.prepare("UPDATE tasks SET node_id = ? WHERE task_id = ? AND node_id IS NULL").run(nodeId, task.task_id);
    store.appendLog(task.task_id, "info", `Task claimed by node: ${nodeId}`);

    res.json({ task: {
      task_id: task.task_id, trace_id: task.trace_id, project_id: task.project_id,
      objective: task.objective, instructions: task.instructions,
      execution_mode: task.execution_mode, timeout: task.timeout,
      budget_usd: task.budget_usd, risk_classification: task.risk_classification,
      constraints: task.constraints, source_references: task.source_references,
      acceptance_criteria: task.acceptance_criteria, required_deliverables: task.required_deliverables,
    }});
  });

  // POST /internal/node/result — node runner reports task completion
  app.post("/internal/node/result", express.json(), async (req, res) => {
    const { node_id, task_id, success, summary, usage, result, errors } = req.body;
    if (!node_id || !task_id) return void res.status(400).json({ error: "Missing node_id or task_id" });

    const task = store.getTask(task_id);
    if (!task) return void res.status(404).json({ error: "Task not found" });

    const { TaskStatus } = await import("./schemas.js");
    const status = success ? TaskStatus.EXECUTION_COMPLETED : TaskStatus.FAILED;
    const extra: Partial<import("./task-store.js").TaskRow> = {
      executor: "claude",
      summary: summary?.substring(0, 5000),
    };
    if (result) extra.result = JSON.stringify(result);
    if (errors) extra.errors = JSON.stringify(errors);
    if (usage?.input_tokens != null) extra.usage_input_tokens = usage.input_tokens;
    if (usage?.output_tokens != null) extra.usage_output_tokens = usage.output_tokens;
    if (usage?.cost_usd != null) extra.usage_cost_usd = usage.cost_usd;
    if (usage?.duration_ms != null) extra.usage_duration_ms = usage.duration_ms;

    store.updateStatus(task_id, status, extra);
    store.appendLog(task_id, success ? "info" : "error", `Result from node ${node_id}: ${success ? "SUCCESS" : "FAILED"}`);

    // Scan for artifacts if successful
    if (success && artifactDir) {
      const taskArtDir = path.join(artifactDir, task.project_id, task_id, "deliverables");
      taskRunner.scanAndRegisterArtifacts(task_id, task.project_id, taskArtDir);
    }

    res.json({ accepted: true });
  });

  // GET /health handler (non-MCP)
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: "0.1.0" });
  });

  // Session cleanup: prune sessions idle for >30 minutes
  const sessionCleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [sessionId, lastActivity] of sessionLastActivity.entries()) {
      if (now - lastActivity > SESSION_IDLE_TIMEOUT_MS) {
        const transport = transports.get(sessionId);
        if (transport) {
          transport.close().catch(() => {});
          transports.delete(sessionId);
        }
        sessionLastActivity.delete(sessionId);
      }
    }
  }, 60_000); // Check every minute

  // Start listening — bind to 0.0.0.0 in container, 127.0.0.1 locally
  const bindHost = process.env.BIND_HOST ?? "127.0.0.1";
  const server = app.listen(config.port, bindHost, () => {
    console.log(`MCP server listening at http://${bindHost}:${config.port}/mcp`);
    console.log(`Health endpoint:      http://${bindHost}:${config.port}/health`);
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log("Shutting down...");
    clearInterval(sessionCleanupInterval);
    // Close all active transports
    for (const transport of transports.values()) {
      transport.close().catch(() => {});
    }
    transports.clear();
    sessionLastActivity.clear();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
