# Development Handover

## START HERE — checkpoint 2026-12-02 (MacBook → Mac mini)

**Get the state onto this machine:**
1. `cd ~/mcp-to-claude-code && git pull`
2. `cd ~/businessos && git fetch && git checkout slice && git pull && npm ci`. The repo is `git.multiversity.cloud/emanbukhori/businessos`; clone it if it's missing.
3. Copy the memory snapshot: `cp docs/claude-memory/{MEMORY,businessos-status,infra-map,node-runner-auth,iuc-real-table4-structure}.md ~/.claude/projects/-Users-<user>-mcp-to-claude-code/memory/`

**Read, in order:**
1. This file.
2. **`~/businessos/docs/handover/2026-12-02-handover.md`**, the full BusinessOS state, conventions and open items.
3. `~/businessos/CLAUDE.md` and `AGENTS.md`.

**What was happening:**
- BusinessOS Course Design was built work package by work package on synthetic data.
- The teaching-documents plan (WP-D1..D6: resources, course outline, lesson plan, assessment brief, slides with `.pptx`, and the Documents screen with impact) is **complete**. It is merged on `slice` @ `b7768ce`, with the handover commit `3b4a78d` on top.
- Gates at `b7768ce`: 1583 tests ×2, browser 36/36, a11y 67/67.
- Release stays **HOLD**: every reviewer decision is pending for the owner and IUC QA.
- The user guide is a private Artifact: https://claude.ai/artifact/2vVEs1SoqU22dpcLhWbULN

**Nothing is running that needs carrying over.** On the MacBook only, a node runner (`scripts/node-runner.mjs`) and the demo server are running.

**Next:** ask the owner which comes first:
- (a) the Cloudflare preview deploy plus a storage adapter, which needs their approval, account and token;
- (b) BusinessOS technical follow-ups;
- (c) sending the IUC QA request.

**Still on the owner:**
- Rotate the exposed Coolify and Gitea tokens.
- Add the bearer token to the ChatGPT connector.
- On this Mac mini: restart the node runner with `IUCOS_NODE_TOKEN`, or it gets a 401.

## Update 2026-11-29 (MacBook)
- Gateway auth: Coolify `iucos-gateway` now has `MCP_AUTH_TOKEN` (required as `Authorization: Bearer` on `/mcp`) and `NODE_RUNNER_TOKEN` (required as `X-Node-Token` on `/internal/node/*`). Values are in the MacBook Keychain (`iucos-mcp-auth-token`, `iucos-node-runner-token`) and in Coolify env. Any MCP client (ChatGPT connector, tunnel) must now send the bearer token.
- Node runner: uses the machine's Claude login (no `--bare`, no API key), Haiku by default, sends `IUCOS_NODE_TOKEN`. Start: `IUCOS_NODE_TOKEN=<token> IUCOS_NODE_ID=<id> CLAUDE_PATH=<path> node scripts/node-runner.mjs`.
- Routing fix: the gateway only runs claude tasks locally when the CLI exists; on Coolify they queue for node runners. Verified end-to-end (gateway → MacBook runner → Haiku → E2E_OK).
- Hermes delegation from node-runner tasks: DONE and verified live (MacBook Claude → gateway /internal/delegate → iucos-hermes → `HERMES_PONG`). Poll marks the task RUNNING atomically and returns a task-scoped delegation token; the runner adds the delegation interface to Claude's system prompt.
- iucos-hermes (Coolify service `dplcs8cnhshrisxrsneyqlpu`): now on the shared `coolify` network; gateway `HERMES_API_URL` uses port 8642 (was 9119); a one-shot `hermes-model-config` compose step runs `hermes config set model.default deepseek-flash` before the agent starts (the old default `anthropic/claude-opus-4.6` was rejected by its DeepSeek provider).
- Mac mini: `git pull`, then restart its runner with `IUCOS_NODE_TOKEN` set, or it gets 401.

## BusinessOS (2026-11-29)
- Repo: `git.multiversity.cloud/emanbukhori/businessos` (private), integration branch `slice` (all WP02–WP18 + INT-01/02 merged, 944 tests). `main` holds only the pack import + WP01 evidence; merge `slice` after reviews.
- Release record `evidence/pilot/release-record.md`: HOLD, unsigned (Owner + institution). Every package review pending; WP16 BLOCKED on IUC inputs I05/I06/I08/I09/I12.
- 2026-11-30: UI rebuilt on Tailwind v4 + shadcn/ui with M3 tokens and the approved macOS-style desktop (UI-01, UI-02). MODEL-01 added a configurable SLT tolerance (fictional 0 h → QA disposition, awaiting I06) and the IUC Table 4 hybrid structure. `slice` @ 5107c9a: 984 tests, browser 13, a11y 23. Research: `docs/research/BusinessOS IUC pilot readiness.md`.
- Run locally: `cd ~/businessos && npm ci && npm run dev:workspace` → http://127.0.0.1:5173/ (synthetic, in-memory).

## Checkpoint
- Machine: mac-mini (192.168.0.13)
- Branch: main
- Timestamp: (will be set by /checkpoint)
- Commit: (will be set by /checkpoint)

## Current State
IUCos MCP gateway is operational with 8 tools, 190 tests, live Claude→Hermes delegation verified. ChatGPT connectivity established via OpenAI Secure MCP Tunnel.

Master Specification v2.0 received — upgrading to persistent cross-machine development ecosystem.

## Completed
- MCP server with 8 tools (health, task, status, result, cancel, logs, files, progress)
- Claude Code adapter (haiku, --bare, autonomous execution)
- Hermes adapter (deepseek-v4-flash via iucos-executor profile)
- Internal delegation API (/internal/delegate, /task/:id, /cancel)
- Task-scoped delegation tokens (dtkn_*)
- Separate parent/child scheduling pools
- Project authorization with default-deny
- Bearer token + tunnel auth modes
- Automatic artifact registration + scan
- 190 automated tests
- Live delegation test: Claude→Hermes word count extraction ($0.11)
- Live direct test: Claude haiku document extraction ($0.145)
- ChatGPT connected via OpenAI Secure MCP Tunnel
- GitHub private repo: emanbukh/mcp-to-claude-code

## In Progress
- P0: Checkpoint/resume skills (this handover)
- Master Spec v2.0 implementation planning

## Next Actions
1. Run /checkpoint on mac-mini to save state
2. On MacBook: clone repo, npm install, run /resume
3. Begin P1 (persistent Coolify deployment) or continue as directed

## Outstanding Hermes Tasks
None

## Blockers
- Coolify deployment not started (P1)
- Hermes migration to Coolify not started (P1)
- Multi-machine node runner not implemented (P2)

## Environment Notes
- Node.js 22.22.3 required
- Claude Code v2.1.92 at /Users/eb/.local/bin/claude
- Hermes at /Users/eb/.local/bin/hermes (iucos-executor profile with DEEPSEEK_API_KEY)
- OpenAI tunnel: tunnel_6b0ab2f87d78819186b654bb643e7a42
- Tunnel client profile: ~/.config/tunnel-client/iucos-mcp.yaml
- Server env: LIVE_EXECUTION_ENABLED=true, TUNNEL_AUTH=true, MCP_PORT=3000
