import { describe, it, expect } from "vitest";
import {
  TaskRequestSchema,
  TaskResponseSchema,
  HealthResponseSchema,
  RunnerResultSchema,
  TaskStatus,
} from "../../src/schemas.js";

describe("TaskRequestSchema", () => {
  it("accepts valid request with project_id, objective, instructions, timeout", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "my-project",
      objective: "Do something useful",
      instructions: "Step by step instructions here",
      timeout: 60,
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing objective", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "my-project",
      instructions: "Step by step instructions here",
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative timeout", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "my-project",
      objective: "Do something useful",
      instructions: "Step by step instructions here",
      timeout: -1,
    });
    expect(result.success).toBe(false);
  });
});

describe("TaskResponseSchema", () => {
  it("accepts valid response with task_id, trace_id, status CREATED, created_at", () => {
    const result = TaskResponseSchema.safeParse({
      task_id: "task-123",
      trace_id: "trace-abc",
      status: TaskStatus.CREATED,
      created_at: new Date().toISOString(),
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid status value", () => {
    const result = TaskResponseSchema.safeParse({
      task_id: "task-123",
      trace_id: "trace-abc",
      status: "INVALID_STATUS",
      created_at: new Date().toISOString(),
    });
    expect(result.success).toBe(false);
  });
});

describe("TaskRequestSchema — new fields (F-005)", () => {
  it("accepts risk_classification enum values", () => {
    for (const risk of ["low", "medium", "high", "critical"]) {
      const result = TaskRequestSchema.safeParse({
        project_id: "my-project",
        objective: "Do something",
        instructions: "Steps",
        risk_classification: risk,
      });
      expect(result.success).toBe(true);
    }
  });

  it("defaults risk_classification to low", () => {
    const result = TaskRequestSchema.parse({
      project_id: "my-project",
      objective: "Do something",
      instructions: "Steps",
    });
    expect(result.risk_classification).toBe("low");
  });

  it("defaults protocol_version to 1.0", () => {
    const result = TaskRequestSchema.parse({
      project_id: "my-project",
      objective: "Do something",
      instructions: "Steps",
    });
    expect(result.protocol_version).toBe("1.0");
  });

  it("rejects invalid risk_classification", () => {
    const result = TaskRequestSchema.safeParse({
      project_id: "my-project",
      objective: "Do something",
      instructions: "Steps",
      risk_classification: "extreme",
    });
    expect(result.success).toBe(false);
  });
});

describe("RunnerResultSchema", () => {
  it("validates a successful runner result", () => {
    const result = RunnerResultSchema.safeParse({
      success: true,
      summary: "Done",
      result: { mock: true },
      artifacts: ["file.txt"],
      usage: { input_tokens: 100, output_tokens: 50, cost_usd: 0.01 },
    });
    expect(result.success).toBe(true);
  });

  it("rejects result missing success field", () => {
    const result = RunnerResultSchema.safeParse({
      summary: "Done",
    });
    expect(result.success).toBe(false);
  });
});

describe("HealthResponseSchema", () => {
  it("accepts valid health response", () => {
    const result = HealthResponseSchema.safeParse({
      status: "healthy",
      version: "0.1.0",
      claude_available: true,
      hermes_available: false,
      uptime_seconds: 42,
      active_tasks: 0,
      port: 3000,
    });
    expect(result.success).toBe(true);
  });
});
