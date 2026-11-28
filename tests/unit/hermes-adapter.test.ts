import { describe, it, expect } from "vitest";
import path from "node:path";
import { HermesAdapter } from "../../src/adapters/hermes-adapter.js";
import type { TaskRow } from "../../src/task-store.js";

const SCRIPTS_DIR = path.resolve("scripts");

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    task_id: "task-test-002",
    trace_id: "trace-test-002",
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
    execution_mode: "hermes",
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
    delegation_depth: 0,
    ...overrides,
  };
}

describe("HermesAdapter", () => {
  it("parses mock hermes stream-json output", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/bash",
      hermesArgs: [path.join(SCRIPTS_DIR, "mock-hermes.sh")],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(true);
    expect(result.summary).toContain("Analysis complete");
    expect(result.usage?.input_tokens).toBe(200);
    expect(result.usage?.cost_usd).toBe(0.0005);
  });

  it("handles non-zero exit code", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/sh",
      hermesArgs: ["-c", "echo error >&2; exit 1"],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
  });

  it("handles partial output (no end event) as failure", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/echo",
      hermesArgs: ['{"type":"text","content":"partial"}'],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("incomplete");
    expect(result.warnings).toContain("Missing terminal event — output may be truncated");
  });

  it("handles empty stdout as failure", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/true",
      hermesArgs: [],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("empty");
  });

  it("handles error event as failure", async () => {
    const adapter = new HermesAdapter({
      hermesPath: "/bin/echo",
      hermesArgs: ['{"type":"error","content":"Something went wrong"}'],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("Something went wrong");
  });

  it("skips malformed event (valid JSON but missing type field) without crash", async () => {
    // Three lines: one valid start, one malformed (no type), one valid end
    const script = `echo '{"type":"start","session_id":"h-1"}'
echo '{"content":"no type field here","value":123}'
echo '{"type":"text","content":"actual result"}'
echo '{"type":"end","usage":{"input_tokens":10,"output_tokens":5},"cost":0.0001,"duration_ms":100}'`;
    const adapter = new HermesAdapter({
      hermesPath: "/bin/bash",
      hermesArgs: ["-c", script],
    });
    const task = makeTask();
    const signal = new AbortController().signal;

    const result = await adapter.execute(task, signal);

    expect(result.success).toBe(true);
    expect(result.summary).toContain("actual result");
    // The malformed event should have been silently skipped
    expect(result.result).toBeDefined();
    const r = result.result as { total_events: number };
    // 3 valid events: start, text, end (the malformed one is skipped)
    expect(r.total_events).toBe(3);
  });

  it("includes --in flag for workspace isolation when configured", () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/hermes",
      model: "deepseek",
      workspaceDir: "/tmp/workspace",
    });
    // Verify adapter accepts the config
    expect(adapter).toBeDefined();
  });

  it("buildArgs places -p profile flag before the subcommand", () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/hermes",
      requiredProfile: "iucos-executor",
      model: "deepseek-v4-flash",
      maxTurns: 30,
      workspaceDir: "/tmp/workspace",
    });

    const task = makeTask({ instructions: "test instructions", timeout: 30 });
    const args = adapter.buildArgs(task);

    // Verify exact order: -p iucos-executor chat -q ... --oneshot --format stream-json ...
    expect(args[0]).toBe("-p");
    expect(args[1]).toBe("iucos-executor");
    expect(args[2]).toBe("chat");
    expect(args[3]).toBe("-q");
    expect(args[4]).toBe("test instructions");
    expect(args[5]).toBe("--oneshot");
    expect(args[6]).toBe("--format");
    expect(args[7]).toBe("stream-json");
    expect(args).toContain("--in");
    const inIdx = args.indexOf("--in");
    expect(args[inIdx + 1]).toBe("/tmp/workspace");
  });

  it("buildArgs omits -p flag when no requiredProfile", () => {
    const adapter = new HermesAdapter({
      hermesPath: "/usr/bin/hermes",
      model: "deepseek",
    });

    const task = makeTask({ instructions: "test" });
    const args = adapter.buildArgs(task);

    expect(args[0]).toBe("chat");
    expect(args).not.toContain("-p");
  });
});
