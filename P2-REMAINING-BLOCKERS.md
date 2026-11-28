# P2 Remaining Blockers

**Date:** 2026-11-28
**Phase:** P2-C — Post Production Acceptance

## Blockers for Live Execution

### 1. iucos-executor Hermes Profile — Requires Owner Approval
The `iucos-executor` Hermes profile has not been created. Creating a named profile in `~/.hermes/profiles/` requires owner approval. Without this profile, Hermes tasks run under the default profile, which is not scoped to iucos project constraints.

**Resolution path:** Owner approves `config/hermes-iucos-profile.yaml` and profile is registered as `iucos-executor`.

### 2. Live Execution Gate
Live claude and hermes execution modes are blocked by default. To enable:
- Set `LIVE_EXECUTION_ENABLED=true` in the server environment
- Set `MCP_AUTH_TOKEN=<secret>` (startup fails if live execution enabled without a token)

Both must be set together. This is intentional — prevents accidental live API calls and cost.

### 3. No Paid Model Testing Performed
All 185 tests run with synthetic executables and in-process mocks. No calls to Claude API, Hermes/DeepSeek API, or any paid model have been made. Cost is $0.00.

**Resolution path:** Owner approves budget (up to $0.50) and enables live execution environment. See `docs/P2-LIVE-TEST-PLAN.md`.

### 4. Delegation Tokens In-Memory
Task-scoped delegation tokens (`dtkn_*`) are stored in-memory in the DelegationManager. If the server restarts while a parent task is mid-delegation, the token is lost and the child will fail to authenticate.

**Acceptable for:** Single-process deployment, short-lived tasks.
**Not acceptable for:** Multi-process or horizontally scaled deployments.

**Resolution path:** Persist delegation tokens to SQLite in a future phase.

### 5. Hermes Workspace Not a Security Sandbox
The `--in <dir>` flag passed to Hermes restricts its working directory to the task workspace. However, Hermes is not a sandboxed container — it has access to the full filesystem with the user's permissions. The workspace constraint is a convention, not an OS-enforced boundary.

**Acceptable for:** Trusted internal workloads with reviewed prompts.
**Not acceptable for:** Untrusted third-party content or multi-tenant execution without OS-level sandboxing.
