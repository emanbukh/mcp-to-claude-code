# P2-C — Controlled Live Test Plan

## Status: DELEGATION CHAIN VERIFIED WITH SYNTHETIC EXECUTABLES — Live execution awaiting owner approval

## Production Acceptance (2026-11-28)
Delegation chain verified end-to-end using `tests/integration/production-process.test.ts`:
- `src/index.js` started as actual OS child process
- Synthetic Claude (`scripts/mock-claude-delegating.sh`) calls real `/internal/delegate` endpoint with `dtkn_*` token
- Synthetic Hermes (`scripts/mock-hermes-extraction.sh`) returns wrong data first (rejected), correct data second
- Final result `word_count=42` confirmed
- No shared secret bypass: delegation token is the only accepted credential for `/internal/delegate`
- 185/185 tests pass. Build clean. $0 cost.

### Updated Live Test Prerequisites
- [ ] Owner approves Hermes profile creation (`iucos-executor`)
- [ ] Owner approves budget ($0.50 max)
- [ ] `LIVE_EXECUTION_ENABLED=true` set (required — claude/hermes modes blocked by default)
- [ ] `MCP_AUTH_TOKEN=<secret>` set (required — startup fails without token when live execution enabled)
- [ ] iucos-executor Hermes profile registered at `~/.hermes/profiles/iucos-executor.yaml`
- [ ] Test workspace created at `runtime/test-workspace/` with 3 small .txt files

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
- [ ] `MCP_AUTH_TOKEN=<secret>` set (required — startup fails if live execution enabled without token)

## P2-R4 Additions

### Delegation Tokens Required
Claude Code subprocesses will receive a task-scoped `dtkn_*` delegation token in their system prompt once token wiring to `/internal/delegate` is complete (P2-R4-P4 follow-up). Until then, the global `MCP_AUTH_TOKEN` is used.

### Separate Scheduling Prevents Deadlock
The server now uses `maxParents=1 maxChildren=1` separate scheduling pools. Claude parent and Hermes child tasks can run concurrently without deadlock. No special configuration needed.

### Orphan Cleanup on Restart
If the server is restarted mid-test, any QUEUED Hermes child tasks whose parent was INTERRUPTED will be cancelled automatically on startup reconciliation rather than re-dispatched.
