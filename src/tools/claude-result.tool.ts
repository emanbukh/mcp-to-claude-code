import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { ProjectAuth } from "../auth.js";

function safeParseJson(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function registerResultTool(server: McpServer, store: TaskStore, auth: ProjectAuth): void {
  server.tool(
    "claude_result",
    "Retrieve the full result of a completed task including output, artifacts, errors, warnings, and usage statistics.",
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
        summary: task.summary,
        result: safeParseJson(task.result),
        artifacts: safeParseJson(task.artifacts),
        errors: safeParseJson(task.errors),
        warnings: safeParseJson(task.warnings),
        usage: {
          input_tokens: task.usage_input_tokens,
          output_tokens: task.usage_output_tokens,
          cache_creation_tokens: task.usage_cache_creation_tokens,
          cache_read_tokens: task.usage_cache_read_tokens,
          cost_usd: task.usage_cost_usd,
          duration_ms: task.usage_duration_ms,
        },
        created_at: task.created_at,
        started_at: task.started_at,
        completed_at: task.completed_at,
        updated_at: task.updated_at,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
