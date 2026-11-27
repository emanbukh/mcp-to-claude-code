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
}

export class SubprocessRunner {
  async run(command: string, args: string[], options: SubprocessOptions): Promise<SubprocessResult> {
    const killGrace = options.killGrace ?? 3000;
    const maxOutput = options.maxOutput ?? 10 * 1024 * 1024; // 10MB

    // Safe env — only PATH, HOME, LANG, TMPDIR from process.env + explicit overrides
    const safeEnv: Record<string, string> = {};
    for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) {
      const val = process.env[key];
      if (val !== undefined) safeEnv[key] = val;
    }
    if (options.env) {
      Object.assign(safeEnv, options.env);
    }

    const startTime = Date.now();

    const child: ChildProcess = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: safeEnv,
      cwd: options.cwd,
      detached: true, // creates a new process group so we can kill all children
    });
    // Prevent the child from keeping Node's event loop alive
    child.unref();

    let timedOut = false;
    let cancelled = false;
    let killed = false;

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

    const terminate = (reason: "timeout" | "abort") => {
      if (reason === "timeout") timedOut = true;
      else cancelled = true;

      killGroup("SIGTERM");

      const killTimer = setTimeout(() => {
        killed = true;
        killGroup("SIGKILL");
      }, killGrace);

      // Don't prevent Node from exiting if the test suite finishes
      if (killTimer.unref) killTimer.unref();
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
      child.on("close", (exitCode) => {
        clearTimeout(timeoutHandle);
        if (abortListener && options.signal) {
          options.signal.removeEventListener("abort", abortListener);
        }

        const durationMs = Date.now() - startTime;
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");

        resolve({
          exitCode,
          stdout,
          stderr,
          pid: child.pid,
          timedOut,
          cancelled,
          killed,
          durationMs,
        });
      });
    });
  }
}
