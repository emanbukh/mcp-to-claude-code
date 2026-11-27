import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import path from "node:path";
import fs from "node:fs";
import { Config } from "../config.js";
import { validatePath } from "../security.js";

const MAX_FILE_SIZE = 1024 * 1024; // 1 MB

export function registerFilesTool(server: McpServer, config: Config): void {
  server.tool(
    "claude_files",
    "List or read files in the runtime directory. Use read=true to get file contents (max 1 MB).",
    {
      path: z
        .string()
        .optional()
        .describe(
          "Relative or absolute path within the runtime directory. Omit to list the runtime root."
        ),
      read: z
        .boolean()
        .default(false)
        .describe("If true, read and return file contents. If false (default), list directory entries."),
    },
    async (params) => {
      try {
        const basePath = params.path
          ? path.join(config.runtimeDir, params.path)
          : config.runtimeDir;

        const resolvedPath = validatePath(basePath, [config.runtimeDir]);

        if (params.read) {
          const stat = fs.statSync(resolvedPath);

          if (!stat.isFile()) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `Path is not a file: ${resolvedPath}` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          if (stat.size > MAX_FILE_SIZE) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    {
                      error: `File too large: ${stat.size} bytes (max ${MAX_FILE_SIZE} bytes)`,
                    },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          const contents = fs.readFileSync(resolvedPath, "utf-8");

          return {
            content: [{ type: "text" as const, text: contents }],
          };
        } else {
          const entries = fs.readdirSync(resolvedPath, { withFileTypes: true });

          const response = {
            path: resolvedPath,
            entries: entries.map((entry) => ({
              name: entry.name,
              type: entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other",
            })),
          };

          return {
            content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
          };
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: message }, null, 2),
            },
          ],
          isError: true,
        };
      }
    }
  );
}
