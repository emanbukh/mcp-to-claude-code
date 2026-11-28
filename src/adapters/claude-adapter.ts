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
  claudeMdPath?: string;
  port?: number;
  authToken?: string | null;
  delegationManager?: { createDelegationToken(parentTaskId: string): string };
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

    // Check for uncertain termination: SIGKILL sent but process death not confirmed
    if (result.killed && !result.terminationConfirmed) {
      return {
        success: false,
        summary: "Execution terminated but process death could not be confirmed",
        errors: ["Uncertain subprocess termination"],
        warnings: ["Subprocess termination could not be confirmed after SIGKILL"],
        usage: { duration_ms: result.durationMs },
      };
    }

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

    if (parsed.type !== "result") {
      return { success: false, summary: `Invalid Claude response type: ${parsed.type} (expected 'result')`, errors: [`Expected type='result', got '${parsed.type}'`], usage: { duration_ms: result.durationMs } };
    }

    if (parsed.is_error) return { success: false, summary: redactSecrets(parsed.result ?? "Claude Code error"), errors: parsed.errors?.map(redactSecrets) ?? ["Unknown error"], usage: this.extractUsage(parsed, result.durationMs) };

    if (parsed.subtype && parsed.subtype !== "success") {
      return { success: false, summary: `Unexpected Claude response subtype: ${parsed.subtype}`, errors: [`subtype=${parsed.subtype}`], warnings: [`Non-success subtype: ${parsed.subtype}`], usage: this.extractUsage(parsed, result.durationMs) };
    }

    return {
      success: true,
      summary: redactSecrets(parsed.result ?? "Claude Code execution completed"),
      result: { claude_session_id: parsed.session_id, stop_reason: parsed.stop_reason },
      usage: this.extractUsage(parsed, result.durationMs),
    };
  }

  buildArgs(task: TaskRow): string[] {
    // Build a structured prompt containing the full task contract
    const contract = [
      `# Task: ${task.task_id}`,
      `Trace: ${task.trace_id}`,
      `Project: ${task.project_id}`,
      `Objective: ${task.objective}`,
      ``,
      `## Instructions`,
      task.instructions,
    ];

    if (task.constraints) {
      contract.push(``, `## Constraints`);
      const constraints = JSON.parse(task.constraints) as string[];
      constraints.forEach(c => contract.push(`- ${c}`));
    }
    if (task.source_references) {
      contract.push(``, `## Source References`);
      const refs = JSON.parse(task.source_references) as string[];
      refs.forEach(r => contract.push(`- ${r}`));
    }
    if (task.acceptance_criteria) {
      contract.push(``, `## Acceptance Criteria`);
      const criteria = JSON.parse(task.acceptance_criteria) as string[];
      criteria.forEach(c => contract.push(`- ${c}`));
    }
    if (task.required_deliverables) {
      contract.push(``, `## Required Deliverables`);
      const deliverables = JSON.parse(task.required_deliverables) as string[];
      deliverables.forEach(d => contract.push(`- ${d}`));
    }

    contract.push(``, `## Limits`);
    contract.push(`- Risk: ${task.risk_classification}`);
    contract.push(`- Timeout: ${task.timeout}s`);
    if (task.budget_usd) contract.push(`- Budget: $${task.budget_usd}`);

    // Create artifact output directory and add to contract
    const taskArtifactDir = path.join(this.config.runtimeDir ?? "./runtime", "artifacts", task.project_id, task.task_id, "deliverables");
    fs.mkdirSync(taskArtifactDir, { recursive: true });
    contract.push(``, `## Output Directory`);
    contract.push(`Save ALL generated files to: ${taskArtifactDir}`);
    contract.push(`Do not create files outside this directory.`);

    const prompt = contract.join("\n");

    // Use -p directly — the subprocess runner doesn't use shell so no arg limit issues
    const args = [
      "-p", prompt,
      "--output-format", "json",
      "--no-session-persistence",
      // Skip permission prompts: subprocess has no interactive user.
      // Env is filtered by SubprocessRunner (no secrets leak).
      // Workspace is restricted via --add-dir.
      "--dangerously-skip-permissions",
      // Skip hooks, skills, plugins — prevents brainstorming intercept
      "--bare",
    ];

    // Add artifact directory for Claude to write to
    args.push("--add-dir", taskArtifactDir);

    if (this.config.model) args.push("--model", this.config.model);
    if (task.budget_usd) args.push("--max-budget-usd", String(task.budget_usd));
    if (this.config.maxTurns) args.push("--max-turns", String(this.config.maxTurns));

    // Build a single appended system prompt combining CLAUDE.md content and delegation interface
    // Claude Code does not allow both --append-system-prompt and --append-system-prompt-file
    const appendParts: string[] = [];

    // Load CLAUDE.md content if configured
    if (this.config.claudeMdPath) {
      try {
        const claudeMd = fs.readFileSync(this.config.claudeMdPath, "utf-8");
        appendParts.push(claudeMd);
      } catch { /* CLAUDE.md not found — skip */ }
    }

    // Workspace isolation
    if (this.config.runtimeDir && task.project_id) {
      const workspaceDir = path.join(this.config.runtimeDir, "workspaces", task.project_id);
      fs.mkdirSync(workspaceDir, { recursive: true });
      args.push("--add-dir", workspaceDir);
    }

    // Autonomous execution policy — prevent brainstorming/interactive workflows
    appendParts.push([
      `## Execution Policy: AUTONOMOUS`,
      `This is a remote MCP task. Execute autonomously:`,
      `- Do NOT enter brainstorming workflows`,
      `- Do NOT request visual companion approval`,
      `- Do NOT stop after presenting a plan`,
      `- Make reasonable implementation decisions`,
      `- Create the requested deliverables directly`,
      `- Save output files to the designated Output Directory`,
      `- If essential information is missing, return a JSON error with "clarification_required": true`,
    ].join("\n"));

    // Delegation interface — tell Claude Code how to delegate to Hermes
    if (this.config.port) {
      let delegationToken: string | undefined;
      if (this.config.delegationManager) {
        try {
          delegationToken = this.config.delegationManager.createDelegationToken(task.task_id);
        } catch { /* Parent may not qualify */ }
      }

      const authHeader = delegationToken
        ? `-H "X-Delegation-Token: ${delegationToken}"`
        : (this.config.authToken ? `-H "Authorization: Bearer ${this.config.authToken}"` : '');

      appendParts.push([
        `## Hermes Delegation Interface`,
        `To delegate work to Hermes, use curl from your Bash tool:`,
        ``,
        `### Delegate task:`,
        `curl -s -X POST http://127.0.0.1:${this.config.port}/internal/delegate \\`,
        `  -H "Content-Type: application/json" \\`,
        authHeader ? `  ${authHeader} \\` : '',
        `  -d '{"objective":"<describe what hermes should do>","instructions":"<detailed instructions>","timeout":60}'`,
        ``,
        `### Check child status/result:`,
        `curl -s http://127.0.0.1:${this.config.port}/internal/task/CHILD_TASK_ID ${authHeader ? `\\\n  ${authHeader}` : ''}`,
        ``,
        `### Cancel child:`,
        `curl -s -X POST http://127.0.0.1:${this.config.port}/internal/task/CHILD_TASK_ID/cancel ${authHeader ? `\\\n  ${authHeader}` : ''}`,
      ].filter(Boolean).join("\n"));
    }

    if (appendParts.length > 0) {
      args.push("--append-system-prompt", appendParts.join("\n\n"));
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
