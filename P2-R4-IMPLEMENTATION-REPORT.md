# P2-R4 Implementation Report — MCP-to-Claude-Code

**Phase:** P2-R4 — Scheduling Isolation, Delegation Tokens, Orphan Cancellation, Production HTTP  
**Status:** COMPLETE (live test pending owner approval)  
**Date:** 2026-11-28  
**Author:** eb / Claude Code  

---

## Executive Summary

Phase P2-R4 delivered six targeted improvements addressing concurrency correctness, production HTTP validation, task-scoped delegation tokens, orphan lifecycle management, and progress event observability. 180 tests pass across 19 test files with zero failures and $0 cost (all mock execution). The separate parent/child scheduling pools eliminate a class of deadlock that could block all execution when one pool fills. Delegation tokens (`dtkn_*`) provide scoped, expiring credentials for subprocess use.

---

## P1 — Separate Parent/Child Scheduling Pools

**Finding:** `TaskRunner` maintained a single concurrency counter (`activeCount`) shared between parent tasks (claude mode) and child tasks (hermes mode). With `maxConcurrent=1`, a parent task reaching its concurrency limit would also prevent any child tasks from running, causing a deadlock: the parent holds the slot, waits for a child to finish, but the child cannot start because the slot is taken.

**Correction:** `TaskRunner` now tracks two independent counters: `activeParents` and `activeChildren`. The constructor accepts `maxParents` and `maxChildren` as separate parameters. The production server initializes `TaskRunner(store, runners, 1, 1)` — one slot for parents, one for children. The `isChildTask()` predicate identifies hermes tasks with a `parent_task_id` as children; all others are parents. Queuing decisions consult the appropriate counter.

**Files modified:** `src/task-runner.ts`  
**Tests added:** `TaskRunner > parent and child can run concurrently with maxParents=1 maxChildren=1`

---

## P2 — Hermes Profile Existence Check + `--in` Workspace Enforcement

**Finding:** `HermesAdapter` did not verify that the required Hermes profile directory existed before spawning the binary. Missing profiles produced an unclear error from the binary rather than an actionable message. The `--in` workspace flag was present but not tested in the delegation context.

**Correction:** `HermesAdapter.execute()` checks `existsSync(profileDir)` for `~/.hermes/profiles/<requiredProfile>` before spawning. Returns `success: false` with an actionable error including the missing path. `buildArgs()` includes `--in <workspaceDir>` when `workspaceDir` is configured; omits it otherwise. Tests validate both presence and absence paths.

**Files modified:** `src/adapters/hermes-adapter.ts`  
**Tests verified:** `HermesAdapter workspace enforcement > buildArgs includes --in with workspace directory`, `HermesAdapter workspace enforcement > buildArgs without workspace does not include --in`

---

## P3 — Production HTTP Integration Test

**Finding:** The production E2E tests used MCP `InMemoryTransport`, bypassing the real Express HTTP stack. HTTP middleware (session management, body parsing, transport lifecycle) was not exercised in tests.

**Correction:** New test file `tests/integration/production-http.test.ts` stands up a real Express server on a random port, connects an MCP client via `StreamableHTTPClientTransport`, and exercises: full delegation chain through real HTTP, unauthorized project rejection through HTTP, direct hermes rejection through HTTP. Uses a `createOrchestratorRunner` that invokes the real `DelegationManager` (not a mock).

**Files added:** `tests/integration/production-http.test.ts`  
**Tests added:** 3 tests covering the full production HTTP path

---

## P4 — Task-Scoped Delegation Tokens (`dtkn_*`)

**Finding:** The internal delegation API used only bearer token authentication. Any subprocess knowing the global `MCP_AUTH_TOKEN` could delegate on behalf of any parent task. There was no mechanism to scope delegation authority to a specific parent task or enforce expiry tied to the parent's timeout.

**Correction:** `DelegationManager.createDelegationToken(parentTaskId)` issues a `dtkn_<uuid>` token storing `parentTaskId`, `projectId`, `traceId`, and `expiresAt = now + parent.timeout`. `validateDelegationToken(token)` returns the stored context, checking expiry and verifying the parent is still RUNNING. `revokeDelegationToken(token)` invalidates immediately. All token state is in-memory; tokens do not survive server restart.

**Files modified:** `src/delegation.ts`  
**Tests added:** `createDelegationToken returns a valid token for a RUNNING parent`, `createDelegationToken rejects non-RUNNING parent`, `validateDelegationToken rejects expired token`, `revokeDelegationToken invalidates the token`, `validateDelegationToken rejects token when parent is no longer RUNNING`

---

## P5 — Orphan Cancellation + Live-Exec Check in Reconciliation

**Finding:** `reconcileOnStartup()` re-queued QUEUED tasks without checking whether their parent had been interrupted. This allowed orphaned children (whose parent was already in INTERRUPTED/CANCELLED/FAILED state) to re-enter the queue after a server restart, consuming capacity for work that could never complete. Additionally, live-exec disabled state was not checked during reconciliation dispatch, potentially dispatching paid tasks on restart.

**Correction:** After marking RUNNING tasks as INTERRUPTED and collecting QUEUED tasks for re-queuing, `reconcileOnStartup()` iterates the queued list and cancels any child task whose parent is in a terminal failure state (`INTERRUPTED`, `CANCELLED`, `FAILED`). Returns a `cancelledOrphans` array in its result. Existing live-exec gate skips dispatching `claude`/`hermes` tasks when `liveExecutionEnabled=false`.

**Files modified:** `src/task-runner.ts`  
**Tests added:** `reconcileOnStartup cancels orphaned children whose parent is INTERRUPTED`, `reconcileOnStartup logs skip for paid tasks when live execution is disabled`

---

## P6 — Progress Events Verified in Production E2E

**Finding:** The `claude_progress` tool returned a snapshot but its event data was not verified in the production MCP E2E tests. Specifically, delegation lifecycle events (`delegation_requested`, `delegation_completed`) were not asserted.

**Correction:** New production E2E test `claude_progress shows delegation_requested and delegation_completed events` submits a full parent+child task through MCP, waits for completion, and asserts that the progress event stream contains both `delegation_requested` and `delegation_completed` event types from the child task.

**Files modified:** `tests/integration/production-e2e.test.ts`  
**Tests added:** `Production E2E: delegation through MCP > claude_progress shows delegation_requested and delegation_completed events`

---

## Test Count

| Phase | Tests |
|-------|-------|
| P2-R3 | 166 |
| P2-R4 (new) | +14 |
| **P2-R4 total** | **180** |

---

## Cost

$0.00 — all tests use mock execution modes. No live API calls.
