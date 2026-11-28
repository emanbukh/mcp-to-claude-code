import { spawn, type ChildProcess } from "node:child_process";

export interface SubprocessOptions {
  timeout: number; // ms
  killGrace?: number; // ms after SIGTERM before SIGKILL (default 3000)
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
  maxOutput?: number; // bytes (default 10MB)
}

export interface SubprocessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  pid: number | undefined;
  timedOut: boolean;
  cancelled: boolean;
  killed: boolean;
  durationMs: number;
  error?: string;
  terminationConfirmed: boolean;
}

export class SubprocessRunner {
  async run(command: string, args: string[], options: SubprocessOptions): Promise<SubprocessResult> {
    const killGrace = options.killGrace ?? 3000;
    const maxOutput = options.maxOutput ?? 10 * 1024 * 1024; // 10MB

    // Safe env — essential vars for subprocess operation (no API keys or secrets)
    const safeEnv: Record<string, string> = {};
    const SAFE_VARS = [
      "PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TERM",
      // XDG vars needed for credential storage access
      "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR",
    ];
    for (const key of SAFE_VARS) {
      const val = process.env[key];
      if (val !== undefined) safeEnv[key] = val;
    }
    if (options.env) {
      Object.assign(safeEnv, options.env);
    }

    const startTime = Date.now();

    let spawnError: Error | undefined;
    let settled = false;
    let child: ChildProcess;

    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: safeEnv,
        cwd: options.cwd,
        detached: true, // creates a new process group so we can kill all children
      });
    } catch (err) {
      // Synchronous spawn failure (rare, but possible)
      return {
        exitCode: null,
        stdout: "",
        stderr: "",
        pid: undefined,
        timedOut: false,
        cancelled: false,
        killed: false,
        durationMs: Date.now() - startTime,
        error: err instanceof Error ? err.message : String(err),
        terminationConfirmed: true, // no process was created
      };
    }

    // Prevent the child from keeping Node's event loop alive
    child.unref();

    let timedOut = false;
    let cancelled = false;
    let killed = false;
    let terminationConfirmed = false;

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;

    child.stdout?.on("data", (chunk: Buffer) => {
      const remaining = maxOutput - stdoutBytes;
      if (remaining > 0) {
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const remaining = maxOutput - stderrBytes;
      if (remaining > 0) {
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      }
    });

    const killGroup = (signal: "SIGTERM" | "SIGKILL") => {
      const pid = child.pid;
      if (pid === undefined) return;
      try {
        // Negative pid kills the entire process group
        process.kill(-pid, signal);
      } catch {
        // process group may already be gone; try direct kill as fallback
        try {
          child.kill(signal);
        } catch {
          // process may already be gone
        }
      }
    };

    let killHandle: ReturnType<typeof setTimeout> | undefined;

    const terminate = (reason: "timeout" | "abort") => {
      if (reason === "timeout") timedOut = true;
      else cancelled = true;

      killGroup("SIGTERM");

      killHandle = setTimeout(() => {
        killed = true;
        killGroup("SIGKILL");

        // Confirm process termination after SIGKILL
        setTimeout(() => {
          try {
            if (child.pid) process.kill(child.pid, 0);
            // Process is STILL alive — cannot confirm termination
          } catch {
            // Process is dead — good
            terminationConfirmed = true;
          }
        }, 100);
      }, killGrace);

      // Don't prevent Node from exiting if the test suite finishes
      if (killHandle.unref) killHandle.unref();
    };

    const timeoutHandle = setTimeout(() => terminate("timeout"), options.timeout);
    if (timeoutHandle.unref) timeoutHandle.unref();

    let abortListener: (() => void) | undefined;
    if (options.signal) {
      if (options.signal.aborted) {
        // Already aborted before we even started
        terminate("abort");
      } else {
        abortListener = () => terminate("abort");
        options.signal.addEventListener("abort", abortListener, { once: true });
      }
    }

    return new Promise<SubprocessResult>((resolve) => {
      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;

        clearTimeout(timeoutHandle);
        if (killHandle) clearTimeout(killHandle);
        if (abortListener && options.signal) {
          options.signal.removeEventListener("abort", abortListener);
        }

        const durationMs = Date.now() - startTime;
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");

        // If we got a close event, the process is dead
        if (!terminationConfirmed) {
          terminationConfirmed = true;
        }

        resolve({
          exitCode,
          stdout,
          stderr,
          pid: child.pid,
          timedOut,
          cancelled,
          killed,
          durationMs,
          error: spawnError?.message,
          terminationConfirmed,
        });
      };

      child.on("error", (err) => {
        spawnError = err;
        finish(null);
      });

      child.on("close", (exitCode) => {
        finish(exitCode);
      });
    });
  }
}
