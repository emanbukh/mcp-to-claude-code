# P2-R4 Known Limitations

**Phase:** P2-R4 — Scheduling Isolation, Delegation Tokens, Orphan Cancellation, Production HTTP  
**Date:** 2026-11-28  
**Status:** COMPLETE (live test pending owner approval)

---

## 1. Live Execution Disabled by Default

`ClaudeAdapter` and `HermesAdapter` are fully implemented and tested against mock runners. Actual execution via the real `claude` or `hermes` binary requires `LIVE_EXECUTION_ENABLED=true` and `MCP_AUTH_TOKEN` at server startup.

**Impact:** claude and hermes execution modes return `isError: true` without these flags.  
**Resolution:** Set `LIVE_EXECUTION_ENABLED=true` and `MCP_AUTH_TOKEN` before the live test. See `docs/P2-LIVE-TEST-PLAN.md`.

---

## 2. Hermes iucos-executor Profile Not Created

`config/hermes-iucos-profile.yaml` is a proposal only. The active Hermes profile named `iucos-executor` does not exist. Hermes tasks will fail with `"Required Hermes profile 'iucos-executor' not found"` until the profile is created.

**Impact:** Hermes persona, model selection, and formatting settings for IUCos are not enforced.  
**Resolution:** Requires owner to execute `hermes profile create` using the proposed YAML. Deferred pending P2-C approval.

---

## 3. Delegation Tokens In-Memory Only

`dtkn_*` delegation tokens are stored in a `Map` in the `DelegationManager` instance. They do not survive server restart.

**Impact:** Any in-flight delegation that spans a server restart loses its token; the subprocess cannot re-authenticate its delegation call.  
**Resolution:** Acceptable for single-process, single-restart scenarios. Persistent token storage can be added to SQLite in P3 if needed.

---

## 4. Delegation Tokens Not Yet Wired Into `/internal/delegate`

`createDelegationToken()` and `validateDelegationToken()` are implemented and tested in isolation. The `/internal/delegate` endpoint still uses the global bearer token for authentication, not a task-scoped delegation token.

**Impact:** The token scoping improvement exists in the API but is not enforced on the HTTP path yet.  
**Resolution:** Wire `validateDelegationToken()` into the `/internal/delegate` handler in the next iteration.

---

## 5. No Rate Limiting

No rate limiting is applied to the `/mcp` endpoint or internal delegation endpoints. Session count is capped at 100 (R2-004), but per-session request rate is unlimited.

**Impact:** A local process could flood the MCP endpoint with task submissions.  
**Resolution:** Deferred to P3.

---

## 6. No Remote Connectivity

The MCP server binds exclusively to `127.0.0.1`. ChatGPT cannot reach the server remotely.

**Impact:** Cross-machine or cloud deployments are not supported.  
**Resolution:** Deferred to P4 with explicit owner authorization (HTTPS/TLS, client authentication).

---

## 7. No Mission Tools

No `mission_*` MCP tools are implemented. The current tool set covers task lifecycle and progress only.

**Impact:** Mission-level orchestration is unavailable.  
**Resolution:** Deferred to P3.

---

## 8. Hardcoded Concurrency Limits

`maxParents=1` and `maxChildren=1` are constructor arguments to `TaskRunner`, set in `index.ts`. They are not runtime-configurable via environment variables.

**Impact:** Increasing throughput requires a code change and rebuild.  
**Resolution:** Can be promoted to config parameters in P3 once the base delegation chain is validated in live tests.

---

## 9. Orphan Cancellation Covers QUEUED Only

`reconcileOnStartup()` cancels orphaned QUEUED children. CREATED or VALIDATED children whose parent is in a terminal failure state are re-queued rather than cancelled (they will then be caught by the QUEUED check in the same pass).

**Impact:** Minimal; the QUEUED check catches them immediately after re-queuing in the same reconciliation run.  
**Resolution:** No action needed; the multi-pass logic handles this correctly.

---

## 10. claude_progress Does Not Support Streaming

`claude_progress` returns a point-in-time snapshot. There is no mechanism to push intermediate events to the MCP client during execution.

**Impact:** Long-running tasks appear opaque between polls.  
**Resolution:** Streaming events via SSE/MCP notifications deferred to P4.
