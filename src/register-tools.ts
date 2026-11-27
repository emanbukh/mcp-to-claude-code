import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Config } from "./config.js";
import { TaskStore } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { registerHealthTool } from "./tools/claude-health.tool.js";
import { registerTaskTool } from "./tools/claude-task.tool.js";
import { registerStatusTool } from "./tools/claude-status.tool.js";
import { registerResultTool } from "./tools/claude-result.tool.js";
import { registerCancelTool } from "./tools/claude-cancel.tool.js";
import { registerLogsTool } from "./tools/claude-logs.tool.js";
import { registerFilesTool } from "./tools/claude-files.tool.js";

export function registerAllTools(
  server: McpServer,
  config: Config,
  store: TaskStore,
  runner: TaskRunner
): void {
  registerHealthTool(server, config, store);
  registerTaskTool(server, store, runner);
  registerStatusTool(server, store);
  registerResultTool(server, store);
  registerCancelTool(server, store, runner);
  registerLogsTool(server, store);
  registerFilesTool(server, config, store);
}
