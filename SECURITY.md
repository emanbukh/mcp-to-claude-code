# Security — MCP-to-Claude-Code

## Threat Model

This service bridges external AI systems (ChatGPT) to local execution capabilities (Claude Code, Hermes). The primary threats are:

1. **Unauthorized access** to local filesystem or executables
2. **Credential leakage** through logs, results, or error messages
3. **Path traversal** to escape the runtime sandbox
4. **Prompt injection** via task instructions reaching execution agents
5. **Denial of service** through resource exhaustion

## Implemented Controls (P1-R3)

### Network Isolation
- Server binds exclusively to `127.0.0.1` — no external network access
- No public endpoints exposed
- Remote connectivity deferred to P4 with explicit owner authorization

### Filesystem Sandboxing (F-001: Symlink-safe canonical path validation)

Path security was hardened in P1-R2 to resolve symlinks before boundary checks.

- `validatePath()` enforces all file access within `runtime/` directory
- Path traversal attacks blocked: `../`, `..\\`, URL-encoded `%2e%2e`
- **Symlink resolution (P1-R2):** `canonicalize()` calls `fs.realpathSync()` to resolve all symlinks before comparison. For non-existent target paths, it walks up to the nearest existing ancestor, resolves that, then reattaches the remaining segments. Both the input path and each allowed directory root are canonicalized.
- Consequence: a symlink inside `runtime/artifacts/` pointing to `/etc/passwd` is rejected because the canonical path lies outside the allowed boundary.
- `claude_files` tool sandboxed to `runtime/artifacts/` only (not full runtime root)
- Original source repositories are read-only (not yet connected in P1)

### Secret Redaction
- `redactSecrets()` applied to all task results, logs, and error messages before storage
- Patterns covered:
  - OpenAI API keys (`sk-*`)
  - GitHub Personal Access Tokens (`ghp_*`)
  - Bearer tokens
  - JWT tokens (`eyJ*`)
  - Key-value credential patterns (`token=`, `key=`, `secret=`, `password=`, `api_key=`)
  - Anthropic API keys (`ANTHROPIC_API_KEY=`)
- Redaction occurs at the TaskRunner level before database writes

### Artifact Access Boundaries (F-004 / R2-001)

File access via `claude_files` is restricted to registered artifacts only. Authorization was tightened further in P1-R3.

- Read mode requires a path within `runtime/artifacts/` validated by `validatePath()`
- `getArtifactByPath()` verifies the path is registered for the caller's `project_id`; unregistered paths are denied with `isError: true`
- **Task binding (R2-001):** `artifact.task_id` is compared to the caller-supplied `task_id`; mismatches are denied. This prevents cross-task access within the same project.
- **SHA-256 integrity (R2-001):** File contents are hashed on disk and compared to the registered `sha256`; any mismatch (tampering, file replacement) returns `isError: true` with an `Integrity check failed` error.
- Cross-project isolation: project A cannot read project B artifacts
- Dangerous file extensions always blocked regardless of registration: `.db`, `.db-wal`, `.db-shm`, `.key`, `.pem`, `.env*`
- File size capped at 1 MB per read

### Input Validation
- All MCP tool parameters validated via Zod schemas at the boundary
- Task objectives capped at 2,000 characters
- Task instructions capped at 50,000 characters
- Timeout range enforced: 1-3,600 seconds
- Budget range enforced: 0-100 USD (`budget_usd: z.number().min(0).max(100)`)
- File reads capped at 1 MB

### HTTP Transport Hardening (F-007 / R2-004: Origin validation, Host validation, body limits, session limits)

The MCP HTTP endpoint was hardened in P1-R2 and further in P1-R3.

- **Origin validation (F-007):** `isAllowedOrigin()` applied as Express middleware on `app.use("/mcp", ...)`. Permits: `undefined`, `localhost`, `127.0.0.1`, `::1`, `[::1]`. Rejects all external origins and malformed URLs with 403.
- **Host header validation (R2-004):** `isAllowedHost()` applied as a second middleware before origin validation. Strips optional port suffix and checks for localhost/127.0.0.1/::1. Returns 403 if `Host` is absent or external. Prevents spoofed-Host bypass when no Origin header is present.
- **DNS rebinding protection:** Both Origin and Host checks must pass independently, eliminating the attack surface even for clients that omit Origin.
- **Session limits (R2-004):** `MAX_SESSIONS = 100` — `POST /mcp` returns 503 when the session map is full. Prevents session table exhaustion.
- **Session idle cleanup (R2-004):** Sessions idle for more than 30 minutes are pruned automatically by a `setInterval` running every 60 seconds.
- **Body limit:** `express.json({ limit: "1mb" })` prevents oversized payloads.
- **Method enforcement:** `GET /mcp → 405 Method Not Allowed` prevents accidental browser navigation.
- **Session-per-client transport:** Each new client session creates a fresh `McpServer + StreamableHTTPServerTransport` pair. Sessions tracked by UUID. Unknown `Mcp-Session-Id` returns 404. `DELETE /mcp` closes and removes the session cleanly.

### Non-Cooperative Execution Timeout (R2-005)

A runner that ignores the AbortController signal can no longer run indefinitely.

- `Promise.race([executionPromise, timeoutPromise])` is used in `TaskRunner._runTask()`
- Cooperative signal: `AbortController.abort()` fires at `task.timeout` seconds
- Hard kill: `timeoutPromise` rejects with `"HARD_TIMEOUT"` after `task.timeout + 5` seconds (5-second grace period)
- On hard timeout: task is set to `INTERRUPTED`, concurrency slot is released in `finally`, and a log entry is written
- Consequence: a non-cooperative runner cannot hold its capacity slot indefinitely regardless of its internal signal-handling behavior

### Process Isolation
- External executables invoked via `execFile()` with argument arrays
- No shell interpolation — prevents command injection
- Execution timeouts enforced per task via AbortController
- Maximum concurrency enforced (default: 1)

### No Credential Storage
- No credentials in source code
- No credentials in version control
- `.env` file excluded from git via `.gitignore`
- `.env.example` contains only placeholder values
- Authentication tokens never logged or stored in task results

### Project Authorization Boundary (R3-001)

All MCP tool requests are gated on a registered project registry.

- `ProjectAuth` class backed by a `projects` SQLite table
- `isAuthorized(projectId)` checks active registration before any tool operation
- Unregistered project IDs receive `isError: true` immediately — no task created, no data leaked
- `validateTaskProject()` enforces that the caller's `project_id` matches the task's stored `project_id` — prevents cross-project task inspection
- Default-deny: a project must be explicitly registered via `auth.registerProject()` before any tool call succeeds

### Subprocess Isolation (R3-002)

External processes (Claude Code, Hermes) are isolated using process groups and env filtering.

- `SubprocessRunner` uses `spawn()` with `detached: true` — creates a new process group for each invocation
- Termination sends `SIGTERM` to the entire process group (`process.kill(-pid, 'SIGTERM')`), then `SIGKILL` after a configurable grace period (default 3 s) — prevents orphaned child processes
- **Env filtering:** Only `PATH`, `HOME`, `LANG`, `TMPDIR` are inherited from `process.env`. All other environment variables are excluded. Additional variables are passed explicitly via `options.env`. Consequence: no API keys, session tokens, or sensitive env vars leak to subprocesses.
- Output capped at 10 MB per stream (stdout + stderr independently) — prevents memory exhaustion from verbose runners
- No shell interpolation: command and args are separate arrays; never concatenated into a shell string

### Bearer Token Authentication (P2-F01)

MCP endpoint can require a bearer token for access.

- `MCP_AUTH_TOKEN` env var configures a required token; when unset, local dev mode allows all requests (backward-compatible)
- `ProjectAuth.validateToken()` compares the incoming token against the configured secret
- Unmatched or missing tokens return `isError: true` immediately — no task created, no data leaked

### Live Execution Gate (P2-F01)

Live execution modes (claude, hermes) are disabled by default.

- `LIVE_EXECUTION_ENABLED=true` env var required to enable claude or hermes execution modes
- `ProjectAuth.isLiveExecutionAllowed(mode)`: `"mock"` always allowed; `"claude"` and `"hermes"` require the env gate
- Prevents accidental live API calls and unintended cost during development and testing
- Consequence: 100% of tests run at $0 cost; live integration requires explicit opt-in

### Delegation Depth Limit (P2-F02)

Prevents recursive delegation chains that could exhaust resources or create unbounded subtask trees.

- `MAX_DELEGATION_DEPTH = 1` enforced in `DelegationManager.delegate()`
- Grandchild delegation (depth > 1) returns `"Max delegation depth exceeded"` error immediately
- Parent-child project match required; cross-project delegation rejected

### Workspace Isolation (P2-F04)

External execution agents are confined to project-scoped workspace directories.

- `ClaudeAdapter`: passes `--add-dir runtime/workspaces/<project_id>/` to Claude Code, restricting its file access to the project workspace
- `HermesAdapter`: passes `--in <workspaceDir>` to Hermes, confining its working directory
- Consequence: agents cannot access the runtime database, artifacts from other projects, or the broader filesystem

### Internal Delegation API (R2-F01)

Claude Code subprocesses delegate work to Hermes via internal REST endpoints on the same server.

- `POST /internal/delegate`: Creates a child Hermes task linked to the parent Claude task
- `GET /internal/task/:taskId`: Retrieves child task status and result
- `POST /internal/task/:taskId/cancel`: Cancels a running child task
- All internal endpoints require a task-scoped delegation token (`X-Delegation-Token`) — shared bearer tokens are not accepted on internal endpoints (removed in R5)
- Parent task RUNNING status verified before delegation
- Project authorization derived from delegation token (not caller-supplied)
- Consequence: only an authenticated Claude Code subprocess with a valid delegation token can invoke delegation

### Delegation Hardening (R2-F07)

Delegation operations are bounded by multiple guards:

- **Parent RUNNING guard:** `DelegationManager.delegate()` requires `parent.status === RUNNING`; non-running parents cannot spawn children
- **Stored trace_id:** Child tasks inherit `trace_id` from the parent's DB record, not from caller-supplied values; prevents trace spoofing
- **Max children per parent:** `MAX_CHILDREN_PER_PARENT = 5` prevents unbounded fan-out from a single parent task
- **Max delegation depth:** `MAX_DELEGATION_DEPTH = 1` prevents recursive chains (unchanged from P2-R2)
- **Live execution gate on delegation:** `auth.isLiveExecutionAllowed("hermes")` checked before child creation

### Direct Hermes Execution Blocked (R2-F01)

Hermes execution mode is only available through the DelegationManager (invoked by Claude Code).

- `claude_task` tool rejects `execution_mode: "hermes"` with `"Direct Hermes execution not permitted"`
- Hermes tasks can only be created via `POST /internal/delegate` from an authenticated Claude Code subprocess
- Consequence: all Hermes work is orchestrated by Claude; external callers cannot bypass the orchestration layer

### Separate Parent/Child Scheduling Pools (P2-R4-P1)

Parent and child tasks compete for independent concurrency slots, preventing deadlock.

- `TaskRunner` tracks `activeParents` and `activeChildren` separately
- `isChildTask()` identifies hermes tasks with a `parent_task_id` as children; all others are parents
- Production server configured as `TaskRunner(store, runners, 1, 1)` — one slot per tier
- A parent holding its slot cannot block a child from starting; each tier queues independently
- Consequence: the classic deadlock (parent waits for child, child waits for parent's slot) is eliminated

### Task-Scoped Delegation Tokens (P2-R4-P4)

Subprocess delegation authority is scoped to a specific parent task with automatic expiry.

- `DelegationManager.createDelegationToken(parentTaskId)` issues `dtkn_<uuid>` tokens
- Token stores: `parentTaskId`, `projectId`, `traceId`, `expiresAt = now + parent.timeout`
- `validateDelegationToken()` checks expiry and re-verifies parent is still RUNNING
- `revokeDelegationToken()` invalidates immediately on task completion or cancellation
- Tokens are in-memory; they do not survive server restart (no persistent token store)
- Consequence: a compromised or leaked delegation token is scoped to one parent and expires with its timeout

### Orphan Cancellation on Reconciliation (P2-R4-P5)

Child tasks whose parent is in a terminal failure state are cancelled on startup reconciliation.

- `reconcileOnStartup()` iterates re-queued tasks and checks parent status
- Children with INTERRUPTED, CANCELLED, or FAILED parents are cancelled immediately
- Prevents orphaned children from consuming capacity after a server restart
- Returns `cancelledOrphans` array for observability

### Progress Observability (R2-F06)

The `claude_progress` MCP tool exposes the full task tree including delegation lifecycle.

- Returns: children array, progress_events, state_transitions, redacted logs, cost summary
- Project authorization enforced: unregistered projects receive `isError: true`
- All log entries are redacted via `redactSecrets()` before exposure

## Not Yet Implemented (Deferred)

### P2+
- OAuth for MCP endpoint
- Rate limiting on /mcp endpoint
- Execution lease management
- Hermes profile credential isolation
- Network access control for execution agents

### P4
- HTTPS/TLS for remote connections
- Client authentication for ChatGPT
- Credential revocation capability
- Connection health monitoring

## Security Testing Evidence (P2-R4 — 189+ tests)

| Test | File | Result |
|------|------|--------|
| Path traversal: `../../etc/passwd` | tests/unit/security.test.ts | PASS — throws "Path traversal" |
| Path traversal: URL-encoded `%2e%2e` | tests/unit/security.test.ts | PASS — throws "encoded characters" |
| Path outside allowed dirs | tests/unit/security.test.ts | PASS — throws "outside allowed" |
| Path within allowed dir | tests/unit/security.test.ts | PASS — returns resolved path |
| Symlink pointing outside allowed dir (F-001) | tests/unit/security.test.ts | PASS — symlink resolved, rejected |
| Symlink parent escaping allowed dir (F-001) | tests/unit/security.test.ts | PASS — canonical path rejected |
| Redact OpenAI keys | tests/unit/security.test.ts | PASS — `sk-*` replaced |
| Redact GitHub PATs | tests/unit/security.test.ts | PASS — `ghp_*` replaced |
| Redact Bearer tokens | tests/unit/security.test.ts | PASS — Bearer header redacted |
| Preserve non-secret text | tests/unit/security.test.ts | PASS — unchanged |
| Artifact cross-project isolation (F-004) | tests/unit/artifacts.test.ts | PASS — proj A cannot see proj B |
| Unregistered artifact path denied (F-004) | tests/unit/artifacts.test.ts | PASS — returns undefined |
| Blocked file extensions (F-004) | tests/unit/artifacts.test.ts | PASS — .db/.key/.pem blocked |
| Origin: no header allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: localhost allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: 127.0.0.1 allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: ::1 allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: external rejected (F-007) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Origin: malformed rejected (F-007) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Host: localhost accepted (R2-004) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Host: 127.0.0.1:3000 accepted (R2-004) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Host: undefined rejected (R2-004) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Host: external rejected (R2-004) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Artifact: missing task_id rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — isError: true |
| Artifact: wrong project_id rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — isError: true |
| Artifact: wrong task_id rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — isError: true |
| Artifact: unregistered path rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — isError: true |
| Artifact: sha256 mismatch rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — "Integrity check failed" |
| Artifact: symlink escape rejected (R2-001) | tests/unit/claude-files.test.ts | PASS — isError: true |
| Artifact: valid authorized read succeeds (R2-001) | tests/unit/claude-files.test.ts | PASS — content returned |
| Non-cooperative runner hard-timed-out (R2-005) | tests/unit/task-runner.test.ts | PASS — INTERRUPTED, capacity released |
| Nonexistent task error | tests/integration/server.test.ts | PASS — isError: true |
| Unregistered project rejected (R3-001) | tests/unit/auth.test.ts | PASS — isAuthorized returns false |
| Registered project allowed (R3-001) | tests/unit/auth.test.ts | PASS — isAuthorized returns true |
| Task creation unauthorized project rejected (R3-001) | tests/integration/server.test.ts | PASS — isError: true |
| Subprocess timeout SIGTERM+SIGKILL (R3-002) | tests/unit/subprocess-runner.test.ts | PASS — timedOut+killed=true |
| Subprocess env filtering (R3-002) | tests/unit/subprocess-runner.test.ts | PASS — only safe vars inherited |
| Subprocess abort signal (R3-002) | tests/unit/subprocess-runner.test.ts | PASS — cancelled=true |
| Fingerprint conflict detection (R3-003) | tests/unit/fingerprint.test.ts | PASS — throws conflict error |
| protocol_version persists on restart (R3-004) | tests/integration/restart.test.ts | PASS — survives DB reopen |
| Token required when configured (P2-F01) | tests/unit/auth.test.ts | PASS — invalid token fails |
| Token missing fails when required (P2-F01) | tests/unit/auth.test.ts | PASS — returns false |
| Live execution blocked by default (P2-F01) | tests/unit/auth.test.ts | PASS — claude/hermes blocked |
| Live execution gate MCP integration (P2-F01) | tests/integration/server.test.ts | PASS — isError: true |
| Delegation depth enforced at 1 (P2-F02) | tests/unit/delegation.test.ts | PASS — throws max depth |
| Delegation project mismatch rejected (P2-F02) | tests/unit/delegation.test.ts | PASS — throws project mismatch |
| Hermes end event required (P2-F03) | tests/unit/hermes-adapter.test.ts | PASS — success:false |
| Claude type field required (P2-F03) | tests/unit/claude-adapter.test.ts | PASS — success:false |
| Claude --add-dir workspace isolation (P2-F04) | tests/unit/claude-adapter.test.ts | PASS — arg present |
| Hermes --in workspace isolation (P2-F04) | tests/unit/hermes-adapter.test.ts | PASS — arg present |
| Spawn error handled gracefully (P2-F06) | tests/unit/subprocess-runner.test.ts | PASS — exitCode:null |
| Termination confirmed on kill (P2-F06) | tests/unit/subprocess-runner.test.ts | PASS — terminationConfirmed:true |
| Delegation chain E2E: submit->delegate->verify (P2-F02/F07) | tests/integration/collaboration.test.ts | PASS — EXECUTION_COMPLETED |
| Production E2E: full chain via MCP (R2-F01/F04) | tests/integration/production-e2e.test.ts | PASS — EXECUTION_COMPLETED |
| Production E2E: cancellation propagates to children (R2-F07) | tests/integration/production-e2e.test.ts | PASS — parent INTERRUPTED |
| Production E2E: trace_id equality parent-child (R2-F07) | tests/integration/production-e2e.test.ts | PASS — trace_id match |
| Production E2E: unauthorized project rejected (R2-F01) | tests/integration/production-e2e.test.ts | PASS — isError: true |
| Production E2E: direct hermes mode rejected (R2-F01) | tests/integration/production-e2e.test.ts | PASS — isError: true |
| Production E2E: claude_progress tree (R2-F06) | tests/integration/production-e2e.test.ts | PASS — 2 children, cost |
| Production E2E: live exec gate (R2-F02) | tests/integration/production-e2e.test.ts | PASS — isError: true |
| HTTP E2E: 8 tools, auth, hermes blocked, progress (R2-F01/F06) | /tmp/p2r3-http-e2e-output.txt | PASS — all 9 assertions |
| Parent/child run concurrently with separate pools (P2-R4-P1) | tests/unit/task-runner.test.ts | PASS — no deadlock |
| Orphaned children cancelled on reconciliation (P2-R4-P5) | tests/unit/task-runner.test.ts | PASS — cancelledOrphans populated |
| Live-exec gate on reconcile dispatch (P2-R4-P5) | tests/unit/task-runner.test.ts | PASS — paid tasks skipped |
| Delegation token created for RUNNING parent (P2-R4-P4) | tests/unit/delegation.test.ts | PASS — dtkn_ prefix |
| Delegation token rejected for non-RUNNING parent (P2-R4-P4) | tests/unit/delegation.test.ts | PASS — throws |
| Delegation token expired rejected (P2-R4-P4) | tests/unit/delegation.test.ts | PASS — returns null |
| Delegation token revoked after revoke() (P2-R4-P4) | tests/unit/delegation.test.ts | PASS — returns null |
| Full delegation chain through production HTTP (P2-R4-P3) | tests/integration/production-http.test.ts | PASS — EXECUTION_COMPLETED |
| Unauthorized project rejected through HTTP (P2-R4-P3) | tests/integration/production-http.test.ts | PASS — isError: true |
| Direct hermes rejected through HTTP (P2-R4-P3) | tests/integration/production-http.test.ts | PASS — isError: true |
| Delegation events verified in E2E progress (P2-R4-P6) | tests/integration/production-e2e.test.ts | PASS — delegation_requested + delegation_completed |

## Mandatory Gates (P2-R4 Status)

| Gate | Status |
|------|--------|
| No unauthorized filesystem access | PASS |
| No exposed credentials | PASS |
| No unauthenticated public endpoint | PASS (localhost only + origin + host validation) |
| Valid structured communication | PASS |
| Symlink-safe path validation | PASS (F-001) |
| Artifact access allowlist enforced | PASS (F-004) |
| DNS rebinding protection | PASS (F-007/R2-004) |
| Project authorization boundary enforced | PASS (R3-001) |
| Subprocess env isolation | PASS (R3-002) |
| Process group termination | PASS (R3-002) |
| Bearer token gate (when configured) | PASS (P2-F01) |
| Live execution disabled by default | PASS (P2-F01) |
| Delegation depth limit enforced | PASS (P2-F02) |
| Workspace isolation for subprocesses | PASS (P2-F04) |
| Internal delegation endpoints auth-protected | PASS (R2-F01) |
| Direct Hermes execution blocked via MCP | PASS (R2-F01) |
| Parent RUNNING guard on delegation | PASS (R2-F07) |
| Stored trace_id (not caller-supplied) | PASS (R2-F07) |
| Max children per parent enforced (5) | PASS (R2-F07) |
| Startup refuses live exec without auth token | PASS (R2-F02) |
| Hermes profile existence check | PASS (R2-F03) |
| Progress tool auth-gated | PASS (R2-F06) |
| Separate parent/child scheduling pools (no deadlock) | PASS (P2-R4-P1) |
| Task-scoped delegation tokens with expiry | PASS (P2-R4-P4) |
| Orphan child cancellation on reconciliation | PASS (P2-R4-P5) |
| Production HTTP integration validated | PASS (P2-R4-P3) |
| Delegation lifecycle events verified in E2E | PASS (P2-R4-P6) |
| Original source integrity | N/A (ASP not connected in P1/P2) |
