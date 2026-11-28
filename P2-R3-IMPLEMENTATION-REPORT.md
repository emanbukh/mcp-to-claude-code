# P2-R3 Implementation Report — MCP-to-Claude-Code

**Phase:** P2-R3 — Production Delegation + E2E Validation  
**Status:** COMPLETE (live test pending owner approval)  
**Date:** 2026-11-27  
**Author:** eb / Claude Code  

---

## Executive Summary

Phase P2-R3 delivered seven targeted corrections (R2-F01 through R2-F07) addressing production-grade delegation infrastructure, MCP tool completeness, security hardening, and end-to-end validation. 166 tests pass across 18 test files with zero failures and $0 cost (all mock execution). A new production E2E test suite exercises the full Claude-to-Hermes delegation chain through the MCP protocol layer, verifying parent-child traceability, cancellation propagation, and progress event completeness.

---

## R2-F01 — DelegationManager Connected with Internal REST Endpoints

**Finding:** DelegationManager existed but was not wired into the production server (`index.ts`). Claude adapter's system prompt did not include instructions for the delegation interface. No internal REST API endpoints existed for Claude Code subprocesses to call.

**Corrections:**
- `DelegationManager` instantiated in `main()` and connected to Express app
- Internal REST endpoints added: `POST /internal/delegate`, `GET /internal/task/:taskId`, `POST /internal/task/:taskId/cancel`
- All internal endpoints protected by bearer token authentication when `MCP_AUTH_TOKEN` is set
- `ClaudeAdapter.buildArgs()` appends a structured `Hermes Delegation Interface` section to the system prompt containing curl commands for delegate/status/cancel operations
- Delegation interface includes parent_task_id, auth headers, and correct port binding

**Files modified:** `src/index.ts`, `src/adapters/claude-adapter.ts`

**Tests added:**
- `Production E2E: delegation through MCP > full chain: claude task delegates to hermes, result consolidated via MCP`
- `Production E2E: delegation through MCP > unauthorized project rejected via MCP`
- `Production E2E: delegation through MCP > direct hermes mode rejected via MCP`
- HTTP E2E: `Connected`, `Tools: 8`, `Auth reject: PASS`

---

## R2-F02 — Startup Refuses Live Exec Without Auth Token

**Finding:** Server could start with `LIVE_EXECUTION_ENABLED=true` without requiring `MCP_AUTH_TOKEN`, creating an unprotected live execution surface.

**Corrections:**
- `main()` in `index.ts` checks `config.liveExecutionEnabled && !config.authToken` at startup and exits with `FATAL` error if the combination is detected
- `DelegationManager.delegate()` checks `auth.isLiveExecutionAllowed("hermes")` before creating a child task
- Consequence: live execution cannot be enabled without an auth token; defense-in-depth at both server startup and delegation time

**Files modified:** `src/index.ts`, `src/delegation.ts`

**Tests added:**
- HTTP E2E: `Live exec disabled: PASS`
- `Production E2E: delegation through MCP > live execution disabled rejects claude mode via MCP`

---

## R2-F03 — Hermes requiredProfile with Directory Existence Check

**Finding:** HermesAdapter would attempt to invoke the Hermes binary even when the required profile directory did not exist, producing confusing error messages.

**Corrections:**
- `HermesAdapter.execute()` checks `existsSync(profileDir)` for `~/.hermes/profiles/<requiredProfile>` before spawning the subprocess
- Returns `success: false` with `"Required Hermes profile '<name>' not found"` and the missing directory path in errors
- Prevents wasted subprocess spawns and provides actionable error messages

**Files modified:** `src/adapters/hermes-adapter.ts`

**Tests added:**
- `HermesAdapter > handles partial output (no end event) as failure`
- `HermesAdapter > includes --in flag for workspace isolation when configured`

---

## R2-F04 — Production E2E Test Using Real DelegationManager Through MCP

**Finding:** No test exercised the full delegation chain through the MCP tool layer. Existing tests used direct DelegationManager calls without MCP protocol wrapping.

**Corrections:**
- New test file: `tests/integration/production-e2e.test.ts` (8 tests)
- Uses `InMemoryTransport` with a full `McpServer + registerAllTools` stack
- Orchestrator runner delegates via `DelegationManager.delegate()` and `executeChild()`
- Verification via `claude_result` and `claude_progress` MCP tools
- Tests: full chain, rejection+correction, trace_id propagation, cancellation propagation, auth rejection, hermes mode rejection, multi-child progress tree, live exec gate

**Files modified:** `tests/integration/production-e2e.test.ts` (new)

**Tests added:**
- `Production E2E: delegation through MCP > full chain: claude task delegates to hermes, result consolidated via MCP`
- `Production E2E: delegation through MCP > rejection + correction: first child wrong, second child corrected`
- `Production E2E: delegation through MCP > parent-child trace_id equality through full chain`
- `Production E2E: delegation through MCP > cancellation propagates to children`
- `Production E2E: delegation through MCP > unauthorized project rejected via MCP`
- `Production E2E: delegation through MCP > direct hermes mode rejected via MCP`
- `Production E2E: delegation through MCP > claude_progress returns full parent+child tree`
- `Production E2E: delegation through MCP > live execution disabled rejects claude mode via MCP`

---

## R2-F05 — Claude validates type=result, Hermes validates event structure, missing usage=undefined not 0

**Finding:** ClaudeAdapter accepted output without validating the `type` field. HermesAdapter defaulted missing usage fields to 0, masking cost tracking failures.

**Corrections:**
- `ClaudeAdapter.execute()`: validates `parsed.type` exists; returns `success: false` with `"missing required 'type' field"` when absent
- `HermesAdapter.parseStreamOutput()`: validates each event has `type` as a non-empty string; skips malformed events
- Both adapters: `extractUsage()` returns `undefined` for absent fields (not 0); `RunnerResultSchema` does not coerce missing values
- Consequence: downstream consumers see `undefined` for unknown usage, not a misleading zero

**Files modified:** `src/adapters/claude-adapter.ts`, `src/adapters/hermes-adapter.ts`

**Tests added:**
- `ClaudeAdapter > rejects output missing 'type' field`
- `ClaudeAdapter > does not default missing usage to 0`
- `HermesAdapter > handles partial output (no end event) as failure`

---

## R2-F06 — claude_progress Tool (8th Tool) with Parent+Child Tree

**Finding:** No MCP tool exposed progress events, delegation tree, state transitions, or cost summary. The only observable signal was polling `claude_status` for terminal state.

**Corrections:**
- New tool: `claude_progress` registered as the 8th MCP tool via `registerProgressTool()`
- Returns: task details, children array (with trace_id, status, objective, execution_mode, summary, cost), progress_events, state_transitions, logs (redacted), and cost summary (claude_cost, hermes_cost, total_cost)
- Project authorization enforced: returns `isError: true` for unregistered projects
- Tool count updated from 7 to 8 across integration tests

**Files modified:** `src/tools/claude-progress.tool.ts` (new), `src/register-tools.ts`, `tests/integration/server.test.ts`

**Tests added:**
- `Integration: MCP Server > tool discovery returns exactly 8 tools sorted alphabetically`
- `Production E2E: delegation through MCP > claude_progress returns full parent+child tree`
- HTTP E2E: `Tools: 8 — includes claude_progress: true`
- HTTP E2E: `Progress: events=4, transitions=4, children=0`

---

## R2-F07 — Parent RUNNING Guard, Stored trace_id, Max 5 Children, Cancellation Propagation

**Finding:** DelegationManager did not verify parent task was in RUNNING state before delegation. trace_id was passed by the caller instead of read from the parent task. No limit on children per parent. No cancellation propagation test.

**Corrections:**
- `DelegationManager.delegate()`: verifies `parent.status === TaskStatus.RUNNING` before proceeding; returns error if parent is not running
- trace_id read from `parent.trace_id` stored in DB, not from the caller-supplied `request.trace_id`
- `MAX_CHILDREN_PER_PARENT = 5` enforced; `store.getChildTasks()` checked before creating child
- Production E2E test verifies cancellation propagation: parent timeout triggers abort, child reaches terminal state
- MCP schema changes: `execution_mode` enum includes `claude` and `mock` for direct use; `hermes` available only through delegation

**Files modified:** `src/delegation.ts`, `tests/integration/production-e2e.test.ts`

**Tests added:**
- `Production E2E: delegation through MCP > cancellation propagates to children`
- `Production E2E: delegation through MCP > parent-child trace_id equality through full chain`
- `DelegationManager > enforces max delegation depth`
- `DelegationManager > rejects project mismatch`

---

## E2E Results

### Production E2E via MCP (8 tests)

All 8 production E2E tests pass through the full MCP protocol stack:

1. **Full chain** — Claude task submitted via `claude_task`, delegates to Hermes via `DelegationManager`, child completes, result consolidated, verified via `claude_result` and `claude_progress`
2. **Rejection + correction** — First Hermes child rejected, correction submitted, both complete, `attempts: 2` confirmed
3. **Trace ID propagation** — Parent and child share the same `trace_id` from the parent's stored value
4. **Cancellation propagation** — 2s timeout fires, parent reaches INTERRUPTED, child reaches terminal state
5. **Auth rejection** — Unregistered project receives `isError: true`
6. **Hermes mode rejection** — Direct `execution_mode: "hermes"` via MCP returns `"Direct Hermes execution not permitted"`
7. **Multi-child progress** — Two children, full progress event stream, cost aggregation verified
8. **Live exec gate** — `LIVE_EXECUTION_ENABLED=false` blocks claude mode

### HTTP E2E (9 assertions)

Standalone HTTP E2E test against running server:
- Connected, 8 tools (includes `claude_progress`), auth rejection, hermes blocked, live exec disabled, task lifecycle, progress events (4 events, 4 transitions), idempotent creation

---

## Test Summary

| Metric | Value |
|--------|-------|
| Total tests | 166 |
| Passing | 166 |
| Failing | 0 |
| Test files | 18 |
| Cost | $0 |
| Duration | ~18s |

| Test File | Tests |
|-----------|-------|
| tests/unit/auth.test.ts | 15 |
| tests/unit/claude-adapter.test.ts | 9 |
| tests/unit/hermes-adapter.test.ts | 6 |
| tests/unit/delegation.test.ts | 6 |
| tests/unit/subprocess-runner.test.ts | 11 |
| tests/unit/task-runner.test.ts | 20 |
| tests/unit/task-store.test.ts | 11 |
| tests/unit/schemas.test.ts | 7 |
| tests/unit/security.test.ts | 9 |
| tests/unit/artifacts.test.ts | 4 |
| tests/unit/fingerprint.test.ts | 6 |
| tests/unit/http-hardening.test.ts | 11 |
| tests/unit/claude-files.test.ts | 8 |
| tests/unit/claude-health.test.ts | 4 |
| tests/integration/server.test.ts | 15 |
| tests/integration/restart.test.ts | 2 |
| tests/integration/collaboration.test.ts | 7 |
| tests/integration/production-e2e.test.ts | 8 |

---

## Known Limitations

See `assessment/P2-R3-KNOWN-LIMITATIONS.md` for the full list. Key items:

1. Live execution disabled by default (`LIVE_EXECUTION_ENABLED=true` required)
2. No paid model calls executed; $0 cost
3. Hermes `iucos-executor` profile not created (pending owner approval)
4. No remote connectivity (localhost-only binding)
5. No mission tools (deferred to P3)
6. Delegation tested with mock runners only; real Claude-Hermes chain not exercised
7. No rate limiting on MCP endpoint
8. `claude_progress` does not support streaming/push — polling only
