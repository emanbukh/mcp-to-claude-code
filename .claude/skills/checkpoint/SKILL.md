---
name: checkpoint
description: "Save development progress for cross-machine continuity. Commits, pushes, and records handover state."
version: 1.0.0
---

# /checkpoint — Development Checkpoint

Safely preserve development progress before switching machines or shutting down.

## When to Use

- Before shutting down this machine
- Before switching to another development machine
- At any natural stopping point
- When instructed by the owner or ChatGPT

## Procedure

Execute these steps in order. Report each step's result.

### 1. Identify Context

```bash
echo "Machine: $(hostname)"
echo "Project: $(basename $(pwd))"
echo "Branch: $(git branch --show-current)"
echo "Remote: $(git remote get-url origin 2>/dev/null || echo 'NONE')"
```

### 2. Inspect Working Tree

```bash
git status --short
```

Report: modified files, staged files, untracked files.

### 3. Run Validation

```bash
npx tsc --noEmit 2>&1 | tail -3
npx vitest run 2>&1 | grep -E "Tests|Test Files"
```

Report: compilation status, test pass/fail counts.

### 4. Check for Secrets

Before committing, scan for accidental secret inclusion:

```bash
git diff --cached -- . | grep -iE '(sk-[a-zA-Z0-9]{20}|ghp_[a-zA-Z0-9]{36}|DEEPSEEK_API_KEY=|password=\S{8})' | head -5
```

If secrets found: STOP and report. Do not commit.

### 5. Update Development State

Read and update `.iucos/development-state.json`:
- Set `checkpoint_node` to current hostname
- Set `current_objective` to what you're working on
- Set `status` to current status
- List `completed_tasks` and `pending_tasks`
- List any `blockers`
- Set `next_action` to what should happen next
- Set `repository.last_verified_code_commit` to current HEAD after commit
- Set `handover.safe_to_shutdown` based on whether all work is saved

### 6. Update HANDOVER.md

Write a concise handover document:

```markdown
# Development Handover

## Checkpoint
- Machine: <hostname>
- Branch: <branch>
- Timestamp: <ISO timestamp>
- Commit: <sha>

## Current State
<What was being worked on>

## Completed Since Last Checkpoint
<List of completed items>

## In Progress
<What's partially done>

## Next Actions
<What to do next, in priority order>

## Outstanding Hermes Tasks
<Any running/queued Hermes tasks>

## Blockers
<Any blockers>

## Environment Notes
<Any machine-specific setup needed>
```

### 7. Commit and Push

```bash
git add -A
git status
# Verify no secrets in staged files
git commit -m "checkpoint: <brief description of state>"
git push origin <branch>
```

### 8. Verify Remote

```bash
git log origin/<branch> --oneline -1
```

Confirm the remote has the checkpoint.

### 9. Report

Output:

```
IUCos Development Checkpoint
────────────────────────────
Project:        <project>
Machine:        <hostname>
Branch:         <branch>
Commit:         <sha>
Remote:         ✓ Pushed
Tests:          <pass/fail count>
Build:          <clean/errors>
Completed:      <list>
Pending:        <list>
Blockers:       <list>
Hermes tasks:   <list>
Safe to shut down: YES/NO
```

## Important Rules

- Never force-push
- Never discard uncommitted changes
- Never conceal failed tests
- Never commit credentials
- If push fails, report the error — do not silently continue
