import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { Config } from "../config.js";
import { TaskStore } from "../task-store.js";
import { ProjectAuth } from "../auth.js";
import { validatePath } from "../security.js";
import { redactSecrets } from "../security.js";

const MAX_FILE_SIZE = 1024 * 1024; // 1 MB

/** Binary file extensions — return metadata only, not content */
const BINARY_EXTENSIONS = new Set(["pdf","docx","xlsx","pptx","png","jpg","jpeg","gif","zip","tar","gz"]);

const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
};

/** File extensions that are always blocked from reading */
const BLOCKED_EXTENSIONS = new Set([
  ".db", ".db-wal", ".db-shm", ".key", ".pem",
]);

/** File prefixes/patterns that are always blocked */
function isBlockedFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (lower.startsWith(".env")) return true;
  for (const ext of BLOCKED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function registerFilesTool(server: McpServer, config: Config, store: TaskStore, auth: ProjectAuth): void {
  const artifactsDir = path.join(config.runtimeDir, "artifacts");

  server.tool(
    "claude_files",
    "List or read registered artifact files. Use mode='list' to see artifacts, mode='read' to get file contents (max 1 MB).",
    {
      mode: z
        .enum(["list", "read"])
        .default("list")
        .describe("'list' to list registered artifacts, 'read' to read file contents"),
      project_id: z
        .string()
        .min(1)
        .describe("Project ID to scope artifact listing (required)"),
      task_id: z.string().optional().describe("Task ID to filter artifacts (required for read mode)"),
      path: z
        .string()
        .optional()
        .describe(
          "Relative path within runtime/artifacts/ directory (required for read mode)"
        ),
      // Keep legacy 'read' param for backward compat but prefer mode
      read: z
        .boolean()
        .default(false)
        .describe("Deprecated: use mode='read' instead. If true, read file contents."),
      offset: z.number().int().min(0).default(0).optional().describe("Character offset for text retrieval"),
      limit: z.number().int().min(1).max(50000).default(10000).optional().describe("Max characters to return"),
    },
    async (params) => {
      try {
        if (!auth.isAuthorized(params.project_id)) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: `Project not authorized: ${params.project_id}` }, null, 2),
              },
            ],
            isError: true,
          };
        }

        const isReadMode = params.mode === "read" || params.read;

        if (isReadMode) {
          if (!params.task_id) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({ error: "task_id is required for read mode" }, null, 2),
                },
              ],
              isError: true,
            };
          }

          if (!params.path) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({ error: "path is required for read mode" }, null, 2),
                },
              ],
              isError: true,
            };
          }

          // Verify task exists and belongs to the project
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
          if (task.project_id !== params.project_id) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `Task ${params.task_id} does not belong to project ${params.project_id}` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          const filename = path.basename(params.path);

          // Block dangerous file types
          if (isBlockedFilename(filename)) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `Access denied: file type is blocked: ${filename}` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          // Files must be in the artifacts subdirectory
          const basePath = path.join(artifactsDir, params.path);
          const resolvedPath = validatePath(basePath, [artifactsDir]);

          // Verify artifact is registered for this task+project
          // Use canonicalized artifactsDir to match resolvedPath (which is already canonical)
          let canonicalArtifactsDir: string;
          try {
            canonicalArtifactsDir = fs.realpathSync(artifactsDir);
          } catch {
            canonicalArtifactsDir = artifactsDir;
          }
          const relativePath = path.relative(canonicalArtifactsDir, resolvedPath);
          const artifact = store.getArtifactByPath(params.project_id, relativePath);
          if (!artifact) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `File is not a registered artifact: ${params.path}` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          // Verify artifact belongs to the specified task
          if (artifact.task_id !== params.task_id) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `Artifact is not registered for task ${params.task_id}` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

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

          // Integrity check: compute sha256 of file on disk and compare to registered hash
          const fileBuffer = fs.readFileSync(resolvedPath);
          const diskHash = crypto.createHash("sha256").update(fileBuffer).digest("hex");
          if (diskHash !== artifact.sha256) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(
                    { error: `Integrity check failed: artifact has been modified since registration (expected sha256 ${artifact.sha256}, got ${diskHash})` },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          const ext = filename.split(".").pop()?.toLowerCase() ?? "";

          // Binary files: return metadata only
          if (BINARY_EXTENSIONS.has(ext)) {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({
                filename,
                type: "binary",
                mime_type: MIME_TYPES[ext] ?? "application/octet-stream",
                size_bytes: stat.size,
                sha256: diskHash,
                message: "Binary file — content not returned. Use artifact download mechanism for retrieval.",
              }, null, 2) }],
            };
          }

          const fullContent = fileBuffer.toString("utf-8");

          // Chunked text retrieval
          if (params.offset || params.limit) {
            const start = params.offset ?? 0;
            const end = start + (params.limit ?? 10000);
            const chunk = fullContent.substring(start, end);
            const redactedChunk = redactSecrets(chunk);
            return {
              content: [{ type: "text" as const, text: JSON.stringify({
                filename,
                chunk: redactedChunk,
                offset: start,
                length: chunk.length,
                total_length: fullContent.length,
                has_more: end < fullContent.length,
              }, null, 2) }],
            };
          }

          const redacted = redactSecrets(fullContent);

          return {
            content: [{ type: "text" as const, text: redacted }],
          };
        } else {
          // List mode: show registered artifacts
          const artifacts = store.getArtifacts(params.project_id, params.task_id);
          const response = {
            project_id: params.project_id,
            task_id: params.task_id ?? null,
            artifacts: artifacts.map((a) => ({
              filename: a.filename,
              path: a.path,
              sha256: a.sha256,
              size_bytes: a.size_bytes,
              content_type: a.content_type,
              registered_at: a.registered_at,
              task_id: a.task_id,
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
