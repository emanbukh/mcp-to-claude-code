# P2 Implementation Report — MCP-to-Claude-Code

**Phase:** P2 — Authorization + Integration  
**Status:** COMPLETE (pending P2-C live test approval)  
**Date:** 2026-11-27  
**Author:** eb / Claude Code  

---

## Executive Summary

Phase P2 delivered full project authorization enforcement, subprocess-based execution infrastructure for Claude Code and Hermes, request fingerprint idempotency, and protocol version persistence. 115 tests pass across 15 test files with zero failures and zero paid model calls ($0 cost).

P2-C (live test) is prepared but requires owner approval before execution.

---

## P2-A: Targeted Findings Addressed

### R3-001 — Project Authorization Boundary

**Finding:** The `claude_task`, `claude_status`, `claude_result`, `claude_cancel`, `claude_logs`, and `claude_files` tools accepted any `project_id` without verifying it existed in a registered project registry. Any caller could query tasks or submit work under arbitrary project identifiers.

**Correction:** `ProjectAuth` class added (`src/auth.ts`). Backed by a `projects` SQLite table with `project_id`, `name`, `owner`, `created_at`, `active` columns. `isAuthorized(projectId)` checks active registration. All six tools now call `auth.isAuthorized()` at the boundary and return `isError: true` immediately if the project is not registered. `validateTaskProject()` enforces that the requesting `project_id` matches the task's stored `project_id`.

**Tests added:**
- `ProjectAuth > rejects unregistered project`
- `ProjectAuth > allows registered project`
- `ProjectAuth > validates task-project match`
- `ProjectAuth > lists active projects`
- `ProjectAuth > rejects duplicate registration`
- `ProjectAuth > getProject returns undefined for missing project`
- `ProjectAuth > getProject returns registered project`
- `Integration: MCP Server > rejects task creation for unauthorized project`

### R3-002 — Subprocess Termination

**Finding:** The `TaskRunner` used `AbortController.abort()` as the sole termination mechanism. Live runners (Claude Code, Hermes) are external processes — they could not honor an in-process abort signal. No process group management existed.

**Correction:** `SubprocessRunner` class added (`src/subprocess-runner.ts`). Uses Node.js `spawn()` with `detached: true` to create a new process group. On abort or timeout: sends `SIGTERM` to the entire process group via `process.kill(-pid, 'SIGTERM')`. After configurable `killGrace` (default 3 s), sends `SIGKILL` to the group. Output is captured with configurable `maxOutput` limit (default 10 MB). Env is filtered — only `PATH`, `HOME`, `LANG`, `TMPDIR` are inherited; additional variables are passed explicitly.

**Tests added:**
- `SubprocessRunner > runs a simple command and captures output`
- `SubprocessRunner > captures stderr`
- `SubprocessRunner > enforces timeout with SIGTERM then SIGKILL`
- `SubprocessRunner > supports abort signal cancellation`
- `SubprocessRunner > confirms process is dead after termination`
- `SubprocessRunner > runs mock-claude.sh and parses JSON output`
- `SubprocessRunner > runs mock-hermes.sh and parses stream events`
- `SubprocessRunner > filters env to safe variables only`
- `SubprocessRunner > caps output at maxOutput bytes`

### R3-003 — Fingerprint Idempotency

**Finding:** Idempotency key collision detection used only `objective` as the conflict signal. Full request fields (instructions, constraints, budget_usd, timeout) could differ silently when the same key was reused, producing inconsistent task semantics.

**Correction:** `request_fingerprint` column added to `tasks` table (migration-safe ALTER). `TaskStore.createTask()` computes SHA-256 over the full canonical payload (objective, instructions, constraints, budget_usd, timeout, protocol_version serialized deterministically). On idempotency key reuse within a project, the stored fingerprint is compared; mismatch throws `Idempotency key conflict: payload has changed`. `protocol_version` column also added and persisted.

**Tests added:**
- `Request Fingerprint Idempotency > identical full requests with same key return same task`
- `Request Fingerprint Idempotency > different instructions with same key causes conflict error`
- `Request Fingerprint Idempotency > different budget with same key causes conflict error`
- `Request Fingerprint Idempotency > different constraints with same key causes conflict error`
- `Request Fingerprint Idempotency > different timeout with same key causes conflict error`
- `Request Fingerprint Idempotency > stores request_fingerprint and protocol_version on created tasks`

### R3-004 — Protocol Persistence

**Finding:** `protocol_version` was validated at intake but not persisted. Tasks recreated after restart lost protocol context.

**Correction:** `protocol_version` column persisted in `tasks` table alongside `request_fingerprint`. Restart reconciliation test extended to verify persistence.

**Tests added:**
- `Process restart reconciliation > protocol_version persists across DB close and reopen`

---

## P2-B: Implementation Deliverables

### Claude Adapter (`src/adapters/claude-adapter.ts`)

Wraps `SubprocessRunner` to invoke the Claude Code CLI. Builds args: `-p <instructions> --output-format json --no-session-persistence [--model] [--max-budget-usd] [--max-turns]`. Parses the JSON output blob: extracts `result`, `total_cost_usd`, `usage`, `session_id`, `stop_reason`. Handles: non-zero exit, JSON parse failure, `is_error: true`. All summaries pass through `redactSecrets()`.

**Tests:** `ClaudeAdapter > parses mock claude output`, `> handles non-zero exit code`, `> handles invalid JSON output`

### Hermes Adapter (`src/adapters/hermes-adapter.ts`)

Wraps `SubprocessRunner` to invoke the Hermes CLI with `chat -q <instructions> --oneshot --format stream-json [--model] [--max-turns] [--run-budget]`. Parses NDJSON stream: collects `text` events into `textParts[]`, reads `end` event for token usage and cost. Last `text` segment becomes the summary. Non-JSON lines are silently skipped.

**Tests:** `HermesAdapter > parses mock hermes stream-json output`, `> handles non-zero exit code`, `> handles partial output (no end event)`

### Adapter Wiring (`src/index.ts`, `src/tools/claude-task.tool.ts`)

`main()` constructs `ClaudeAdapter` and `HermesAdapter` with paths from config. Both are added to the runners `Map` alongside `mockRunner`. `claude_task` tool's `SUPPORTED_MODES` expanded to include `claude` and `hermes` — these modes now pass the pre-creation gate.

**Integration tests:**
- `Integration: MCP Server > accepts claude and hermes execution modes for task creation`
- `Integration: MCP Server > rejects script execution mode as unavailable`
- `Integration: MCP Server > MCP tool schemas include claude and hermes execution modes`

### CLAUDE.md (`config/CLAUDE.md`)

Claude Code operational profile defining: tool use policy (read file content and invoke shell commands only), no-action triggers (opening browser, writing credentials, modifying system files), result format (JSON output via `--output-format json`), and IUCos project context.

### Hermes Profile Proposal (`config/hermes-iucos-profile.yaml`)

Draft YAML profile for a dedicated IUCos Hermes persona: `model: deepseek-v4-flash`, role framing for structured extraction, output format `stream-json`. Not yet created as an active Hermes profile — requires owner approval (DECISION-003).

---

## P2-C: Live Test

**Status:** PREPARED — awaiting owner approval  
**Plan:** `docs/P2-LIVE-TEST-PLAN.md`  
**Chain:** MCP → Claude adapter → Claude Code CLI → (optional Hermes delegate) → JSON result → validation  
**Budget cap:** $0.50 (validation-only)  
**Risk:** LOW — synthetic workspace, no production data, no network  

---

## Test Counts

| Metric | P1-R3 | P2 |
|--------|-------|----|
| Total tests | 84 | 115 |
| Test files | 10 | 15 |
| Failures | 0 | 0 |
| New test files | — | auth.test.ts, fingerprint.test.ts, subprocess-runner.test.ts, claude-adapter.test.ts, hermes-adapter.test.ts |
| New tests | — | +31 |

---

## HTTP E2E: 12 Checks

The HTTP end-to-end smoke test (`/tmp/p2-http-e2e-output.txt`) validates: server startup, session creation, tool discovery (7 tools), task submission (mock mode), status polling, result retrieval, log retrieval, cancel, unauthorized project rejection, idempotency key deduplication, session teardown (DELETE /mcp), health endpoint. All 12 checks pass.

---

## Cost

| Item | Value |
|------|-------|
| Paid model calls | 0 |
| Total cost | $0.00 |
| Mock runner calls | ~115 (test suite) |
| Live Claude/Hermes calls | 0 (P2-C not yet approved) |

---

## Known Limitations

1. **Live runners not tested with real binaries.** Claude adapter and Hermes adapter are tested against mock shell scripts only. Real `claude` and `hermes` binaries are present on the system but no live call has been executed.
2. **Hermes profile not created.** `config/hermes-iucos-profile.yaml` is a proposal only. The active Hermes profile must be created by the owner.
3. **No remote connectivity.** Server binds to 127.0.0.1 only. Remote access deferred to P4.
4. **No mission tools.** No `mission_*` tools implemented. Deferred to P3.
5. **Budget enforcement is validation-only.** `budget_usd` is validated (0–100 USD) and stored; no live provider enforces it.
6. **MCP authentication deferred.** No bearer token or OAuth on the MCP endpoint. Localhost binding is the sole transport-layer protection.
7. **No rate limiting.** Deferred to P2+.

---

## Blockers

| Blocker | Owner | Action |
|---------|-------|--------|
| P2-C live test approval | eb | Approve test execution and Hermes profile creation |
| Hermes profile creation | eb | Execute `hermes profile create iucos ...` after approval |
