import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { TaskRunner } from "../task-runner.js";
import { ProjectAuth } from "../auth.js";

export function registerCancelTool(
  server: McpServer,
  store: TaskStore,
  runner: TaskRunner,
  auth: ProjectAuth
): void {
  server.tool(
    "claude_cancel",
    "Cancel a running or queued task. Has no effect on already-completed or failed tasks.",
    {
      task_id: z.string().min(1).describe("The task ID to cancel"),
      reason: z
        .string()
        .max(500)
        .optional()
        .describe("Optional reason for cancellation"),
    },
    async (params) => {
      // Auth check: verify the task's project is authorized
      const task = store.getTask(params.task_id);
      if (task && !auth.isAuthorized(task.project_id)) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: `Project not authorized: ${task.project_id}` }, null, 2),
            },
          ],
          isError: true,
        };
      }

      const cancelled = runner.cancel(params.task_id, params.reason);

      const response = {
        task_id: params.task_id,
        cancelled,
        reason: params.reason ?? null,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
