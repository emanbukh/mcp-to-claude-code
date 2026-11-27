import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import net from "net";

import { loadConfig } from "./config.js";
import { initDatabase } from "./db.js";
import { TaskStore } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { mockRunner } from "./mock-runner.js";
import { registerAllTools } from "./register-tools.js";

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

async function main(): Promise<void> {
  const config = loadConfig();

  const available = await checkPortAvailable(config.port);
  if (!available) {
    console.error(`Port ${config.port} is already in use. Exiting.`);
    process.exit(1);
  }

  // Create runtime directories
  const tasksDir = path.join(config.runtimeDir, "tasks");
  const logsDir = path.join(config.runtimeDir, "logs");
  const artifactsDir = path.join(config.runtimeDir, "artifacts");
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(artifactsDir, { recursive: true });

  // Init SQLite
  const dbPath = path.join(config.runtimeDir, "tasks.db");
  const db = new Database(dbPath);
  initDatabase(db);

  // Create TaskStore and runners
  const store = new TaskStore(db);
  const runners = new Map([["mock", mockRunner]]);
  const taskRunner = new TaskRunner(store, runners, config.maxConcurrent);

  // Create MCP server
  const mcpServer = new McpServer({ name: "mcp-to-claude-code", version: "0.1.0" });
  registerAllTools(mcpServer, config, store, taskRunner);

  // Create Express app
  const app = express();
  app.use(express.json());

  // POST /mcp handler
  app.post("/mcp", async (req, res) => {
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error("MCP request error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
      }
    }
  });

  // GET /health handler
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: "0.1.0" });
  });

  // Start listening
  const server = app.listen(config.port, "127.0.0.1", () => {
    console.log(`MCP server listening at http://127.0.0.1:${config.port}/mcp`);
    console.log(`Health endpoint:      http://127.0.0.1:${config.port}/health`);
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log("Shutting down...");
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
