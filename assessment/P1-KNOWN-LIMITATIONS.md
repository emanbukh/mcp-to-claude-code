# P1 — Known Limitations and Unresolved Blockers

## Limitations

### Execution Modes
- Only `mock` execution mode is active
- `claude` runner (Claude Code via `claude -p`) — not implemented, deferred to P2
- `hermes` runner (Hermes via `hermes chat -q --oneshot`) — not implemented, deferred to P2
- `script` runner (deterministic operations) — not implemented, deferred to P2

### MCP Protocol Version
- SDK v1.32.x supports protocol versions up to 2025-11-25
- Spec called for 2026-07-28 Streamable HTTP; SDK does not support this version yet
- Session-based transport used instead of stateless (DECISION-010)

### Tools Not Yet Implemented
- `mission_create`, `mission_status`, `mission_result` — deferred beyond P1 scope
- `claude_sessions`, `claude_session_resume` — deferred
- `claude_review` — deferred
- `system_capabilities` — deferred
- `repository_tree`, `repository_read` — deferred
- `knowledge_search`, `knowledge_read`, `knowledge_coverage` — deferred

### Persistence
- Task timeout detection (`getTimedOutTasks()`) is implemented in the store but no background sweeper runs
- No automatic cleanup of old sessions or completed tasks
- No database backup mechanism

### Security
- No MCP-level authentication (bearer token or OAuth) — localhost only
- No rate limiting
- No project-level authorization scopes
- No execution lease management

### Concurrency
- Fixed at 1 concurrent task; queuing implemented but not stress-tested
- No horizontal scaling

### Cost Tracking
- Usage fields stored per task but only populated by runners
- Mock runner reports zero cost
- No mission-level budget aggregation
- No automatic budget enforcement across tasks

### ASP Repository
- Not available locally — located in owner's Google Drive
- Not a P1 blocker; using synthetic test data
- Google Drive access strategy not yet determined

## Unresolved Blockers

### Requires Owner Approval (Before P2)
1. **Create IUCos Hermes profile** — dedicated isolated profile for execution
2. **Authorize live execution tests** — non-mock Claude/Hermes invocations incur cost
3. **Confirm Google Drive access strategy** — for ASP repository synchronization

### Technical Investigation Needed (P2)
1. Hermes `--format stream-json` output parsing — exact event structure
2. Claude Code `--output-format json` response field mapping to task result schema
3. Artifact retrieval from Hermes working directories
4. Session reuse vs. fresh sessions for cost optimization

## Deviations from P1 Acceptance Criteria

None. All 11 acceptance criteria met as stated.

## Test Coverage Gaps

| Area | Status | Notes |
|------|--------|-------|
| Mock task execution | Tested | Unit + integration + HTTP E2E |
| Claude execution | Untested | Runner not implemented (P2) |
| Hermes execution | Untested | Runner not implemented (P2) |
| Script execution | Untested | Runner not implemented (P2) |
| Task timeout enforcement | Tested | Via AbortController in mock runner |
| Background timeout sweeper | Untested | Not implemented |
| Concurrent task queuing | Partially tested | Concurrency limit enforced; no load test |
| HTTP transport under load | Untested | Single-client E2E only |
| Session cleanup | Untested | No explicit session TTL |
| Database recovery after crash | Untested | WAL mode provides crash safety; not explicitly tested |
