---
name: delegate-hermes
description: "Delegate a task to Hermes via the IUCos internal delegation API."
version: 1.0.0
---

# /delegate-hermes — Delegate Task to Hermes

Submit authorized work to Hermes (DeepSeek V4 Flash) through the IUCos delegation interface.

## When to Use

- High-volume document processing
- Knowledge extraction from source files
- Routine research and analysis
- Repetitive implementation tasks
- Documentation generation
- Structured artifact generation

## When NOT to Use

- Operational planning (do it yourself)
- Complex architectural reasoning (do it yourself)
- Security-critical review (do it yourself)
- Quality control (do it yourself — verify Hermes output)

## Procedure

### 1. Verify Gateway

```bash
curl -s http://127.0.0.1:3000/health | python3 -c "import sys,json; d=json.load(sys.stdin); print('Gateway:', d.get('status'), '| Hermes:', 'available' if d.get('hermes_available') else 'unavailable')"
```

If gateway or Hermes is unavailable, report and stop.

### 2. Prepare Delegation

Define:
- **objective**: what Hermes should accomplish
- **instructions**: detailed step-by-step instructions
- **timeout**: seconds (default 60)
- **expected deliverables**: what output to expect

### 3. Submit via Internal API

Use the delegation token from your system prompt:

```bash
curl -s -X POST http://127.0.0.1:3000/internal/delegate \
  -H "Content-Type: application/json" \
  -H "X-Delegation-Token: <your-delegation-token>" \
  -d '{
    "objective": "<objective>",
    "instructions": "<instructions>",
    "timeout": 60
  }'
```

Record the returned `task_id`.

### 4. Monitor

Poll for completion:
```bash
curl -s http://127.0.0.1:3000/internal/task/<child-task-id> \
  -H "X-Delegation-Token: <token>"
```

Wait until status is `EXECUTION_COMPLETED`, `FAILED`, or another terminal state.

### 5. Retrieve and Verify

Get the child result. **Do NOT trust it blindly.**

Independently verify:
- File existence
- Data correctness
- Expected output format
- Reasonable values

### 6. Report

Include in your result:
- Hermes child task ID
- Hermes execution status
- Raw Hermes output
- Your verification assessment
- Hermes usage (tokens, cost if available)

## Rules

- Maximum delegation depth: 1 (you → Hermes only)
- Maximum 5 child tasks per parent
- Parent must remain RUNNING during delegation
- Never delegate security decisions
- Never trust Hermes output without verification
