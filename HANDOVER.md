# Development Handover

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
