import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { SubprocessRunner } from "../subprocess-runner.js";
import type { RunnerResult, ExecutionRunner } from "../task-runner.js";
import type { TaskRow } from "../task-store.js";
import { redactSecrets } from "../security.js";

export interface HermesAdapterConfig {
  hermesPath: string;
  hermesArgs?: string[];  // override for testing
  profile?: string;
  requiredProfile?: string;
  model?: string;
  maxTurns?: number;
  workspaceDir?: string;
}

interface HermesStreamEvent {
  type: string;
  content?: string;
  session_id?: string;
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
  cost?: number;
  duration_ms?: number;
}

export class HermesAdapter {
  private config: HermesAdapterConfig;
  private subprocessRunner: SubprocessRunner;

  constructor(config: HermesAdapterConfig) {
    this.config = config;
    this.subprocessRunner = new SubprocessRunner();
  }

  async execute(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
    // Check required profile exists before execution
    if (this.config.requiredProfile) {
      const profileDir = join(process.env.HOME ?? "/tmp", ".hermes", "profiles", this.config.requiredProfile);
      if (!existsSync(profileDir)) {
        return {
          success: false,
          summary: `Required Hermes profile '${this.config.requiredProfile}' not found`,
          errors: [`Profile directory does not exist: ${profileDir}`],
        };
      }
    }

    const args = this.config.hermesArgs ?? this.buildArgs(task);
    const result = await this.subprocessRunner.run(this.config.hermesPath, args, {
      timeout: task.timeout * 1000, killGrace: 3000, signal,
    });

    // Check for uncertain termination: SIGKILL sent but process death not confirmed
    if (result.killed && !result.terminationConfirmed) {
      return {
        success: false,
        summary: "Hermes execution terminated but process death could not be confirmed",
        errors: ["Uncertain subprocess termination"],
        warnings: ["Subprocess termination could not be confirmed after SIGKILL"],
        usage: { duration_ms: result.durationMs },
      };
    }

    if (result.timedOut) return { success: false, summary: `Hermes timed out after ${task.timeout}s`, errors: ["Timeout"], usage: { duration_ms: result.durationMs } };
    if (result.cancelled) return { success: false, summary: "Hermes cancelled", usage: { duration_ms: result.durationMs } };
    if (result.exitCode !== 0) return { success: false, summary: `Hermes exited with code ${result.exitCode}`, errors: [redactSecrets(result.stderr || "Non-zero exit")], usage: { duration_ms: result.durationMs } };

    return this.parseStreamOutput(result.stdout, result.durationMs);
  }

  private parseStreamOutput(stdout: string, durationMs: number): RunnerResult {
    if (!stdout.trim()) {
      return {
        success: false,
        summary: "Hermes produced empty output",
        errors: ["Empty stdout"],
        usage: { duration_ms: durationMs },
      };
    }

    const lines = stdout.trim().split("\n").filter(Boolean);
    const events: HermesStreamEvent[] = [];
    const textParts: string[] = [];

    for (const line of lines) {
      try {
        const event = JSON.parse(line) as HermesStreamEvent;
        if (!event.type || typeof event.type !== "string") continue; // Skip malformed events
        events.push(event);
        if (event.type === "text" && event.content) textParts.push(event.content);
        if (event.type === "error") {
          return {
            success: false,
            summary: redactSecrets(event.content ?? "Hermes error event"),
            errors: [redactSecrets(event.content ?? "Unknown error")],
            usage: { duration_ms: durationMs },
          };
        }
      } catch { /* skip non-JSON */ }
    }

    const endEvent = events.find(e => e.type === "end");
    const startEvent = events.find(e => e.type === "start");
    const summary = textParts[textParts.length - 1] ?? "Hermes execution completed";

    if (!endEvent) {
      return {
        success: false,
        summary: "Hermes execution incomplete: no terminal event received",
        warnings: ["Missing end event — output may be truncated"],
        result: { text_segments: textParts.length },
        usage: { duration_ms: durationMs },
      };
    }

    return {
      success: true,
      summary: redactSecrets(summary),
      result: { hermes_session_id: startEvent?.session_id, text_segments: textParts.length, total_events: events.length },
      usage: {
        input_tokens: endEvent.usage?.input_tokens,
        output_tokens: endEvent.usage?.output_tokens,
        cost_usd: endEvent.cost,
        duration_ms: endEvent.duration_ms ?? durationMs,
      },
    };
  }

  buildArgs(task: TaskRow): string[] {
    const args: string[] = [];

    // Profile selection MUST come before the subcommand
    // Verified via non-paid diagnostic: hermes -p ipgs status (2026-11-28)
    // Profile flag must precede the subcommand
    if (this.config.requiredProfile) {
      args.push("-p", this.config.requiredProfile);
    }

    // Subcommand and query
    args.push("chat", "-q", task.instructions, "--oneshot", "--format", "stream-json");

    if (this.config.model) args.push("--model", this.config.model);
    if (this.config.maxTurns) args.push("--max-turns", String(this.config.maxTurns));
    if (task.timeout) args.push("--run-budget", String(task.timeout));
    if (this.config.workspaceDir) {
      mkdirSync(this.config.workspaceDir, { recursive: true });
      args.push("--in", this.config.workspaceDir);
    }
    return args;
  }

  toRunner(): ExecutionRunner {
    return (task, signal) => this.execute(task, signal);
  }
}
