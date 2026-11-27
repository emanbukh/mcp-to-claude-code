import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { TaskRunner } from "../task-runner.js";

export function registerTaskTool(
  server: McpServer,
  store: TaskStore,
  runner: TaskRunner
): void {
  server.tool(
    "claude_task",
    "Submit a structured task for async execution. Returns task_id and trace_id immediately. Use claude_status/claude_result to poll.",
    {
      project_id: z.string().min(1).max(64).describe("Project identifier for grouping tasks"),
      mission_id: z.string().min(1).max(64).optional().describe("Optional mission identifier"),
      parent_task_id: z.string().optional().describe("Optional parent task ID for hierarchical tasks"),
      objective: z.string().min(1).max(2000).describe("High-level goal of the task"),
      instructions: z.string().min(1).max(50000).describe("Detailed instructions for executing the task"),
      execution_mode: z
        .enum(["claude", "hermes", "script", "mock"])
        .default("mock")
        .describe("Execution backend: claude (Claude Code CLI), hermes, script, or mock"),
      timeout: z
        .number()
        .int()
        .min(1)
        .max(3600)
        .default(300)
        .describe("Task timeout in seconds (1-3600, default 300)"),
      idempotency_key: z
        .string()
        .max(128)
        .optional()
        .describe("Optional idempotency key to prevent duplicate task creation"),
    },
    async (params) => {
      const task = store.createTask({
        project_id: params.project_id,
        mission_id: params.mission_id,
        parent_task_id: params.parent_task_id,
        objective: params.objective,
        instructions: params.instructions,
        execution_mode: params.execution_mode,
        timeout: params.timeout,
        idempotency_key: params.idempotency_key,
      });

      // Fire and forget — do not await
      runner.execute(task.task_id).catch(() => {
        // Errors are stored in the task record by the runner
      });

      const response = {
        task_id: task.task_id,
        trace_id: task.trace_id,
        status: task.status,
        created_at: task.created_at,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
