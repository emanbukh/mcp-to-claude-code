import type { RunnerResult, ExecutionRunner } from "../task-runner.js";
import type { TaskRow } from "../task-store.js";
import { redactSecrets } from "../security.js";

export interface HermesApiConfig {
  apiUrl: string;      // e.g. http://hermes-agent-xxx:9119
  apiKey: string;      // API_SERVER_KEY value
  model?: string;      // default deepseek-v4-flash
  maxTokens?: number;
}

export class HermesApiAdapter {
  private config: HermesApiConfig;

  constructor(config: HermesApiConfig) {
    this.config = config;
  }

  async execute(task: TaskRow, signal: AbortSignal): Promise<RunnerResult> {
    const startTime = Date.now();

    try {
      const response = await fetch(`${this.config.apiUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model ?? "deepseek-v4-flash",
          messages: [
            { role: "system", content: "You are a helpful execution agent. Complete the task and return structured results." },
            { role: "user", content: `Objective: ${task.objective}\n\nInstructions:\n${task.instructions}` },
          ],
          max_tokens: this.config.maxTokens ?? 4096,
        }),
        signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        return {
          success: false,
          summary: `Hermes API error: ${response.status}`,
          errors: [redactSecrets(errorText.substring(0, 500))],
          usage: { duration_ms: Date.now() - startTime },
        };
      }

      const data = await response.json() as any;
      const choice = data.choices?.[0];
      const content = choice?.message?.content ?? "";
      const usage = data.usage;

      // Hermes relays upstream provider failures as the completion text with HTTP 200
      if (!content.trim() || /^(HTTP \d{3}:|Error code: \d{3})/.test(content.trim())) {
        return {
          success: false,
          summary: content.trim() ? "Hermes provider error" : "Hermes returned an empty completion",
          errors: content.trim() ? [redactSecrets(content.substring(0, 500))] : [],
          usage: {
            input_tokens: usage?.prompt_tokens,
            output_tokens: usage?.completion_tokens,
            duration_ms: Date.now() - startTime,
          },
        };
      }

      return {
        success: true,
        summary: redactSecrets(content.substring(0, 500)),
        result: {
          hermes_api: true,
          content: redactSecrets(content),
          model: data.model,
          finish_reason: choice?.finish_reason,
        },
        usage: {
          input_tokens: usage?.prompt_tokens,
          output_tokens: usage?.completion_tokens,
          duration_ms: Date.now() - startTime,
        },
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { success: false, summary: "Hermes API request cancelled", usage: { duration_ms: Date.now() - startTime } };
      }
      return {
        success: false,
        summary: `Hermes API error: ${err instanceof Error ? err.message : String(err)}`,
        errors: [redactSecrets(String(err))],
        usage: { duration_ms: Date.now() - startTime },
      };
    }
  }

  toRunner(): ExecutionRunner {
    return (task, signal) => this.execute(task, signal);
  }
}
