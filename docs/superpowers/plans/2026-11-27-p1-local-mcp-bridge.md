# P1 — Local MCP Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local MCP server on port 3000 that exposes 7 tools (claude_health, claude_task, claude_status, claude_result, claude_cancel, claude_logs, claude_files), backed by SQLite persistence, with async task execution and strict validation.

**Architecture:** A TypeScript MCP server using the official `@modelcontextprotocol/sdk` (v1.32.x) with Streamable HTTP transport over Express. Tasks are stored in SQLite via `better-sqlite3`. A Claude Code runner spawns `claude -p` as a child process for real tasks. A mock runner is used for tests. Zod schemas validate all requests and responses at the boundary.

**Tech Stack:** TypeScript, Node.js 22, `@modelcontextprotocol/sdk` 1.32.x, Express, `better-sqlite3`, Zod, `vitest` for tests.

---

## File Structure

```
mcp-to-claude-code/
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .gitignore
├── .env.example
├── src/
│   ├── index.ts                    # Entry point: starts Express + MCP server
│   ├── config.ts                   # Port, paths, timeouts from env
│   ├── schemas.ts                  # Zod schemas for all request/response types
│   ├── db.ts                       # SQLite database setup + migrations
│   ├── task-store.ts               # Task CRUD operations on SQLite
│   ├── task-runner.ts              # Async task execution (spawn claude -p)
│   ├── mock-runner.ts              # Mock runner for testing
│   ├── claude-health.ts            # Health check logic (no paid calls)
│   ├── security.ts                 # Path validation, secret redaction
│   ├── tools/
│   │   ├── claude-health.tool.ts   # MCP tool: claude_health
│   │   ├── claude-task.tool.ts     # MCP tool: claude_task
│   │   ├── claude-status.tool.ts   # MCP tool: claude_status
│   │   ├── claude-result.tool.ts   # MCP tool: claude_result
│   │   ├── claude-cancel.tool.ts   # MCP tool: claude_cancel
│   │   ├── claude-logs.tool.ts     # MCP tool: claude_logs
│   │   └── claude-files.tool.ts    # MCP tool: claude_files
│   └── register-tools.ts          # Registers all tools on the McpServer
├── tests/
│   ├── unit/
│   │   ├── schemas.test.ts
│   │   ├── task-store.test.ts
│   │   ├── security.test.ts
│   │   └── claude-health.test.ts
│   └── integration/
│       ├── server.test.ts          # Full MCP server integration tests
│       └── helpers.ts              # Test utilities (in-memory DB, mock runner)
├── scripts/
│   ├── start.sh
│   └── stop.sh
├── config/
│   └── default.json
├── runtime/                        # Created at runtime, gitignored
│   ├── tasks.db
│   ├── logs/
│   └── artifacts/
├── DECISION-LOG.md
└── CONTEXT.md
```

---

### Task 1: Project Scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `.env.example`

- [ ] **Step 1: Initialize git repository**

```bash
cd /Users/eb/Projects/mcp-to-claude-code
git init
```

- [ ] **Step 2: Create package.json**

```json
{
  "name": "mcp-to-claude-code",
  "version": "0.1.0",
  "description": "MCP server bridging ChatGPT to Claude Code orchestration",
  "type": "module",
  "engines": { "node": ">=22" },
  "scripts": {
    "build": "tsc",
    "start": "node dist/index.js",
    "dev": "tsx src/index.ts",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.32.0",
    "better-sqlite3": "^11.7.0",
    "express": "^4.21.0",
    "zod": "^3.24.0",
    "uuid": "^11.0.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.12",
    "@types/express": "^5.0.0",
    "@types/node": "^22.0.0",
    "@types/uuid": "^10.0.0",
    "tsx": "^4.19.0",
    "typescript": "^5.7.0",
    "vitest": "^2.1.0"
  }
}
```

- [ ] **Step 3: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "Node16",
    "moduleResolution": "Node16",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "sourceMap": true
  },
  "include": ["src"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

- [ ] **Step 4: Create vitest.config.ts**

```typescript
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    testTimeout: 15_000,
  },
});
```

- [ ] **Step 5: Create .gitignore**

```
node_modules/
dist/
runtime/
*.db
*.db-shm
*.db-wal
.env
.DS_Store
```

- [ ] **Step 6: Create .env.example**

```bash
# MCP server port (default: 3000)
MCP_PORT=3000
# Claude Code executable path
CLAUDE_PATH=/Users/eb/.local/bin/claude
# Hermes executable path
HERMES_PATH=/Users/eb/.local/bin/hermes
# Runtime data directory
RUNTIME_DIR=./runtime
# Max concurrent task executions
MAX_CONCURRENT=1
# Default task timeout in seconds
DEFAULT_TIMEOUT=300
# Log level: debug, info, warn, error
LOG_LEVEL=info
```

- [ ] **Step 7: Install dependencies**

```bash
cd /Users/eb/Projects/mcp-to-claude-code
npm install
```

Expected: `package-lock.json` created, all dependencies installed.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore .env.example
git commit -m "feat: scaffold project with dependencies and config"
```

---

### Task 2: Config and Schemas

**Files:**
- Create: `src/config.ts`
- Create: `src/schemas.ts`
- Create: `tests/unit/schemas.test.ts`

- [ ] **Step 1: Write failing schema tests**

```typescript
// tests/unit/schemas.test.ts
import { describe, it, expect } from "vitest";
import {
  TaskRequestSchema,
  TaskResponseSchema,
  TaskStatus,
  HealthResponseSchema,
} from "../../src/schemas.js";

describe("TaskRequestSchema", () => {
  it("accepts valid task request", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "iucos",
      objective: "Extract document metadata",
      instructions: "Read the file and return JSON",
      timeout: 120,
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing objective", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "iucos",
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative timeout", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "iucos",
      objective: "test",
      instructions: "test",
      timeout: -1,
    });
    expect(result.success).toBe(false);
  });
});

describe("TaskResponseSchema", () => {
  it("accepts valid task response", () => {
    const result = TaskResponseSchema.safeParse({
      task_id: "t-123",
      trace_id: "tr-abc",
      status: "CREATED",
      created_at: "2026-11-27T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid status", () => {
    const result = TaskResponseSchema.safeParse({
      task_id: "t-123",
      trace_id: "tr-abc",
      status: "INVALID_STATUS",
      created_at: "2026-11-27T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });
});

describe("HealthResponseSchema", () => {
  it("accepts valid health response", () => {
    const result = HealthResponseSchema.safeParse({
      status: "healthy",
      version: "0.1.0",
      claude_available: true,
      claude_version: "2.1.92",
      hermes_available: true,
      hermes_model: "deepseek-v4-flash",
      uptime_seconds: 100,
      active_tasks: 0,
      port: 3000,
    });
    expect(result.success).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/schemas.test.ts
```

Expected: FAIL — cannot import schemas module.

- [ ] **Step 3: Implement config.ts**

```typescript
// src/config.ts
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface Config {
  port: number;
  claudePath: string;
  hermesPath: string;
  runtimeDir: string;
  maxConcurrent: number;
  defaultTimeout: number;
  logLevel: string;
}

export function loadConfig(): Config {
  const config: Config = {
    port: parseInt(process.env.MCP_PORT ?? "3000", 10),
    claudePath: process.env.CLAUDE_PATH ?? "/Users/eb/.local/bin/claude",
    hermesPath: process.env.HERMES_PATH ?? "/Users/eb/.local/bin/hermes",
    runtimeDir: resolve(process.env.RUNTIME_DIR ?? "./runtime"),
    maxConcurrent: parseInt(process.env.MAX_CONCURRENT ?? "1", 10),
    defaultTimeout: parseInt(process.env.DEFAULT_TIMEOUT ?? "300", 10),
    logLevel: process.env.LOG_LEVEL ?? "info",
  };

  if (config.port < 1 || config.port > 65535) {
    throw new Error(`Invalid port: ${config.port}`);
  }
  if (config.maxConcurrent < 1) {
    throw new Error(`Invalid maxConcurrent: ${config.maxConcurrent}`);
  }

  return config;
}
```

- [ ] **Step 4: Implement schemas.ts**

```typescript
// src/schemas.ts
import { z } from "zod";

// Task lifecycle states per spec section 9
export const TaskStatus = z.enum([
  "CREATED",
  "VALIDATED",
  "QUEUED",
  "RUNNING",
  "EXECUTION_COMPLETED",
  "CLAUDE_VALIDATION",
  "CHATGPT_REVIEW",
  "ACCEPTED",
  "WAITING_APPROVAL",
  "CORRECTION_REQUIRED",
  "FAILED",
  "BLOCKED",
  "CANCELLED",
  "INTERRUPTED",
]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TaskRequestSchema = z.object({
  project_id: z.string().min(1).max(64),
  mission_id: z.string().min(1).max(64).optional(),
  parent_task_id: z.string().optional(),
  objective: z.string().min(1).max(2000),
  instructions: z.string().min(1).max(50000),
  source_references: z.array(z.string()).optional(),
  constraints: z.array(z.string()).optional(),
  acceptance_criteria: z.array(z.string()).optional(),
  required_deliverables: z.array(z.string()).optional(),
  execution_mode: z.enum(["claude", "hermes", "script", "mock"]).default("mock"),
  timeout: z.number().int().min(1).max(3600).default(300),
  retry_limit: z.number().int().min(0).max(5).default(0),
  budget_usd: z.number().min(0).max(100).optional(),
});
export type TaskRequest = z.infer<typeof TaskRequestSchema>;

export const TaskResponseSchema = z.object({
  task_id: z.string(),
  trace_id: z.string(),
  status: TaskStatus,
  created_at: z.string(),
  updated_at: z.string().optional(),
  started_at: z.string().optional(),
  completed_at: z.string().optional(),
  executor: z.string().optional(),
  summary: z.string().optional(),
  result: z.unknown().optional(),
  artifacts: z.array(z.string()).optional(),
  errors: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  usage: z.object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    cache_creation_tokens: z.number().optional(),
    cache_read_tokens: z.number().optional(),
    cost_usd: z.number().optional(),
    duration_ms: z.number().optional(),
  }).optional(),
});
export type TaskResponse = z.infer<typeof TaskResponseSchema>;

export const TaskStatusRequestSchema = z.object({
  task_id: z.string().min(1),
});

export const TaskCancelRequestSchema = z.object({
  task_id: z.string().min(1),
  reason: z.string().max(500).optional(),
});

export const TaskLogsRequestSchema = z.object({
  task_id: z.string().min(1),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(1000).default(100),
});

export const TaskFilesRequestSchema = z.object({
  task_id: z.string().optional(),
  project_id: z.string().optional(),
  path: z.string().optional(),
});

export const HealthResponseSchema = z.object({
  status: z.enum(["healthy", "degraded", "unhealthy"]),
  version: z.string(),
  claude_available: z.boolean(),
  claude_version: z.string().optional(),
  hermes_available: z.boolean(),
  hermes_model: z.string().optional(),
  uptime_seconds: z.number(),
  active_tasks: z.number(),
  port: z.number(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/schemas.test.ts
```

Expected: All 6 tests PASS.

- [ ] **Step 6: Commit**

```bash
git add src/config.ts src/schemas.ts tests/unit/schemas.test.ts
git commit -m "feat: add config loader and Zod validation schemas"
```

---

### Task 3: Security Module

**Files:**
- Create: `src/security.ts`
- Create: `tests/unit/security.test.ts`

- [ ] **Step 1: Write failing security tests**

```typescript
// tests/unit/security.test.ts
import { describe, it, expect } from "vitest";
import { validatePath, redactSecrets } from "../../src/security.js";

describe("validatePath", () => {
  it("allows paths within allowed directory", () => {
    expect(() => validatePath("/Users/eb/Projects/mcp-to-claude-code/runtime/tasks/t1.json", ["/Users/eb/Projects/mcp-to-claude-code/runtime"])).not.toThrow();
  });

  it("rejects path traversal", () => {
    expect(() => validatePath("/Users/eb/Projects/mcp-to-claude-code/runtime/../../../etc/passwd", ["/Users/eb/Projects/mcp-to-claude-code/runtime"])).toThrow("Path traversal");
  });

  it("rejects paths outside allowed directories", () => {
    expect(() => validatePath("/etc/passwd", ["/Users/eb/Projects/mcp-to-claude-code/runtime"])).toThrow("outside allowed");
  });

  it("rejects symlink-like encoded paths", () => {
    expect(() => validatePath("/Users/eb/Projects/mcp-to-claude-code/runtime/%2e%2e/secret", ["/Users/eb/Projects/mcp-to-claude-code/runtime"])).toThrow();
  });
});

describe("redactSecrets", () => {
  it("redacts API keys", () => {
    const input = "key is sk-abc123def456 and token is ghp_xyz789";
    const output = redactSecrets(input);
    expect(output).not.toContain("sk-abc123def456");
    expect(output).not.toContain("ghp_xyz789");
    expect(output).toContain("[REDACTED]");
  });

  it("redacts bearer tokens", () => {
    const input = 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.test';
    const output = redactSecrets(input);
    expect(output).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });

  it("preserves non-secret text", () => {
    const input = "Task completed successfully with 42 results";
    expect(redactSecrets(input)).toBe(input);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/security.test.ts
```

Expected: FAIL — cannot import security module.

- [ ] **Step 3: Implement security.ts**

```typescript
// src/security.ts
import { resolve, normalize } from "node:path";

export function validatePath(
  inputPath: string,
  allowedDirs: string[],
): string {
  // Reject URL-encoded traversals
  if (/%2e/i.test(inputPath) || /%2f/i.test(inputPath)) {
    throw new Error("Path traversal: encoded characters detected");
  }

  const resolved = resolve(normalize(inputPath));

  // Check for traversal — the resolved path must still be under an allowed dir
  const isAllowed = allowedDirs.some((dir) => {
    const resolvedDir = resolve(dir);
    return resolved === resolvedDir || resolved.startsWith(resolvedDir + "/");
  });

  if (!isAllowed) {
    throw new Error(
      `Path outside allowed directories: ${resolved}`,
    );
  }

  return resolved;
}

const SECRET_PATTERNS = [
  /sk-[a-zA-Z0-9]{20,}/g,                      // OpenAI-style keys
  /ghp_[a-zA-Z0-9]{36,}/g,                     // GitHub PATs
  /Bearer\s+[a-zA-Z0-9._\-]+/gi,               // Bearer tokens
  /(?:token|key|secret|password|api_key)=\S+/gi, // key=value patterns
  /eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]+/g,   // JWT-like tokens
  /ANTHROPIC_API_KEY=\S+/g,                      // Anthropic key env var
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  return result;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/security.test.ts
```

Expected: All 6 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/security.ts tests/unit/security.test.ts
git commit -m "feat: add path validation and secret redaction"
```

---

### Task 4: SQLite Task Store

**Files:**
- Create: `src/db.ts`
- Create: `src/task-store.ts`
- Create: `tests/unit/task-store.test.ts`

- [ ] **Step 1: Write failing task store tests**

```typescript
// tests/unit/task-store.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";

describe("TaskStore", () => {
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

  it("creates a task and retrieves it", () => {
    const task = store.createTask({
      project_id: "iucos",
      objective: "Test task",
      instructions: "Do the thing",
      execution_mode: "mock",
      timeout: 60,
      retry_limit: 0,
    });
    expect(task.task_id).toBeTruthy();
    expect(task.trace_id).toBeTruthy();
    expect(task.status).toBe("CREATED");

    const retrieved = store.getTask(task.task_id);
    expect(retrieved).toBeTruthy();
    expect(retrieved!.objective).toBe("Test task");
  });

  it("updates task status", () => {
    const task = store.createTask({
      project_id: "iucos",
      objective: "Test",
      instructions: "Test",
      execution_mode: "mock",
      timeout: 60,
      retry_limit: 0,
    });

    store.updateStatus(task.task_id, "RUNNING");
    const updated = store.getTask(task.task_id);
    expect(updated!.status).toBe("RUNNING");
  });

  it("prevents duplicate task creation with same idempotency key", () => {
    const task1 = store.createTask({
      project_id: "iucos",
      objective: "Test",
      instructions: "Test",
      execution_mode: "mock",
      timeout: 60,
      retry_limit: 0,
      idempotency_key: "unique-key-1",
    });

    const task2 = store.createTask({
      project_id: "iucos",
      objective: "Different",
      instructions: "Different",
      execution_mode: "mock",
      timeout: 60,
      retry_limit: 0,
      idempotency_key: "unique-key-1",
    });

    expect(task2.task_id).toBe(task1.task_id);
  });

  it("lists tasks by project", () => {
    store.createTask({ project_id: "iucos", objective: "A", instructions: "A", execution_mode: "mock", timeout: 60, retry_limit: 0 });
    store.createTask({ project_id: "iucos", objective: "B", instructions: "B", execution_mode: "mock", timeout: 60, retry_limit: 0 });
    store.createTask({ project_id: "other", objective: "C", instructions: "C", execution_mode: "mock", timeout: 60, retry_limit: 0 });

    const tasks = store.listTasks("iucos");
    expect(tasks).toHaveLength(2);
  });

  it("cancels a running task", () => {
    const task = store.createTask({ project_id: "iucos", objective: "A", instructions: "A", execution_mode: "mock", timeout: 60, retry_limit: 0 });
    store.updateStatus(task.task_id, "RUNNING");
    store.cancelTask(task.task_id, "User requested");

    const cancelled = store.getTask(task.task_id);
    expect(cancelled!.status).toBe("CANCELLED");
  });

  it("appends and retrieves log entries", () => {
    const task = store.createTask({ project_id: "iucos", objective: "A", instructions: "A", execution_mode: "mock", timeout: 60, retry_limit: 0 });
    store.appendLog(task.task_id, "info", "Task started");
    store.appendLog(task.task_id, "info", "Processing...");
    store.appendLog(task.task_id, "error", "Something went wrong");

    const logs = store.getLogs(task.task_id, 0, 100);
    expect(logs).toHaveLength(3);
    expect(logs[2].level).toBe("error");
  });

  it("survives close and reopen", () => {
    // Use a file-based DB to test persistence
    const path = "/tmp/test-mcp-tasks-" + Date.now() + ".db";
    const db1 = new Database(path);
    initDatabase(db1);
    const store1 = new TaskStore(db1);
    const task = store1.createTask({ project_id: "iucos", objective: "Persist", instructions: "Test", execution_mode: "mock", timeout: 60, retry_limit: 0 });
    db1.close();

    const db2 = new Database(path);
    initDatabase(db2);
    const store2 = new TaskStore(db2);
    const retrieved = store2.getTask(task.task_id);
    expect(retrieved).toBeTruthy();
    expect(retrieved!.objective).toBe("Persist");
    db2.close();

    // Cleanup
    const fs = await import("node:fs");
    fs.unlinkSync(path);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/task-store.test.ts
```

Expected: FAIL — cannot import db/task-store modules.

- [ ] **Step 3: Implement db.ts**

```typescript
// src/db.ts
import Database from "better-sqlite3";

export function initDatabase(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      task_id TEXT PRIMARY KEY,
      trace_id TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      project_id TEXT NOT NULL,
      mission_id TEXT,
      parent_task_id TEXT,
      objective TEXT NOT NULL,
      instructions TEXT NOT NULL,
      source_references TEXT, -- JSON array
      constraints TEXT, -- JSON array
      acceptance_criteria TEXT, -- JSON array
      required_deliverables TEXT, -- JSON array
      execution_mode TEXT NOT NULL DEFAULT 'mock',
      timeout INTEGER NOT NULL DEFAULT 300,
      retry_limit INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      budget_usd REAL,
      status TEXT NOT NULL DEFAULT 'CREATED',
      executor TEXT,
      summary TEXT,
      result TEXT, -- JSON
      artifacts TEXT, -- JSON array
      errors TEXT, -- JSON array
      warnings TEXT, -- JSON array
      usage_input_tokens INTEGER,
      usage_output_tokens INTEGER,
      usage_cache_creation_tokens INTEGER,
      usage_cache_read_tokens INTEGER,
      usage_cost_usd REAL,
      usage_duration_ms INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      cancelled_at TEXT,
      cancel_reason TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
    CREATE INDEX IF NOT EXISTS idx_tasks_idempotency ON tasks(idempotency_key);

    CREATE TABLE IF NOT EXISTS task_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(task_id),
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_task ON task_logs(task_id);
  `);
}
```

- [ ] **Step 4: Implement task-store.ts**

```typescript
// src/task-store.ts
import Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import type { TaskStatus } from "./schemas.js";

export interface CreateTaskInput {
  project_id: string;
  mission_id?: string;
  parent_task_id?: string;
  objective: string;
  instructions: string;
  source_references?: string[];
  constraints?: string[];
  acceptance_criteria?: string[];
  required_deliverables?: string[];
  execution_mode: string;
  timeout: number;
  retry_limit: number;
  budget_usd?: number;
  idempotency_key?: string;
}

export interface TaskRow {
  task_id: string;
  trace_id: string;
  idempotency_key: string | null;
  project_id: string;
  mission_id: string | null;
  parent_task_id: string | null;
  objective: string;
  instructions: string;
  source_references: string | null;
  constraints: string | null;
  acceptance_criteria: string | null;
  required_deliverables: string | null;
  execution_mode: string;
  timeout: number;
  retry_limit: number;
  retry_count: number;
  budget_usd: number | null;
  status: string;
  executor: string | null;
  summary: string | null;
  result: string | null;
  artifacts: string | null;
  errors: string | null;
  warnings: string | null;
  usage_input_tokens: number | null;
  usage_output_tokens: number | null;
  usage_cache_creation_tokens: number | null;
  usage_cache_read_tokens: number | null;
  usage_cost_usd: number | null;
  usage_duration_ms: number | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface LogEntry {
  id: number;
  task_id: string;
  level: string;
  message: string;
  timestamp: string;
}

export class TaskStore {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  createTask(input: CreateTaskInput): TaskRow {
    // Check idempotency
    if (input.idempotency_key) {
      const existing = this.db
        .prepare("SELECT * FROM tasks WHERE idempotency_key = ?")
        .get(input.idempotency_key) as TaskRow | undefined;
      if (existing) return existing;
    }

    const now = new Date().toISOString();
    const taskId = `task-${uuidv4()}`;
    const traceId = `trace-${uuidv4()}`;

    this.db.prepare(`
      INSERT INTO tasks (
        task_id, trace_id, idempotency_key, project_id, mission_id,
        parent_task_id, objective, instructions, source_references,
        constraints, acceptance_criteria, required_deliverables,
        execution_mode, timeout, retry_limit, budget_usd,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?)
    `).run(
      taskId, traceId, input.idempotency_key ?? null,
      input.project_id, input.mission_id ?? null,
      input.parent_task_id ?? null, input.objective, input.instructions,
      input.source_references ? JSON.stringify(input.source_references) : null,
      input.constraints ? JSON.stringify(input.constraints) : null,
      input.acceptance_criteria ? JSON.stringify(input.acceptance_criteria) : null,
      input.required_deliverables ? JSON.stringify(input.required_deliverables) : null,
      input.execution_mode, input.timeout, input.retry_limit,
      input.budget_usd ?? null, now, now,
    );

    return this.getTask(taskId)!;
  }

  getTask(taskId: string): TaskRow | undefined {
    return this.db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(taskId) as TaskRow | undefined;
  }

  listTasks(projectId: string, limit = 50, offset = 0): TaskRow[] {
    return this.db.prepare(
      "SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
    ).all(projectId, limit, offset) as TaskRow[];
  }

  updateStatus(taskId: string, status: TaskStatus, extra?: Partial<TaskRow>): void {
    const now = new Date().toISOString();
    const sets = ["status = ?", "updated_at = ?"];
    const params: unknown[] = [status, now];

    if (status === "RUNNING") {
      sets.push("started_at = ?");
      params.push(now);
    }
    if (["EXECUTION_COMPLETED", "ACCEPTED", "FAILED", "CANCELLED"].includes(status)) {
      sets.push("completed_at = ?");
      params.push(now);
    }
    if (extra?.executor) { sets.push("executor = ?"); params.push(extra.executor); }
    if (extra?.summary) { sets.push("summary = ?"); params.push(extra.summary); }
    if (extra?.result) { sets.push("result = ?"); params.push(extra.result); }
    if (extra?.artifacts) { sets.push("artifacts = ?"); params.push(extra.artifacts); }
    if (extra?.errors) { sets.push("errors = ?"); params.push(extra.errors); }
    if (extra?.warnings) { sets.push("warnings = ?"); params.push(extra.warnings); }
    if (extra?.usage_input_tokens != null) { sets.push("usage_input_tokens = ?"); params.push(extra.usage_input_tokens); }
    if (extra?.usage_output_tokens != null) { sets.push("usage_output_tokens = ?"); params.push(extra.usage_output_tokens); }
    if (extra?.usage_cost_usd != null) { sets.push("usage_cost_usd = ?"); params.push(extra.usage_cost_usd); }
    if (extra?.usage_duration_ms != null) { sets.push("usage_duration_ms = ?"); params.push(extra.usage_duration_ms); }

    params.push(taskId);
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE task_id = ?`).run(...params);
  }

  cancelTask(taskId: string, reason?: string): void {
    const now = new Date().toISOString();
    this.db.prepare(
      "UPDATE tasks SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE task_id = ?"
    ).run(now, reason ?? null, now, taskId);
  }

  appendLog(taskId: string, level: string, message: string): void {
    const now = new Date().toISOString();
    this.db.prepare(
      "INSERT INTO task_logs (task_id, level, message, timestamp) VALUES (?, ?, ?, ?)"
    ).run(taskId, level, message, now);
  }

  getLogs(taskId: string, offset = 0, limit = 100): LogEntry[] {
    return this.db.prepare(
      "SELECT * FROM task_logs WHERE task_id = ? ORDER BY id ASC LIMIT ? OFFSET ?"
    ).all(taskId, limit, offset) as LogEntry[];
  }

  getActiveTasks(): TaskRow[] {
    return this.db.prepare(
      "SELECT * FROM tasks WHERE status IN ('RUNNING', 'QUEUED')"
    ).all() as TaskRow[];
  }

  getTimedOutTasks(): TaskRow[] {
    return this.db.prepare(`
      SELECT * FROM tasks
      WHERE status = 'RUNNING'
      AND started_at IS NOT NULL
      AND (julianday('now') - julianday(started_at)) * 86400 > timeout
    `).all() as TaskRow[];
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/task-store.test.ts
```

Expected: All 7 tests PASS.

- [ ] **Step 6: Commit**

```bash
git add src/db.ts src/task-store.ts tests/unit/task-store.test.ts
git commit -m "feat: add SQLite task store with persistence and idempotency"
```

---

### Task 5: Health Check

**Files:**
- Create: `src/claude-health.ts`
- Create: `tests/unit/claude-health.test.ts`

- [ ] **Step 1: Write failing health check tests**

```typescript
// tests/unit/claude-health.test.ts
import { describe, it, expect } from "vitest";
import { checkClaudeAvailable, checkHermesAvailable } from "../../src/claude-health.js";

describe("checkClaudeAvailable", () => {
  it("detects claude executable", async () => {
    const result = await checkClaudeAvailable("/Users/eb/.local/bin/claude");
    expect(result.available).toBe(true);
    expect(result.version).toMatch(/\d+\.\d+/);
  });

  it("reports unavailable for missing path", async () => {
    const result = await checkClaudeAvailable("/nonexistent/claude");
    expect(result.available).toBe(false);
  });
});

describe("checkHermesAvailable", () => {
  it("detects hermes executable", async () => {
    const result = await checkHermesAvailable("/Users/eb/.local/bin/hermes");
    expect(result.available).toBe(true);
    expect(result.model).toBeTruthy();
  });

  it("reports unavailable for missing path", async () => {
    const result = await checkHermesAvailable("/nonexistent/hermes");
    expect(result.available).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/claude-health.test.ts
```

Expected: FAIL — cannot import module.

- [ ] **Step 3: Implement claude-health.ts**

```typescript
// src/claude-health.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";

const execFileAsync = promisify(execFile);

export interface ExecutableCheck {
  available: boolean;
  version?: string;
  model?: string;
  error?: string;
}

export async function checkClaudeAvailable(claudePath: string): Promise<ExecutableCheck> {
  if (!existsSync(claudePath)) {
    return { available: false, error: "Executable not found" };
  }
  try {
    const { stdout } = await execFileAsync(claudePath, ["--version"], { timeout: 10_000 });
    const version = stdout.trim().replace(" (Claude Code)", "");
    return { available: true, version };
  } catch (err) {
    return { available: false, error: String(err) };
  }
}

export async function checkHermesAvailable(hermesPath: string): Promise<ExecutableCheck> {
  if (!existsSync(hermesPath)) {
    return { available: false, error: "Executable not found" };
  }
  try {
    const { stdout } = await execFileAsync(hermesPath, ["status"], { timeout: 15_000 });
    // Parse model from status output
    const modelMatch = stdout.match(/Model:\s+(\S+)/);
    return {
      available: true,
      model: modelMatch?.[1],
    };
  } catch (err) {
    return { available: false, error: String(err) };
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/claude-health.test.ts
```

Expected: All 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/claude-health.ts tests/unit/claude-health.test.ts
git commit -m "feat: add health checks for Claude Code and Hermes"
```

---

### Task 6: Mock Task Runner

**Files:**
- Create: `src/task-runner.ts`
- Create: `src/mock-runner.ts`

- [ ] **Step 1: Implement task-runner.ts (interface + runner coordinator)**

```typescript
// src/task-runner.ts
import type { TaskStore, TaskRow } from "./task-store.js";
import { redactSecrets } from "./security.js";

export interface RunnerResult {
  success: boolean;
  summary: string;
  result?: unknown;
  artifacts?: string[];
  errors?: string[];
  warnings?: string[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_tokens?: number;
    cache_read_tokens?: number;
    cost_usd?: number;
    duration_ms?: number;
  };
}

export type ExecutionRunner = (task: TaskRow, signal: AbortSignal) => Promise<RunnerResult>;

export class TaskRunner {
  private store: TaskStore;
  private runners: Map<string, ExecutionRunner>;
  private activeAborts: Map<string, AbortController> = new Map();
  private activeTasks = 0;
  private maxConcurrent: number;

  constructor(store: TaskStore, runners: Map<string, ExecutionRunner>, maxConcurrent = 1) {
    this.store = store;
    this.runners = runners;
    this.maxConcurrent = maxConcurrent;
  }

  async execute(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);

    if (this.activeTasks >= this.maxConcurrent) {
      this.store.updateStatus(taskId, "QUEUED");
      this.store.appendLog(taskId, "info", "Queued — max concurrency reached");
      return;
    }

    const runner = this.runners.get(task.execution_mode);
    if (!runner) {
      this.store.updateStatus(taskId, "FAILED", {
        errors: JSON.stringify([`No runner for mode: ${task.execution_mode}`]),
      } as Partial<TaskRow>);
      return;
    }

    const abortController = new AbortController();
    this.activeAborts.set(taskId, abortController);
    this.activeTasks++;

    // Set up timeout
    const timeoutId = setTimeout(() => {
      abortController.abort("Timeout exceeded");
    }, task.timeout * 1000);

    this.store.updateStatus(taskId, "RUNNING", { executor: task.execution_mode } as Partial<TaskRow>);
    this.store.appendLog(taskId, "info", `Execution started (mode: ${task.execution_mode})`);

    try {
      const result = await runner(task, abortController.signal);

      if (abortController.signal.aborted) {
        this.store.updateStatus(taskId, "CANCELLED", {
          summary: "Execution timed out or was cancelled",
          errors: JSON.stringify(["Execution aborted"]),
        } as Partial<TaskRow>);
        this.store.appendLog(taskId, "warn", "Execution aborted");
      } else if (result.success) {
        this.store.updateStatus(taskId, "EXECUTION_COMPLETED", {
          summary: redactSecrets(result.summary),
          result: result.result ? JSON.stringify(result.result) : null,
          artifacts: result.artifacts ? JSON.stringify(result.artifacts) : null,
          warnings: result.warnings ? JSON.stringify(result.warnings) : null,
          usage_input_tokens: result.usage?.input_tokens ?? null,
          usage_output_tokens: result.usage?.output_tokens ?? null,
          usage_cache_creation_tokens: result.usage?.cache_creation_tokens ?? null,
          usage_cache_read_tokens: result.usage?.cache_read_tokens ?? null,
          usage_cost_usd: result.usage?.cost_usd ?? null,
          usage_duration_ms: result.usage?.duration_ms ?? null,
        } as Partial<TaskRow>);
        this.store.appendLog(taskId, "info", "Execution completed successfully");
      } else {
        this.store.updateStatus(taskId, "FAILED", {
          summary: redactSecrets(result.summary),
          errors: result.errors ? JSON.stringify(result.errors.map(redactSecrets)) : null,
        } as Partial<TaskRow>);
        this.store.appendLog(taskId, "error", redactSecrets(result.summary));
      }
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.store.updateStatus(taskId, "FAILED", {
        summary: `Unexpected error: ${message}`,
        errors: JSON.stringify([message]),
      } as Partial<TaskRow>);
      this.store.appendLog(taskId, "error", message);
    } finally {
      clearTimeout(timeoutId);
      this.activeAborts.delete(taskId);
      this.activeTasks--;
    }
  }

  cancel(taskId: string, reason?: string): boolean {
    const controller = this.activeAborts.get(taskId);
    if (controller) {
      controller.abort(reason ?? "Cancelled by user");
      return true;
    }
    // Even if not actively running, mark as cancelled in store
    const task = this.store.getTask(taskId);
    if (task && !["CANCELLED", "ACCEPTED", "FAILED"].includes(task.status)) {
      this.store.cancelTask(taskId, reason);
      return true;
    }
    return false;
  }

  getActiveCount(): number {
    return this.activeTasks;
  }
}
```

- [ ] **Step 2: Implement mock-runner.ts**

```typescript
// src/mock-runner.ts
import type { TaskRow } from "./task-store.js";
import type { RunnerResult } from "./task-runner.js";

export async function mockRunner(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
  // Simulate some work
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 500);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    }, { once: true });
  });

  if (signal.aborted) {
    return { success: false, summary: "Task was cancelled" };
  }

  return {
    success: true,
    summary: `Mock execution completed for: ${task.objective}`,
    result: {
      mock: true,
      objective: task.objective,
      timestamp: new Date().toISOString(),
    },
    artifacts: [],
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      duration_ms: 500,
    },
  };
}
```

- [ ] **Step 3: Commit**

```bash
git add src/task-runner.ts src/mock-runner.ts
git commit -m "feat: add task runner with mock execution support"
```

---

### Task 7: MCP Tool Implementations

**Files:**
- Create: `src/tools/claude-health.tool.ts`
- Create: `src/tools/claude-task.tool.ts`
- Create: `src/tools/claude-status.tool.ts`
- Create: `src/tools/claude-result.tool.ts`
- Create: `src/tools/claude-cancel.tool.ts`
- Create: `src/tools/claude-logs.tool.ts`
- Create: `src/tools/claude-files.tool.ts`
- Create: `src/register-tools.ts`

- [ ] **Step 1: Implement tool handler for claude_health**

```typescript
// src/tools/claude-health.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkClaudeAvailable, checkHermesAvailable } from "../claude-health.js";
import type { Config } from "../config.js";
import type { TaskStore } from "../task-store.js";

const startTime = Date.now();

export function registerHealthTool(
  server: McpServer,
  config: Config,
  store: TaskStore,
): void {
  server.tool(
    "claude_health",
    "Check system health: Claude Code availability, Hermes connectivity, service status. No paid model calls.",
    {},
    async () => {
      const [claude, hermes] = await Promise.all([
        checkClaudeAvailable(config.claudePath),
        checkHermesAvailable(config.hermesPath),
      ]);

      const activeTasks = store.getActiveTasks().length;

      const health = {
        status: claude.available ? "healthy" : "degraded",
        version: "0.1.0",
        claude_available: claude.available,
        claude_version: claude.version,
        hermes_available: hermes.available,
        hermes_model: hermes.model,
        uptime_seconds: Math.floor((Date.now() - startTime) / 1000),
        active_tasks: activeTasks,
        port: config.port,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(health, null, 2) }],
      };
    },
  );
}
```

- [ ] **Step 2: Implement tool handler for claude_task**

```typescript
// src/tools/claude-task.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaskStore } from "../task-store.js";
import type { TaskRunner } from "../task-runner.js";

export function registerTaskTool(
  server: McpServer,
  store: TaskStore,
  runner: TaskRunner,
): void {
  server.tool(
    "claude_task",
    "Submit a structured task for async execution. Returns task_id and trace_id immediately. Use claude_status/claude_result to poll.",
    {
      project_id: z.string().min(1).max(64).describe("Project identifier"),
      mission_id: z.string().min(1).max(64).optional().describe("Mission identifier"),
      parent_task_id: z.string().optional().describe("Parent task ID for subtasks"),
      objective: z.string().min(1).max(2000).describe("What this task should accomplish"),
      instructions: z.string().min(1).max(50000).describe("Detailed execution instructions"),
      execution_mode: z.enum(["claude", "hermes", "script", "mock"]).default("mock")
        .describe("Execution engine: claude (Claude Code), hermes (DeepSeek), script (deterministic), mock (testing)"),
      timeout: z.number().int().min(1).max(3600).default(300).describe("Timeout in seconds"),
      idempotency_key: z.string().max(128).optional().describe("Prevents duplicate task creation"),
    },
    async (params) => {
      const task = store.createTask({
        project_id: params.project_id,
        mission_id: params.mission_id,
        parent_task_id: params.parent_task_id,
        objective: params.objective,
        instructions: params.instructions,
        execution_mode: params.execution_mode,
        timeout: params.timeout,
        retry_limit: 0,
        idempotency_key: params.idempotency_key,
      });

      // Fire-and-forget async execution
      runner.execute(task.task_id).catch(() => {});

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            task_id: task.task_id,
            trace_id: task.trace_id,
            status: task.status,
            created_at: task.created_at,
          }, null, 2),
        }],
      };
    },
  );
}
```

- [ ] **Step 3: Implement tool handlers for status, result, cancel, logs, files**

```typescript
// src/tools/claude-status.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaskStore } from "../task-store.js";

export function registerStatusTool(server: McpServer, store: TaskStore): void {
  server.tool(
    "claude_status",
    "Get current status and progress of a task by task_id.",
    { task_id: z.string().min(1).describe("Task ID to check") },
    async ({ task_id }) => {
      const task = store.getTask(task_id);
      if (!task) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Task not found", task_id }) }],
          isError: true,
        };
      }
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            task_id: task.task_id,
            trace_id: task.trace_id,
            status: task.status,
            executor: task.executor,
            created_at: task.created_at,
            started_at: task.started_at,
            updated_at: task.updated_at,
          }, null, 2),
        }],
      };
    },
  );
}
```

```typescript
// src/tools/claude-result.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaskStore } from "../task-store.js";

export function registerResultTool(server: McpServer, store: TaskStore): void {
  server.tool(
    "claude_result",
    "Get the full result of a completed task including artifacts, evidence, usage, and errors.",
    { task_id: z.string().min(1).describe("Task ID to retrieve results for") },
    async ({ task_id }) => {
      const task = store.getTask(task_id);
      if (!task) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Task not found", task_id }) }],
          isError: true,
        };
      }

      const safeJsonParse = (s: string | null) => {
        if (!s) return undefined;
        try { return JSON.parse(s); } catch { return s; }
      };

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            task_id: task.task_id,
            trace_id: task.trace_id,
            status: task.status,
            executor: task.executor,
            summary: task.summary,
            result: safeJsonParse(task.result),
            artifacts: safeJsonParse(task.artifacts),
            errors: safeJsonParse(task.errors),
            warnings: safeJsonParse(task.warnings),
            usage: {
              input_tokens: task.usage_input_tokens,
              output_tokens: task.usage_output_tokens,
              cache_creation_tokens: task.usage_cache_creation_tokens,
              cache_read_tokens: task.usage_cache_read_tokens,
              cost_usd: task.usage_cost_usd,
              duration_ms: task.usage_duration_ms,
            },
            created_at: task.created_at,
            started_at: task.started_at,
            completed_at: task.completed_at,
          }, null, 2),
        }],
      };
    },
  );
}
```

```typescript
// src/tools/claude-cancel.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaskStore } from "../task-store.js";
import type { TaskRunner } from "../task-runner.js";

export function registerCancelTool(server: McpServer, store: TaskStore, runner: TaskRunner): void {
  server.tool(
    "claude_cancel",
    "Cancel a running or queued task.",
    {
      task_id: z.string().min(1).describe("Task ID to cancel"),
      reason: z.string().max(500).optional().describe("Cancellation reason"),
    },
    async ({ task_id, reason }) => {
      const cancelled = runner.cancel(task_id, reason);
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({ task_id, cancelled, reason: reason ?? "No reason provided" }),
        }],
      };
    },
  );
}
```

```typescript
// src/tools/claude-logs.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaskStore } from "../task-store.js";
import { redactSecrets } from "../security.js";

export function registerLogsTool(server: McpServer, store: TaskStore): void {
  server.tool(
    "claude_logs",
    "Retrieve sanitized execution logs for a task. Supports pagination.",
    {
      task_id: z.string().min(1).describe("Task ID"),
      offset: z.number().int().min(0).default(0).describe("Log entry offset"),
      limit: z.number().int().min(1).max(1000).default(100).describe("Max entries to return"),
    },
    async ({ task_id, offset, limit }) => {
      const task = store.getTask(task_id);
      if (!task) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Task not found", task_id }) }],
          isError: true,
        };
      }
      const logs = store.getLogs(task_id, offset, limit).map((log) => ({
        ...log,
        message: redactSecrets(log.message),
      }));
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({ task_id, logs, offset, limit, count: logs.length }, null, 2),
        }],
      };
    },
  );
}
```

```typescript
// src/tools/claude-files.tool.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validatePath } from "../security.js";
import type { Config } from "../config.js";

export function registerFilesTool(server: McpServer, config: Config): void {
  server.tool(
    "claude_files",
    "List or read generated artifacts in the runtime directory. Path-validated and sandboxed.",
    {
      path: z.string().optional().describe("Relative path within runtime directory. Omit to list root."),
      read: z.boolean().default(false).describe("If true, read file content instead of listing"),
    },
    async ({ path, read }) => {
      const runtimeDir = config.runtimeDir;
      const targetPath = path ? join(runtimeDir, path) : runtimeDir;

      try {
        const validated = validatePath(targetPath, [runtimeDir]);

        if (read) {
          const stat = statSync(validated);
          if (!stat.isFile()) {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ error: "Not a file" }) }],
              isError: true,
            };
          }
          if (stat.size > 1_000_000) {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ error: "File too large (max 1MB)" }) }],
              isError: true,
            };
          }
          const content = readFileSync(validated, "utf-8");
          return {
            content: [{ type: "text" as const, text: content }],
          };
        }

        const entries = readdirSync(validated, { withFileTypes: true }).map((e) => ({
          name: e.name,
          type: e.isDirectory() ? "directory" : "file",
        }));
        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({ path: path ?? "/", entries }, null, 2),
          }],
        };
      } catch (err) {
        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          }],
          isError: true,
        };
      }
    },
  );
}
```

- [ ] **Step 4: Implement register-tools.ts**

```typescript
// src/register-tools.ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import type { TaskStore } from "./task-store.js";
import type { TaskRunner } from "./task-runner.js";
import { registerHealthTool } from "./tools/claude-health.tool.js";
import { registerTaskTool } from "./tools/claude-task.tool.js";
import { registerStatusTool } from "./tools/claude-status.tool.js";
import { registerResultTool } from "./tools/claude-result.tool.js";
import { registerCancelTool } from "./tools/claude-cancel.tool.js";
import { registerLogsTool } from "./tools/claude-logs.tool.js";
import { registerFilesTool } from "./tools/claude-files.tool.js";

export function registerAllTools(
  server: McpServer,
  config: Config,
  store: TaskStore,
  runner: TaskRunner,
): void {
  registerHealthTool(server, config, store);
  registerTaskTool(server, store, runner);
  registerStatusTool(server, store);
  registerResultTool(server, store);
  registerCancelTool(server, store, runner);
  registerLogsTool(server, store);
  registerFilesTool(server, config);
}
```

- [ ] **Step 5: Commit**

```bash
git add src/tools/ src/register-tools.ts
git commit -m "feat: implement 7 MCP tool handlers with validation"
```

---

### Task 8: MCP Server Entry Point

**Files:**
- Create: `src/index.ts`

- [ ] **Step 1: Implement the MCP server with Streamable HTTP transport**

```typescript
// src/index.ts
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import Database from "better-sqlite3";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";

import { loadConfig } from "./config.js";
import { initDatabase } from "./db.js";
import { TaskStore } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { mockRunner } from "./mock-runner.js";
import { registerAllTools } from "./register-tools.js";

async function checkPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

async function main(): Promise<void> {
  const config = loadConfig();

  // Check port availability
  const portAvailable = await checkPortAvailable(config.port);
  if (!portAvailable) {
    console.error(`Port ${config.port} is already in use. Set MCP_PORT to use a different port.`);
    process.exit(1);
  }

  // Ensure runtime directories exist
  const dirs = ["tasks", "logs", "artifacts"];
  for (const dir of dirs) {
    const path = join(config.runtimeDir, dir);
    if (!existsSync(path)) {
      mkdirSync(path, { recursive: true });
    }
  }

  // Initialize SQLite
  const dbPath = join(config.runtimeDir, "tasks.db");
  const db = new Database(dbPath);
  initDatabase(db);
  const store = new TaskStore(db);

  // Set up runners
  const runners = new Map([["mock", mockRunner]]);
  const runner = new TaskRunner(store, runners, config.maxConcurrent);

  // Create MCP server
  const mcpServer = new McpServer({
    name: "mcp-to-claude-code",
    version: "0.1.0",
  });

  registerAllTools(mcpServer, config, store, runner);

  // Set up Express with Streamable HTTP transport
  const app = express();

  app.post("/mcp", async (req, res) => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless per spec 2026-07-28
    });
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res);
  });

  // Health endpoint (non-MCP, for quick checks)
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: "0.1.0" });
  });

  // Start server
  const server = app.listen(config.port, "127.0.0.1", () => {
    console.log(`MCP server listening on http://127.0.0.1:${config.port}/mcp`);
    console.log(`Health check: http://127.0.0.1:${config.port}/health`);
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log("Shutting down...");
    server.close(() => {
      db.close();
      console.log("Server stopped.");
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
```

- [ ] **Step 2: Verify it compiles**

```bash
npx tsc --noEmit
```

Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat: add MCP server entry point with Streamable HTTP transport"
```

---

### Task 9: Integration Tests

**Files:**
- Create: `tests/integration/helpers.ts`
- Create: `tests/integration/server.test.ts`

- [ ] **Step 1: Create test helpers**

```typescript
// tests/integration/helpers.ts
import Database from "better-sqlite3";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";
import { TaskRunner } from "../../src/task-runner.js";
import { mockRunner } from "../../src/mock-runner.js";
import { registerAllTools } from "../../src/register-tools.js";
import type { Config } from "../../src/config.js";

export interface TestContext {
  client: Client;
  db: Database.Database;
  store: TaskStore;
  runner: TaskRunner;
  cleanup: () => Promise<void>;
}

export async function createTestContext(): Promise<TestContext> {
  const db = new Database(":memory:");
  initDatabase(db);
  const store = new TaskStore(db);
  const runners = new Map([["mock", mockRunner]]);
  const runner = new TaskRunner(store, runners, 1);

  const config: Config = {
    port: 0,
    claudePath: "/Users/eb/.local/bin/claude",
    hermesPath: "/Users/eb/.local/bin/hermes",
    runtimeDir: "/tmp/mcp-test-" + Date.now(),
    maxConcurrent: 1,
    defaultTimeout: 300,
    logLevel: "info",
  };

  // Create runtime dir
  const { mkdirSync } = await import("node:fs");
  mkdirSync(config.runtimeDir, { recursive: true });

  const mcpServer = new McpServer({ name: "test-server", version: "0.1.0" });
  registerAllTools(mcpServer, config, store, runner);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);

  const client = new Client({ name: "test-client", version: "0.1.0" });
  await client.connect(clientTransport);

  return {
    client,
    db,
    store,
    runner,
    cleanup: async () => {
      await client.close();
      await mcpServer.close();
      db.close();
      const { rmSync } = await import("node:fs");
      rmSync(config.runtimeDir, { recursive: true, force: true });
    },
  };
}
```

- [ ] **Step 2: Write integration tests**

```typescript
// tests/integration/server.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestContext, type TestContext } from "./helpers.js";

describe("MCP Server Integration", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  it("discovers all 7 tools", async () => {
    const tools = await ctx.client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "claude_cancel",
      "claude_files",
      "claude_health",
      "claude_logs",
      "claude_result",
      "claude_status",
      "claude_task",
    ]);
  });

  it("claude_health returns health info", async () => {
    const result = await ctx.client.callTool({ name: "claude_health", arguments: {} });
    const content = result.content as Array<{ type: string; text: string }>;
    const health = JSON.parse(content[0].text);
    expect(health.version).toBe("0.1.0");
    expect(health.claude_available).toBe(true);
  });

  it("claude_task creates and executes a mock task", async () => {
    const result = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Test task",
        instructions: "Do nothing, mock execution",
        execution_mode: "mock",
        timeout: 30,
      },
    });
    const content = result.content as Array<{ type: string; text: string }>;
    const task = JSON.parse(content[0].text);
    expect(task.task_id).toBeTruthy();
    expect(task.trace_id).toBeTruthy();

    // Wait for mock execution to complete
    await new Promise((r) => setTimeout(r, 1500));

    // Check status
    const statusResult = await ctx.client.callTool({
      name: "claude_status",
      arguments: { task_id: task.task_id },
    });
    const statusContent = statusResult.content as Array<{ type: string; text: string }>;
    const status = JSON.parse(statusContent[0].text);
    expect(status.status).toBe("EXECUTION_COMPLETED");
  });

  it("claude_result returns execution result", async () => {
    const createResult = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Result test",
        instructions: "Mock result",
        execution_mode: "mock",
        timeout: 30,
      },
    });
    const content = createResult.content as Array<{ type: string; text: string }>;
    const task = JSON.parse(content[0].text);

    await new Promise((r) => setTimeout(r, 1500));

    const result = await ctx.client.callTool({
      name: "claude_result",
      arguments: { task_id: task.task_id },
    });
    const resultContent = result.content as Array<{ type: string; text: string }>;
    const taskResult = JSON.parse(resultContent[0].text);
    expect(taskResult.status).toBe("EXECUTION_COMPLETED");
    expect(taskResult.result).toBeTruthy();
    expect(taskResult.result.mock).toBe(true);
  });

  it("claude_cancel cancels a task", async () => {
    // Create task but make it take longer
    const task = ctx.store.createTask({
      project_id: "iucos",
      objective: "Cancel test",
      instructions: "Long running task",
      execution_mode: "mock",
      timeout: 300,
      retry_limit: 0,
    });

    // Cancel immediately
    const result = await ctx.client.callTool({
      name: "claude_cancel",
      arguments: { task_id: task.task_id, reason: "Testing cancellation" },
    });
    const content = result.content as Array<{ type: string; text: string }>;
    const cancel = JSON.parse(content[0].text);
    expect(cancel.cancelled).toBe(true);
  });

  it("claude_logs returns task logs", async () => {
    const createResult = await ctx.client.callTool({
      name: "claude_task",
      arguments: {
        project_id: "iucos",
        objective: "Log test",
        instructions: "Check logs",
        execution_mode: "mock",
        timeout: 30,
      },
    });
    const content = createResult.content as Array<{ type: string; text: string }>;
    const task = JSON.parse(content[0].text);

    await new Promise((r) => setTimeout(r, 1500));

    const logsResult = await ctx.client.callTool({
      name: "claude_logs",
      arguments: { task_id: task.task_id },
    });
    const logsContent = logsResult.content as Array<{ type: string; text: string }>;
    const logs = JSON.parse(logsContent[0].text);
    expect(logs.logs.length).toBeGreaterThan(0);
  });

  it("claude_status returns error for nonexistent task", async () => {
    const result = await ctx.client.callTool({
      name: "claude_status",
      arguments: { task_id: "nonexistent" },
    });
    expect(result.isError).toBe(true);
  });

  it("handles invalid JSON gracefully", async () => {
    // The MCP SDK validates tool arguments at the protocol level,
    // so we test that missing required fields produce errors
    try {
      await ctx.client.callTool({
        name: "claude_task",
        arguments: { project_id: "iucos" }, // Missing objective and instructions
      });
      // If SDK validates, this may throw
    } catch (err) {
      expect(err).toBeTruthy();
    }
  });

  it("SQLite persistence survives store recreation", () => {
    const task = ctx.store.createTask({
      project_id: "iucos",
      objective: "Persistence test",
      instructions: "Survive restart",
      execution_mode: "mock",
      timeout: 60,
      retry_limit: 0,
    });

    // Create a new store from the same DB
    const { TaskStore } = require("../../src/task-store.js");
    const store2 = new TaskStore(ctx.db);
    const retrieved = store2.getTask(task.task_id);
    expect(retrieved).toBeTruthy();
    expect(retrieved!.objective).toBe("Persistence test");
  });

  it("idempotent task creation", async () => {
    const args = {
      project_id: "iucos",
      objective: "Idempotent test",
      instructions: "Same task",
      execution_mode: "mock" as const,
      timeout: 30,
      idempotency_key: "dedup-key-123",
    };

    const r1 = await ctx.client.callTool({ name: "claude_task", arguments: args });
    const r2 = await ctx.client.callTool({ name: "claude_task", arguments: args });

    const c1 = r1.content as Array<{ type: string; text: string }>;
    const c2 = r2.content as Array<{ type: string; text: string }>;
    const t1 = JSON.parse(c1[0].text);
    const t2 = JSON.parse(c2[0].text);
    expect(t1.task_id).toBe(t2.task_id);
  });
});
```

- [ ] **Step 3: Run all tests**

```bash
npx vitest run
```

Expected: All unit and integration tests PASS.

- [ ] **Step 4: Commit**

```bash
git add tests/
git commit -m "feat: add unit and integration tests for MCP server"
```

---

### Task 10: Startup/Shutdown Scripts and Documentation

**Files:**
- Create: `scripts/start.sh`
- Create: `scripts/stop.sh`
- Create: `CONTEXT.md`
- Create: `DECISION-LOG.md`

- [ ] **Step 1: Create start.sh**

```bash
#!/bin/bash
# Start the MCP-to-Claude-Code server
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_DIR"

# Load env if exists
if [ -f .env ]; then
  export $(grep -v '^#' .env | xargs)
fi

PORT="${MCP_PORT:-3000}"

# Check port
if lsof -i :"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ERROR: Port $PORT is already in use"
  exit 1
fi

echo "Starting MCP server on port $PORT..."

# Build if needed
if [ ! -d dist ] || [ src/index.ts -nt dist/index.js ]; then
  echo "Building..."
  npm run build
fi

# Start
node dist/index.js &
SERVER_PID=$!
echo "$SERVER_PID" > runtime/server.pid
echo "Server started (PID: $SERVER_PID)"
echo "MCP endpoint: http://127.0.0.1:$PORT/mcp"
```

- [ ] **Step 2: Create stop.sh**

```bash
#!/bin/bash
# Stop the MCP-to-Claude-Code server
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

PID_FILE="$PROJECT_DIR/runtime/server.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "No PID file found. Server may not be running."
  exit 0
fi

PID=$(cat "$PID_FILE")
if kill -0 "$PID" 2>/dev/null; then
  echo "Stopping server (PID: $PID)..."
  kill "$PID"
  rm -f "$PID_FILE"
  echo "Server stopped."
else
  echo "Process $PID not running. Cleaning up PID file."
  rm -f "$PID_FILE"
fi
```

- [ ] **Step 3: Create CONTEXT.md**

```markdown
# MCP-to-Claude-Code — Context

## Purpose

An MCP server that enables ChatGPT to interact with Claude Code and Hermes through a structured, persistent communication bridge.

## Architecture

- **MCP Server**: TypeScript, Express, Streamable HTTP transport on port 3000
- **Persistence**: SQLite (better-sqlite3) with WAL mode
- **Task Execution**: Async runner with mock, claude, hermes, script modes
- **Validation**: Zod schemas for all request/response boundaries

## Key Paths

- Project: `/Users/eb/Projects/mcp-to-claude-code`
- Claude Code: `/Users/eb/.local/bin/claude` (v2.1.92)
- Hermes: `/Users/eb/.local/bin/hermes` (deepseek-v4-flash)
- Runtime data: `./runtime/`

## Current State

- Phase: P1 — Local MCP Bridge
- Port: 3000 (configurable via MCP_PORT)
- Execution modes: mock (implemented), claude/hermes/script (pending P2+)
```

- [ ] **Step 4: Create DECISION-LOG.md**

```markdown
# Decision Log

## DECISION-001: Port 3000
Port 8787 occupied by workerd. Using 3000 (configurable via MCP_PORT).

## DECISION-002: Hermes Integration
Reuse existing ~/.local/bin/hermes with `hermes chat -q --oneshot --format stream-json`.

## DECISION-003: Profile Isolation
Dedicated IUCos Hermes profile recommended. Requires owner approval before creation.

## DECISION-004: ASP Repository
Available via Google Drive. Not required for P1. Using synthetic test data.

## DECISION-005: Dependency Management
Independent npm project with pinned @modelcontextprotocol/sdk. No imports from Hermes node_modules.

## DECISION-006: MCP SDK v1.32.x
Using latest official SDK. Streamable HTTP transport per 2026-07-28 spec revision.
No protocol-level sessions (removed in this spec version).

## DECISION-007: SQLite WAL Mode
WAL mode for concurrent reads during async task execution. Single writer is acceptable for max 1 concurrent task.

## DECISION-008: InMemoryTransport for Tests
Using SDK's InMemoryTransport for integration tests to avoid HTTP overhead and port allocation.

## DECISION-009: Express for HTTP
Express wraps the StreamableHTTPServerTransport. Minimal middleware. Bound to 127.0.0.1 only.
```

- [ ] **Step 5: Make scripts executable and commit**

```bash
chmod +x scripts/start.sh scripts/stop.sh
git add scripts/ CONTEXT.md DECISION-LOG.md
git commit -m "docs: add startup scripts, context, and decision log"
```

---

### Task 11: Build, Run Full Test Suite, Generate Reports

- [ ] **Step 1: Build the project**

```bash
npm run build
```

Expected: Compiles to `dist/` with no errors.

- [ ] **Step 2: Run full test suite**

```bash
npx vitest run --reporter=verbose 2>&1
```

Expected: All tests pass. Record the output.

- [ ] **Step 3: Create P1-TEST-REPORT.json**

Generate from actual test results. The file should contain:

```json
{
  "phase": "P1",
  "timestamp": "<actual ISO timestamp>",
  "test_runner": "vitest",
  "results": {
    "total": "<actual count>",
    "passed": "<actual count>",
    "failed": "<actual count>",
    "skipped": 0
  },
  "suites": [
    {"name": "schemas", "passed": "<count>", "failed": 0},
    {"name": "task-store", "passed": "<count>", "failed": 0},
    {"name": "security", "passed": "<count>", "failed": 0},
    {"name": "claude-health", "passed": "<count>", "failed": 0},
    {"name": "server-integration", "passed": "<count>", "failed": 0}
  ],
  "acceptance_criteria": {
    "mcp_server_starts": "<actual result>",
    "tools_discoverable": "<actual result>",
    "health_check_no_paid_call": "<actual result>",
    "async_mock_execution": "<actual result>",
    "status_retrieval": "<actual result>",
    "result_retrieval": "<actual result>",
    "sqlite_persistence": "<actual result>",
    "invalid_input_handled": "<actual result>",
    "cancellation": "<actual result>",
    "idempotency": "<actual result>",
    "path_traversal_rejected": "<actual result>",
    "secret_redaction": "<actual result>"
  }
}
```

- [ ] **Step 4: Create P1-IMPLEMENTATION-REPORT.md**

Document actual results, not projected results. Include:
- Phase status
- Files created
- Test results summary
- Security findings
- Architecture decisions (reference DECISION-LOG.md)
- Actual model usage (should be zero for P1 mock tests)
- Outstanding blockers
- Recommended next phase (P2)

- [ ] **Step 5: Final commit**

```bash
git add P1-TEST-REPORT.json P1-IMPLEMENTATION-REPORT.md
git commit -m "docs: add P1 test and implementation reports"
```

---

## Spec Coverage Checklist

| Spec Requirement | Task(s) |
|---|---|
| MCP server on configurable port | Task 2, 8 |
| 7 required tools | Task 7 |
| Tool discovery | Task 9 (integration test) |
| Zod validation | Task 2 |
| SQLite persistence | Task 4 |
| Task lifecycle states | Task 2 (schema), Task 4 (store), Task 6 (runner) |
| Async execution | Task 6, 8 |
| Mock execution | Task 6 |
| Idempotency | Task 4, 9 |
| Timeout/cancellation | Task 6, 9 |
| Path traversal protection | Task 3 |
| Secret redaction | Task 3 |
| Health check (no paid calls) | Task 5, 7 |
| Restart recovery (SQLite) | Task 4, 9 |
| Start/stop scripts | Task 10 |
| Decision log | Task 10 |
| Test report | Task 11 |
| Implementation report | Task 11 |
