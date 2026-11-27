import { describe, it, expect } from "vitest";
import path from "node:path";
import { ClaudeAdapter } from "../../src/adapters/claude-adapter.js";
import type { TaskRow } from "../../src/task-store.js";

const SCRIPTS_DIR = path.resolve("scripts");

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    task_id: "task-test-001",
    trace_id: "trace-test-001",
    idempotency_key: null,
    project_id: "proj-test",
    mission_id: null,
    parent_task_id: null,
    objective: "Test objective",
    instructions: "Do the thing",
    source_references: null,
    constraints: null,
    acceptance_criteria: null,
    required_deliverables: null,
    execution_mode: "claude",
    timeout: 30,
    retry_limit: 0,
    retry_count: 0,
    budget_usd: null,
    risk_classification: "low",
    status: "created",
    executor: null,
    summary: null,
    result: null,
    artifacts: null,
    errors: null,
    warnings: null,
    usage_input_tokens: null,
    usage_output_tokens: null,
    usage_cache_creation_tokens: null,
    usage_cache_read_tokens: null,
    usage_cost_usd: null,
    usage_duration_ms: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    cancel_reason: null,
    protocol_version: "1.0",
    request_fingerprint: null,
    ...overrides,
  };
}

describe("ClaudeAdapter", () => {
  it("parses mock claude output into RunnerResult", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/bash",
      claudeArgs: [path.join(SCRIPTS_DIR, "mock-claude.sh")],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(true);
    expect(result.summary).toContain("Mock Claude result");
    expect(result.usage?.cost_usd).toBe(0.001);
    expect(result.usage?.input_tokens).toBe(100);
  });

  it("handles non-zero exit code as failure", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/sh",
      claudeArgs: ["-c", "echo error >&2; exit 1"],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
  });

  it("handles invalid JSON output as failure", async () => {
    const adapter = new ClaudeAdapter({
      claudePath: "/bin/echo",
      claudeArgs: ["not json"],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
    expect(result.errors?.some(e => e.toLowerCase().includes("parse"))).toBe(true);
  });
});
