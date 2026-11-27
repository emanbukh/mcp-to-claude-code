# P2-R2 Implementation Report — MCP-to-Claude-Code

**Phase:** P2-R2 — Auth Lockdown + Delegation + Contract + Lifecycle  
**Status:** COMPLETE (live test pending owner approval)  
**Date:** 2026-11-27  
**Author:** eb / Claude Code  

---

## Executive Summary

Phase P2-R2 delivered seven targeted corrections (P2-F01 through P2-F07) addressing security, delegation architecture, output validation, workspace isolation, task contract completeness, subprocess reliability, and observability. 155 tests pass across 17 test files with zero failures and $0 cost (all mock execution). Live execution (claude/hermes modes) remains gated behind `LIVE_EXECUTION_ENABLED=true` pending owner approval.

---

## P2-F01 — Auth Lockdown: Bearer Token + Live Execution Gate

**Finding:** No bearer token protection on the MCP endpoint. Claude and Hermes execution modes could be invoked without any explicit enablement gate, allowing accidental live API calls and cost exposure.

**Corrections:**
- `ProjectAuth` extended with `requiredToken` and `liveExecutionEnabled` constructor parameters
- `validateToken(token)` checks incoming bearer token against `MCP_AUTH_TOKEN` env var; when no token is configured, local dev mode allows all (backward-compatible)
- `isLiveExecutionAllowed(mode)` returns `true` only for `"mock"` when `liveExecutionEnabled=false`; `"claude"` and `"hermes"` modes require `LIVE_EXECUTION_ENABLED=true`
- `claude_task` tool calls `auth.isLiveExecutionAllowed(params.execution_mode)` and returns `isError: true` with an explicit message when live execution is disabled
- `src/config.ts` reads `MCP_AUTH_TOKEN` and `LIVE_EXECUTION_ENABLED` from environment

**Files modified:** `src/auth.ts`, `src/config.ts`, `src/tools/claude-task.tool.ts`

**Tests added:**
- `ProjectAuth > token validation > valid token passes`
- `ProjectAuth > token validation > invalid token fails`
- `ProjectAuth > token validation > missing token fails when required`
- `ProjectAuth > token validation > no config = allow all (local dev mode)`
- `ProjectAuth > token validation > null config = allow all`
- `ProjectAuth > live execution check > mock mode always allowed`
- `ProjectAuth > live execution check > claude mode blocked when disabled`
- `ProjectAuth > live execution check > hermes mode blocked when disabled`
- `ProjectAuth > live execution check > claude mode allowed when enabled`
- `ProjectAuth > live execution check > hermes mode allowed when enabled`
- `Integration: MCP Server > rejects claude mode when live execution is disabled`
- `Integration: MCP Server > accepts claude mode when live execution is enabled`

---

## P2-F02 — DelegationManager: Parent-Child Tracking + Depth Limit

**Finding:** No delegation infrastructure existed. ClaudeAdapter had no mechanism to spawn Hermes subtasks with traceable parent-child linkage or enforceable depth limits.

**Corrections:**
- `DelegationManager` class added (`src/delegation.ts`)
- `delegate(request)` verifies parent task exists and belongs to the same project, checks `parent.delegation_depth < MAX_DELEGATION_DEPTH` (limit: 1), creates child task with `parent_task_id`, `delegation_depth = parent + 1`, `execution_mode: "hermes"`, and records `delegation_requested` / `delegation_started` progress events
- `executeChild(taskId)` calls `runner.execute()` then polls for terminal status with 60s max wait
- `getChildTasks(parentTaskId)` queries children via `parent_task_id` column
- `TaskStore.getChildTasks()`, `recordProgress()`, `getTaskCostSummary()`, `getProgress(includeChildren)` added
- `delegation_depth` column added to tasks table
- `parent_task_id` column already existed; wired through `CreateTaskInput`

**Files modified:** `src/delegation.ts` (new), `src/task-store.ts`, `src/db.ts`

**Tests added:**
- `DelegationManager > creates child task with correct parent_task_id`
- `DelegationManager > enforces max delegation depth`
- `DelegationManager > rejects project mismatch`
- `DelegationManager > rejects when parent task not found`
- `DelegationManager > getChildTasks returns children`
- `DelegationManager > executeChild completes the child task`

---

## P2-F03 — Strict Output Validation

**Finding:** Hermes adapter returned success on partial output (missing `end` event). ClaudeAdapter did not validate the `type` field. Both adapters could default missing usage to 0, masking cost/token tracking failures.

**Corrections:**
- `HermesAdapter`: requires `end` event to return `success: true`; missing end event returns `success: false` with `"Hermes execution incomplete: no terminal event received"` and a `warnings` entry
- `ClaudeAdapter`: validates `parsed.type` field existence; missing type returns `success: false`
- Both adapters: usage fields returned as `undefined` when absent (not defaulted to 0); `RunnerResultSchema` does not assign zero defaults
- `ClaudeAdapter.buildArgs()` now validates that the `'type'` field check applies before returning success

**Files modified:** `src/adapters/hermes-adapter.ts`, `src/adapters/claude-adapter.ts`

**Tests added:**
- `HermesAdapter > handles partial output (no end event) as failure`
- `ClaudeAdapter > rejects output missing 'type' field`
- `ClaudeAdapter > does not default missing usage to 0`

---

## P2-F04 — Workspace Isolation

**Finding:** Claude and Hermes subprocesses had no workspace directory scoping; they could access any path visible to the MCP server process.

**Corrections:**
- `ClaudeAdapter.buildArgs()`: when `config.runtimeDir` is set, creates `runtime/workspaces/<project_id>/` and passes `--add-dir <workspaceDir>` to restrict Claude Code's file access
- `HermesAdapter.buildArgs()`: when `config.workspaceDir` is set, passes `--in <workspaceDir>` to Hermes

**Files modified:** `src/adapters/claude-adapter.ts`, `src/adapters/hermes-adapter.ts`

**Tests added:**
- `ClaudeAdapter > includes --add-dir for workspace isolation when runtimeDir configured`
- `HermesAdapter > includes --in flag for workspace isolation when configured`

---

## P2-F05 — Full Task Contract in Claude Prompt + CLAUDE.md Loading

**Finding:** `ClaudeAdapter` passed only the instructions string as the `-p` prompt. Task metadata (task_id, trace_id, constraints, acceptance criteria, required deliverables, risk, budget, timeout) was not included, leaving Claude Code without the full execution contract.

**Corrections:**
- `ClaudeAdapter.buildArgs()` constructs a structured markdown prompt containing: task_id, trace_id, project_id, objective, instructions, constraints (bulleted), source_references (bulleted), acceptance_criteria (bulleted), required_deliverables (bulleted), risk classification, timeout, and budget
- `--append-system-prompt-file <claudeMdPath>` added when `config.claudeMdPath` is configured — loads `config/CLAUDE.md` as system context
- Prompt is passed via `-p` as a single argument; subprocess runner does not use a shell so no arg-length interpolation risk

**Files modified:** `src/adapters/claude-adapter.ts`

**Tests added:**
- `ClaudeAdapter > buildArgs constructs full contract prompt with all fields`
- `ClaudeAdapter > buildArgs omits optional sections when not set`

---

## P2-F06 — Subprocess Spawn Error Handling + Termination Confirmation + Late Result Prevention

**Finding:** `SubprocessRunner` did not handle synchronous spawn errors (ENOENT, EACCES). It had no confirmation that a killed process had actually exited. No guard prevented a late-arriving result from a timed-out process from updating task state after INTERRUPTED was set.

**Corrections:**
- `SubprocessRunner.run()`: wraps `spawn()` in try/catch for synchronous errors; returns a result with `exitCode: null`, `error: err.message`, and `terminationConfirmed: false` on spawn failure
- `terminationConfirmed` field added to `SubprocessResult`: set to `true` after the process exit event confirms termination (or after SIGKILL wait); `false` on spawn error
- `TaskRunner._runTask()`: after `Promise.race` resolves, the `finally` block runs regardless; the atomic `claimTask` CAS prevents any late runner resolve from modifying task state after a competing timeout claim

**Files modified:** `src/subprocess-runner.ts`

**Tests added:**
- `SubprocessRunner > handles spawn error for nonexistent command`
- `SubprocessRunner > confirms process termination after kill`
- `SubprocessRunner > sets terminationConfirmed true for normal exit`

---

## P2-F07 — Progress Events Table + Lifecycle Tracking

**Finding:** No structured progress event stream existed. Task lifecycle was observable only via status polls. The `progress_events` table and `recordProgress()` API were absent.

**Corrections:**
- `progress_events` table added to SQLite schema: `id`, `task_id`, `parent_task_id`, `event_type`, `detail`, `timestamp`
- `TaskStore.recordProgress(taskId, eventType, detail?)` inserts a row; automatically resolves `parent_task_id` from the task
- `TaskStore.getProgress(taskId, includeChildren?)` retrieves events; `includeChildren=true` returns parent + all child events by joining on `parent_task_id`
- `TaskRunner._runTask()` records: `execution_claimed`, `execution_completed`, `execution_failed`, `execution_interrupted`, `execution_cancelled` events
- `TaskRunner.execute()` records: `task_validated`, `task_queued`
- `TaskStore.createTask()` records: `task_created`
- `DelegationManager.delegate()` records: `delegation_requested`, `delegation_started`
- `DelegationManager.executeChild()` records: `delegation_completed`, `delegation_failed`

**Files modified:** `src/task-store.ts`, `src/db.ts`, `src/task-runner.ts`, `src/delegation.ts`

**Tests added:**
- `TaskStore > records and retrieves progress events`
- `TaskStore > retrieves progress events including children`
- `TaskRunner > records progress events for full task lifecycle`
- `TaskRunner > records execution_failed progress event on failure`

---

## E2E Simulation Results

Two end-to-end simulated collaboration tests run against in-memory infrastructure with mock runners:

### Full Collaboration Chain
`End-to-end simulated collaboration > full collaboration: submit -> delegate -> execute -> verify -> result`

1. Parent task submitted with `execution_mode: "claude"`
2. Claude orchestrator runner delegates to Hermes (creates child task at `delegation_depth: 1`)
3. Child task executes via mock Hermes runner
4. Orchestrator retrieves child result, validates, returns consolidated result
5. Parent reaches `EXECUTION_COMPLETED`; child reaches `EXECUTION_COMPLETED`
6. `trace_id` shared between parent and child
7. Cost summary: `claude_cost: 0.002`, `hermes_cost: 0` (mock), `total_cost: 0.002`
8. Progress events recorded for full lifecycle including delegation steps

### Rejection and Correction Flow
`End-to-end simulated collaboration > Hermes returns incorrect result -> Claude rejects -> corrects`

1. Claude submits first Hermes delegation
2. Hermes result received; orchestrator "rejects" it and logs `"Hermes result incorrect, requesting correction"`
3. Claude submits second Hermes delegation (correction task)
4. Both children complete; parent returns `{ attempts: 2, first_rejected: true, correction_applied: true }`
5. 2 children exist in `getChildTasks()`; rejection log entry confirmed

### Additional Collaboration Tests
- `parent-child traceability across full lifecycle` — state transitions and progress events verified
- `unauthorized project access rejected in collaboration` — auth boundary confirmed at tool layer
- `cancellation during delegation` — parent set to `INTERRUPTED` on timeout during active delegation
- `cost summary for task with no children returns zeroed hermes cost`
- `cost summary aggregates multiple children`

---

## Test Summary

| Metric | Value |
|--------|-------|
| Total tests | 155 |
| Passing | 155 |
| Failing | 0 |
| Test files | 17 |
| Cost | $0 |

| Test File | Tests |
|-----------|-------|
| tests/unit/auth.test.ts | 15 |
| tests/unit/claude-adapter.test.ts | 9 |
| tests/unit/hermes-adapter.test.ts | 6 |
| tests/unit/delegation.test.ts | 6 |
| tests/unit/subprocess-runner.test.ts | 11 |
| tests/unit/task-runner.test.ts | 20 |
| tests/unit/task-store.test.ts | 10 |
| tests/unit/schemas.test.ts | 7 |
| tests/unit/security.test.ts | 9 |
| tests/unit/artifacts.test.ts | 4 |
| tests/unit/fingerprint.test.ts | 6 |
| tests/unit/http-hardening.test.ts | 11 |
| tests/unit/claude-files.test.ts | 8 |
| tests/unit/claude-health.test.ts | 4 |
| tests/integration/server.test.ts | 14 |
| tests/integration/restart.test.ts | 2 |
| tests/integration/collaboration.test.ts | 13 |

---

## Known Limitations

See `assessment/P2-R2-KNOWN-LIMITATIONS.md` for the full list. Key items:

1. Live execution disabled by default (`LIVE_EXECUTION_ENABLED=true` required)
2. No paid model calls executed; $0 cost
3. Hermes `iucos` profile not created (pending owner approval)
4. No remote connectivity (localhost-only binding)
5. No mission tools (deferred to P3)
6. Delegation tested with mock runners only; real Claude↔Hermes chain not exercised
7. No rate limiting on MCP endpoint
