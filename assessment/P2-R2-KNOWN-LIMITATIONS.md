# P2-R2 Known Limitations

**Phase:** P2-R2 — Auth Lockdown + Delegation + Contract + Lifecycle  
**Date:** 2026-11-27  
**Status:** COMPLETE (live test pending owner approval)

---

## 1. Live Execution Disabled by Default

`ClaudeAdapter` and `HermesAdapter` are fully implemented and tested against mock shell scripts. Actual execution via the real `claude` binary or `hermes` binary requires `LIVE_EXECUTION_ENABLED=true` to be set at server startup.

**Impact:** claude and hermes execution modes return `isError: true` without this flag, even when the binaries are present on the system.  
**Resolution:** Set `LIVE_EXECUTION_ENABLED=true` and optionally `MCP_AUTH_TOKEN` before the live test. See `docs/P2-LIVE-TEST-PLAN.md`.

---

## 2. No Paid Model Calls Executed

All 155 tests run against mock runners. No real API tokens have been consumed. The P2-C live test has not been executed.

**Impact:** Actual JSON output format, exit codes, streaming behavior, and cost from real Claude/Hermes invocations are unvalidated.  
**Resolution:** Execute P2-C live test after owner approval.

---

## 3. Hermes iucos Profile Not Created

`config/hermes-iucos-profile.yaml` is a proposal only. The active Hermes profile named `iucos-executor` does not yet exist. Hermes tasks will use the default Hermes profile until the dedicated profile is created.

**Impact:** Hermes persona, model selection, and formatting settings for IUCos are not enforced.  
**Resolution:** Requires owner to execute `hermes profile create` using the proposed YAML. Deferred pending P2-C approval (DECISION-003).

---

## 4. No Remote Connectivity

The MCP server binds exclusively to `127.0.0.1`. ChatGPT cannot reach the server remotely — it must connect from the same machine or via a local tunnel.

**Impact:** Cross-machine or cloud deployments are not supported.  
**Resolution:** Deferred to P4 with explicit owner authorization (HTTPS/TLS, client authentication).

---

## 5. No Mission Tools

No `mission_*` MCP tools are implemented. The current tool set covers task lifecycle only.

**Impact:** Mission-level orchestration is unavailable.  
**Resolution:** Deferred to P3.

---

## 6. Delegation Tested with Mocks Only

`DelegationManager` and the full collaboration chain (parent Claude → child Hermes) are tested using mock runners that return synthetic results instantly. The real Claude↔Hermes interaction — where Claude Code uses an MCP tool to invoke Hermes, waits for a stream-json response, and validates the result — has not been executed.

**Impact:** Real latency, actual token usage, and behavioral edge cases in live Claude-Hermes collaboration are unknown.  
**Resolution:** Execute P2-C live test which exercises the real chain. Progress events and cost aggregation are instrumented and ready.

---

## 7. No Rate Limiting

No rate limiting is applied to the `/mcp` endpoint. Session count is capped at 100 (R2-004), but per-session request rate is unlimited.

**Impact:** A local process could flood the MCP endpoint with task submissions.  
**Resolution:** Deferred to P2+ or P3.

---

## 8. MAX_DELEGATION_DEPTH = 1 Hardcoded

The maximum delegation depth is a compile-time constant in `src/delegation.ts`. It cannot be changed without editing and rebuilding the source.

**Impact:** Multi-level delegation chains (e.g., Claude → Hermes → another agent) are not supported.  
**Resolution:** Can be promoted to a config parameter in P3 once the base delegation chain is validated in live tests.

---

## 9. No Streaming Progress to MCP Client

Task execution is fire-and-forget: results are available only on completion. Progress events are recorded in SQLite and accessible via `TaskStore.getProgress()`, but there is no MCP tool to query them directly, and no mechanism to push intermediate events to the MCP client.

**Impact:** Long-running tasks appear opaque until completion. The only progress signal available to callers is polling `claude_status`.  
**Resolution:** Add a `claude_progress` MCP tool in P3 or P4. Streaming events via SSE/MCP notifications deferred.

---

## 10. Artifact Cleanup Not Automated

Artifacts registered in the `artifacts` table persist until manually deleted. No TTL, garbage collection, or cleanup policy is implemented. Project-scoped workspace directories created by ClaudeAdapter are also not cleaned up after task completion.

**Impact:** Disk usage grows unboundedly over time for long-running deployments.  
**Resolution:** Deferred. Manual cleanup via SQLite and filesystem for now.
