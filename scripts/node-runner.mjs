#!/usr/bin/env node
/**
 * IUCos Node Runner — connects this Mac to the IUCos gateway on Coolify.
 *
 * Usage:
 *   node scripts/node-runner.mjs
 *
 * Environment:
 *   IUCOS_GATEWAY_URL  — Gateway URL (default: https://iucos.multiversity.cloud)
 *   IUCOS_NODE_ID      — Node identifier (default: auto-detected hostname)
 *   IUCOS_MACHINE_NAME — Friendly name (default: hostname)
 *   IUCOS_WORKSPACE    — Project workspace path (default: cwd)
 *   HEARTBEAT_INTERVAL — Seconds between heartbeats (default: 30)
 *   POLL_INTERVAL      — Seconds between task polls (default: 5)
 *   CLAUDE_MODEL       — Model for tasks (default: haiku). Auth is the machine's Claude login.
 *   IUCOS_NODE_TOKEN   — Sent as X-Node-Token; must match the gateway's NODE_RUNNER_TOKEN
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostname, platform, arch } from "node:os";
import { existsSync } from "node:fs";
import { delegationPrompt } from "./delegation-prompt.mjs";

const execFileAsync = promisify(execFile);

const GATEWAY = process.env.IUCOS_GATEWAY_URL ?? "https://iucos.multiversity.cloud";
const NODE_ID = process.env.IUCOS_NODE_ID ?? hostname().replace(/\.local$/, "").toLowerCase().replace(/[^a-z0-9-]/g, "-");
const MACHINE_NAME = process.env.IUCOS_MACHINE_NAME ?? hostname();
const WORKSPACE = process.env.IUCOS_WORKSPACE ?? process.cwd();
const HEARTBEAT_INTERVAL = parseInt(process.env.HEARTBEAT_INTERVAL ?? "30", 10) * 1000;
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL ?? "5", 10) * 1000;
const CLAUDE_PATH = process.env.CLAUDE_PATH ?? "/Users/eb/.local/bin/claude";
const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "haiku";
const AUTH = process.env.IUCOS_NODE_TOKEN ? { "X-Node-Token": process.env.IUCOS_NODE_TOKEN } : {};

let running = true;
let activeTaskId = null;

function log(msg) {
  console.log(`[${new Date().toISOString()}] [${NODE_ID}] ${msg}`);
}

async function detectClaude() {
  try {
    const { stdout } = await execFileAsync(CLAUDE_PATH, ["--version"], { timeout: 10000 });
    return { available: true, version: stdout.trim().replace(" (Claude Code)", "") };
  } catch {
    return { available: false, version: null };
  }
}

async function register() {
  const claude = await detectClaude();
  const body = {
    node_id: NODE_ID,
    machine_name: MACHINE_NAME,
    os: platform(),
    arch: arch(),
    claude_available: claude.available,
    claude_version: claude.version,
    workspace_path: WORKSPACE,
  };

  const res = await fetch(`${GATEWAY}/internal/node/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...AUTH },
    body: JSON.stringify(body),
  });

  if (!res.ok) throw new Error(`Registration failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  log(`Registered: ${data.node?.status} | Claude: ${claude.available ? claude.version : "unavailable"}`);
  return data;
}

async function heartbeat() {
  try {
    const res = await fetch(`${GATEWAY}/internal/node/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ node_id: NODE_ID }),
    });
    // A restarted gateway forgets nodes and answers 200 {ok:false}; re-register then too
    const known = res.ok && (await res.json().catch(() => ({})))?.ok === true;
    if (!known) {
      log(`Heartbeat not acknowledged (${res.status}); re-registering`);
      await register();
    }
  } catch (err) {
    log(`Heartbeat error: ${err.message}`);
  }
}

async function pollForTasks() {
  if (activeTaskId) return; // Already executing

  try {
    const res = await fetch(`${GATEWAY}/internal/node/poll?node_id=${NODE_ID}`, { headers: AUTH });
    if (!res.ok) return;
    const data = await res.json();
    if (data.task) {
      await executeTask(data.task, data.delegation);
    }
  } catch {
    // Poll failures are silent — gateway may be temporarily unavailable
  }
}

async function executeTask(task, delegation) {
  activeTaskId = task.task_id;
  log(`Executing task: ${task.task_id} | Mode: ${task.execution_mode} | Objective: ${task.objective?.substring(0, 60)}`);

  try {
    if (task.execution_mode === "claude") {
      await executeClaude(task, delegation);
    } else {
      log(`Unsupported execution mode: ${task.execution_mode}`);
      await reportResult(task.task_id, { success: false, summary: `Node runner doesn't support mode: ${task.execution_mode}` });
    }
  } catch (err) {
    log(`Task error: ${err.message}`);
    await reportResult(task.task_id, { success: false, summary: `Execution error: ${err.message}` });
  } finally {
    activeTaskId = null;
  }
}

async function executeClaude(task, delegation) {
  const args = [
    "-p", `# Task: ${task.task_id}\nObjective: ${task.objective}\n\n${task.instructions}`,
    "--output-format", "json",
    "--no-session-persistence",
    "--dangerously-skip-permissions",
    // Not --bare: it forces ANTHROPIC_API_KEY auth. Use the machine's Claude login
    // and isolate instead — no MCP servers, no user settings/plugins/hooks, no skills.
    "--strict-mcp-config",
    "--setting-sources", "project",
    "--disable-slash-commands",
    "--model", CLAUDE_MODEL,
  ];

  if (task.budget_usd) args.push("--max-budget-usd", String(task.budget_usd));
  args.push("--max-turns", "10");
  if (delegation?.token) args.push("--append-system-prompt", delegationPrompt(GATEWAY, delegation.token));

  log(`Running Claude Code...`);
  const { stdout, stderr } = await execFileAsync(CLAUDE_PATH, args, {
    timeout: (task.timeout ?? 120) * 1000,
    cwd: WORKSPACE,
    maxBuffer: 10 * 1024 * 1024,
  });

  let parsed;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    await reportResult(task.task_id, { success: false, summary: "Failed to parse Claude output" });
    return;
  }

  const result = {
    success: !parsed.is_error,
    summary: parsed.result ?? "Completed",
    usage: {
      input_tokens: parsed.usage?.input_tokens,
      output_tokens: parsed.usage?.output_tokens,
      cost_usd: parsed.total_cost_usd,
      duration_ms: parsed.duration_ms,
    },
    result: { session_id: parsed.session_id, stop_reason: parsed.stop_reason },
  };

  log(`Claude finished: ${result.success ? "SUCCESS" : "FAILED"} | Cost: $${result.usage.cost_usd ?? "?"}`);
  await reportResult(task.task_id, result);
}

async function reportResult(taskId, result) {
  try {
    await fetch(`${GATEWAY}/internal/node/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ node_id: NODE_ID, task_id: taskId, ...result }),
    });
  } catch (err) {
    log(`Failed to report result: ${err.message}`);
  }
}

// --- Main loop ---

async function main() {
  log(`IUCos Node Runner starting`);
  log(`Gateway: ${GATEWAY}`);
  log(`Node ID: ${NODE_ID}`);
  log(`Workspace: ${WORKSPACE}`);
  log(`Claude: ${CLAUDE_PATH}`);

  // Register on startup
  await register();

  // Heartbeat loop
  const hbInterval = setInterval(heartbeat, HEARTBEAT_INTERVAL);

  // Poll loop
  const pollInterval = setInterval(pollForTasks, POLL_INTERVAL);

  // Graceful shutdown
  const shutdown = () => {
    log("Shutting down...");
    running = false;
    clearInterval(hbInterval);
    clearInterval(pollInterval);
    // Deregister
    fetch(`${GATEWAY}/internal/node/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ node_id: NODE_ID, status: "OFFLINE" }),
    }).catch(() => {}).finally(() => process.exit(0));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  log("Node runner active. Press Ctrl+C to stop.");
}

main().catch(err => {
  console.error("Fatal:", err);
  process.exit(1);
});
