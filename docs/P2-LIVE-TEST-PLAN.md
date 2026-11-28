# P2-C — Controlled Live Test Plan

## Status: READY FOR OWNER APPROVAL

## Synthetic Verification Complete (2026-11-28)
- Production process-level E2E: `src/index.js` as child process, synthetic executables, full delegation chain
- Incorrect→correction flow verified with actual parsed data values
- 190 tests pass, $0 cost

## Owner Approval Required

Before live execution, the owner must explicitly approve:

1. **Create Hermes profile** `iucos-executor`:
   ```bash
   hermes profile create iucos-executor \
     --no-credentials --no-skills \
     --description "IUCos execution agent — restricted MCP task delegation"
   # Then apply config:
   cp config/hermes-iucos-profile.yaml ~/.hermes/profiles/iucos-executor/config.yaml
   ```

2. **Authorize budget**: $0.50 USD maximum for one test mission

3. **Set environment**:
   ```bash
   export MCP_AUTH_TOKEN="<chosen-secret>"
   export LIVE_EXECUTION_ENABLED=true
   ```

## Test Documents

Three synthetic files in `runtime/test-workspace/`:
- `doc1.txt`: 9 words — "The ASP framework defines 62 capabilities across 5 domains."
- `doc2.txt`: 7 words — "Architecture Decision Record 001: Use event-driven messaging."
- `doc3.txt`: 7 words — "Process P-001: Requirements gathering involves 4 steps."
- **Total: 23 words** (deterministic verification target)

## Test Task
```json
{
  "project_id": "iucos",
  "objective": "Extract structured metadata from 3 test documents",
  "instructions": "Read each .txt file in the workspace. For each file, extract: filename, word count, key entities, one-sentence summary. Return results as a JSON array.",
  "execution_mode": "claude",
  "timeout": 120,
  "budget_usd": 0.50,
  "risk_classification": "low"
}
```

## Expected Chain
1. MCP server receives task → SQLite → Claude adapter spawns `claude -p`
2. Claude Code reads CLAUDE.md → delegates extraction to Hermes via `/internal/delegate`
3. Hermes (`hermes -p iucos-executor chat --oneshot --format stream-json --in <workspace>`)
4. Hermes reads files → extracts metadata → returns stream-json with end event
5. Claude Code retrieves child result → validates word counts against source
6. Claude Code returns consolidated verified result
7. MCP stores with separate Claude/Hermes usage → retrievable via claude_progress

## Proposed Limits
| Parameter | Value | Enforcement |
|-----------|-------|-------------|
| Budget | $0.50 | `--max-budget-usd 0.50` (Claude CLI estimated cost cap, NOT provider billing) |
| Claude max turns | 10 | `--max-turns 10` |
| Hermes max turns | 30 | `--max-turns 30` |
| Hermes run budget | 60s | `--run-budget 60` (wall-clock, NOT cost) |
| Parent timeout | 120s | AbortController + SIGTERM→SIGKILL |
| Active parents | 1 | TaskRunner.maxParents |
| Active children | 1 | TaskRunner.maxChildren |

## Budget Disclosure
- `--max-budget-usd` is Claude Code's **client-side cost estimate**, not actual provider billing
- `--run-budget` is Hermes's **wall-clock time limit**, not a spending cap
- **No hard aggregate spending cap** is enforceable across both Claude and Hermes
- Expected actual cost: ~$0.05-0.15 based on haiku + deepseek-v4-flash pricing
- If cost tracking shows >$0.30, execution should be stopped manually

## Validation Criteria
- [ ] Task reaches EXECUTION_COMPLETED
- [ ] Result contains structured data for all 3 files
- [ ] Word counts are correct: doc1=9, doc2=7, doc3=7, total=23
- [ ] Usage reports show Claude and Hermes costs separately
- [ ] No credentials in result or logs
- [ ] Total reported cost under $0.50
- [ ] Delegation tokens used (not shared bearer)
- [ ] Parent-child trace IDs match

## Workspace Limitation
The `--in` flag sets Hermes's working directory but does NOT provide filesystem isolation. The Hermes process can access files outside this directory. True isolation would require containerization. This limitation is documented and accepted for the controlled test.

## After Test
Live execution will be disabled unless the owner explicitly authorizes continued operation:
```bash
unset LIVE_EXECUTION_ENABLED
# or
export LIVE_EXECUTION_ENABLED=false
```
