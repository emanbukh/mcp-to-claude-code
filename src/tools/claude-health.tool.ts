import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Config } from "../config.js";
import { TaskStore } from "../task-store.js";
import { checkClaudeAvailable, checkHermesAvailable } from "../claude-health.js";

const START_TIME = Date.now();

export function registerHealthTool(
  server: McpServer,
  config: Config,
  store: TaskStore
): void {
  server.tool(
    "claude_health",
    "Check system health: Claude Code availability, Hermes connectivity, service status. No paid model calls.",
    {},
    async () => {
      const [claudeCheck, hermesCheck] = await Promise.all([
        checkClaudeAvailable(config.claudePath),
        checkHermesAvailable(config.hermesPath),
      ]);

      const activeTasks = store.getActiveTasks().length;
      const uptimeSeconds = Math.floor((Date.now() - START_TIME) / 1000);

      // Gateway is healthy if the service is running — Claude/Hermes CLI
      // availability is optional (they run on node runners, not in the container)
      const hasHermesApi = !!(config.hermesApiUrl);
      let status: "healthy" | "degraded" | "unhealthy";
      if (claudeCheck.available || hermesCheck.available || hasHermesApi) {
        status = "healthy";
      } else {
        // Gateway mode — no local CLIs but service is running
        status = "healthy";
      }

      const response = {
        status,
        version: "0.1.0",
        claude_available: claudeCheck.available,
        claude_version: claudeCheck.version,
        claude_error: claudeCheck.error,
        hermes_available: hermesCheck.available,
        hermes_model: hermesCheck.model,
        hermes_error: hermesCheck.error,
        uptime_seconds: uptimeSeconds,
        active_tasks: activeTasks,
        port: config.port,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
      };
    }
  );
}
