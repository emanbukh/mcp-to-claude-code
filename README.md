# MCP-to-Claude-Code

An MCP server that bridges ChatGPT to Claude Code orchestration with Hermes execution.

## Quick Start

```bash
# Install dependencies
npm install

# Build
npm run build

# Start the server
./scripts/start.sh

# Or run directly
node dist/index.js
```

The server listens on `http://127.0.0.1:3000/mcp` by default.

## Configuration

Copy `.env.example` to `.env` and adjust:

| Variable | Default | Description |
|----------|---------|-------------|
| `MCP_PORT` | 3000 | Server port |
| `CLAUDE_PATH` | /Users/eb/.local/bin/claude | Claude Code executable |
| `HERMES_PATH` | /Users/eb/.local/bin/hermes | Hermes executable |
| `RUNTIME_DIR` | ./runtime | Runtime data directory |
| `MAX_CONCURRENT` | 1 | Max concurrent task executions |
| `DEFAULT_TIMEOUT` | 300 | Default task timeout (seconds) |
| `LOG_LEVEL` | info | Log level |

## MCP Tools

| Tool | Description |
|------|-------------|
| `claude_health` | System health check (no paid model calls) |
| `claude_task` | Submit async task for execution |
| `claude_status` | Get task execution status |
| `claude_result` | Get full task results with artifacts and usage |
| `claude_cancel` | Cancel a running or queued task |
| `claude_logs` | Retrieve paginated execution logs |
| `claude_files` | List/read artifacts in runtime directory |
| `claude_progress` | Get task tree with children, events, transitions, cost |

## Testing

```bash
# Run all tests
npm test

# Run with verbose output
npx vitest run --reporter=verbose
```

## Project Structure

```
src/
  index.ts              # Entry point
  config.ts             # Environment configuration
  schemas.ts            # Zod validation schemas
  db.ts                 # SQLite setup
  task-store.ts         # Task CRUD
  task-runner.ts        # Async execution
  mock-runner.ts        # Mock runner for testing
  claude-health.ts      # Executable checks
  security.ts           # Path validation, secret redaction
  register-tools.ts     # Tool registration
  tools/                # Individual MCP tool handlers
tests/
  unit/                 # Unit tests
  integration/          # Integration tests
```

## Current Phase

P2-R3 — Production Delegation + E2E Validation. 8 MCP tools, 166 tests, mock + claude + hermes execution modes. Live execution gated behind `LIVE_EXECUTION_ENABLED=true` + `MCP_AUTH_TOKEN`.
