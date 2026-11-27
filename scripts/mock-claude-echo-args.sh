#!/bin/bash
# Echoes the first argument (the prompt) as the result field in Claude JSON format
# Used for testing that buildArgs constructs the full contract prompt
echo "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"$1\",\"total_cost_usd\":0.001,\"usage\":{\"input_tokens\":10,\"output_tokens\":5},\"duration_ms\":100}"
