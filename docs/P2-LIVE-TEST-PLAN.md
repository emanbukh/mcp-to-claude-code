# P2-C — Controlled Live Test Plan

## Status: PREPARED — Awaiting Owner Approval

## Objective
Demonstrate: MCP → Claude Code → Hermes → DeepSeek V4 Flash → Validation → Structured Result

## Test Setup
Create synthetic workspace at `runtime/test-workspace/` with 3 small text files:
- `doc1.txt`: "The ASP framework defines 62 capabilities across 5 domains."
- `doc2.txt`: "Architecture Decision Record 001: Use event-driven messaging."
- `doc3.txt`: "Process P-001: Requirements gathering involves 4 steps."

## Test Task
```json
{
  "project_id": "iucos",
  "objective": "Extract structured metadata from 3 test documents",
  "instructions": "Read each .txt file. Extract: filename, word count, key entities, one-sentence summary. Return as JSON array.",
  "execution_mode": "claude",
  "timeout": 120,
  "budget_usd": 0.50,
  "risk_classification": "low"
}
```

## Expected Chain
1. MCP receives task → SQLite → Claude adapter
2. Claude Code delegates to Hermes for document reading
3. Hermes reads 3 files → extracts metadata → returns JSON
4. Claude Code validates against source → returns to MCP
5. MCP stores result with usage

## Budget
- Maximum: $0.50 USD
- Expected: ~$0.05-0.15 (haiku orchestration + DeepSeek extraction)

## Limits
- Timeout: 120s | Claude max turns: 10 | Hermes max turns: 30 | Hermes run budget: 60s

## Validation Criteria
- [ ] Task reaches EXECUTION_COMPLETED
- [ ] Result contains data for all 3 files
- [ ] Word counts accurate (deterministic)
- [ ] Usage shows Claude and Hermes costs separately
- [ ] No secrets in result or logs
- [ ] Total cost under $0.50

## Prerequisites
- [ ] Owner approves Hermes profile creation
- [ ] Owner approves budget ($0.50 max)
- [ ] iucos-executor Hermes profile created
- [ ] Test workspace created
- [ ] `LIVE_EXECUTION_ENABLED=true` set in server environment (required — claude/hermes modes are blocked by default)
- [ ] `MCP_AUTH_TOKEN=<secret>` set if deploying with token protection (optional for local test, required for any shared deployment)
