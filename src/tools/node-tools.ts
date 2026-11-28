import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NodeRegistry } from "../node-registry.js";
import { ProjectAuth } from "../auth.js";

export function registerNodeTools(server: McpServer, registry: NodeRegistry, auth: ProjectAuth): void {
  server.tool(
    "node_list",
    "List registered execution nodes and their status",
    {},
    async () => {
      const nodes = registry.listNodes();
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            nodes: nodes.map(n => ({
              node_id: n.node_id,
              machine_name: n.machine_name,
              status: n.status,
              claude_available: !!n.claude_available,
              claude_version: n.claude_version,
              last_heartbeat: n.last_heartbeat,
            }))
          }, null, 2)
        }]
      };
    }
  );

  server.tool(
    "node_status",
    "Get detailed status of a specific node",
    {
      node_id: z.string().min(1).describe("Node ID to check"),
    },
    async ({ node_id }) => {
      const node = registry.getNode(node_id);
      if (!node) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "Node not found" }) }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: JSON.stringify(node, null, 2) }],
      };
    }
  );
}
