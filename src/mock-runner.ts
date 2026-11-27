import { TaskRow } from "./task-store.js";
import { ExecutionRunner, RunnerResult } from "./task-runner.js";

export const mockRunner: ExecutionRunner = async (
  task: TaskRow,
  signal: AbortSignal
): Promise<RunnerResult> => {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 500);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    });
  }).catch(() => {
    // Abort caught — handled below
  });

  if (signal.aborted) {
    return { success: false, summary: "Task was cancelled" };
  }

  return {
    success: true,
    summary: `Mock execution completed for: ${task.objective}`,
    result: {
      mock: true,
      objective: task.objective,
      timestamp: new Date().toISOString(),
    },
    artifacts: [],
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      duration_ms: 500,
    },
  };
};

/**
 * Creates a slow mock runner that takes a configurable delay.
 * Useful for testing timeouts, queue ordering, etc.
 */
export function createSlowMockRunner(delayMs: number): ExecutionRunner {
  return async (task: TaskRow, signal: AbortSignal): Promise<RunnerResult> => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    }).catch(() => {
      // Abort caught — handled below
    });

    if (signal.aborted) {
      return { success: false, summary: "Task was cancelled" };
    }

    return {
      success: true,
      summary: `Slow mock execution completed for: ${task.objective}`,
      result: {
        mock: true,
        slow: true,
        delayMs,
        objective: task.objective,
        timestamp: new Date().toISOString(),
      },
      artifacts: [],
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cost_usd: 0,
        duration_ms: delayMs,
      },
    };
  };
}

/**
 * Creates a non-cooperative runner that ignores the abort signal entirely.
 * Useful for testing hard timeout behavior.
 */
export function createNonCooperativeRunner(): ExecutionRunner {
  return async (_task: TaskRow, _signal: AbortSignal): Promise<RunnerResult> => {
    // Ignores abort signal entirely, runs for 60 seconds
    await new Promise(resolve => setTimeout(resolve, 60000));
    return { success: true, summary: "Should never complete in tests" };
  };
}
