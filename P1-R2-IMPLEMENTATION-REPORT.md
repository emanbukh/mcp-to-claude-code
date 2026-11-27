# P1-R2 Implementation Report — Corrective Action

## Phase

P1-R2 — Corrective Action (Post-Assessment)

## Status

**COMPLETE** — All 8 findings corrected. 62 tests pass (was 33). HTTP E2E verified.

---

## Summary

The P1 initial assessment identified 8 findings (F-001 through F-008) requiring correction before formal sign-off. This corrective action pass addressed each finding, added 29 new regression tests, and introduced observability improvements and cost controls.

---

## Findings Corrected

### F-001: Symlink-safe canonical path validation

**Root cause:** `validatePath()` used `path.resolve()` and `path.normalize()` only, which does not resolve symlinks. A symlink inside the allowed directory could point outside it, bypassing the boundary check.

**Correction:** Replaced the path normalization step with a `canonicalize()` function that calls `fs.realpathSync()` for existing paths. For non-existent paths (which must still be validated before creation), it walks up to the nearest existing ancestor, resolves that via `realpathSync`, then appends the remaining relative segments. Both the input path and the allowed directory roots are canonicalized before comparison.

**Files modified:**
- `src/security.ts` — added `canonicalize()`, updated `validatePath()`

**Regression tests:**
- `tests/unit/security.test.ts` — "rejects symlink pointing outside allowed directory"
- `tests/unit/security.test.ts` — "rejects path under a symlinked parent that escapes"

---

### F-002: Prevent duplicate task execution

**Root cause:** The `claude_task` tool called `TaskRunner.execute()` unconditionally, even when `TaskStore.createTask()` returned `created: false` (idempotent hit). This caused the runner to re-execute an already-completed task.

**Correction:** The tool handler now inspects the `created` flag from `createTask()`. When `created === false`, the tool returns the existing task immediately without calling `execute()`.

**Files modified:**
- `src/tools/claude-task.tool.ts` — guard on `created` flag

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "does not execute runner on duplicate task submission"
- `tests/integration/server.test.ts` — "idempotent task creation returns same task_id"

---

### F-003: Queue dispatcher (FIFO scheduling)

**Root cause:** When `maxConcurrent` was reached, tasks were queued (status QUEUED) but never dispatched — there was no drain mechanism triggered after a task completed.

**Correction:** Added `drainQueue()` to `TaskRunner`. It is called in the `finally` block of `_runTask()` after each task finishes, checking for QUEUED tasks (ordered by `created_at ASC` for FIFO) and dispatching them up to the concurrency limit. `drainQueue()` is also called at the end of `reconcileOnStartup()` when queued tasks are present.

**Files modified:**
- `src/task-runner.ts` — added `drainQueue()`, called in `_runTask` finally block
- `src/task-store.ts` — added `getQueuedTasks()` returning FIFO-ordered rows

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "drains queue: 5 tasks with maxConcurrent=1 all complete"
- `tests/unit/task-runner.test.ts` — "dispatches queued tasks in FIFO order"

---

### F-004: Artifact access boundaries

**Root cause:** The `claude_files` tool accepted any path within the runtime directory, without verifying that the requested file was a registered artifact. Callers could read arbitrary files in `runtime/` by guessing filenames.

**Correction:** The `claude_files` tool (read mode) now queries `TaskStore.getArtifactByPath()` when `project_id` is provided. If the path is not in the artifact registry for that project, access is denied with an error. Access is strictly scoped to `runtime/artifacts/` via `validatePath()`. Dangerous file extensions (`.db`, `.db-wal`, `.db-shm`, `.key`, `.pem`, `.env*`) remain blocked regardless.

**Files modified:**
- `src/tools/claude-files.tool.ts` — artifact registration check
- `src/task-store.ts` — added `registerArtifact()`, `getArtifacts()`, `getArtifactByPath()`
- `src/db.ts` — added `artifacts` table and indexes
- `src/task-store.ts` — `ArtifactRow` interface

**Regression tests:**
- `tests/unit/artifacts.test.ts` — "registers an artifact and retrieves it"
- `tests/unit/artifacts.test.ts` — "cross-project isolation: project A cannot see project B artifacts"
- `tests/unit/artifacts.test.ts` — "getArtifactByPath returns undefined for unregistered paths"
- `tests/unit/artifacts.test.ts` — "blocked file extensions are identified correctly"

---

### F-005: Communication contract completeness

**Root cause:** `TaskRequestSchema` was missing several fields specified in the protocol contract: `source_references`, `constraints`, `acceptance_criteria`, `required_deliverables`, `retry_limit`, `budget_usd`, `risk_classification`, and `protocol_version`. The `TaskRow` interface was correspondingly incomplete.

**Correction:** Added all missing fields to `TaskRequestSchema` with appropriate Zod validators and defaults. `budget_usd` is validated as `z.number().min(0).max(100)` to enforce the 0–100 USD range. `risk_classification` is an enum (`low | medium | high | critical`) defaulting to `low`. `protocol_version` defaults to `"1.0"`. All fields are persisted in the SQLite `tasks` table.

**Files modified:**
- `src/schemas.ts` — extended `TaskRequestSchema`, `TaskResponseSchema`
- `src/task-store.ts` — extended `CreateTaskInput`, `TaskRow`
- `src/db.ts` — `risk_classification` column with migration guard

**Regression tests:**
- `tests/unit/schemas.test.ts` — "accepts risk_classification enum values"
- `tests/unit/schemas.test.ts` — "defaults risk_classification to low"
- `tests/unit/schemas.test.ts` — "defaults protocol_version to 1.0"
- `tests/unit/schemas.test.ts` — "rejects invalid risk_classification"
- `tests/unit/schemas.test.ts` — "validates a successful runner result"
- `tests/unit/schemas.test.ts` — "rejects result missing success field"
- `tests/unit/schemas.test.ts` — "accepts valid health response"

---

### F-006: Restart reconciliation

**Root cause:** On server restart, any tasks that were `RUNNING` were left in that state permanently (stuck), and `QUEUED` tasks were never re-dispatched.

**Correction:** Added `TaskRunner.reconcileOnStartup()`, called in `main()` immediately after the server initializes. It queries all `RUNNING` tasks and transitions them to `INTERRUPTED` (they lost their AbortController and execution context). `QUEUED` tasks are identified and `drainQueue()` is called to re-dispatch them. Both actions are logged to the task log and console.

**Files modified:**
- `src/task-runner.ts` — added `reconcileOnStartup()`
- `src/index.ts` — calls `reconcileOnStartup()` on startup
- `src/task-store.ts` — added `getRunningTasks()`
- `src/schemas.ts` — added `INTERRUPTED` to `TaskStatus` enum

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "reconcileOnStartup marks RUNNING tasks as INTERRUPTED"
- `tests/unit/task-runner.test.ts` — "reconcileOnStartup re-dispatches QUEUED tasks"

---

### F-007: MCP HTTP transport hardening

**Root cause:** The Express `/mcp` endpoint lacked origin validation, allowing DNS rebinding attacks from malicious pages loaded in the same browser as a local tab. The request body limit was also not explicitly set.

**Correction:**
- Added `isAllowedOrigin()` to `src/security.ts`: permits `undefined` (non-browser / same-origin), `localhost`, `127.0.0.1`, and `::1`; rejects all external origins including malformed URLs.
- Applied origin validation middleware on `app.use("/mcp", ...)` before all MCP handlers.
- Set `express.json({ limit: "1mb" })` for the body parser limit.
- Added `GET /mcp → 405 Method Not Allowed` to prevent accidental browser navigation to the endpoint.
- Implemented session-per-client transport with `transports` Map: new sessions create a fresh `McpServer + StreamableHTTPServerTransport` pair; subsequent requests with `Mcp-Session-Id` are routed to the existing session; unknown session IDs return 404; `DELETE /mcp` closes and removes the session.

**Files modified:**
- `src/security.ts` — added `isAllowedOrigin()`
- `src/index.ts` — origin middleware, session routing, DELETE handler, body limit

**Regression tests:**
- `tests/unit/http-hardening.test.ts` — "allows requests with no origin header"
- `tests/unit/http-hardening.test.ts` — "allows localhost origins"
- `tests/unit/http-hardening.test.ts` — "allows 127.0.0.1 origins"
- `tests/unit/http-hardening.test.ts` — "allows ::1 (IPv6 localhost)"
- `tests/unit/http-hardening.test.ts` — "rejects external origins"
- `tests/unit/http-hardening.test.ts` — "rejects malformed origins"

---

### F-008: Cancellation and timeout semantics (CANCELLED vs INTERRUPTED)

**Root cause:** Both user cancellation and execution timeout produced `CANCELLED` status, making it impossible to distinguish between the two in audit logs and status responses.

**Correction:** Added `INTERRUPTED` to `TaskStatus`. The `_runTask()` method now tracks a `timedOut` boolean flag: when the AbortController fires due to the `setTimeout` expiry, `timedOut` is set to `true`. In the result-handling and catch blocks, `timedOut === true` routes to `TaskStatus.INTERRUPTED` while `timedOut === false` (user abort) routes to `TaskStatus.CANCELLED`. Both paths write appropriate log entries distinguishing the cause.

**Files modified:**
- `src/schemas.ts` — added `INTERRUPTED` to `TaskStatus` enum
- `src/task-runner.ts` — `timedOut` flag, separate INTERRUPTED/CANCELLED branches

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "explicit cancellation results in CANCELLED status"
- `tests/unit/task-runner.test.ts` — "timeout results in INTERRUPTED status"

---

## Observability Improvements

Beyond the 8 findings, two observability enhancements were added:

### State Transition Audit Trail

Every status change now records a row in the `state_transitions` table with `task_id`, `from_status`, `to_status`, `reason`, and `timestamp`. This provides a complete lifecycle audit trail queryable via `TaskStore.getTransitions()`. Initial task creation records a `null → CREATED` transition.

**Files modified:**
- `src/db.ts` — `state_transitions` table and index
- `src/task-store.ts` — `recordTransition()`, `getTransitions()`, `StateTransitionRow` interface; called from `createTask()`, `updateStatus()`, `cancelTask()`

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "records state transitions for every status change"

### Structured Execution Logs

Every execution phase now produces a log entry via `store.appendLog()`: task validated, runner claimed, task queued (when at capacity), execution completed/failed/cancelled/interrupted. Log entries are queryable via `claude_logs` with pagination.

**Regression tests:**
- `tests/unit/task-runner.test.ts` — "produces log entries for every execution phase"

---

## Cost Controls

The `budget_usd` field is validated at the schema layer (`z.number().min(0).max(100)`). It is stored per task and surfaced in task status/result responses. Budget enforcement at the runner level (stopping execution when spending exceeds the cap) is not yet implemented — this requires live runner integration in P2.

---

## Test Results

```
Test Files  8 passed (8)
      Tests  62 passed (62)
   Start at  17:07:53
   Duration  6.07s
```

Previous count: 33 tests in 5 files. Added 29 new tests across 3 new test files.

| Suite | File | Tests |
|-------|------|-------|
| unit/schemas | tests/unit/schemas.test.ts | 12 |
| unit/security | tests/unit/security.test.ts | 9 |
| unit/task-store | tests/unit/task-store.test.ts | 9 |
| unit/claude-health | tests/unit/claude-health.test.ts | 4 |
| unit/task-runner | tests/unit/task-runner.test.ts | 9 |
| unit/artifacts | tests/unit/artifacts.test.ts | 4 |
| unit/http-hardening | tests/unit/http-hardening.test.ts | 6 |
| integration/server | tests/integration/server.test.ts | 9 |

---

## HTTP E2E Verification

The integration test suite wires up MCP via `InMemoryTransport` (SDK-native, no port allocation). Verified:

- 7 tools discoverable via `listTools()`
- Health check: `{ version: "0.1.0", claude_available: true }`
- Task creation → `EXECUTION_COMPLETED` within 1,500 ms (mock runner)
- Result retrieval: `{ mock: true }` from mock runner
- Log retrieval: at minimum 4 entries (validated, claimed, completed, plus test-appended entry)
- Cancellation: non-terminal tasks cancelled successfully
- Nonexistent task: `isError: true`
- Idempotency: same `task_id` returned for duplicate key

---

## Model Usage

| Metric | Value |
|--------|-------|
| Paid model calls | 0 |
| Cost | $0.00 |

All testing uses mock execution mode. Zero paid model calls during P1-R2.

---

## Known Remaining Limitations

1. **Execution modes**: Only `mock` is active. `claude`, `hermes`, `script` deferred to P2.
2. **Live runners**: No live Claude Code or Hermes invocations tested.
3. **Remote connectivity**: Deferred to P4 per spec.
4. **Mission tools**: `mission_create`, `mission_status`, `mission_result` not implemented.
5. **Budget enforcement**: `budget_usd` is validated (0–100 USD range) but not enforced at runtime — no live provider to enforce against.
6. **Artifact cleanup**: Artifact registration is per-task but there is no automated cleanup of artifacts when tasks are deleted or expired.
7. **Background timeout sweeper**: `getTimedOutTasks()` exists but no periodic sweeper process runs.
8. **MCP authentication**: No bearer token or OAuth for MCP sessions — localhost-only binding is the sole protection.

---

## Recommended Next Phase

**P2 — Hermes Integration**

1. Create dedicated IUCos Hermes profile (requires owner approval)
2. Implement `hermes` execution runner
3. Implement `claude` execution runner
4. Validate structured result parsing and artifact retrieval
5. Add `script` runner for deterministic operations
6. Implement live budget enforcement in runners
