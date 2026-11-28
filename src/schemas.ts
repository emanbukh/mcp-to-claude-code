import { z } from "zod";

export enum TaskStatus {
  CREATED = "CREATED",
  VALIDATED = "VALIDATED",
  QUEUED = "QUEUED",
  RUNNING = "RUNNING",
  EXECUTION_COMPLETED = "EXECUTION_COMPLETED",
  CLAUDE_VALIDATION = "CLAUDE_VALIDATION",
  CHATGPT_REVIEW = "CHATGPT_REVIEW",
  ACCEPTED = "ACCEPTED",
  WAITING_APPROVAL = "WAITING_APPROVAL",
  CORRECTION_REQUIRED = "CORRECTION_REQUIRED",
  FAILED = "FAILED",
  BLOCKED = "BLOCKED",
  CANCELLED = "CANCELLED",
  INTERRUPTED = "INTERRUPTED",
  INCOMPLETE = "INCOMPLETE",
  CLARIFICATION_REQUIRED = "CLARIFICATION_REQUIRED",
  APPROVAL_REQUIRED = "APPROVAL_REQUIRED",
  TIMED_OUT = "TIMED_OUT",
}

const TaskStatusEnum = z.nativeEnum(TaskStatus);

export const TaskRequestSchema = z.object({
  project_id: z.string().min(1).max(64),
  mission_id: z.string().min(1).max(64).optional(),
  parent_task_id: z.string().optional(),
  objective: z.string().min(1).max(2000),
  instructions: z.string().min(1).max(50000),
  source_references: z.array(z.string()).optional(),
  constraints: z.array(z.string()).optional(),
  acceptance_criteria: z.array(z.string()).optional(),
  required_deliverables: z.array(z.string()).optional(),
  execution_mode: z.enum(["claude", "hermes", "script", "mock"]).default("mock"),
  timeout: z.number().int().min(1).max(3600).default(300),
  retry_limit: z.number().int().min(0).max(5).default(0),
  budget_usd: z.number().min(0).max(100).optional(),
  risk_classification: z.enum(["low", "medium", "high", "critical"]).default("low"),
  protocol_version: z.string().default("1.0"),
});

export type TaskRequest = z.infer<typeof TaskRequestSchema>;

export const TaskResponseSchema = z.object({
  task_id: z.string(),
  trace_id: z.string(),
  status: TaskStatusEnum,
  created_at: z.string(),
  updated_at: z.string().optional(),
  started_at: z.string().optional(),
  completed_at: z.string().optional(),
  executor: z.string().optional(),
  summary: z.string().optional(),
  result: z.unknown().optional(),
  artifacts: z.array(z.string()).optional(),
  errors: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_creation_tokens: z.number().optional(),
      cache_read_tokens: z.number().optional(),
      cost_usd: z.number().optional(),
      duration_ms: z.number().optional(),
    })
    .optional(),
});

export type TaskResponse = z.infer<typeof TaskResponseSchema>;

export const TaskStatusRequestSchema = z.object({
  task_id: z.string().min(1),
});

export type TaskStatusRequest = z.infer<typeof TaskStatusRequestSchema>;

export const TaskCancelRequestSchema = z.object({
  task_id: z.string().min(1),
  reason: z.string().max(500).optional(),
});

export type TaskCancelRequest = z.infer<typeof TaskCancelRequestSchema>;

export const TaskLogsRequestSchema = z.object({
  task_id: z.string().min(1),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(1000).default(100),
});

export type TaskLogsRequest = z.infer<typeof TaskLogsRequestSchema>;

export const TaskFilesRequestSchema = z.object({
  task_id: z.string().optional(),
  project_id: z.string().optional(),
  path: z.string().optional(),
});

export type TaskFilesRequest = z.infer<typeof TaskFilesRequestSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["healthy", "degraded", "unhealthy"]),
  version: z.string(),
  claude_available: z.boolean(),
  claude_version: z.string().optional(),
  hermes_available: z.boolean(),
  hermes_model: z.string().optional(),
  uptime_seconds: z.number(),
  active_tasks: z.number(),
  port: z.number(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const RunnerResultSchema = z.object({
  success: z.boolean(),
  summary: z.string(),
  result: z.unknown().optional(),
  artifacts: z.array(z.string()).optional(),
  errors: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_creation_tokens: z.number().optional(),
      cache_read_tokens: z.number().optional(),
      cost_usd: z.number().optional(),
      duration_ms: z.number().optional(),
    })
    .optional(),
});
