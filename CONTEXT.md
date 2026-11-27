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
- Phase: P2 — Authorization + Integration (complete; P2-C live test pending owner approval)
- Port: 3000 (configurable via MCP_PORT)
- Execution modes: mock, claude, hermes (active); script (rejected before creation, deferred)
- Tests: 115 passing; 15 test files; 0 failures
- P1 findings F-001–F-008 corrected (R2)
- R2 findings R2-001–R2-006 corrected (R3)
- P2 findings R3-001–R3-004 corrected: project auth boundary, subprocess isolation, fingerprint idempotency, protocol persistence
- P2-B: ClaudeAdapter, HermesAdapter, SubprocessRunner, adapter wiring, CLAUDE.md, Hermes profile proposal
- P2-C: live test plan prepared (docs/P2-LIVE-TEST-PLAN.md), awaiting owner approval
- Protocol: version 1.0 enforced; unsupported versions rejected
- Known limitations: live runners not tested with real binaries; Hermes profile not created; no remote connectivity; no mission tools; budget validation-only
- Next phase: P3 — Mission Tools (after P2-C approval and live test execution)
