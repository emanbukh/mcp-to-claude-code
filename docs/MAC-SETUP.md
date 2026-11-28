# Mac Development Setup

## Prerequisites
- Node.js 22+
- Claude Code v2.1.92+
- Hermes Agent (optional for local execution)

## First Time Setup
git clone https://github.com/emanbukh/mcp-to-claude-code.git
cd mcp-to-claude-code
npm install
npm run build

## Daily Workflow
1. Start Claude Code: `claude`
2. Run `/resume` to restore context
3. Work on tasks
4. Run `/checkpoint` before stopping

## Local Server (optional)
export MCP_PORT=3000
node dist/index.js

## Environment
Copy .env.example to .env and configure.
