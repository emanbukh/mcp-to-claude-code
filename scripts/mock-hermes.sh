#!/bin/bash
echo '{"type":"start","session_id":"hermes-mock-001"}'
echo '{"type":"text","content":"Mock Hermes analysis result"}'
echo '{"type":"tool_use","name":"read_file","input":{"path":"test.txt"}}'
echo '{"type":"tool_result","content":"file contents here"}'
echo '{"type":"text","content":"Analysis complete. Found 3 items."}'
echo '{"type":"end","usage":{"input_tokens":200,"output_tokens":80,"total_tokens":280},"cost":0.0005,"duration_ms":2500}'
