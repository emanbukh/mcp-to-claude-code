import Database from "better-sqlite3";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { mockRunner } from "../../src/mock-runner.js";
import { registerAllTools } from "../../src/register-tools.js";
import { ProjectAuth } from "../../src/auth.js";
import { NodeRegistry } from "../../src/node-registry.js";
import type { Config } from "../../src/config.js";
import fs from "fs";
import path from "path";

export interface TestContext {
  client: Client;
  db: Database.Database;
  store: TaskStore;
  runner: TaskRunner;
  runtimeDir: string;
  cleanup: () => Promise<void>;
}

export async function createTestContext(configOverrides?: Partial<Config>): Promise<TestContext> {
  // In-memory SQLite
  const db = new Database(":memory:");
  initDatabase(db);

  // Store and runner
  const store = new TaskStore(db);
  const runners = new Map([["mock", mockRunner], ["claude", mockRunner], ["hermes", mockRunner]]);
  const runner = new TaskRunner(store, runners, 5);

  // Config
  const runtimeDir = `/tmp/mcp-test-${Date.now()}`;
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, "artifacts"), { recursive: true });

  // Create a fake claude binary that outputs a version string
  const fakeClaude = path.join(runtimeDir, "claude");
  fs.writeFileSync(fakeClaude, '#!/bin/sh\necho "1.0.0 (Claude Code)"\n');
  fs.chmodSync(fakeClaude, 0o755);

  const config: Config = {
    port: 0,
    claudePath: fakeClaude,
    hermesPath: "/usr/bin/false",
    runtimeDir,
    maxConcurrent: 5,
    defaultTimeout: 300,
    logLevel: "info",
    liveExecutionEnabled: false,
    authToken: null,
    ...configOverrides,
  };

  // Project auth
  const auth = new ProjectAuth(db, config.authToken, config.liveExecutionEnabled);
  // Register test projects used in integration tests
  for (const proj of ["test-proj", "persist-proj", "iucos", "proj-restart", "proj-1", "proj-wrong"]) {
    if (!auth.getProject(proj)) {
      auth.registerProject({ project_id: proj, name: proj, owner: "test" });
    }
  }

  // Node registry
  const registry = new NodeRegistry(db);

  // MCP server
  const mcpServer = new McpServer({ name: "mcp-test", version: "0.1.0" });
  registerAllTools(mcpServer, config, store, runner, auth, registry);

  // In-memory transport
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await mcpServer.connect(serverTransport);

  const client = new Client({ name: "test-client", version: "0.1.0" });
  await client.connect(clientTransport);

  return {
    client,
    db,
    store,
    runner,
    runtimeDir,
    cleanup: async () => {
      await client.close();
      await mcpServer.close();
      db.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}
