import path from "path";

export interface Config {
  port: number;
  claudePath: string;
  hermesPath: string;
  runtimeDir: string;
  maxConcurrent: number;
  defaultTimeout: number;
  logLevel: string;
  liveExecutionEnabled: boolean;
  authToken: string | null;
  tunnelAuth: boolean;
  nodeToken: string | null;
  hermesApiUrl: string | null;
  hermesApiKey: string | null;
}

export function loadConfig(): Config {
  const port = parseInt(process.env.MCP_PORT ?? "3000", 10);
  if (isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${process.env.MCP_PORT}. Must be 1-65535.`);
  }

  const maxConcurrent = parseInt(process.env.MAX_CONCURRENT ?? "1", 10);
  if (isNaN(maxConcurrent) || maxConcurrent < 1) {
    throw new Error(
      `Invalid MAX_CONCURRENT: ${process.env.MAX_CONCURRENT}. Must be >= 1.`
    );
  }

  const runtimeDirRaw = process.env.RUNTIME_DIR ?? "./runtime";
  const runtimeDir = path.resolve(runtimeDirRaw);

  return {
    port,
    claudePath: process.env.CLAUDE_PATH ?? "/Users/eb/.local/bin/claude",
    hermesPath: process.env.HERMES_PATH ?? "/Users/eb/.local/bin/hermes",
    runtimeDir,
    maxConcurrent,
    defaultTimeout: parseInt(process.env.DEFAULT_TIMEOUT ?? "300", 10),
    logLevel: process.env.LOG_LEVEL ?? "info",
    liveExecutionEnabled: process.env.LIVE_EXECUTION_ENABLED === "true",
    authToken: process.env.MCP_AUTH_TOKEN ?? null,
    tunnelAuth: process.env.TUNNEL_AUTH === "true",
    nodeToken: process.env.NODE_RUNNER_TOKEN ?? null,
    hermesApiUrl: process.env.HERMES_API_URL ?? null,
    hermesApiKey: process.env.HERMES_API_KEY ?? null,
  };
}
