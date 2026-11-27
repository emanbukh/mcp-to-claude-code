import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { ProjectAuth } from "../auth.js";

export function registerStatusTool(server: McpServer, store: TaskStore, auth: ProjectAuth): void {
  server.tool(
    "claude_status",
    "Get the current status of a submitted task. Returns status, executor, and timestamps.",
    {
      task_id: z.string().min(1).describe("The task ID returned by claude_task"),
    },
    async (params) => {
      const task = store.getTask(params.task_id);

      if (!task) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: `Task not found: ${params.task_id}` }, null, 2),
            },
          ],
          isError: true,
        };
      }

      if (!auth.isAuthorized(task.project_id)) {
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

      const response = {
        task_id: task.task_id,
        trace_id: task.trace_id,
        status: task.status,
        executor: task.executor,
        created_at: task.created_at,
        started_at: task.started_at,
        updated_at: task.updated_at,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
