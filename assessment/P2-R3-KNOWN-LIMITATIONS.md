# P2-R3 Known Limitations

**Phase:** P2-R3 — Production Delegation + E2E Validation  
**Date:** 2026-11-27  
**Status:** COMPLETE (live test pending owner approval)

---

## 1. Live Execution Disabled by Default

`ClaudeAdapter` and `HermesAdapter` are fully implemented and tested against mock runners. Actual execution via the real `claude` binary or `hermes` binary requires `LIVE_EXECUTION_ENABLED=true` and `MCP_AUTH_TOKEN` to be set at server startup.

**Impact:** claude and hermes execution modes return `isError: true` without these flags.  
**Resolution:** Set `LIVE_EXECUTION_ENABLED=true` and `MCP_AUTH_TOKEN` before the live test. See `docs/P2-LIVE-TEST-PLAN.md`.

---

## 2. No Paid Model Calls Executed

All 166 tests run against mock runners. No real API tokens have been consumed. The P2-C live test has not been executed.

**Impact:** Actual JSON output format, exit codes, streaming behavior, and cost from real Claude/Hermes invocations are unvalidated.  
**Resolution:** Execute P2-C live test after owner approval.

---

## 3. Hermes iucos-executor Profile Not Created

`config/hermes-iucos-profile.yaml` is a proposal only. The active Hermes profile named `iucos-executor` does not yet exist. Hermes tasks will fail with `"Required Hermes profile 'iucos-executor' not found"` until the profile is created.

**Impact:** Hermes persona, model selection, and formatting settings for IUCos are not enforced.  
**Resolution:** Requires owner to execute `hermes profile create` using the proposed YAML. Deferred pending P2-C approval (DECISION-003).

---

## 4. No Remote Connectivity

The MCP server binds exclusively to `127.0.0.1`. ChatGPT cannot reach the server remotely.

**Impact:** Cross-machine or cloud deployments are not supported.  
**Resolution:** Deferred to P4 with explicit owner authorization (HTTPS/TLS, client authentication).

---

## 5. No Mission Tools

No `mission_*` MCP tools are implemented. The current tool set covers task lifecycle and progress only.

**Impact:** Mission-level orchestration is unavailable.  
**Resolution:** Deferred to P3.

---

## 6. Delegation Tested with Mocks Only

`DelegationManager` and the full delegation chain (parent Claude -> child Hermes) are tested using mock runners that return synthetic results instantly. The real Claude-Hermes interaction has not been executed.

**Impact:** Real latency, actual token usage, and behavioral edge cases in live Claude-Hermes collaboration are unknown.  
**Resolution:** Execute P2-C live test which exercises the real chain.

---

## 7. No Rate Limiting

No rate limiting is applied to the `/mcp` endpoint or internal delegation endpoints. Session count is capped at 100 (R2-004), but per-session request rate is unlimited.

**Impact:** A local process could flood the MCP endpoint with task submissions.  
**Resolution:** Deferred to P3.

---

## 8. MAX_DELEGATION_DEPTH = 1 and MAX_CHILDREN_PER_PARENT = 5 Hardcoded

Both limits are compile-time constants in `src/delegation.ts`. They cannot be changed without editing and rebuilding the source.

**Impact:** Multi-level delegation chains and large fan-out patterns are not supported.  
**Resolution:** Can be promoted to config parameters in P3 once the base delegation chain is validated in live tests.

---

## 9. claude_progress Does Not Support Streaming

`claude_progress` returns a point-in-time snapshot of the task tree. There is no mechanism to push intermediate events to the MCP client during execution.

**Impact:** Long-running tasks appear opaque between polls. Callers must poll `claude_progress` repeatedly.  
**Resolution:** Streaming events via SSE/MCP notifications deferred to P4.

---

## 10. Artifact Cleanup Not Automated

Artifacts registered in the `artifacts` table persist until manually deleted. No TTL, garbage collection, or cleanup policy is implemented.

**Impact:** Disk usage grows unboundedly over time for long-running deployments.  
**Resolution:** Deferred. Manual cleanup via SQLite and filesystem for now.

---

## 11. Internal Delegation Endpoints Not Path-Restricted

`/internal/delegate`, `/internal/task/:taskId`, and `/internal/task/:taskId/cancel` are protected by bearer token authentication but are accessible from any process on localhost that knows the token.

**Impact:** Any localhost process with the token can invoke delegation operations.  
**Resolution:** Acceptable for local-only deployment. Deferred to P4 for remote deployment scenarios.

---

## 12. Direct Hermes Execution Blocked via MCP

Hermes execution mode is only available through the DelegationManager (invoked by Claude). Direct `execution_mode: "hermes"` via the `claude_task` MCP tool returns an error. This is a deliberate design choice to ensure all Hermes work is orchestrated by Claude.

**Impact:** External callers cannot directly submit Hermes tasks via MCP.  
**Resolution:** By design. If direct Hermes access is needed, it can be enabled via a config flag in a future phase.
