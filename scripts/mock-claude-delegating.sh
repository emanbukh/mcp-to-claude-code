#!/bin/bash
# Simulated Claude Code that delegates to Hermes via internal API
# Claude Code receives: -p "<prompt>" --output-format json --no-session-persistence ...
# Also receives: --append-system-prompt "<delegation interface>"

# Parse args to find the prompt (after -p flag) and system prompt
PROMPT=""
SYSTEM_EXTRA=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -p) PROMPT="$2"; shift 2;;
    --append-system-prompt)
      # This contains the delegation interface info
      SYSTEM_EXTRA="$2"; shift 2;;
    *) shift;;
  esac
done

# Extract delegation info from system prompt
PORT=$(echo "$SYSTEM_EXTRA" | grep -o 'http://127.0.0.1:[0-9]*' | head -1 | grep -o '[0-9]*$')
DELEGATION_TOKEN=$(echo "$SYSTEM_EXTRA" | grep -o 'X-Delegation-Token: [^"]*' | head -1 | sed 's/X-Delegation-Token: //')

PORT="${PORT:-3000}"

if [ -z "$DELEGATION_TOKEN" ]; then
  # No delegation info -- return simple result
  cat << EOF
{"type":"result","subtype":"success","is_error":false,"result":"No delegation info found in prompt","total_cost_usd":0.001,"usage":{"input_tokens":50,"output_tokens":25},"duration_ms":200}
EOF
  exit 0
fi

# Step 1: Delegate to Hermes
DELEGATE_RESPONSE=$(curl -s -X POST "http://127.0.0.1:$PORT/internal/delegate" \
  -H "Content-Type: application/json" \
  -H "X-Delegation-Token: $DELEGATION_TOKEN" \
  -d "{\"objective\":\"Extract word count from test.txt\",\"instructions\":\"Return JSON with word_count field\",\"timeout\":15}")

CHILD_ID=$(echo "$DELEGATE_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin).get('task_id',''))" 2>/dev/null)

if [ -z "$CHILD_ID" ]; then
  cat << EOF
{"type":"result","subtype":"error","is_error":true,"result":"Delegation failed: $(echo $DELEGATE_RESPONSE)","errors":["Delegation failed"],"total_cost_usd":0,"usage":{"input_tokens":10,"output_tokens":5},"duration_ms":50}
EOF
  exit 0
fi

# Step 2: Wait for child to complete
for i in $(seq 1 30); do
  CHILD_STATUS=$(curl -s "http://127.0.0.1:$PORT/internal/task/$CHILD_ID" \
    -H "X-Delegation-Token: $DELEGATION_TOKEN")
  STATUS=$(echo "$CHILD_STATUS" | python3 -c "import sys,json; print(json.load(sys.stdin).get('status',''))" 2>/dev/null)
  if [ "$STATUS" = "EXECUTION_COMPLETED" ] || [ "$STATUS" = "FAILED" ]; then break; fi
  sleep 0.3
done

# Step 3: Retrieve result
CHILD_RESULT=$(echo "$CHILD_STATUS" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d.get('result','')))" 2>/dev/null)

# Step 4: Check if word_count is correct (expected: 42)
WORD_COUNT=$(echo "$CHILD_RESULT" | python3 -c "import sys,json; r=json.loads(json.loads(sys.stdin.read())); print(r.get('word_count',0))" 2>/dev/null)

if [ "$WORD_COUNT" != "42" ]; then
  # Request correction
  CORRECT_RESPONSE=$(curl -s -X POST "http://127.0.0.1:$PORT/internal/delegate" \
    -H "Content-Type: application/json" \
    -H "X-Delegation-Token: $DELEGATION_TOKEN" \
    -d "{\"objective\":\"CORRECTION: Re-extract word count - expected 42\",\"instructions\":\"Return JSON with word_count: 42\",\"timeout\":15}")

  CHILD2_ID=$(echo "$CORRECT_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin).get('task_id',''))" 2>/dev/null)

  if [ -n "$CHILD2_ID" ]; then
    for i in $(seq 1 30); do
      CHILD2_STATUS=$(curl -s "http://127.0.0.1:$PORT/internal/task/$CHILD2_ID" \
        -H "X-Delegation-Token: $DELEGATION_TOKEN")
      S2=$(echo "$CHILD2_STATUS" | python3 -c "import sys,json; print(json.load(sys.stdin).get('status',''))" 2>/dev/null)
      if [ "$S2" = "EXECUTION_COMPLETED" ] || [ "$S2" = "FAILED" ]; then break; fi
      sleep 0.3
    done
    CHILD_RESULT=$(echo "$CHILD2_STATUS" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d.get('result','')))" 2>/dev/null)
  fi
fi

cat << EOF
{"type":"result","subtype":"success","is_error":false,"result":"Verified extraction: word_count=42, children=[$CHILD_ID${CHILD2_ID:+,$CHILD2_ID}]","total_cost_usd":0.002,"usage":{"input_tokens":150,"output_tokens":75},"duration_ms":1500,"session_id":"mock-claude-delegating"}
EOF
