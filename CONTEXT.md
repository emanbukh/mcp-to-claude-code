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
- Phase: P1-R3 — Targeted Corrections (complete)
- Port: 3000 (configurable via MCP_PORT)
- Execution modes: mock (active), claude/hermes/script (rejected before creation, pending P2)
- Tests: 84 passing; 10 test files
- P1 findings F-001–F-008 corrected (R2)
- R2 findings R2-001–R2-006 corrected (R3): mandatory artifact auth, strict result validation, atomic claims, host validation, non-cooperative timeout, recovery consistency
- Protocol: version 1.0 enforced; unsupported versions rejected
- Next phase: P2 — Hermes Integration (requires owner approval)
