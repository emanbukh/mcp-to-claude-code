# Architecture — MCP-to-Claude-Code

## Overview

A local MCP server that enables ChatGPT to interact with Claude Code and Hermes through structured, persistent task orchestration.

## Component Diagram

```
ChatGPT (remote client)
    |
    | MCP Protocol (Streamable HTTP, protocol 2025-11-25)
    |
+---v-----------------------------------------------+
| Express HTTP Server (127.0.0.1:3000)              |
|                                                    |
|  POST /mcp  ──► Session Router                     |
|                   |                                |
|                   ├── New session:                  |
|                   |   McpServer + Transport         |
|                   |                                |
|                   └── Existing session:             |
|                       Route by Mcp-Session-Id      |
|                                                    |
|  GET /health ──► Static health response            |
+---+-----------------------------------------------+
    |
    | McpServer.tool() handlers
    |
+---v-----------------------------------------------+
| MCP Tool Layer (8 tools)                           |
|                                                    |
|  claude_health   ── execFile --version / status    |
|  claude_task     ── TaskStore.create + Runner.exec |
|  claude_status   ── TaskStore.getTask              |
|  claude_result   ── TaskStore.getTask (full)       |
|  claude_cancel   ── TaskRunner.cancel              |
|  claude_logs     ── TaskStore.getLogs + redact      |
|  claude_files    ── fs.readdir/readFile + validate |
|  claude_progress ── Task tree + events + cost      |
+---+-----------------------------------------------+
    |
+---v-----------------------------------------------+
| Task Runner                                        |
|                                                    |
|  Concurrency: max 1 (configurable)                |
|  Timeout: AbortController per task                 |
|  Modes: mock | claude | hermes | script            |
|  (Only mock implemented in P1)                     |
+---+-----------------------------------------------+
    |
+---v-----------------------------------------------+
| SQLite Persistence (WAL mode)                      |
|                                                    |
|  tasks table ── 14 lifecycle states                |
|  task_logs table ── execution audit trail          |
|  Indexes: project_id, status, idempotency_key     |
+-------------------------------------------------- +
```

## P1-R2 Architectural Additions

### Queue Dispatcher with FIFO Scheduling (F-003)

`TaskRunner.drainQueue()` is called in the `finally` block of every `_runTask()` invocation and at the end of `reconcileOnStartup()`. It queries `task_store.getQueuedTasks()` (ordered `created_at ASC`) and dispatches tasks to available runner slots up to `maxConcurrent`. This guarantees FIFO ordering and ensures no tasks remain stuck in QUEUED state after a slot frees up.

```
_runTask() ──► (finally) ──► drainQueue()
                                |
                                └── getQueuedTasks() (FIFO order)
                                        |
                                        ├── runner slot available? → _runTask()
                                        └── maxConcurrent reached? → stop
```

### State Transition Audit Trail (Observability)

Every call to `updateStatus()`, `cancelTask()`, and `createTask()` appends a row to `state_transitions` with `task_id`, `from_status`, `to_status`, `reason`, and `timestamp`. This provides a queryable lifecycle audit trail. Initial creation records `null → CREATED`.

```
state_transitions table
  id | task_id | from_status | to_status         | reason                    | timestamp
  1  | task-x  | null        | CREATED           | Task created              | ...
  2  | task-x  | CREATED     | VALIDATED         |                           | ...
  3  | task-x  | VALIDATED   | RUNNING           |                           | ...
  4  | task-x  | RUNNING     | EXECUTION_COMPLETED |                         | ...
```

### Restart Reconciliation (F-006)

`TaskRunner.reconcileOnStartup()` is called in `main()` immediately after the TaskStore is initialized. It:
1. Queries all `RUNNING` tasks → marks them `INTERRUPTED` (they lost their AbortController)
2. Queries all `QUEUED` tasks → calls `drainQueue()` to re-dispatch them

Both actions are logged to the task log and console. This prevents permanently stuck tasks after a process restart.

### Artifact Registration Model (F-004)

Artifacts produced by task runners are registered in the `artifacts` table with `task_id`, `project_id`, `filename`, `path`, `sha256`, `size_bytes`, and `content_type`. The `claude_files` tool (read mode) enforces an allowlist: only paths that appear in the artifact registry for the requesting `project_id` are readable. Cross-project access is denied at the query level.

```
artifacts table
  id | task_id | project_id | filename    | path               | sha256 | size_bytes | ...
  1  | task-x  | proj-a     | output.json | proj-a/output.json | abc... | 1024       | ...
```

### Session-per-Client Transport with Origin Validation (F-007)

Each new MCP client connection creates a fresh `McpServer + StreamableHTTPServerTransport` pair. Sessions are tracked by UUID in `transports: Map<string, transport>`.

- `POST /mcp` with no `Mcp-Session-Id`: creates new session, responds with session ID in headers
- `POST /mcp` with known `Mcp-Session-Id`: routes to existing transport
- `POST /mcp` with unknown `Mcp-Session-Id`: 404
- `DELETE /mcp`: closes and removes the session
- `GET /mcp`: 405 Method Not Allowed

All `/mcp` requests pass through `isAllowedOrigin()` middleware before routing. Non-localhost `Origin` headers receive 403.

## Data Flow

### Task Submission
1. Client POSTs JSON-RPC `tools/call` with `claude_task` arguments
2. Transport routes to session's McpServer
3. Tool handler validates via Zod schema
4. TaskStore creates row (CREATED) with generated task_id and trace_id
5. TaskRunner.execute() called fire-and-forget (async)
6. Immediate response with task_id, trace_id, status

### Task Execution (async)
1. Runner checks concurrency limit (QUEUED if full; drainQueue dispatches when slot opens)
2. AbortController created with timeout; `timedOut` flag tracks source of abort
3. Status set to RUNNING; state transition recorded
4. Execution runner invoked (mock/claude/hermes/script)
5. On completion: EXECUTION_COMPLETED with results, usage, artifacts; state transition recorded
6. On failure: FAILED with errors; state transition recorded
7. On timeout: INTERRUPTED (timedOut=true); on user cancel: CANCELLED (timedOut=false)
8. `drainQueue()` called in finally block to dispatch next QUEUED task

### Result Retrieval
1. Client calls `claude_status` or `claude_result` with task_id
2. Store queries SQLite
3. JSON fields (result, artifacts, errors) parsed safely
4. Secrets redacted from all output

## Database Schema (P1-R2)

Four tables in SQLite (WAL mode):

| Table | Purpose |
|-------|---------|
| `tasks` | Core task rows with all lifecycle fields |
| `task_logs` | Append-only execution log per task |
| `state_transitions` | Audit trail of every status change |
| `artifacts` | Registry of task-produced files with project scoping |

Indexes: `project_id`, `status`, `(idempotency_key, project_id)` UNIQUE, `task_id` on logs/transitions/artifacts.

## Security Boundaries

- **Network**: Bound to 127.0.0.1 only
- **Filesystem**: validatePath() enforces runtime directory sandbox
- **Secrets**: redactSecrets() applied to all log and result output
- **Validation**: Zod schemas at every tool boundary
- **Process**: Executables invoked via execFile with argument arrays (no shell interpolation)

## P2 Architectural Additions

### Project Authorization Flow (R3-001)

All MCP tool calls now pass through a project authorization gate before any task creation or data access:

```
MCP Tool Call (project_id supplied)
    |
    ├── auth.isAuthorized(project_id)?
    |       No → return { isError: true, "Project not authorized" }
    |       Yes ↓
    |
    ├── [for status/result/cancel/logs/files] auth.validateTaskProject(project_id, task.project_id)?
    |       No → return { isError: true, "Project mismatch" }
    |       Yes ↓
    |
    └── Proceed with tool operation
```

The `projects` table in SQLite is the authority. Projects are registered at startup (or dynamically). Default-deny: unregistered project IDs are rejected before any DB read of task data.

### Adapter Layer (P2-B)

Two adapters wrap `SubprocessRunner` to provide live execution:

```
TaskRunner (execution_mode: "claude" | "hermes")
    |
    ├── "claude" → ClaudeAdapter.execute(task, signal)
    |       |
    |       └── SubprocessRunner.run(claudePath, ["-p", instructions, "--output-format", "json", ...])
    |               |
    |               └── Parse JSON blob → RunnerResult
    |
    └── "hermes" → HermesAdapter.execute(task, signal)
            |
            └── SubprocessRunner.run(hermesPath, ["chat", "-q", instructions, "--oneshot", "--format", "stream-json", ...])
                    |
                    └── Parse NDJSON stream → collect text events → RunnerResult
```

### Subprocess Lifecycle (R3-002)

Each adapter invocation spawns a detached child process with process group management:

```
SubprocessRunner.run(command, args, options)
    |
    ├── spawn(command, args, { detached: true, stdio: ["ignore","pipe","pipe"], env: safeEnv })
    |   child.unref()  ← won't block Node exit
    |
    ├── setTimeout(terminate("timeout"), options.timeout)
    ├── signal.addEventListener("abort", terminate("abort"))
    |
    ├── [on timeout/abort] →  process.kill(-pid, "SIGTERM")  ← kills process group
    |                     →  setTimeout(SIGKILL, killGrace)  ← hard kill after grace period
    |
    └── child.on("close") → resolve SubprocessResult
            stdout: Buffer.concat(chunks).toString()
            timedOut / cancelled / killed flags
```

### Claude/Hermes Execution Chain

The full execution chain for a live `claude` task:

```
ChatGPT POST /mcp (claude_task)
    │
    ▼
claude_task tool handler
    │  auth.isAuthorized("iucos") ✓
    │  store.createTask({execution_mode:"claude"})
    │  runner.execute(task_id) fire-and-forget
    │
    ▼
TaskRunner._runTask()
    │  store.claimTask(CREATED → RUNNING)  ← atomic CAS
    │  controller = new AbortController()
    │
    ▼
ClaudeAdapter.execute(task, signal)
    │  SubprocessRunner.run("/usr/local/bin/claude", ["-p", instructions, "--output-format", "json"])
    │  → child process, new process group, filtered env
    │
    ▼
Claude Code CLI
    │  Executes task instructions
    │  Writes JSON result to stdout
    │
    ▼
ClaudeAdapter.parseOutput()
    │  JSON.parse(stdout) → RunnerResult
    │  redactSecrets(result.summary)
    │
    ▼
TaskRunner (on completion)
    │  store.updateStatus(EXECUTION_COMPLETED)
    │  drainQueue()
    │
    ▼
ChatGPT GET /mcp (claude_result) → structured result
```

### Internal Delegation API (P2-R3 / R2-F01)

Claude Code subprocesses delegate to Hermes via internal REST endpoints:

```
Claude Code Subprocess (during execution)
    │
    ├── POST /internal/delegate
    │       { parent_task_id, objective, instructions, timeout }
    │       → DelegationManager.delegate()
    │       → creates child Hermes task
    │       → executeChild() fire-and-forget
    │       ← { task_id, trace_id, status, created }
    │
    ├── GET /internal/task/:childTaskId
    │       → TaskStore.getTask()
    │       ← { task_id, status, summary, result, usage_cost_usd }
    │
    └── POST /internal/task/:childTaskId/cancel
            → TaskRunner.cancel()
            ← { cancelled: true }
```

All internal endpoints require a task-scoped delegation token (`X-Delegation-Token`) — shared bearer tokens are not accepted on internal endpoints (removed in R5).

### Progress Observation (P2-R3 / R2-F06)

`claude_progress` MCP tool returns the full task tree:

```
claude_progress(task_id)
    │
    ├── task details (status, objective, summary, result, errors)
    ├── children[] (task_id, trace_id, status, objective, mode, summary, cost)
    ├── progress_events[] (task_id, event_type, detail, timestamp)
    ├── state_transitions[] (from, to, reason, timestamp)
    ├── logs[] (level, message [redacted], timestamp)
    └── cost { claude_cost, hermes_cost, total_cost }
```

## Technology Stack

| Component | Technology | Version |
|-----------|-----------|---------|
| Runtime | Node.js | 22.x |
| Language | TypeScript | 5.7.x |
| MCP SDK | @modelcontextprotocol/sdk | 1.32.x |
| HTTP | Express | 4.21.x |
| Database | better-sqlite3 | 11.x |
| Validation | Zod | 3.24.x |
| Testing | Vitest | 2.1.x |

## Protocol

MCP SDK v1.32.x supports protocol versions up to 2025-11-25. The server uses session-based transport with per-client McpServer instances. Each client session gets an isolated transport with a generated UUID session ID.
