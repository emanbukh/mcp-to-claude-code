#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PID_FILE="$PROJECT_DIR/runtime/server.pid"
if [ ! -f "$PID_FILE" ]; then echo "No PID file found. Server may not be running."; exit 0; fi
PID=$(cat "$PID_FILE")
if kill -0 "$PID" 2>/dev/null; then echo "Stopping server (PID: $PID)..."; kill "$PID"; rm -f "$PID_FILE"; echo "Server stopped."
else echo "Process $PID not running. Cleaning up PID file."; rm -f "$PID_FILE"; fi
