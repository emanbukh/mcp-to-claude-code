# P1-R3 — Known Limitations and Unresolved Blockers

Phase: P1-R3 (Corrective Action — Complete)

---

## Limitations

### Execution Modes (Mock Only)

- Only `mock` execution mode is active. All other modes are rejected at the tool boundary before task creation.
- `claude` runner (Claude Code via `claude -p --output-format json`) — not implemented, deferred to P2
- `hermes` runner (Hermes via `hermes chat -q --oneshot --format stream-json`) — not implemented, deferred to P2
- `script` runner (deterministic operations) — not implemented, deferred to P2
- All 84 tests use mock runner; no live execution has been validated
- `SUPPORTED_MODES` is a hardcoded `Set(["mock"])` in `claude-task.tool.ts`; adding live modes in P2 requires updating this constant

### No Live Runners

No actual Claude Code or Hermes invocations have been made as part of this phase. The runner interface (`ExecutionRunner`) is defined and the mock runner implements it. Connecting live runners requires:
- Owner approval for a dedicated IUCos Hermes profile
- Authorization for non-mock test invocations (which incur cost)
- Validation of structured output parsing from both CLIs
- Budget enforcement at the runner level (currently validation-only)

### No Remote Connectivity

The server binds exclusively to `127.0.0.1`. Remote access is deferred to P4. No HTTPS, no authentication tokens, no external network exposure.

### No Mission Tools

The following tools specified in the protocol are not implemented and are out of scope for P1:
- `mission_create`, `mission_status`, `mission_result`
- `claude_sessions`, `claude_session_resume`
- `claude_review`
- `system_capabilities`
- `repository_tree`, `repository_read`
- `knowledge_search`, `knowledge_read`, `knowledge_coverage`

### Budget Enforcement Is Validation-Only

`budget_usd` is validated at schema level (range: 0–100 USD) and stored per task. However:
- No runtime enforcement exists — no live provider to check against
- No aggregation across tasks within a project or mission
- Mock runner always reports `cost_usd: 0`
- Real budget enforcement requires live runner integration in P2

### Artifact Registration and Cleanup

- Artifacts must be explicitly registered via `TaskStore.registerArtifact()` by the runner
- There is no automated cleanup of registered artifacts when tasks expire, are deleted, or are superseded
- Orphaned artifact files and their registry entries persist until manual removal
- No retention policy or garbage collection is implemented

### Background Timeout Sweeper Not Running

`TaskStore.getTimedOutTasks()` is implemented but no background sweeper process runs periodically to call it. Timeout enforcement only fires via `Promise.race` in active `_runTask()` invocations. Tasks that exceeded their timeout during a previous server session are caught by `reconcileOnStartup()` (marked INTERRUPTED) on the next restart.

### MCP Authentication Not Implemented

- No bearer token or OAuth authentication for MCP sessions
- localhost binding (`127.0.0.1`) plus origin and host validation are the only transport-layer protections
- Any process on the same machine can connect to the MCP endpoint
- Authentication deferred to P2 per the project specification

### Session Idle Timeout Only; No Maximum Session Age

MCP sessions persist until the client sends `DELETE /mcp`, the session is idle for 30 minutes, or the server restarts. There is no maximum session age. `MAX_SESSIONS = 100` limits the total concurrent count.

### No Rate Limiting

No per-client, per-project, or global rate limiting on any endpoint.

### MCP Protocol Version

SDK v1.32.x supports protocol versions up to `2025-11-25`. Protocol version `"1.0"` is the only accepted value at the tool level (pre-creation validation).

### Non-Cooperative Timeout Grace Period

The 5-second grace period after `AbortController.abort()` is fixed. Runners that perform significant cleanup may need a longer grace period in P2.

---

## Unresolved Blockers

### Requires Owner Approval (Before P2)

1. **Create IUCos Hermes profile** — dedicated isolated profile for execution
2. **Authorize live execution tests** — non-mock Claude/Hermes invocations incur cost
3. **Confirm Google Drive access strategy** — for ASP repository synchronization

### Technical Investigation Needed (P2)

1. Hermes `--format stream-json` output parsing — exact event structure and error handling
2. Claude Code `--output-format json` response field mapping to task result schema
3. Artifact retrieval path conventions from Hermes working directories
4. Session reuse vs. fresh sessions for cost optimization
5. Budget enforcement checkpoint — where to check `budget_usd` during live runner execution

---

## Deviations from P1-R3 Acceptance Criteria

None. All 6 R2 findings corrected, 84 tests pass, 0 failures, $0 cost.

---

## Test Coverage Gaps

| Area | Status | Notes |
|------|--------|-------|
| Mock task execution | Tested | Unit + integration (InMemoryTransport) |
| Claude execution | Untested | Runner not implemented (P2) |
| Hermes execution | Untested | Runner not implemented (P2) |
| Script execution | Untested | Runner not implemented (P2) |
| Task timeout enforcement (cooperative) | Tested | INTERRUPTED status verified in task-runner.test.ts |
| Non-cooperative runner hard timeout | Tested | R2-005 test: INTERRUPTED within task.timeout + 5s |
| Background timeout sweeper | Untested | Not implemented |
| Concurrent task queuing | Tested | FIFO drain verified with 5-task test |
| HTTP transport under load | Untested | Single-client E2E only |
| Artifact file read (live E2E) | Tested | claude-files.test.ts: 8 integration cases via InMemoryTransport |
| Artifact sha256 mismatch detection | Tested | R2-001 test: tampered file returns "Integrity check failed" |
| Session cleanup via DELETE | Untested | Handler implemented; no test coverage |
| Origin rejection via live HTTP | Untested | isAllowedOrigin() unit tested; no HTTP-layer integration test |
| Host rejection via live HTTP | Untested | isAllowedHost() unit tested; no HTTP-layer integration test |
| Session exhaustion (MAX_SESSIONS) | Untested | Code verified; no stress test |
| Database recovery after crash | Untested | WAL mode provides crash safety; not explicitly tested |
| Budget enforcement | Untested | Validation tested; runtime enforcement not implemented |
| Artifact cleanup | Untested | No cleanup mechanism implemented |
| Double execution via concurrent tool calls | Tested | CAS test: concurrent execute() on same task fires runner once |
