import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { ProjectAuth } from "../auth.js";
import { redactSecrets } from "../security.js";

export function registerLogsTool(server: McpServer, store: TaskStore, auth: ProjectAuth): void {
  server.tool(
    "claude_logs",
    "Retrieve execution logs for a task. Supports pagination via offset and limit.",
    {
      task_id: z.string().min(1).describe("The task ID to retrieve logs for"),
      offset: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe("Number of log entries to skip (for pagination)"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .default(100)
        .describe("Maximum number of log entries to return (1-1000, default 100)"),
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

      const logs = store.getLogs(params.task_id, params.offset, params.limit);

      const redactedLogs = logs.map((entry) => ({
        ...entry,
        message: redactSecrets(entry.message),
      }));

      const response = {
        task_id: params.task_id,
        logs: redactedLogs,
        offset: params.offset,
        limit: params.limit,
        count: redactedLogs.length,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
