import { describe, it, expect, vi, beforeEach } from "vitest";
import { HermesApiAdapter } from "../../src/adapters/hermes-api-adapter.js";
import type { TaskRow } from "../../src/task-store.js";

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    task_id: "task-api-test-001",
    trace_id: "trace-api-test-001",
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

describe("HermesApiAdapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("calls the API and parses response", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Result content" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test-key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(true);
    expect(result.summary).toContain("Result content");
    expect(result.usage?.input_tokens).toBe(100);
    expect(result.usage?.output_tokens).toBe(50);

    expect(global.fetch).toHaveBeenCalledWith(
      "http://localhost:9119/v1/chat/completions",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("sends correct Authorization header and body", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://hermes:9119", apiKey: "my-secret-key", model: "my-model" });
    await adapter.execute(makeTask({ objective: "My objective", instructions: "My instructions" }), new AbortController().signal);

    const [url, init] = (global.fetch as any).mock.calls[0];
    expect(url).toBe("http://hermes:9119/v1/chat/completions");
    expect(init.headers["Authorization"]).toBe("Bearer my-secret-key");

    const body = JSON.parse(init.body);
    expect(body.model).toBe("my-model");
    expect(body.messages[1].content).toContain("My objective");
    expect(body.messages[1].content).toContain("My instructions");
  });

  it("uses default model when not specified", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "key" });
    await adapter.execute(makeTask(), new AbortController().signal);

    const [, init] = (global.fetch as any).mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.model).toBe("deepseek-v4-flash");
  });

  it("handles API errors", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "Internal error",
    }) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("500");
    expect(result.errors).toBeDefined();
    expect(result.errors![0]).toContain("Internal error");
  });

  it("handles 401 unauthorized errors", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "Unauthorized",
    }) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "bad-key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("401");
  });

  it("handles network errors", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("Connection refused")) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("Connection refused");
  });

  it("handles abort/cancel", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    global.fetch = vi.fn().mockRejectedValue(abortError) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test" });
    const controller = new AbortController();
    const result = await adapter.execute(makeTask(), controller.signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("cancelled");
  });

  it("includes duration_ms in usage", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.usage?.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("toRunner returns a function that calls execute", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "runner result" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "key" });
    const runner = adapter.toRunner();
    const result = await runner(makeTask(), new AbortController().signal);

    expect(result.success).toBe(true);
    expect(result.summary).toContain("runner result");
  });

  it("stores hermes_api:true and model in result", async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "content" }, finish_reason: "length" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: "deepseek-v4-flash",
      }),
    };
    global.fetch = vi.fn().mockResolvedValue(mockResponse) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.result).toBeDefined();
    const r = result.result as any;
    expect(r.hermes_api).toBe(true);
    expect(r.model).toBe("deepseek-v4-flash");
    expect(r.finish_reason).toBe("length");
  });

  it("treats a provider error relayed as content as a failure", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "HTTP 400: The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed anthropic/claude-opus-4.6." }, finish_reason: "stop" }],
      }),
    }) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test-key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(false);
    expect(result.summary).toContain("Hermes provider error");
    expect(result.errors?.[0]).toContain("HTTP 400");
  });

  it("treats an empty completion as a failure", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }),
    }) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test-key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(false);
  });

  it("does not flag ordinary text that mentions HTTP", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "The endpoint returns HTTP 400: Bad Request when the body is empty." }, finish_reason: "stop" }] }),
    }) as any;

    const adapter = new HermesApiAdapter({ apiUrl: "http://localhost:9119", apiKey: "test-key" });
    const result = await adapter.execute(makeTask(), new AbortController().signal);

    expect(result.success).toBe(true);
  });
});
