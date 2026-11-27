#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"
if [ -f .env ]; then export $(grep -v '^#' .env | xargs); fi
PORT="${MCP_PORT:-3000}"
if lsof -i :"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "ERROR: Port $PORT is already in use"; exit 1; fi
echo "Starting MCP server on port $PORT..."
if [ ! -d dist ] || [ src/index.ts -nt dist/index.js ]; then echo "Building..."; npm run build; fi
mkdir -p runtime
node dist/index.js &
SERVER_PID=$!
echo "$SERVER_PID" > runtime/server.pid
echo "Server started (PID: $SERVER_PID)"
echo "MCP endpoint: http://127.0.0.1:$PORT/mcp"
