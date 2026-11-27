#!/bin/bash
cat << 'EOF'
{"type":"result","subtype":"success","is_error":false,"duration_ms":1200,"num_turns":1,"result":"Mock Claude result for testing","stop_reason":"end_turn","session_id":"mock-session-001","total_cost_usd":0.001,"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":50},"modelUsage":{"claude-haiku-4-5-20251001":{"inputTokens":100,"outputTokens":50,"costUSD":0.001}},"permission_denials":[],"terminal_reason":"completed","fast_mode_state":"off","uuid":"mock-uuid"}
EOF
