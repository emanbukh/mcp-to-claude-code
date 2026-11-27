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
- Phase: P1 — Local MCP Bridge
- Port: 3000 (configurable via MCP_PORT)
- Execution modes: mock (implemented), claude/hermes/script (pending P2+)
