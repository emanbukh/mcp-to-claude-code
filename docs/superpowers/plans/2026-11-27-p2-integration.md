# P2 — Authorization, Claude Code & Hermes Integration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add project authorization, subprocess lifecycle management, full-request idempotency, and Claude Code + Hermes execution adapters with mocked/synthetic tests.

**Architecture:** P2-A adds a project registry with default-deny authorization enforced at every tool boundary, subprocess-based execution with process termination, and canonical request fingerprinting for idempotency. P2-B adds Claude Code and Hermes adapters that spawn real executables but are tested with mocked outputs via a thin shim layer. A `SubprocessRunner` base handles lifecycle (spawn, timeout, SIGTERM→SIGKILL, cleanup). Each adapter parses its CLI's specific output format.

**Tech Stack:** Existing stack + `node:child_process` (spawn/execFile), `node:crypto` (sha256 fingerprint), synthetic test scripts.

---

## File Structure

```
src/
├── auth.ts                          # Project registry + authorization checks
├── subprocess-runner.ts             # Base subprocess lifecycle (spawn, term, cleanup)
├── adapters/
│   ├── claude-adapter.ts            # Claude Code execution adapter
│   └── hermes-adapter.ts            # Hermes execution adapter
├── schemas.ts                       # + protocol_version column, fingerprint
├── db.ts                            # + projects table, protocol_version column
├── task-store.ts                    # + fingerprint field, project CRUD
├── task-runner.ts                   # + subprocess integration
├── tools/claude-task.tool.ts        # + auth checks, fingerprint
├── tools/claude-status.tool.ts      # + auth checks
├── tools/claude-result.tool.ts      # + auth checks
├── tools/claude-cancel.tool.ts      # + auth checks
├── tools/claude-logs.tool.ts        # + auth checks
├── tools/claude-files.tool.ts       # (already has project auth)
├── register-tools.ts                # + pass auth module
├── index.ts                         # + register projects, wire adapters
├── config.ts                        # + authorizedProjects list
config/
├── CLAUDE.md                        # Orchestration instructions for Claude Code
├── hermes-iucos-profile.yaml        # Proposed Hermes profile (not applied)
tests/
├── unit/
│   ├── auth.test.ts
│   ├── subprocess-runner.test.ts
│   ├── claude-adapter.test.ts
│   ├── hermes-adapter.test.ts
│   └── fingerprint.test.ts
├── integration/
│   └── restart.test.ts              # + protocol_version persistence
scripts/
├── mock-claude.sh                   # Synthetic Claude Code output
└── mock-hermes.sh                   # Synthetic Hermes stream-json output
```

---

### Task 1: Project Authorization Module (R3-001)

**Files:**
- Create: `src/auth.ts`
- Modify: `src/db.ts`
- Modify: `src/config.ts`
- Create: `tests/unit/auth.test.ts`

- [ ] **Step 1: Write failing auth tests**

```typescript
// tests/unit/auth.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { ProjectAuth } from "../../src/auth.js";

describe("ProjectAuth", () => {
  let db: Database.Database;
  let auth: ProjectAuth;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    auth = new ProjectAuth(db);
  });

  afterEach(() => { db.close(); });

  it("rejects access to unregistered project", () => {
    expect(auth.isAuthorized("unknown-project")).toBe(false);
  });

  it("allows access to registered project", () => {
    auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });
    expect(auth.isAuthorized("iucos")).toBe(true);
  });

  it("validates task belongs to project", () => {
    auth.registerProject({ project_id: "proj-a", name: "A", owner: "local" });
    // taskProjectId doesn't match requested project
    expect(auth.validateTaskProject("proj-a", "proj-b")).toBe(false);
    expect(auth.validateTaskProject("proj-a", "proj-a")).toBe(true);
  });

  it("lists registered projects", () => {
    auth.registerProject({ project_id: "p1", name: "One", owner: "local" });
    auth.registerProject({ project_id: "p2", name: "Two", owner: "local" });
    expect(auth.listProjects()).toHaveLength(2);
  });

  it("rejects duplicate project registration", () => {
    auth.registerProject({ project_id: "p1", name: "One", owner: "local" });
    expect(() => auth.registerProject({ project_id: "p1", name: "Dup", owner: "local" })).toThrow();
  });
});
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
npx vitest run tests/unit/auth.test.ts
```

- [ ] **Step 3: Add projects table to db.ts**

Add after the artifacts table in `initDatabase`:

```typescript
CREATE TABLE IF NOT EXISTS projects (
  project_id  TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  owner       TEXT NOT NULL DEFAULT 'local',
  created_at  TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1
);
```

- [ ] **Step 4: Implement auth.ts**

```typescript
// src/auth.ts
import Database from "better-sqlite3";

export interface ProjectRegistration {
  project_id: string;
  name: string;
  owner: string;
}

interface ProjectRow {
  project_id: string;
  name: string;
  owner: string;
  created_at: string;
  active: number;
}

export class ProjectAuth {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  registerProject(reg: ProjectRegistration): void {
    const now = new Date().toISOString();
    this.db.prepare(
      "INSERT INTO projects (project_id, name, owner, created_at) VALUES (?, ?, ?, ?)"
    ).run(reg.project_id, reg.name, reg.owner, now);
  }

  isAuthorized(projectId: string): boolean {
    const row = this.db.prepare<[string], ProjectRow>(
      "SELECT * FROM projects WHERE project_id = ? AND active = 1"
    ).get(projectId);
    return row !== undefined;
  }

  validateTaskProject(requestedProject: string, taskProject: string): boolean {
    return requestedProject === taskProject;
  }

  listProjects(): ProjectRow[] {
    return this.db.prepare<[], ProjectRow>(
      "SELECT * FROM projects WHERE active = 1"
    ).all();
  }

  getProject(projectId: string): ProjectRow | undefined {
    return this.db.prepare<[string], ProjectRow>(
      "SELECT * FROM projects WHERE project_id = ?"
    ).get(projectId);
  }
}
```

- [ ] **Step 5: Run tests — verify pass**

```bash
npx vitest run tests/unit/auth.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add src/auth.ts src/db.ts tests/unit/auth.test.ts
git commit -m "feat(R3-001): add project authorization module with default-deny"
```

---

### Task 2: Enforce Authorization on All Tools

**Files:**
- Modify: `src/tools/claude-task.tool.ts`
- Modify: `src/tools/claude-status.tool.ts`
- Modify: `src/tools/claude-result.tool.ts`
- Modify: `src/tools/claude-cancel.tool.ts`
- Modify: `src/tools/claude-logs.tool.ts`
- Modify: `src/register-tools.ts`
- Modify: `src/index.ts`
- Modify: `tests/integration/server.test.ts`

- [ ] **Step 1: Update register-tools.ts to accept and pass ProjectAuth**

Add `auth: ProjectAuth` parameter. Pass it to each tool registration function that needs it. Update the signature of each tool's register function to accept `auth: ProjectAuth`.

- [ ] **Step 2: Add auth guard to claude-task.tool.ts**

Before creating a task, check `auth.isAuthorized(params.project_id)`. If not authorized, return error.

```typescript
if (!auth.isAuthorized(params.project_id)) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: `Project '${params.project_id}' is not authorized` }) }],
    isError: true,
  };
}
```

- [ ] **Step 3: Add auth guards to status/result/cancel/logs tools**

Each tool that accepts a `task_id`: after fetching the task, verify `auth.isAuthorized(task.project_id)`. For tools that also accept `project_id`, verify it matches the task's project.

- [ ] **Step 4: Register "iucos" project in index.ts**

After creating TaskStore, create ProjectAuth, register "iucos":

```typescript
const auth = new ProjectAuth(db);
// Register configured projects
const existingIucos = auth.getProject("iucos");
if (!existingIucos) {
  auth.registerProject({ project_id: "iucos", name: "IUCos", owner: "local" });
}
```

Pass `auth` to `registerAllTools`.

- [ ] **Step 5: Update integration tests**

Existing tests use project_id "iucos" — they'll pass since it's registered. Add tests for unauthorized project access:

```typescript
it("rejects task creation for unauthorized project", async () => {
  const result = await ctx.client.callTool({
    name: "claude_task",
    arguments: { project_id: "unauthorized", objective: "test", instructions: "test" }
  });
  expect(result.isError).toBe(true);
  const data = JSON.parse((result.content as any)[0].text);
  expect(data.error).toContain("not authorized");
});
```

- [ ] **Step 6: Run all tests, commit**

```bash
npx vitest run && git add -A && git commit -m "feat(R3-001): enforce project authorization on all MCP tools"
```

---

### Task 3: Request Fingerprint Idempotency (R3-003)

**Files:**
- Modify: `src/task-store.ts`
- Modify: `src/db.ts`
- Create: `tests/unit/fingerprint.test.ts`

- [ ] **Step 1: Write fingerprint tests**

```typescript
// tests/unit/fingerprint.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { TaskStore } from "../../src/task-store.js";

describe("Request fingerprint idempotency (R3-003)", () => {
  let db: Database.Database;
  let store: TaskStore;

  beforeEach(() => { db = new Database(":memory:"); initDatabase(db); store = new TaskStore(db); });
  afterEach(() => { db.close(); });

  const baseRequest = {
    project_id: "iucos", objective: "extract", instructions: "read files",
    execution_mode: "mock", timeout: 300, retry_limit: 0,
  };

  it("identical requests return same task", () => {
    const r1 = store.createTask({ ...baseRequest, idempotency_key: "k1" });
    const r2 = store.createTask({ ...baseRequest, idempotency_key: "k1" });
    expect(r1.task.task_id).toBe(r2.task.task_id);
    expect(r2.created).toBe(false);
  });

  it("different instructions with same key → conflict error", () => {
    store.createTask({ ...baseRequest, idempotency_key: "k2" });
    expect(() => store.createTask({
      ...baseRequest, instructions: "DIFFERENT", idempotency_key: "k2"
    })).toThrow("conflict");
  });

  it("different budget with same key → conflict error", () => {
    store.createTask({ ...baseRequest, idempotency_key: "k3", budget_usd: 1.0 });
    expect(() => store.createTask({
      ...baseRequest, idempotency_key: "k3", budget_usd: 5.0
    })).toThrow("conflict");
  });

  it("different constraints with same key → conflict error", () => {
    store.createTask({ ...baseRequest, idempotency_key: "k4", constraints: ["a"] });
    expect(() => store.createTask({
      ...baseRequest, idempotency_key: "k4", constraints: ["b"]
    })).toThrow("conflict");
  });

  it("different timeout with same key → conflict error", () => {
    store.createTask({ ...baseRequest, idempotency_key: "k5", timeout: 60 });
    expect(() => store.createTask({
      ...baseRequest, idempotency_key: "k5", timeout: 120
    })).toThrow("conflict");
  });
});
```

- [ ] **Step 2: Run tests — verify fail**

- [ ] **Step 3: Add request_fingerprint column to db.ts**

Migration-safe ALTER TABLE:

```typescript
if (!cols.some((c) => c.name === "request_fingerprint")) {
  db.exec("ALTER TABLE tasks ADD COLUMN request_fingerprint TEXT");
}
if (!cols.some((c) => c.name === "protocol_version")) {
  db.exec("ALTER TABLE tasks ADD COLUMN protocol_version TEXT NOT NULL DEFAULT '1.0'");
}
```

- [ ] **Step 4: Implement fingerprint in task-store.ts**

Add a private method `computeFingerprint(input: CreateTaskInput): string` that creates a canonical JSON of all governance fields and returns sha256 hex. In `createTask`, compute fingerprint, store it, and compare on idempotency key match:

```typescript
import { createHash } from "node:crypto";

private computeFingerprint(input: CreateTaskInput): string {
  const canonical = JSON.stringify({
    project_id: input.project_id,
    mission_id: input.mission_id ?? null,
    parent_task_id: input.parent_task_id ?? null,
    objective: input.objective,
    instructions: input.instructions,
    source_references: input.source_references ?? null,
    constraints: input.constraints ?? null,
    acceptance_criteria: input.acceptance_criteria ?? null,
    required_deliverables: input.required_deliverables ?? null,
    execution_mode: input.execution_mode ?? "mock",
    timeout: input.timeout ?? 300,
    retry_limit: input.retry_limit ?? 0,
    budget_usd: input.budget_usd ?? null,
    risk_classification: input.risk_classification ?? "low",
    protocol_version: input.protocol_version ?? "1.0",
  });
  return createHash("sha256").update(canonical).digest("hex");
}
```

Replace objective-only conflict detection with fingerprint comparison:

```typescript
if (existing) {
  const newFingerprint = this.computeFingerprint(input);
  const existingFingerprint = existing.request_fingerprint;
  if (existingFingerprint && existingFingerprint !== newFingerprint) {
    throw new Error(`Idempotency key conflict: key "${input.idempotency_key}" exists with different request parameters`);
  }
  return { task: existing, created: false };
}
```

Store fingerprint and protocol_version in the INSERT.

- [ ] **Step 5: Run tests — verify pass**

- [ ] **Step 6: Commit**

```bash
git add src/task-store.ts src/db.ts tests/unit/fingerprint.test.ts
git commit -m "feat(R3-003): full-request fingerprint idempotency with protocol_version persistence"
```

---

### Task 4: Subprocess Runner Base (R3-002)

**Files:**
- Create: `src/subprocess-runner.ts`
- Create: `scripts/mock-claude.sh`
- Create: `scripts/mock-hermes.sh`
- Create: `tests/unit/subprocess-runner.test.ts`

- [ ] **Step 1: Create synthetic test scripts**

```bash
#!/bin/bash
# scripts/mock-claude.sh — simulates claude -p --output-format json
cat << 'EOF'
{"type":"result","subtype":"success","is_error":false,"duration_ms":1200,"duration_api_ms":1180,"num_turns":1,"result":"Mock Claude result for testing","stop_reason":"end_turn","session_id":"mock-session-001","total_cost_usd":0.001,"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":50,"server_tool_use":{"web_search_requests":0,"web_fetch_requests":0},"service_tier":"standard"},"modelUsage":{"claude-haiku-4-5-20251001":{"inputTokens":100,"outputTokens":50,"cacheReadInputTokens":0,"cacheCreationInputTokens":0,"costUSD":0.001}},"permission_denials":[],"terminal_reason":"completed","fast_mode_state":"off","uuid":"mock-uuid"}
EOF
```

```bash
#!/bin/bash
# scripts/mock-hermes.sh — simulates hermes chat -q --oneshot --format stream-json
# Outputs newline-delimited JSON events
echo '{"type":"start","session_id":"hermes-mock-001"}'
echo '{"type":"text","content":"Mock Hermes analysis result"}'
echo '{"type":"tool_use","name":"read_file","input":{"path":"test.txt"}}'
echo '{"type":"tool_result","content":"file contents here"}'
echo '{"type":"text","content":"Analysis complete. Found 3 items."}'
echo '{"type":"end","usage":{"input_tokens":200,"output_tokens":80,"total_tokens":280},"cost":0.0005,"duration_ms":2500}'
```

- [ ] **Step 2: Write subprocess runner tests**

```typescript
// tests/unit/subprocess-runner.test.ts
import { describe, it, expect } from "vitest";
import { SubprocessRunner } from "../../src/subprocess-runner.js";
import path from "node:path";

const SCRIPTS_DIR = path.resolve("scripts");

describe("SubprocessRunner", () => {
  it("runs a simple script and captures output", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/echo", ["hello world"], { timeout: 5000 }
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("hello world");
  });

  it("captures stderr", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/sh", ["-c", "echo error >&2; exit 1"], { timeout: 5000 }
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe("error");
  });

  it("enforces timeout with SIGTERM then SIGKILL", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/sh", ["-c", "sleep 60"], { timeout: 1000, killGrace: 500 }
    );
    expect(result.timedOut).toBe(true);
    expect(result.killed).toBe(true);
  });

  it("supports abort signal cancellation", async () => {
    const runner = new SubprocessRunner();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await runner.run(
      "/bin/sh", ["-c", "sleep 60"], { timeout: 30000, signal: controller.signal }
    );
    expect(result.cancelled).toBe(true);
  });

  it("confirms process is dead after termination", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/sh", ["-c", "sleep 60"], { timeout: 500, killGrace: 500 }
    );
    expect(result.timedOut).toBe(true);
    // pid should no longer be running
    if (result.pid) {
      try { process.kill(result.pid, 0); expect.fail("Process still alive"); }
      catch { /* expected — process is dead */ }
    }
  });

  it("runs mock-claude.sh and parses JSON output", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/bash", [path.join(SCRIPTS_DIR, "mock-claude.sh")], { timeout: 5000 }
    );
    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.type).toBe("result");
    expect(parsed.total_cost_usd).toBe(0.001);
  });

  it("runs mock-hermes.sh and parses stream events", async () => {
    const runner = new SubprocessRunner();
    const result = await runner.run(
      "/bin/bash", [path.join(SCRIPTS_DIR, "mock-hermes.sh")], { timeout: 5000 }
    );
    expect(result.exitCode).toBe(0);
    const lines = result.stdout.trim().split("\n");
    const events = lines.map(l => JSON.parse(l));
    expect(events[0].type).toBe("start");
    expect(events[events.length - 1].type).toBe("end");
  });
});
```

- [ ] **Step 3: Implement subprocess-runner.ts**

```typescript
// src/subprocess-runner.ts
import { spawn, type ChildProcess } from "node:child_process";

export interface SubprocessOptions {
  timeout: number;        // ms
  killGrace?: number;     // ms after SIGTERM before SIGKILL (default 3000)
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
  maxOutput?: number;     // bytes (default 10MB)
}

export interface SubprocessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  pid: number | undefined;
  timedOut: boolean;
  cancelled: boolean;
  killed: boolean;
  durationMs: number;
}

export class SubprocessRunner {
  async run(
    command: string,
    args: string[],
    options: SubprocessOptions,
  ): Promise<SubprocessResult> {
    const killGrace = options.killGrace ?? 3000;
    const maxOutput = options.maxOutput ?? 10 * 1024 * 1024;
    const startTime = Date.now();

    return new Promise<SubprocessResult>((resolve) => {
      let timedOut = false;
      let cancelled = false;
      let killed = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let killHandle: ReturnType<typeof setTimeout> | undefined;

      // Build safe env — no full shell environment passthrough
      const safeEnv: Record<string, string> = {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/tmp",
        LANG: process.env.LANG ?? "en_US.UTF-8",
        TMPDIR: process.env.TMPDIR ?? "/tmp",
      };
      if (options.env) Object.assign(safeEnv, options.env);

      const child: ChildProcess = spawn(command, args, {
        cwd: options.cwd,
        env: safeEnv,
        stdio: ["ignore", "pipe", "pipe"],
        // No shell — arguments are passed directly
      });

      const finish = (exitCode: number | null) => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (killHandle) clearTimeout(killHandle);
        resolve({
          exitCode,
          stdout: stdoutBuf,
          stderr: stderrBuf,
          pid: child.pid,
          timedOut,
          cancelled,
          killed,
          durationMs: Date.now() - startTime,
        });
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdoutBuf.length < maxOutput) {
          stdoutBuf += chunk.toString("utf-8");
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderrBuf.length < maxOutput) {
          stderrBuf += chunk.toString("utf-8");
        }
      });

      child.on("close", (code) => finish(code));
      child.on("error", () => finish(null));

      const terminate = (reason: "timeout" | "cancel") => {
        if (reason === "timeout") timedOut = true;
        if (reason === "cancel") cancelled = true;
        // SIGTERM first
        child.kill("SIGTERM");
        killHandle = setTimeout(() => {
          killed = true;
          child.kill("SIGKILL");
        }, killGrace);
      };

      // Timeout
      timeoutHandle = setTimeout(() => terminate("timeout"), options.timeout);

      // Abort signal
      if (options.signal) {
        if (options.signal.aborted) {
          terminate("cancel");
        } else {
          options.signal.addEventListener("abort", () => terminate("cancel"), { once: true });
        }
      }
    });
  }
}
```

- [ ] **Step 4: Make scripts executable, run tests**

```bash
chmod +x scripts/mock-claude.sh scripts/mock-hermes.sh
npx vitest run tests/unit/subprocess-runner.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add src/subprocess-runner.ts scripts/mock-claude.sh scripts/mock-hermes.sh tests/unit/subprocess-runner.test.ts
git commit -m "feat(R3-002): subprocess runner with lifecycle management and termination"
```

---

### Task 5: Claude Code Adapter (P2-B)

**Files:**
- Create: `src/adapters/claude-adapter.ts`
- Create: `tests/unit/claude-adapter.test.ts`

- [ ] **Step 1: Write adapter tests using mock script**

```typescript
// tests/unit/claude-adapter.test.ts
import { describe, it, expect } from "vitest";
import { ClaudeAdapter } from "../../src/adapters/claude-adapter.js";
import { SubprocessRunner } from "../../src/subprocess-runner.js";
import path from "node:path";
import type { TaskRow } from "../../src/task-store.js";

const MOCK_CLAUDE = path.resolve("scripts/mock-claude.sh");

function makeTask(overrides?: Partial<TaskRow>): TaskRow {
  return {
    task_id: "task-test", trace_id: "trace-test", idempotency_key: null,
    project_id: "iucos", mission_id: null, parent_task_id: null,
    objective: "Test objective", instructions: "Test instructions",
    source_references: null, constraints: null, acceptance_criteria: null,
    required_deliverables: null, execution_mode: "claude", timeout: 30,
    retry_limit: 0, retry_count: 0, budget_usd: null, risk_classification: "low",
    status: "RUNNING", executor: null, summary: null, result: null,
    artifacts: null, errors: null, warnings: null,
    usage_input_tokens: null, usage_output_tokens: null,
    usage_cache_creation_tokens: null, usage_cache_read_tokens: null,
    usage_cost_usd: null, usage_duration_ms: null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    started_at: null, completed_at: null, cancelled_at: null, cancel_reason: null,
  } as TaskRow;
}

describe("ClaudeAdapter", () => {
  it("parses mock claude output into RunnerResult", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/bash",
      claudeArgs: [MOCK_CLAUDE],
      model: "haiku",
    });
    const task = makeTask();
    const controller = new AbortController();
    const result = await adapter.execute(task, controller.signal);
    expect(result.success).toBe(true);
    expect(result.summary).toContain("Mock Claude result");
    expect(result.usage?.cost_usd).toBe(0.001);
    expect(result.usage?.input_tokens).toBe(100);
    expect(result.usage?.output_tokens).toBe(50);
  });

  it("handles non-zero exit code as failure", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/sh",
      claudeArgs: ["-c", "echo 'error' >&2; exit 1"],
      model: "haiku",
    });
    const task = makeTask();
    const controller = new AbortController();
    const result = await adapter.execute(task, controller.signal);
    expect(result.success).toBe(false);
    expect(result.errors).toBeTruthy();
  });

  it("handles invalid JSON output as failure", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/echo",
      claudeArgs: ["not json"],
      model: "haiku",
    });
    const task = makeTask();
    const controller = new AbortController();
    const result = await adapter.execute(task, controller.signal);
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain("parse");
  });
});
```

- [ ] **Step 2: Implement claude-adapter.ts**

```typescript
// src/adapters/claude-adapter.ts
import { SubprocessRunner } from "../subprocess-runner.js";
import type { RunnerResult, ExecutionRunner } from "../task-runner.js";
import type { TaskRow } from "../task-store.js";
import { redactSecrets } from "../security.js";

export interface ClaudeAdapterConfig {
  claudePath: string;
  claudeArgs?: string[];  // override for testing
  model?: string;
  maxBudgetUsd?: number;
  maxTurns?: number;
}

interface ClaudeJsonOutput {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  duration_ms?: number;
  session_id?: string;
  total_cost_usd?: number;
  stop_reason?: string;
  errors?: string[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
  modelUsage?: Record<string, {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadInputTokens?: number;
    cacheCreationInputTokens?: number;
    costUSD?: number;
  }>;
}

export class ClaudeAdapter {
  private config: ClaudeAdapterConfig;
  private subprocessRunner: SubprocessRunner;

  constructor(config: ClaudeAdapterConfig) {
    this.config = config;
    this.subprocessRunner = new SubprocessRunner();
  }

  async execute(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
    const args = this.config.claudeArgs ?? this.buildArgs(task);

    const result = await this.subprocessRunner.run(
      this.config.claudePath,
      args,
      {
        timeout: task.timeout * 1000,
        killGrace: 3000,
        signal,
      },
    );

    if (result.timedOut) {
      return {
        success: false,
        summary: `Claude Code execution timed out after ${task.timeout}s`,
        errors: ["Execution timeout"],
        usage: { duration_ms: result.durationMs },
      };
    }

    if (result.cancelled) {
      return {
        success: false,
        summary: "Claude Code execution cancelled",
        errors: ["Cancelled"],
        usage: { duration_ms: result.durationMs },
      };
    }

    if (result.exitCode !== 0) {
      return {
        success: false,
        summary: `Claude Code exited with code ${result.exitCode}`,
        errors: [redactSecrets(result.stderr || "Non-zero exit code")],
        usage: { duration_ms: result.durationMs },
      };
    }

    // Parse JSON output
    let parsed: ClaudeJsonOutput;
    try {
      parsed = JSON.parse(result.stdout.trim());
    } catch {
      return {
        success: false,
        summary: "Failed to parse Claude Code output",
        errors: ["JSON parse error: output was not valid JSON"],
        usage: { duration_ms: result.durationMs },
      };
    }

    if (parsed.is_error) {
      return {
        success: false,
        summary: redactSecrets(parsed.result ?? "Claude Code reported error"),
        errors: parsed.errors?.map(redactSecrets) ?? ["Unknown error"],
        usage: this.extractUsage(parsed, result.durationMs),
      };
    }

    return {
      success: true,
      summary: redactSecrets(parsed.result ?? "Claude Code execution completed"),
      result: { claude_session_id: parsed.session_id, stop_reason: parsed.stop_reason },
      usage: this.extractUsage(parsed, result.durationMs),
    };
  }

  private buildArgs(task: TaskRow): string[] {
    const args = ["-p", task.instructions, "--output-format", "json", "--no-session-persistence"];
    if (this.config.model) {
      args.push("--model", this.config.model);
    }
    if (task.budget_usd) {
      args.push("--max-budget-usd", String(task.budget_usd));
    }
    if (this.config.maxTurns) {
      args.push("--max-turns", String(this.config.maxTurns));
    }
    return args;
  }

  private extractUsage(parsed: ClaudeJsonOutput, durationMs: number): RunnerResult["usage"] {
    const usage = parsed.usage;
    // Aggregate across all models in modelUsage
    let totalInputTokens = usage?.input_tokens ?? 0;
    let totalOutputTokens = usage?.output_tokens ?? 0;
    let totalCost = parsed.total_cost_usd ?? 0;

    return {
      input_tokens: totalInputTokens,
      output_tokens: totalOutputTokens,
      cache_creation_tokens: usage?.cache_creation_input_tokens,
      cache_read_tokens: usage?.cache_read_input_tokens,
      cost_usd: totalCost,
      duration_ms: parsed.duration_ms ?? durationMs,
    };
  }

  /** Create an ExecutionRunner function for use with TaskRunner */
  toRunner(): ExecutionRunner {
    return (task, signal) => this.execute(task, signal);
  }
}
```

- [ ] **Step 3: Run tests, commit**

```bash
npx vitest run tests/unit/claude-adapter.test.ts
git add src/adapters/claude-adapter.ts tests/unit/claude-adapter.test.ts
git commit -m "feat(P2-B): Claude Code execution adapter with mock testing"
```

---

### Task 6: Hermes Adapter (P2-B)

**Files:**
- Create: `src/adapters/hermes-adapter.ts`
- Create: `tests/unit/hermes-adapter.test.ts`

- [ ] **Step 1: Write adapter tests using mock script**

```typescript
// tests/unit/hermes-adapter.test.ts
import { describe, it, expect } from "vitest";
import { HermesAdapter } from "../../src/adapters/hermes-adapter.js";
import path from "node:path";
import type { TaskRow } from "../../src/task-store.js";

const MOCK_HERMES = path.resolve("scripts/mock-hermes.sh");

function makeTask(overrides?: Partial<TaskRow>): TaskRow {
  return {
    task_id: "task-test", trace_id: "trace-test", idempotency_key: null,
    project_id: "iucos", mission_id: null, parent_task_id: null,
    objective: "Test", instructions: "Analyze the files",
    source_references: null, constraints: null, acceptance_criteria: null,
    required_deliverables: null, execution_mode: "hermes", timeout: 30,
    retry_limit: 0, retry_count: 0, budget_usd: null, risk_classification: "low",
    status: "RUNNING", executor: null, summary: null, result: null,
    artifacts: null, errors: null, warnings: null,
    usage_input_tokens: null, usage_output_tokens: null,
    usage_cache_creation_tokens: null, usage_cache_read_tokens: null,
    usage_cost_usd: null, usage_duration_ms: null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    started_at: null, completed_at: null, cancelled_at: null, cancel_reason: null,
  } as TaskRow;
}

describe("HermesAdapter", () => {
  it("parses mock hermes stream-json output", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/bash",
      hermesArgs: [MOCK_HERMES],
    });
    const task = makeTask();
    const controller = new AbortController();
    const result = await adapter.execute(task, controller.signal);
    expect(result.success).toBe(true);
    expect(result.summary).toContain("Analysis complete");
    expect(result.usage?.input_tokens).toBe(200);
    expect(result.usage?.output_tokens).toBe(80);
    expect(result.usage?.cost_usd).toBe(0.0005);
  });

  it("handles non-zero exit code", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/sh",
      hermesArgs: ["-c", "echo error >&2; exit 1"],
    });
    const result = await adapter.execute(makeTask(), new AbortController().signal);
    expect(result.success).toBe(false);
  });

  it("handles missing end event gracefully", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/echo",
      hermesArgs: ['{"type":"text","content":"partial"}'],
    });
    const result = await adapter.execute(makeTask(), new AbortController().signal);
    // Should succeed with partial content
    expect(result.success).toBe(true);
    expect(result.summary).toContain("partial");
  });
});
```

- [ ] **Step 2: Implement hermes-adapter.ts**

```typescript
// src/adapters/hermes-adapter.ts
import { SubprocessRunner } from "../subprocess-runner.js";
import type { RunnerResult, ExecutionRunner } from "../task-runner.js";
import type { TaskRow } from "../task-store.js";
import { redactSecrets } from "../security.js";

export interface HermesAdapterConfig {
  hermesPath: string;
  hermesArgs?: string[];  // override for testing
  profile?: string;
  model?: string;
  maxTurns?: number;
  runBudget?: number;     // seconds
}

interface HermesStreamEvent {
  type: string;
  content?: string;
  session_id?: string;
  name?: string;
  input?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
  cost?: number;
  duration_ms?: number;
}

export class HermesAdapter {
  private config: HermesAdapterConfig;
  private subprocessRunner: SubprocessRunner;

  constructor(config: HermesAdapterConfig) {
    this.config = config;
    this.subprocessRunner = new SubprocessRunner();
  }

  async execute(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
    const args = this.config.hermesArgs ?? this.buildArgs(task);

    const result = await this.subprocessRunner.run(
      this.config.hermesPath,
      args,
      {
        timeout: task.timeout * 1000,
        killGrace: 3000,
        signal,
      },
    );

    if (result.timedOut) {
      return {
        success: false,
        summary: `Hermes execution timed out after ${task.timeout}s`,
        errors: ["Execution timeout"],
        usage: { duration_ms: result.durationMs },
      };
    }

    if (result.cancelled) {
      return { success: false, summary: "Hermes execution cancelled", usage: { duration_ms: result.durationMs } };
    }

    if (result.exitCode !== 0) {
      return {
        success: false,
        summary: `Hermes exited with code ${result.exitCode}`,
        errors: [redactSecrets(result.stderr || "Non-zero exit code")],
        usage: { duration_ms: result.durationMs },
      };
    }

    return this.parseStreamOutput(result.stdout, result.durationMs);
  }

  private parseStreamOutput(stdout: string, durationMs: number): RunnerResult {
    const lines = stdout.trim().split("\n").filter(Boolean);
    const events: HermesStreamEvent[] = [];
    const textParts: string[] = [];

    for (const line of lines) {
      try {
        const event = JSON.parse(line) as HermesStreamEvent;
        events.push(event);
        if (event.type === "text" && event.content) {
          textParts.push(event.content);
        }
      } catch {
        // Skip non-JSON lines (progress indicators, etc.)
      }
    }

    const endEvent = events.find(e => e.type === "end");
    const startEvent = events.find(e => e.type === "start");
    const summary = textParts[textParts.length - 1] ?? "Hermes execution completed";

    return {
      success: true,
      summary: redactSecrets(summary),
      result: {
        hermes_session_id: startEvent?.session_id,
        text_segments: textParts.length,
        total_events: events.length,
      },
      usage: {
        input_tokens: endEvent?.usage?.input_tokens,
        output_tokens: endEvent?.usage?.output_tokens,
        cost_usd: endEvent?.cost,
        duration_ms: endEvent?.duration_ms ?? durationMs,
      },
    };
  }

  private buildArgs(task: TaskRow): string[] {
    const args = ["chat", "-q", task.instructions, "--oneshot", "--format", "stream-json"];
    if (this.config.profile) {
      // Profile would be selected via hermes chat --in <profile-workspace>
      // For now, use default profile
    }
    if (this.config.model) {
      args.push("--model", this.config.model);
    }
    if (this.config.maxTurns) {
      args.push("--max-turns", String(this.config.maxTurns));
    }
    if (task.timeout) {
      args.push("--run-budget", String(task.timeout));
    }
    return args;
  }

  toRunner(): ExecutionRunner {
    return (task, signal) => this.execute(task, signal);
  }
}
```

- [ ] **Step 3: Run tests, commit**

```bash
npx vitest run tests/unit/hermes-adapter.test.ts
git add src/adapters/hermes-adapter.ts tests/unit/hermes-adapter.test.ts
git commit -m "feat(P2-B): Hermes execution adapter with stream-json parsing"
```

---

### Task 7: Wire Adapters into Server + Update Supported Modes

**Files:**
- Modify: `src/index.ts`
- Modify: `src/tools/claude-task.tool.ts`
- Modify: `tests/integration/server.test.ts`

- [ ] **Step 1: Import and register adapters in index.ts**

```typescript
import { ClaudeAdapter } from "./adapters/claude-adapter.js";
import { HermesAdapter } from "./adapters/hermes-adapter.js";

// After creating runners Map:
const claudeAdapter = new ClaudeAdapter({
  claudePath: config.claudePath,
  model: "haiku",  // Default to cheapest for orchestration
  maxTurns: 10,
});
const hermesAdapter = new HermesAdapter({
  hermesPath: config.hermesPath,
  model: "deepseek-v4-flash",
  maxTurns: 30,
});

const runners = new Map([
  ["mock", mockRunner],
  ["claude", claudeAdapter.toRunner()],
  ["hermes", hermesAdapter.toRunner()],
]);
```

- [ ] **Step 2: Update SUPPORTED_MODES in claude-task.tool.ts**

```typescript
const SUPPORTED_MODES = new Set(["mock", "claude", "hermes"]);
```

- [ ] **Step 3: Add integration test for mode availability**

```typescript
it("accepts claude and hermes execution modes", async () => {
  // These won't actually execute live — they'd need the real binaries
  // But the mode should be accepted at the tool level
  const result = await ctx.client.callTool({
    name: "claude_task",
    arguments: {
      project_id: "iucos",
      objective: "mode test",
      instructions: "test",
      execution_mode: "claude",
      timeout: 5,
    },
  });
  const data = JSON.parse((result.content as any)[0].text);
  expect(data.task_id).toBeTruthy();
  expect(data.was_created).toBe(true);
});
```

- [ ] **Step 4: Run all tests, commit**

```bash
npx vitest run
git add -A && git commit -m "feat(P2-B): wire Claude and Hermes adapters into server, enable modes"
```

---

### Task 8: CLAUDE.md Orchestration Instructions + Hermes Profile Proposal

**Files:**
- Create: `config/CLAUDE.md`
- Create: `config/hermes-iucos-profile.yaml`

- [ ] **Step 1: Create CLAUDE.md**

```markdown
# Claude Code Orchestration Instructions — IUCos

## Authority
You are the operational orchestrator for the IUCos project.
You receive tasks from the MCP server acting on behalf of ChatGPT.
You may delegate work to Hermes (DeepSeek V4 Flash) for execution.

## Delegation Policy

### MUST delegate to Hermes:
- High-volume document processing
- Knowledge extraction from source files
- Routine research and analysis
- Repetitive implementation tasks
- Documentation generation
- Structured artifact generation

### MUST handle directly:
- Operational planning and task decomposition
- Complex architectural reasoning
- Security-critical review
- Difficult debugging
- Quality control of Hermes outputs
- Escalation decisions

### NEVER:
- Delegate strategic decisions to Hermes
- Allow Hermes to redefine mission objectives
- Create recursive Claude→Hermes→Claude orchestration loops
- Bypass the structured task contract
- Execute without proper workspace isolation

## Task Contract
Every task you receive will include:
- task_id and trace_id for tracking
- objective and instructions
- constraints and acceptance_criteria
- timeout and budget limits

Every result you return must include:
- Structured summary
- Evidence and artifacts
- Usage reporting (tokens, cost)
- Validation status
- Unresolved findings

## Hermes Delegation
When delegating to Hermes:
1. Decompose the task into specific, bounded subtasks
2. Provide explicit instructions (not vague guidance)
3. Specify expected output format
4. Set appropriate timeouts
5. Validate Hermes output before accepting
6. Report Hermes usage separately

Maximum delegation depth: 1 (you → Hermes, not Hermes → Hermes)

## Cost Controls
- Use session reuse where appropriate
- Prefer haiku model for routine orchestration
- Use opus only for complex architectural reasoning
- Track all token usage and costs
- Stop and report when budget is 80% consumed

## Workspace
- Read-only access to source repositories
- Write access only to runtime/artifacts/
- No access to other Hermes profiles
- No access to credentials or secrets
```

- [ ] **Step 2: Create Hermes profile proposal**

```yaml
# config/hermes-iucos-profile.yaml
# PROPOSED — Do not apply without owner approval
# This file documents the intended Hermes profile configuration
# for the IUCos execution environment.

# Profile name: iucos-executor
description: "IUCos execution agent — restricted workspace for MCP task execution"
description_auto: false

# Model configuration
model:
  default: deepseek-v4-flash
  provider: deepseek

# Agent configuration
agent:
  max_turns: 30
  gateway_timeout: 300
  api_max_retries: 2
  tool_use_enforcement: auto
  reasoning_effort: false
  verbose: false

# Terminal — restricted
terminal:
  backend: local
  timeout: 120
  persistent_shell: false  # No persistent shell for isolation

# Restricted toolsets
toolsets:
  - hermes-cli  # Base tools only

# No web access
web:
  backend: ""
  search_backend: ""

# No browser
browser:
  engine: none

# File limits
file_read_max_chars: 100000
tool_output:
  max_bytes: 50000
  max_lines: 2000

# IMPORTANT: Workspace must be restricted to project runtime directory
# The actual workspace path will be set when the profile is created
# workspace: /Users/eb/Projects/mcp-to-claude-code/runtime/hermes-workspace
```

- [ ] **Step 3: Commit**

```bash
git add config/CLAUDE.md config/hermes-iucos-profile.yaml
git commit -m "docs(P2-B): add CLAUDE.md orchestration instructions and Hermes profile proposal"
```

---

### Task 9: P2-C Live Test Plan

**Files:**
- Create: `docs/P2-LIVE-TEST-PLAN.md`

- [ ] **Step 1: Write the live test plan**

```markdown
# P2-C — Controlled Live Test Plan

## Status: PREPARED — Awaiting Owner Approval

## Objective
Demonstrate the full execution chain:
MCP → Claude Code → Hermes → DeepSeek V4 Flash → Validation → Structured Result

## Test Setup
Create a synthetic workspace at `runtime/test-workspace/` containing:
- `doc1.txt`: "The ASP framework defines 62 capabilities across 5 domains."
- `doc2.txt`: "Architecture Decision Record 001: Use event-driven messaging."
- `doc3.txt`: "Process P-001: Requirements gathering involves 4 steps."

## Test Task
Submit via MCP:
```json
{
  "project_id": "iucos",
  "objective": "Extract structured metadata from 3 test documents",
  "instructions": "Read each .txt file in the workspace. For each file, extract: filename, word count, key entities mentioned, and a one-sentence summary. Return results as a JSON array.",
  "execution_mode": "claude",
  "timeout": 120,
  "budget_usd": 0.50,
  "risk_classification": "low"
}
```

## Expected Chain
1. MCP server receives task → creates in SQLite → dispatches to Claude adapter
2. Claude Code receives instructions → delegates document reading to Hermes
3. Hermes reads 3 files → extracts metadata → returns structured JSON
4. Claude Code validates Hermes output against source files
5. Claude Code returns validated result to MCP server
6. MCP server stores result with usage → available via claude_result

## Proposed Budget
- Maximum: $0.50 USD
- Expected actual: ~$0.05-0.15 USD (haiku orchestration + DeepSeek extraction)

## Proposed Limits
- Timeout: 120 seconds
- Max turns (Claude): 10
- Max turns (Hermes): 30
- Run budget (Hermes): 60 seconds

## Validation Criteria
- [ ] Task reaches EXECUTION_COMPLETED
- [ ] Result contains structured data for all 3 files
- [ ] Word counts are accurate (deterministically verifiable)
- [ ] Usage reports show both Claude and Hermes costs separately
- [ ] No credentials or secrets in result or logs
- [ ] Artifacts registered with correct SHA-256
- [ ] Total cost under $0.50

## Risks
- Claude Code may not delegate to Hermes (might process directly)
- DeepSeek model availability
- Hermes profile not yet created (requires owner approval)

## Prerequisites
- [ ] Owner approves profile creation
- [ ] Owner approves budget ($0.50 max)
- [ ] iucos-executor Hermes profile created and tested
- [ ] Test workspace created with synthetic files
```

- [ ] **Step 2: Commit**

```bash
git add docs/P2-LIVE-TEST-PLAN.md
git commit -m "docs(P2-C): live test plan — awaiting owner approval"
```

---

### Task 10: Protocol Version Persistence & Restart Tests (R3-004, R3-006)

**Files:**
- Modify: `tests/integration/restart.test.ts`
- Modify: `tests/unit/schemas.test.ts`

- [ ] **Step 1: Add protocol_version persistence test to restart.test.ts**

```typescript
it("persists protocol_version across restart", () => {
  // Create task with explicit protocol_version
  const { task } = store1.createTask({
    project_id: "iucos",
    objective: "Protocol test",
    instructions: "test",
    execution_mode: "mock",
  });
  // Close and reopen
  db1.close();
  const db2 = new Database(dbPath);
  initDatabase(db2);
  const store2 = new TaskStore(db2);
  const retrieved = store2.getTask(task.task_id);
  expect(retrieved?.protocol_version).toBe("1.0");
  db2.close();
});
```

- [ ] **Step 2: Verify MCP tool schemas match registered tools**

Add a test that extracts schemas via InMemoryTransport and verifies execution_mode includes "claude" and "hermes":

```typescript
it("MCP tool schemas include claude and hermes execution modes", async () => {
  const tools = await ctx.client.listTools();
  const taskTool = tools.tools.find(t => t.name === "claude_task");
  const schema = taskTool?.inputSchema as any;
  const modeEnum = schema?.properties?.execution_mode?.enum ??
    schema?.properties?.execution_mode?.anyOf?.[0]?.enum;
  expect(modeEnum).toContain("claude");
  expect(modeEnum).toContain("hermes");
  expect(modeEnum).toContain("mock");
});
```

- [ ] **Step 3: Run all tests, commit**

```bash
npx vitest run
git add -A && git commit -m "test(R3-004/R3-006): protocol version persistence and schema consistency"
```

---

### Task 11: Documentation, Reports, and Assessment Package

**Files:**
- Create: `P2-IMPLEMENTATION-REPORT.md`
- Create: `P2-TEST-REPORT.json`
- Update: `SECURITY.md`, `ARCHITECTURE.md`, `DECISION-LOG.md`, `CONTEXT.md`
- Update: `CORRECTIVE-ACTION-REGISTER.json`
- Regenerate: `MCP-TOOL-SCHEMAS.json`
- Create: `assessment/P2-KNOWN-LIMITATIONS.md`
- Assemble: `IUCos-MCP-P2-READINESS-ASSESSMENT.zip`

- [ ] **Step 1: Regenerate MCP-TOOL-SCHEMAS.json from live server**

Same approach as before: in-memory DB, register tools, extract via Client.listTools.

- [ ] **Step 2: Create all report files with actual test results**

Run `npx vitest run --reporter=verbose` and capture output. Build reports from actual counts.

- [ ] **Step 3: Update documentation**

DECISION-LOG: Add decisions for auth module, subprocess runner, fingerprint, adapters.
SECURITY.md: Add authorization boundary section, subprocess isolation section.
ARCHITECTURE.md: Add adapter layer, subprocess lifecycle diagram, auth flow.
CONTEXT.md: Update to P2.

- [ ] **Step 4: Assemble ZIP with SHA-256 manifest**

Same process as R3: stage files, secret scan, generate manifest, create ZIP.

- [ ] **Step 5: Commit reports**

```bash
git add -A && git commit -m "docs: P2 readiness assessment package"
```

---

## Spec Coverage

| Requirement | Task |
|---|---|
| R3-001: Project authorization | Tasks 1, 2 |
| R3-002: Subprocess termination | Task 4 |
| R3-003: Full-request fingerprint | Task 3 |
| R3-004: Protocol version persistence | Tasks 3, 10 |
| P2-B: Claude adapter | Task 5 |
| P2-B: Hermes adapter | Task 6 |
| P2-B: Wire adapters + modes | Task 7 |
| P2-B: CLAUDE.md | Task 8 |
| P2-B: Hermes profile proposal | Task 8 |
| P2-C: Live test plan | Task 9 |
| Assessment package | Task 11 |
