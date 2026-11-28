#!/bin/bash
# Simulated Hermes that returns extraction results
# First call: wrong answer (word_count: 99). Second call: correct answer (word_count: 42).
# Uses a state file to track call count. HERMES_STATE_DIR controls where state is written.

STATE_DIR="${HERMES_STATE_DIR:-/tmp}"
STATE_FILE="$STATE_DIR/hermes-mock-state"
CALL_NUM=1
if [ -f "$STATE_FILE" ]; then
  CALL_NUM=$(cat "$STATE_FILE")
  CALL_NUM=$((CALL_NUM + 1))
fi
echo "$CALL_NUM" > "$STATE_FILE"

if [ "$CALL_NUM" -eq 1 ]; then
  # First call: intentionally wrong
  echo '{"type":"start","session_id":"hermes-mock-1"}'
  echo '{"type":"text","content":"Extracting word count..."}'
  echo '{"type":"text","content":"{\"word_count\": 99, \"source\": \"test.txt\"}"}'
  echo '{"type":"end","usage":{"input_tokens":100,"output_tokens":40},"cost":0.0003,"duration_ms":800}'
else
  # Second call: correct answer
  echo '{"type":"start","session_id":"hermes-mock-2"}'
  echo '{"type":"text","content":"Re-extracting with corrections..."}'
  echo '{"type":"text","content":"{\"word_count\": 42, \"source\": \"test.txt\"}"}'
  echo '{"type":"end","usage":{"input_tokens":120,"output_tokens":45},"cost":0.0004,"duration_ms":900}'
fi
