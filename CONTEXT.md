# MCP-to-Claude-Code — Context

## Purpose
An MCP server that enables ChatGPT to interact with Claude Code and Hermes through a structured, persistent communication bridge.

## Architecture
- **MCP Server**: TypeScript, Express, Streamable HTTP transport on port 3000
- **Persistence**: SQLite (better-sqlite3) with WAL mode
- **Task Execution**: Async runner with mock, claude, hermes, script modes
- **Validation**: Zod schemas for all request/response boundaries

## Key Paths
- Project: /Users/eb/Projects/mcp-to-claude-code
- Claude Code: /Users/eb/.local/bin/claude (v2.1.92)
- Hermes: /Users/eb/.local/bin/hermes (deepseek-v4-flash)
- Runtime data: ./runtime/

## Current State
- Phase: P2-C — Production Acceptance COMPLETE (2026-11-28); live execution pending owner approval
- Port: 3000 (configurable via MCP_PORT)
- Execution modes: mock, claude (MCP-accessible); hermes (delegation-only); script (rejected before creation, deferred)
- Tests: 185 passing; 20 test files; 0 failures; $0 cost
- MCP Tools: 8 (claude_health, claude_task, claude_status, claude_result, claude_cancel, claude_logs, claude_files, claude_progress)
- P1 findings F-001–F-008 corrected (R2)
- R2 findings R2-001–R2-006 corrected (R3)
- P2 findings R3-001–R3-004 corrected: project auth boundary, subprocess isolation, fingerprint idempotency, protocol persistence
- P2-B: ClaudeAdapter, HermesAdapter, SubprocessRunner, adapter wiring, CLAUDE.md, Hermes profile proposal
- P2-R2 findings P2-F01–P2-F07 corrected: bearer token auth, live execution gate, delegation manager, strict output validation, workspace isolation, full contract prompt, spawn error handling, progress events
- P2-R3 findings R2-F01–R2-F07 corrected: delegation wiring in index.ts, internal REST endpoints, startup auth enforcement, Hermes profile check, production E2E tests, output validation hardening, claude_progress tool, parent RUNNING guard, stored trace_id, max 5 children, cancellation propagation
- P2-R4 findings P2-R4-P1–P2-R4-P6 corrected: separate parent/child scheduling pools (deadlock fix), Hermes --in workspace enforcement tested in delegation context, production HTTP integration test via real Express+MCP, task-scoped delegation tokens (dtkn_*) with expiry and parent validation, orphan child cancellation on startup reconciliation, delegation lifecycle events verified in production E2E
- P2-C production acceptance: src/index.js started as real child process with synthetic executables; synthetic Claude calls /internal/delegate with dtkn_* token; synthetic Hermes returns wrong data first then correct data; word_count=42 confirmed; delegation token no-shared-bypass verified
- Protocol: version 1.0 enforced; unsupported versions rejected
- DelegationManager: parent-child tracking, MAX_DELEGATION_DEPTH=1, MAX_CHILDREN_PER_PARENT=5, progress event stream, cost summary aggregation, parent RUNNING guard, stored trace_id, task-scoped delegation tokens (dtkn_*)
- Scheduling: TaskRunner uses separate activeParents/activeChildren counters (maxParents=1, maxChildren=1); no cross-tier deadlock
- Live execution: gated behind LIVE_EXECUTION_ENABLED=true + MCP_AUTH_TOKEN (required together)
- Internal delegation API: /internal/delegate, /internal/task/:taskId, /internal/task/:taskId/cancel (bearer-token protected)
- Known limitations: live runners not tested with real binaries; Hermes profile not created (requires owner approval); no remote connectivity; no mission tools; delegation tokens in-memory only
- Next phase: P3 — Mission Tools (pending owner approval for live execution)
