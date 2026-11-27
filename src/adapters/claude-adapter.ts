import path from "node:path";
import fs from "node:fs";
import { SubprocessRunner } from "../subprocess-runner.js";
import type { RunnerResult, ExecutionRunner } from "../task-runner.js";
import type { TaskRow } from "../task-store.js";
import { redactSecrets } from "../security.js";

export interface ClaudeAdapterConfig {
  claudePath: string;
  claudeArgs?: string[];  // override for testing (replaces buildArgs)
  model?: string;
  maxBudgetUsd?: number;
  maxTurns?: number;
  runtimeDir?: string;
}

interface ClaudeJsonOutput {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  duration_ms?: number;
  session_id?: string;
  total_cost_usd?: number;
  stop_reason?: string;
  errors?: string[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

export class ClaudeAdapter {
  private config: ClaudeAdapterConfig;
  private subprocessRunner: SubprocessRunner;

  constructor(config: ClaudeAdapterConfig) {
    this.config = config;
    this.subprocessRunner = new SubprocessRunner();
  }

  async execute(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
    const args = this.config.claudeArgs ?? this.buildArgs(task);
    const result = await this.subprocessRunner.run(this.config.claudePath, args, {
      timeout: task.timeout * 1000,
      killGrace: 3000,
      signal,
    });

    if (result.timedOut) return { success: false, summary: `Claude Code timed out after ${task.timeout}s`, errors: ["Execution timeout"], usage: { duration_ms: result.durationMs } };
    if (result.cancelled) return { success: false, summary: "Claude Code execution cancelled", usage: { duration_ms: result.durationMs } };
    if (result.exitCode !== 0) return { success: false, summary: `Claude Code exited with code ${result.exitCode}`, errors: [redactSecrets(result.stderr || "Non-zero exit code")], usage: { duration_ms: result.durationMs } };

    if (!result.stdout.trim()) {
      return { success: false, summary: "Claude Code produced empty output", errors: ["Empty stdout"], usage: { duration_ms: result.durationMs } };
    }

    let parsed: ClaudeJsonOutput;
    try { parsed = JSON.parse(result.stdout.trim()); }
    catch { return { success: false, summary: "Failed to parse Claude Code JSON output", errors: ["JSON parse error"], usage: { duration_ms: result.durationMs } }; }

    if (!parsed.type) {
      return { success: false, summary: "Claude Code output missing required 'type' field", errors: ["Missing 'type' field in output"], usage: { duration_ms: result.durationMs } };
    }

    if (parsed.is_error) return { success: false, summary: redactSecrets(parsed.result ?? "Claude Code error"), errors: parsed.errors?.map(redactSecrets) ?? ["Unknown error"], usage: this.extractUsage(parsed, result.durationMs) };

    return {
      success: true,
      summary: redactSecrets(parsed.result ?? "Claude Code execution completed"),
      result: { claude_session_id: parsed.session_id, stop_reason: parsed.stop_reason },
      usage: this.extractUsage(parsed, result.durationMs),
    };
  }

  private buildArgs(task: TaskRow): string[] {
    const args = ["-p", task.instructions, "--output-format", "json", "--no-session-persistence"];
    if (this.config.model) args.push("--model", this.config.model);
    if (task.budget_usd) args.push("--max-budget-usd", String(task.budget_usd));
    if (this.config.maxTurns) args.push("--max-turns", String(this.config.maxTurns));
    if (task.project_id && this.config.runtimeDir) {
      const workspaceDir = path.join(this.config.runtimeDir, "workspaces", task.project_id);
      fs.mkdirSync(workspaceDir, { recursive: true });
      args.push("--add-dir", workspaceDir);
    }
    return args;
  }

  private extractUsage(parsed: ClaudeJsonOutput, durationMs: number): RunnerResult["usage"] {
    return {
      input_tokens: parsed.usage?.input_tokens,
      output_tokens: parsed.usage?.output_tokens,
      cache_creation_tokens: parsed.usage?.cache_creation_input_tokens,
      cache_read_tokens: parsed.usage?.cache_read_input_tokens,
      cost_usd: parsed.total_cost_usd,
      duration_ms: parsed.duration_ms ?? durationMs,
    };
  }

  toRunner(): ExecutionRunner {
    return (task, signal) => this.execute(task, signal);
  }
}
