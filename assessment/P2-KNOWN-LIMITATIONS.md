# P2 Known Limitations

**Phase:** P2 — Authorization + Integration  
**Date:** 2026-11-27  
**Status:** COMPLETE (pending P2-C live test approval)

---

## 1. Live Runners Not Tested with Real Binaries

`ClaudeAdapter` and `HermesAdapter` are fully implemented and unit-tested against mock shell scripts (`scripts/mock-claude.sh`, `scripts/mock-hermes.sh`). The real `claude` binary (`/Users/eb/.local/bin/claude`) and `hermes` binary (`/Users/eb/.local/bin/hermes`) are present on the system but no live subprocess call has been executed.

**Impact:** Actual JSON output format, exit codes, and streaming behavior with real binaries are unvalidated.  
**Resolution:** Execute P2-C live test after owner approval. See `docs/P2-LIVE-TEST-PLAN.md`.

---

## 2. No Remote Connectivity

The MCP server binds exclusively to `127.0.0.1`. No external network access is exposed. ChatGPT cannot reach the server remotely — it must connect from the same machine or via a local tunnel.

**Impact:** Cross-machine or cloud deployments are not supported.  
**Resolution:** Deferred to P4 with explicit owner authorization (HTTPS/TLS, client authentication).

---

## 3. No Mission Tools

No `mission_*` MCP tools are implemented. The current tool set covers task lifecycle only (`claude_task`, `claude_status`, `claude_result`, `claude_cancel`, `claude_logs`, `claude_files`, `claude_health`).

**Impact:** Mission-level orchestration (create mission, assign tasks, aggregate results) is unavailable.  
**Resolution:** Deferred to P3.

---

## 4. Budget Enforcement is Validation-Only

`budget_usd` is validated (0–100 USD range enforced by Zod), stored in SQLite, and passed to the Claude adapter (`--max-budget-usd` flag). However, no live provider is called in mock mode, and actual spend is not tracked or enforced at the MCP server level.

**Impact:** A task submitted with `budget_usd: 0.50` can be executed with no budget guard beyond what the Claude CLI itself enforces.  
**Resolution:** Live budget enforcement deferred to P2-C and beyond; relies on Claude Code's `--max-budget-usd` flag for enforcement in live mode.

---

## 5. Hermes Profile Not Created

`config/hermes-iucos-profile.yaml` is a proposal only. The active Hermes profile named `iucos` does not yet exist. Hermes tasks submitted with `execution_mode: "hermes"` will use the default Hermes profile (if any) until the dedicated profile is created.

**Impact:** Hermes persona, model, and formatting settings for IUCos are not enforced.  
**Resolution:** Requires owner to execute `hermes profile create` using the proposed YAML. Deferred pending P2-C approval (DECISION-003).

---

## 6. No MCP Authentication

The MCP `/mcp` endpoint has no bearer token or OAuth layer. Access is restricted to localhost (127.0.0.1) via network binding and Origin/Host validation, but any local process can reach it without credentials.

**Impact:** Any process running on the same machine can submit tasks under any registered project.  
**Resolution:** Deferred to P2+ (bearer token) or P4 (OAuth).

---

## 7. No Rate Limiting

No rate limiting is applied to the `/mcp` endpoint. Session count is capped at 100, but per-session request rate is unlimited.

**Impact:** A local process could flood the MCP endpoint with task submissions.  
**Resolution:** Deferred to P2+.

---

## 8. No Streaming Progress

Task execution is fire-and-forget: results are available only on completion. There is no mechanism to stream intermediate output (e.g., Claude Code's intermediate reasoning steps) back to the MCP client before the task finishes.

**Impact:** Long-running tasks appear opaque until completion. The only progress signal is polling `claude_status`.  
**Resolution:** Streaming progress deferred to P3 or P4 (requires MCP streaming extension or SSE).

---

## 9. Single-Node Only

The SQLite persistence layer is single-node. No replication, clustering, or distributed locking exists. Multiple MCP server processes sharing the same SQLite file would corrupt the database.

**Impact:** High-availability or multi-node deployment is not possible.  
**Resolution:** Out of scope for P1–P3; deferred to production hardening phase if required.

---

## 10. Artifact Cleanup Not Automated

Artifacts registered in the `artifacts` table persist until manually deleted. No TTL, garbage collection, or cleanup policy is implemented.

**Impact:** Disk usage grows unboundedly over time for long-running deployments.  
**Resolution:** Deferred. Manual cleanup via SQLite for now.
