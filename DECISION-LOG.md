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
Using latest official SDK. Streamable HTTP transport. SDK supports protocol versions up to 2025-11-25.

## DECISION-007: SQLite WAL Mode
WAL mode for concurrent reads during async task execution.

## DECISION-008: InMemoryTransport for Tests
Using SDK's InMemoryTransport for integration tests to avoid HTTP overhead and port allocation.

## DECISION-009: Express for HTTP
Express wraps the StreamableHTTPServerTransport. Minimal middleware. Bound to 127.0.0.1 only.

## DECISION-010: Session-Per-Client Transport Architecture
MCP SDK v1.32.x requires session-based initialization (protocol 2025-11-25).
Each client creates a new McpServer + StreamableHTTPServerTransport pair with a generated session ID.
Subsequent requests include Mcp-Session-Id header and are routed to the correct transport.
Session cleanup occurs on transport close or server shutdown.

## DECISION-011: Canonical Path Validation (realpath-based) [P1-R2 / F-001]
`path.resolve()` does not resolve symlinks, so a symlink inside the allowed directory could bypass the boundary check.
Replaced with `canonicalize()` that calls `fs.realpathSync()` for existing paths.
For non-existent paths (pre-write validation), walks up to nearest existing ancestor via recursion, resolves it with `realpathSync`, then reattaches the remaining relative segments.
Both the input path and all allowed directory roots are canonicalized before comparison.
Rationale: defense-in-depth against symlink escape attacks even when inputs are user-controlled.

## DECISION-012: Project-Scoped Idempotency with Conflict Detection [P1-R2 / F-002]
Idempotency keys are scoped to `(idempotency_key, project_id)` with a UNIQUE index.
The same key across different projects creates independent tasks (by design).
If a key is reused within a project with a different objective, an error is thrown (payload conflict detection) rather than silently returning the existing task, which could mask logic errors in the caller.

## DECISION-013: FIFO Queue Dispatcher with drainQueue [P1-R2 / F-003]
Chosen over a background poller to avoid a persistent timer when the queue is empty.
`drainQueue()` is event-driven: called in the `finally` block of every task completion.
FIFO order enforced by `ORDER BY created_at ASC` in `getQueuedTasks()`.
Alternative (background sweeper every N ms) was rejected as unnecessary complexity for the current concurrency model.

## DECISION-014: Artifact Registration Model (allowlist-based access) [P1-R2 / F-004]
Chosen over path-based access control for the `claude_files` tool.
Only files explicitly registered in the `artifacts` table for a given `project_id` are readable.
This is an allowlist model: access is denied by default and must be granted by the runner that produced the artifact.
Alternative (allow any file under `runtime/artifacts/`) was rejected because it would allow guessing filenames of artifacts from other projects or previous runs.

## DECISION-015: State Transition Audit Table [P1-R2 / Observability]
Added `state_transitions` table to record every status change with `from_status`, `to_status`, `reason`, and `timestamp`.
Preferred over embedding transition history in the `tasks` row (which would require JSON serialization and lose ordering guarantees).
The table is append-only and indexed by `task_id`.
Useful for post-mortem analysis of stuck tasks and regression testing of lifecycle transitions.

## DECISION-016: Timeout → INTERRUPTED Distinction [P1-R2 / F-008]
Timeout and user cancellation previously both produced `CANCELLED`.
Added `INTERRUPTED` to `TaskStatus` for timeout cases.
Rationale: an interrupted task may be retriable (the execution environment went away), while a cancelled task reflects explicit user intent.
The distinction is preserved in the state transition audit trail and in task result fields (`summary` contains cause description).

## DECISION-017: Origin Validation for DNS Rebinding Protection [P1-R2 / F-007]
Applied as Express middleware on `/mcp` before all MCP handlers.
`isAllowedOrigin()` uses `new URL(origin).hostname` for robust parsing; falls back to `false` on parse error.
Allowed: `undefined` (non-browser request, same-origin curl, CLI tools), `localhost`, `127.0.0.1`, `::1`, `[::1]`.
Rejected: any external hostname, IP, or malformed string.
Alternative (IP-based binding only) is insufficient because DNS rebinding can make a browser resolve an attacker domain to 127.0.0.1 — the Origin header check blocks this at the application layer.

## DECISION-018: Mandatory Artifact Authorization [P1-R3 / R2-001]
`project_id` and `task_id` are now required for all artifact operations. No fallback directory listing.
Task ownership verified before artifact access. SHA-256 integrity check on retrieval.
Rationale: optional identifiers allowed bypass of registration checks.

## DECISION-019: Strict Runner Result Rejection [P1-R3 / R2-002]
Invalid runner results (failing RunnerResultSchema validation) immediately set task to FAILED.
No fallthrough to raw result. Sanitized Zod errors recorded.
Rationale: persisting invalid results corrupts the task result schema contract.

## DECISION-020: Atomic CAS Claims via claimTask [P1-R3 / R2-003]
`claimTask(taskId, fromStatus)` uses SQLite `UPDATE WHERE status = ?` for atomic compare-and-swap.
Returns false if task was already claimed (status changed). Prevents double execution.
Rationale: separate read + write allowed race conditions between concurrent execute() calls.

## DECISION-021: Host Header Validation [P1-R3 / R2-004]
`isAllowedHost()` validates Host header in addition to Origin. Rejects non-localhost hosts.
Session count bounded at 100 with 503 response. 30-minute idle cleanup.
Rationale: defense-in-depth against DNS rebinding alongside Origin validation.

## DECISION-022: Non-Cooperative Timeout via Promise.race [P1-R3 / R2-005]
Runner invocation wrapped in `Promise.race` with hard timeout (task.timeout + 5s grace).
If runner ignores AbortSignal, HARD_TIMEOUT fires and sets task to INTERRUPTED.
Releases execution capacity even when runner hangs indefinitely.
Rationale: cooperative abort is insufficient — untrusted runners may not honor AbortSignal.

## DECISION-023: Pre-Creation Mode and Protocol Validation [P1-R3 / R2-006]
Unsupported execution modes and protocol versions rejected BEFORE task creation.
Only `mock` advertised as available in P1. Protocol version "1.0" required.
CREATED/VALIDATED tasks re-queued on startup reconciliation.
Rationale: creating tasks that cannot execute wastes storage and confuses status reporting.

## DECISION-024: Project Auth Default-Deny [P2 / R3-001]
All MCP tool calls require a registered, active project_id. No fallback or guest access.
`ProjectAuth.isAuthorized()` returns false for any project not in the `projects` table.
Alternative (allow unknown project IDs with a warning) was rejected: it would re-introduce the original vulnerability where callers could read arbitrary task data under invented project IDs.
Rationale: defense-in-depth requires that the boundary is enforced unconditionally, not conditionally.

## DECISION-025: Subprocess Runner with Process Groups [P2 / R3-002]
`spawn()` with `detached: true` creates a new process group for every execution.
Termination uses `process.kill(-pid, signal)` (negative PID = process group kill).
Alternative (single-process execFile with AbortController) was rejected: external processes may spawn their own children (e.g., Claude Code spawning Node subprocesses). AbortController can only signal the parent; the negative-PID approach terminates the entire subtree.
Env filtering excludes everything except PATH, HOME, LANG, TMPDIR plus explicit overrides. Alternative (inherit full process.env) was rejected: it would expose ANTHROPIC_API_KEY, GITHUB_TOKEN, and other secrets to the subprocess environment.

## DECISION-026: Fingerprint Idempotency via SHA-256 [P2 / R3-003]
Full-payload SHA-256 fingerprint stored as `request_fingerprint` column.
Fingerprint computed over: objective, instructions, constraints (sorted JSON), budget_usd, timeout, protocol_version.
Alternative (compare individual fields row by row) was rejected as fragile: adding a new field would require updating the comparison logic. SHA-256 over canonical JSON is self-maintaining.
On mismatch: throw error (don't silently return stale result). Rationale: a changed payload with the same key is likely a caller bug; loud failure is safer than silent masking.

## DECISION-027: Claude Adapter Args: -p, --output-format json, --no-session-persistence [P2 / P2-B]
Claude Code's `--output-format json` mode returns a single JSON blob on stdout with result, usage, and metadata.
`--no-session-persistence` prevents residual conversation state from influencing future invocations.
`-p <instructions>` passes the full instructions as a single prompt argument.
Alternative (stdin pipe) was considered but rejected: CLI piping adds complexity and the `-p` flag is the documented non-interactive mode.
Known limitation: very long instructions may exceed shell argument length limits on some systems; deferred to future work.

## DECISION-028: Hermes stream-json Parsing [P2 / P2-B]
Hermes `--format stream-json` emits NDJSON (one JSON object per line).
HermesAdapter collects all `type: "text"` event contents, reads token usage and cost from the `type: "end"` event.
Non-JSON lines are silently skipped (graceful degradation for mixed output).
Last `text` segment becomes the task summary; all segments are preserved in `result.text_segments`.
Alternative (wait for final line only) was rejected: intermediate text events carry useful content that could be surfaced in logs.

## DECISION-029: Bearer Token Auth via Env Var [P2-R2 / P2-F01]
`MCP_AUTH_TOKEN` env var configures a required bearer token for the MCP endpoint. When unset, local dev mode allows all requests (backward-compatible).
Alternative (always require a token) was rejected: breaks existing dev workflows and test harnesses that have no way to inject a token. Opt-in via env var allows safe deployment without breaking the test suite.
Consequence: when `MCP_AUTH_TOKEN` is set in production, any missing or invalid token receives `isError: true` before any project lookup or task operation.

## DECISION-030: Live Execution Gate via Env Var [P2-R2 / P2-F01]
`LIVE_EXECUTION_ENABLED=true` required to allow `claude` and `hermes` execution modes. `mock` is always allowed regardless.
Alternative (allow live modes once adapters exist) was rejected: a misconfiguration could trigger real API calls during CI or test runs. The explicit opt-in prevents unintended cost.
Consequence: the entire test suite runs at $0 cost. Operators deploying for live use must set the env var explicitly.

## DECISION-031: DelegationManager + MAX_DELEGATION_DEPTH=1 [P2-R2 / P2-F02]
`DelegationManager` is a separate class (not embedded in TaskRunner) to keep delegation policy separate from execution policy.
`MAX_DELEGATION_DEPTH = 1` chosen as a conservative limit for P2-R2: Claude can delegate to Hermes (depth 1), but Hermes cannot re-delegate (depth 2 would require a grandchild). Prevents unbounded recursion.
Alternative (depth 2 or unlimited) was rejected as premature; can be raised once live delegation is validated in P2-C.
`executeChild()` polls with 200ms interval, 60s max. Alternative (callback/event) deferred as over-engineering for P2-R2.

## DECISION-032: Hermes end Event as Terminal Marker [P2-R2 / P2-F03]
`HermesAdapter` returns `success: false` when no `end` event is present in the stream output. The `end` event is the only reliable signal that the Hermes session completed normally.
Alternative (treat any output as success) was rejected: truncated output from a killed or crashed Hermes process would appear as a valid result, corrupting task summaries.
Consequence: any Hermes invocation that terminates without an `end` event (timeout, crash, partial pipe) is recorded as `success: false` with `"Hermes execution incomplete"`.

## DECISION-033: Full Contract Prompt in Claude -p Argument [P2-R2 / P2-F05]
`ClaudeAdapter.buildArgs()` constructs a structured markdown prompt containing the full task contract (task_id, trace_id, objective, instructions, constraints, acceptance criteria, deliverables, risk, timeout, budget).
Alternative (pass instructions only) was used in P2 and found insufficient: Claude Code had no context about the task boundary, budget limit, or acceptance criteria.
Alternative (JSON payload in -p) was rejected: markdown is more natural for Claude's instruction-following behavior and easier to extend.
`config/CLAUDE.md` loaded via `--append-system-prompt-file` to give Claude Code the IUCos execution context.

## DECISION-034: Spawn Error Return vs Throw [P2-R2 / P2-F06]
`SubprocessRunner.run()` catches synchronous `spawn()` errors and returns a `SubprocessResult` with `exitCode: null`, `terminationConfirmed: false`, and `error: message` rather than throwing.
Alternative (throw on spawn error) was rejected: callers (ClaudeAdapter, HermesAdapter) treat the return value uniformly; throwing would require try/catch in every caller.
`terminationConfirmed` field added to distinguish: normal exit (true), killed process confirmed dead (true), spawn error (false), async exit without confirmation (false).

## DECISION-035: Progress Events Table [P2-R2 / P2-F07]
`progress_events` table is append-only (never updated, never deleted by application logic). All lifecycle events are recorded as new rows.
Alternative (embed events in tasks row as JSON array) was rejected: requires read-modify-write cycles and loses ordering guarantees under concurrent writes.
`parent_task_id` column in `progress_events` enables a single query to retrieve the full event stream for a parent task and all its children (`getProgress(taskId, includeChildren=true)`).
Alternative (join via tasks table on query) was more complex and slower; denormalized `parent_task_id` column is set at insert time from the task row.

## DECISION-036: Internal REST Endpoints for Delegation [P2-R3 / R2-F01]
Claude Code subprocesses need a way to delegate work to Hermes during execution. Direct MCP tool calls from a subprocess are impractical (would require a separate MCP client connection per subprocess).
Internal REST endpoints (`/internal/delegate`, `/internal/task/:taskId`, `/internal/task/:taskId/cancel`) added to the Express app alongside the MCP endpoint.
Alternative (MCP resource or tool for delegation) was rejected: the subprocess is a CLI process with curl access but no MCP client library.
Alternative (Unix socket) was rejected as over-engineering; localhost HTTP is sufficient for the same-machine model.
All internal endpoints share the bearer token authentication gate with the MCP endpoint.

## DECISION-037: Delegation Interface in Claude System Prompt [P2-R3 / R2-F01]
`ClaudeAdapter.buildArgs()` appends a structured `Hermes Delegation Interface` section to the system prompt containing curl commands for delegate/status/cancel.
Alternative (separate delegation config file) was rejected: the prompt is the natural place for Claude Code to discover available capabilities.
The prompt includes the parent_task_id, auth headers, and correct port, so Claude Code can delegate without additional configuration.

## DECISION-038: Direct Hermes Blocked via MCP [P2-R3 / R2-F01]
`claude_task` tool rejects `execution_mode: "hermes"` with an explicit error message. Hermes is only available through the DelegationManager invoked by Claude Code.
Rationale: Hermes tasks must be orchestrated by Claude (which validates results, handles corrections, and maintains trace_id integrity). Direct Hermes access would bypass these safeguards.
Alternative (allow direct Hermes with a flag) was considered but deferred: the two-tier model is safer for the initial deployment.

## DECISION-039: Startup Requires Auth Token for Live Execution [P2-R3 / R2-F02]
`main()` exits with FATAL error if `LIVE_EXECUTION_ENABLED=true` and `MCP_AUTH_TOKEN` is unset.
Rationale: live execution without authentication would expose an unprotected surface for creating tasks that consume real API tokens.
Alternative (default to a random token) was rejected: operators should explicitly set a known token for reproducibility.

## DECISION-040: Parent RUNNING Guard on Delegation [P2-R3 / R2-F07]
`DelegationManager.delegate()` requires `parent.status === RUNNING`. A parent that is CANCELLED, INTERRUPTED, or COMPLETED cannot spawn new children.
Rationale: prevents orphaned children created after a parent has already terminated. The RUNNING check is a simple guard that eliminates an entire class of inconsistent-state bugs.

## DECISION-041: Stored trace_id on Delegation [P2-R3 / R2-F07]
Child tasks inherit `trace_id` from `parent.trace_id` (read from DB), not from the caller-supplied `request.trace_id`.
Rationale: prevents trace spoofing where a caller could associate a child with a different trace. The DB-stored value is the authoritative source of the trace context.

## DECISION-042: MAX_CHILDREN_PER_PARENT = 5 [P2-R3 / R2-F07]
Maximum 5 children per parent task. Enforced by counting existing children before delegation.
Alternative (unlimited) was rejected: unbounded fan-out could exhaust concurrency slots and make progress tracking unwieldy.
Alternative (configurable) deferred to P3: hardcoded limit is safer until live behavior is observed.

## DECISION-043: claude_progress MCP Tool [P2-R3 / R2-F06]
New 8th MCP tool returning the full task tree: children, progress events, state transitions, logs, and cost summary.
Alternative (extend claude_result) was rejected: claude_result returns the execution result; progress is a separate concern with different data shape and use cases.
Alternative (separate tools for each data type) was rejected as fragmented: a single progress tool with a comprehensive response is easier for callers to discover and use.

## DECISION-044: Separate Parent/Child Scheduling Pools [P2-R4 / P2-R4-P1]
`TaskRunner` maintains independent `activeParents` and `activeChildren` counters. `isChildTask()` classifies hermes tasks with a `parent_task_id` as children; all others are parents.
Rationale: a single shared counter caused deadlock when `maxConcurrent=1`. The parent task held the slot while waiting for a child, but the child could never start because the slot was taken. Separate pools eliminate this class of deadlock.
Alternative (single counter with dynamic ceiling expansion) was rejected: more complex, harder to reason about under concurrent dispatch.
Production server initialized as `TaskRunner(store, runners, 1, 1)` — one slot per tier.

## DECISION-045: Workspace `--in` Enforcement Tested in Delegation Context [P2-R4 / P2-R4-P2]
`HermesAdapter.buildArgs()` `--in <workspaceDir>` is now explicitly tested in the delegation test file, not only in isolation.
Rationale: workspace enforcement is only meaningful when invoked through the delegation path. Testing it in isolation left the integration gap unverified.
Tests verify both inclusion (when workspaceDir configured) and absence (when not configured).

## DECISION-046: Task-Scoped Delegation Tokens (`dtkn_*`) [P2-R4 / P2-R4-P4]
`DelegationManager.createDelegationToken(parentTaskId)` issues `dtkn_<uuid>` tokens scoped to a single parent task with `expiresAt = now + parent.timeout`.
Rationale: the global `MCP_AUTH_TOKEN` grants authority for any operation. A subprocess should only be able to delegate on behalf of the specific parent task it was spawned for, and only until that task times out.
Alternative (no task-scoped tokens; use bearer token only) was used through P2-R3 and found insufficient for production: a leaked or reused token could impersonate any parent.
Alternative (database-backed tokens) was deferred: in-memory tokens satisfy P2 requirements; persistence can be added when multi-process or multi-instance deployment is required.
Tokens are invalidated by expiry, explicit revocation, or parent task leaving RUNNING state.

## DECISION-047: Orphan Child Cancellation on Startup Reconciliation [P2-R4 / P2-R4-P5]
`reconcileOnStartup()` cancels QUEUED child tasks whose parent is in INTERRUPTED, CANCELLED, or FAILED state.
Rationale: a restarted server should not re-dispatch work for a delegation chain that already failed. Orphaned children consuming capacity is a correctness issue, not just a resource waste.
Alternative (re-queue orphaned children anyway; let them fail naturally) was rejected: orphaned children cannot produce a valid result without a running parent. Re-queueing them misleads observers and wastes concurrency slots.
The check runs after RUNNING tasks are marked INTERRUPTED, ensuring freshly interrupted parents are caught in the same reconciliation pass.
