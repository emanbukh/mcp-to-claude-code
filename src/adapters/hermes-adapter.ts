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
  // text events use "text" field; some use "content"
  text?: string;
  content?: string;
  session_id?: string;
  exit_code?: number;
  error?: string;
  // "result" terminal event uses "tokens" object
  tokens?: { input?: number; output?: number; total?: number; cache_read?: number; cache_write?: number };
  // Legacy "end" event format (mock scripts)
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
  cost?: number;
  duration_ms?: number;
  timestamp?: number;
  subtype?: string;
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

    // Hermes stream-json outputs errors IN the stream even with non-zero exit codes
    // Always try to parse the stream first to get structured error info
    if (result.stdout.trim()) {
      return this.parseStreamOutput(result.stdout, result.durationMs);
    }

    if (result.exitCode !== 0) return { success: false, summary: `Hermes exited with code ${result.exitCode}`, errors: [redactSecrets(result.stderr || "Non-zero exit")], usage: { duration_ms: result.durationMs } };

    return { success: false, summary: "Hermes produced empty output", errors: ["Empty stdout"], usage: { duration_ms: result.durationMs } };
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
        // Text events: Hermes uses "text" field, mock scripts may use "content"
        const textContent = event.text ?? event.content;
        if (event.type === "text" && textContent) textParts.push(textContent);
        // Error in "result" terminal event
        if (event.type === "result" && event.error) {
          return {
            success: false,
            summary: redactSecrets(event.error),
            errors: [redactSecrets(event.error)],
            usage: { duration_ms: event.duration_ms ?? durationMs },
          };
        }
        if (event.type === "error") {
          return {
            success: false,
            summary: redactSecrets(textContent ?? event.error ?? "Hermes error event"),
            errors: [redactSecrets(textContent ?? event.error ?? "Unknown error")],
            usage: { duration_ms: durationMs },
          };
        }
      } catch { /* skip non-JSON lines (session IDs, progress bars, etc.) */ }
    }

    // Terminal event: Hermes uses "result", mock scripts use "end"
    const terminalEvent = events.find(e => e.type === "result" || e.type === "end");
    const initEvent = events.find(e => e.type === "system" && e.subtype === "init");
    const startEvent = initEvent ?? events.find(e => e.type === "start");
    const summary = textParts[textParts.length - 1] ?? "Hermes execution completed";

    if (!terminalEvent) {
      return {
        success: false,
        summary: "Hermes execution incomplete: no terminal event received",
        warnings: ["Missing terminal event — output may be truncated"],
        result: { text_segments: textParts.length, raw_text: textParts.join("\n") },
        usage: { duration_ms: durationMs },
      };
    }

    // Extract usage from terminal event — Hermes uses "tokens", mock uses "usage"
    const hermesTokens = terminalEvent.tokens;
    const legacyUsage = terminalEvent.usage;
    const inputTokens = hermesTokens?.input ?? legacyUsage?.input_tokens;
    const outputTokens = hermesTokens?.output ?? legacyUsage?.output_tokens;

    return {
      success: true,
      summary: redactSecrets(summary),
      result: {
        hermes_session_id: terminalEvent.session_id ?? startEvent?.session_id,
        text_segments: textParts.length,
        total_events: events.length,
        raw_text: textParts.join("\n"),
      },
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_usd: terminalEvent.cost,
        duration_ms: terminalEvent.duration_ms ?? durationMs,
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
    // Note: --run-budget is NOT supported via Hermes gateway multiplexer
    // Timeout is enforced at process level by SubprocessRunner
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
