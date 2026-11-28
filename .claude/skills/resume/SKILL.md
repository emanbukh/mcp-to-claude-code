---
name: resume
description: "Restore development context from latest checkpoint. Use after switching machines or starting a new session."
version: 1.0.0
---

# /resume — Resume Development

Restore development context from the latest verified checkpoint.

## When to Use

- After switching to this machine from another
- Starting a new Claude Code session on a project
- When instructed by the owner or ChatGPT
- After a machine restart

## Procedure

### 1. Identify Machine

```bash
echo "Machine: $(hostname)"
echo "Project: $(basename $(pwd))"
```

### 2. Protect Local State

```bash
git status --short
```

If uncommitted changes exist:
- Report them
- Do NOT overwrite
- Ask the user whether to stash, commit, or continue with conflicts

### 3. Fetch Latest

```bash
git fetch origin
git log --oneline HEAD..origin/$(git branch --show-current) | head -5
```

If behind remote, merge (fast-forward only):
```bash
git merge --ff-only origin/$(git branch --show-current)
```

If fast-forward fails, report the conflict and stop.

### 4. Read Project Context

Read these files in order:
1. `CLAUDE.md` — project governance and instructions
2. `CONTEXT.md` — current project state
3. `.iucos/development-state.json` — checkpoint state
4. `HANDOVER.md` — handover notes from previous machine
5. `docs/MASTER-PLAN.md` — if exists, strategic plan

### 5. Restore Checkpoint Context

From `development-state.json`, extract:
- `current_objective` — what to work on
- `pending_tasks` — what's left to do
- `completed_tasks` — what's already done
- `blockers` — what's blocking progress
- `next_action` — immediate next step
- `hermes.outstanding_run_ids` — any pending Hermes work

### 6. Check Dependencies

```bash
node --version
npm ls --depth=0 2>&1 | tail -5
```

If `node_modules` is missing:
```bash
npm install
```

### 7. Build and Validate

```bash
npm run build 2>&1 | tail -3
npx vitest run 2>&1 | grep -E "Tests|Test Files"
```

Report build and test status.

### 8. Check IUCos Gateway

If the gateway should be running:
```bash
curl -s http://127.0.0.1:3000/health 2>/dev/null || echo "Gateway not running"
```

### 9. Report

Output:

```
IUCos Development Resume
────────────────────────
Project:            <project>
Machine:            <hostname>
Branch:             <branch>
Restored from:      <checkpoint commit sha>
Checkpoint by:      <checkpoint_node>
Current objective:  <objective>
Pending tasks:      <count>
Completed tasks:    <count>
Hermes tasks:       <outstanding count>
Build:              <clean/errors>
Tests:              <pass/fail>
Gateway:            <running/stopped>
Next action:        <what to do>
Ready to continue:  YES/NO
```

## Important Rules

- Never overwrite uncommitted local changes
- Never silently resolve merge conflicts
- If the checkpoint is corrupt or missing, report it — don't guess
- If IUCos gateway is unavailable, development can still continue locally
- Cross-machine session resumption uses Git state, not Claude Code sessions
