# Changelog

## P3/P4/P5 — Reliability, Artifacts, Docs (2026-11-28)
- Extended TaskStatus enum: INCOMPLETE, CLARIFICATION_REQUIRED, APPROVAL_REQUIRED, TIMED_OUT
- Validation engine (src/validation.ts): artifact directory, file non-empty, JSON/JS/HTML syntax, required deliverables
- Task runner integrates validation after artifact scan; logs failed checks as warnings
- claude_files tool: chunked text retrieval (offset/limit params)
- claude_files tool: binary file metadata only (PDF, images, zip, etc.)
- Docs: MASTER-PLAN.md, DEPLOYMENT.md, MAC-SETUP.md
- Updated CONTEXT.md to reflect current state

## P2-R4 — Scheduling, Delegation Tokens (2026-11-27)
- Separate parent/child scheduling pools (deadlock fix)
- Task-scoped delegation tokens (dtkn_*) with expiry and parent validation
- Orphan child cancellation on startup reconciliation
- Production HTTP integration test via real Express+MCP

## P2-R3 — Production Delegation (2026-11-26)
- Delegation wiring in index.ts, internal REST endpoints
- Startup auth enforcement, Hermes profile check
- Production E2E tests, output validation hardening
- claude_progress tool, parent RUNNING guard, stored trace_id

## P2-R2 — Auth and Live Execution (2026-11-25)
- Bearer token auth, live execution gate
- DelegationManager, strict output validation
- Workspace isolation, full contract prompt, spawn error handling

## P2 — Multi-Machine Nodes (2026-11-24)
- ClaudeAdapter, HermesAdapter, SubprocessRunner
- Node registry for Mac mini/MacBook
- P2 production acceptance complete

## P1 — Persistent Infrastructure (2026-11-23)
- Coolify deployment, Dockerfile, SQLite persistence
- MCP tools: claude_health, claude_task, claude_status, claude_result, claude_cancel, claude_logs, claude_files
- Task lifecycle, Zod validation, security hardening

## P0 — Development Continuity (2026-11-22)
- GitHub repository, checkpoint/resume skills
- TypeScript ESM, Node 22, vitest test suite
