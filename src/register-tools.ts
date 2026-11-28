import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Config } from "./config.js";
import { TaskStore } from "./task-store.js";
import { TaskRunner } from "./task-runner.js";
import { ProjectAuth } from "./auth.js";
import { NodeRegistry } from "./node-registry.js";
import { registerHealthTool } from "./tools/claude-health.tool.js";
import { registerTaskTool } from "./tools/claude-task.tool.js";
import { registerStatusTool } from "./tools/claude-status.tool.js";
import { registerResultTool } from "./tools/claude-result.tool.js";
import { registerCancelTool } from "./tools/claude-cancel.tool.js";
import { registerLogsTool } from "./tools/claude-logs.tool.js";
import { registerFilesTool } from "./tools/claude-files.tool.js";
import { registerProgressTool } from "./tools/claude-progress.tool.js";
import { registerNodeTools } from "./tools/node-tools.js";

export function registerAllTools(
  server: McpServer,
  config: Config,
  store: TaskStore,
  runner: TaskRunner,
  auth: ProjectAuth,
  registry: NodeRegistry
): void {
  registerHealthTool(server, config, store);
  registerTaskTool(server, store, runner, auth);
  registerStatusTool(server, store, auth);
  registerResultTool(server, store, auth);
  registerCancelTool(server, store, runner, auth);
  registerLogsTool(server, store, auth);
  registerFilesTool(server, config, store, auth);
  registerProgressTool(server, store, auth);
  registerNodeTools(server, registry, auth);
}
