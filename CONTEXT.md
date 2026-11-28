# MCP-to-Claude-Code — Context

## Purpose
Persistent AI collaboration infrastructure: ChatGPT → IUCos Gateway → Claude Code → Hermes

## Architecture
- Gateway: https://iucos.multiversity.cloud (Coolify, persistent)
- Hermes: Coolify service (DeepSeek V4 Flash, persistent)
- Claude Code: Mac mini / MacBook (interchangeable)
- GitHub: https://github.com/emanbukh/mcp-to-claude-code

## MCP Tools (10)
claude_health, claude_task, claude_status, claude_result, claude_cancel, claude_logs, claude_files, claude_progress, node_list, node_status

## Current State
- 200+ tests passing
- Gateway deployed to Coolify
- Hermes running on Coolify with API adapter
- Node registry for Mac mini/MacBook
- Checkpoint/resume/delegate-hermes skills
- Autonomous execution with --bare
- Artifact auto-registration
