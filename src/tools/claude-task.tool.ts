import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TaskStore } from "../task-store.js";
import { TaskRunner } from "../task-runner.js";
import { ProjectAuth } from "../auth.js";
import { TaskStatus } from "../schemas.js";

export function registerTaskTool(
  server: McpServer,
  store: TaskStore,
  runner: TaskRunner,
  auth: ProjectAuth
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
      source_references: z.array(z.string()).optional().describe("Optional source reference URLs or paths"),
      constraints: z.array(z.string()).optional().describe("Optional constraints on execution"),
      acceptance_criteria: z.array(z.string()).optional().describe("Optional acceptance criteria"),
      required_deliverables: z.array(z.string()).optional().describe("Optional required deliverables"),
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
      retry_limit: z.number().int().min(0).max(5).default(0).describe("Max retries (0-5)"),
      budget_usd: z.number().min(0).max(100).optional().describe("Optional budget cap in USD"),
      risk_classification: z
        .enum(["low", "medium", "high", "critical"])
        .default("low")
        .describe("Risk level classification"),
      protocol_version: z.string().default("1.0").describe("Protocol version"),
      idempotency_key: z
        .string()
        .max(128)
        .optional()
        .describe("Optional idempotency key to prevent duplicate task creation"),
      node_id: z.string().optional().describe("Optional target node for execution"),
    },
    async (params) => {
      try {
        // R2-006: Reject unsupported protocol versions
        const SUPPORTED_PROTOCOL = "1.0";
        if (params.protocol_version !== SUPPORTED_PROTOCOL) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: `Unsupported protocol version: ${params.protocol_version}. Supported: ${SUPPORTED_PROTOCOL}` }) }],
            isError: true,
          };
        }

        // Project authorization check
        if (!auth.isAuthorized(params.project_id)) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: `Project not authorized: ${params.project_id}` }) }],
            isError: true,
          };
        }

        // P2-F01: Check live execution is allowed for this mode
        if (!auth.isLiveExecutionAllowed(params.execution_mode)) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: `Live execution is disabled. Mode '${params.execution_mode}' requires LIVE_EXECUTION_ENABLED=true` }) }],
            isError: true,
          };
        }

        // Block direct hermes execution via public MCP interface — only available via delegation
        if (params.execution_mode === "hermes") {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: "Direct Hermes execution not permitted. Use Claude execution mode for Hermes delegation." }) }],
            isError: true,
          };
        }

        // R2-006: Reject unavailable execution modes before creating the task
        const SUPPORTED_MODES = new Set(["mock", "claude"]);
        if (!SUPPORTED_MODES.has(params.execution_mode)) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: `Execution mode '${params.execution_mode}' is not currently available. Supported: mock, claude` }) }],
            isError: true,
          };
        }

        const { task, created } = store.createTask({
          project_id: params.project_id,
          mission_id: params.mission_id,
          parent_task_id: params.parent_task_id,
          objective: params.objective,
          instructions: params.instructions,
          source_references: params.source_references,
          constraints: params.constraints,
          acceptance_criteria: params.acceptance_criteria,
          required_deliverables: params.required_deliverables,
          execution_mode: params.execution_mode,
          timeout: params.timeout,
          retry_limit: params.retry_limit,
          budget_usd: params.budget_usd,
          risk_classification: params.risk_classification,
          protocol_version: params.protocol_version,
          idempotency_key: params.idempotency_key,
          node_id: params.node_id,
        });

        // Only execute if this is a newly created task
        if (created) {
          store.appendLog(task.task_id, "info", "Task created via claude_task tool");

          if (params.execution_mode === "claude" && !runner.hasRunner("claude")) {
            // No local Claude runner available — queue for node runners
            // Node runners poll via /internal/node/poll
            store.updateStatus(task.task_id, TaskStatus.QUEUED);
            store.appendLog(task.task_id, "info", "Queued for node runner execution");
          } else {
            runner.execute(task.task_id).catch(() => {
              // Errors are stored in the task record by the runner
            });
          }
        }

        const response = {
          task_id: task.task_id,
          trace_id: task.trace_id,
          status: task.status,
          created_at: task.created_at,
          was_created: created,
        };

        return {
          content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
          isError: true,
        };
      }
    }
  );
}
