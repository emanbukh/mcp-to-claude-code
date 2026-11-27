# P1-R2 — Known Limitations and Unresolved Blockers

Phase: P1-R2 (Corrective Action — Complete)

---

## Limitations

### Execution Modes (Mock Only)

- Only `mock` execution mode is active
- `claude` runner (Claude Code via `claude -p --output-format json`) — not implemented, deferred to P2
- `hermes` runner (Hermes via `hermes chat -q --oneshot --format stream-json`) — not implemented, deferred to P2
- `script` runner (deterministic operations) — not implemented, deferred to P2
- All 62 tests use mock runner; no live execution has been validated

### No Live Runners

No actual Claude Code or Hermes invocations have been made as part of this phase. The runner interface (`ExecutionRunner`) is defined and the mock runner implements it, but connecting live runners requires:
- Owner approval for a dedicated IUCos Hermes profile
- Authorization for non-mock test invocations (which incur cost)
- Validation of structured output parsing from both CLIs

### No Remote Connectivity

The server binds exclusively to `127.0.0.1`. Remote access is deferred to P4 per the project specification. No HTTPS, no authentication tokens, no external firewall rules.

### No Mission Tools

The following tools specified in the protocol are not implemented:
- `mission_create`, `mission_status`, `mission_result`
- `claude_sessions`, `claude_session_resume`
- `claude_review`
- `system_capabilities`
- `repository_tree`, `repository_read`
- `knowledge_search`, `knowledge_read`, `knowledge_coverage`

### Budget Enforcement Is Validation-Only

`budget_usd` is validated at schema level (range: 0–100 USD) and stored per task. However:
- No runtime enforcement exists — no live provider to stop against
- No aggregation across tasks within a project or mission
- Mock runner always reports `cost_usd: 0`
- Real budget enforcement requires live runner integration in P2

### Artifact Registration Is Per-Task; Cleanup Is Not Automated

- Artifacts must be explicitly registered via `TaskStore.registerArtifact()` by the runner
- There is no automated cleanup of registered artifacts when tasks expire, are deleted, or are superseded
- Orphaned artifact files and their registry entries persist until manual removal
- No retention policy or garbage collection is implemented

### Background Timeout Sweeper Not Running

`TaskStore.getTimedOutTasks()` is implemented and can detect tasks that exceeded their timeout while the server was not monitoring them (e.g., due to a previous crash). However, no background sweeper process runs periodically to call it. Timeout enforcement only fires via `AbortController` in active `_runTask()` invocations.

### MCP Authentication Not Implemented

- No bearer token or OAuth authentication for MCP sessions
- localhost binding (`127.0.0.1`) plus origin validation are the only transport-layer protections
- Any process on the same machine can connect to the MCP endpoint
- Authentication deferred to P2 per the project specification

### Session TTL Not Implemented

MCP sessions persist in the `transports` Map until the client sends `DELETE /mcp` or the server restarts. There is no idle timeout, maximum session age, or maximum concurrent sessions limit.

### No Rate Limiting

No per-client, per-project, or global rate limiting on any endpoint.

### MCP Protocol Version

SDK v1.32.x supports protocol versions up to `2025-11-25`. The specification referenced `2026-07-28` Streamable HTTP; the SDK does not support this version. The session-based transport used (DECISION-010) is compatible with the current SDK.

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

---

## Deviations from P1-R2 Acceptance Criteria

None. All 8 findings corrected, 62 tests pass.

---

## Test Coverage Gaps

| Area | Status | Notes |
|------|--------|-------|
| Mock task execution | Tested | Unit + integration (InMemoryTransport) |
| Claude execution | Untested | Runner not implemented (P2) |
| Hermes execution | Untested | Runner not implemented (P2) |
| Script execution | Untested | Runner not implemented (P2) |
| Task timeout enforcement | Tested | INTERRUPTED status verified |
| Background timeout sweeper | Untested | Not implemented |
| Concurrent task queuing | Tested | FIFO drain verified with 5-task test |
| HTTP transport under load | Untested | Single-client E2E only |
| Artifact file read (live) | Untested | Artifact registration tested; actual file read via claude_files not tested end-to-end |
| Session cleanup via DELETE | Untested | Handler implemented; no test coverage |
| Origin rejection via HTTP | Untested | isAllowedOrigin() unit tested; no HTTP-layer integration test |
| Database recovery after crash | Untested | WAL mode provides crash safety; not explicitly tested |
| Budget enforcement | Untested | Validation tested; runtime enforcement not implemented |
| Artifact cleanup | Untested | No cleanup mechanism implemented |
