import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { ProjectAuth } from "../auth.js";
import { redactSecrets } from "../security.js";

export function registerProgressTool(server: McpServer, store: TaskStore, auth: ProjectAuth): void {
  server.tool(
    "claude_progress",
    "Get detailed progress for a task including child delegations, events, usage, and corrections.",
    {
      task_id: z.string().min(1).describe("Task ID to get progress for"),
    },
    async ({ task_id }) => {
      const task = store.getTask(task_id);
      if (!task) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Task not found" }) }],
          isError: true,
        };
      }
      if (!auth.isAuthorized(task.project_id)) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Not authorized" }) }],
          isError: true,
        };
      }

      const children = store.getChildTasks(task_id);
      const progress = store.getProgress(task_id, true); // include children
      const logs = store.getLogs(task_id);
      const costSummary = store.getTaskCostSummary(task_id);
      const transitions = store.getTransitions(task_id);

      // Build child details
      const childDetails = children.map((c) => ({
        task_id: c.task_id,
        trace_id: c.trace_id,
        status: c.status,
        objective: c.objective,
        execution_mode: c.execution_mode,
        summary: c.summary,
        usage_cost_usd: c.usage_cost_usd,
        started_at: c.started_at,
        completed_at: c.completed_at,
      }));

      const safeJsonParse = (s: string | null) => {
        if (!s) return null;
        try { return JSON.parse(s); } catch { return s; }
      };

      const response = {
        task_id: task.task_id,
        trace_id: task.trace_id,
        project_id: task.project_id,
        status: task.status,
        objective: task.objective,
        executor: task.executor,
        summary: task.summary,
        result: safeJsonParse(task.result),
        errors: safeJsonParse(task.errors),
        children: childDetails,
        progress_events: progress,
        state_transitions: transitions,
        logs: logs.map((l) => ({ ...l, message: redactSecrets(l.message) })),
        cost: costSummary,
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
