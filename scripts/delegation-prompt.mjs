/**
 * System-prompt section telling a node runner's Claude how to delegate to
 * Hermes through the gateway. The token is task-scoped and stops working
 * once the task leaves RUNNING; the node token is never exposed to Claude.
 */
export function delegationPrompt(gatewayUrl, token) {
  const h = `-H "X-Delegation-Token: ${token}"`;
  return [
    `## Hermes Delegation Interface`,
    `Hermes (DeepSeek) is available for bounded sub-tasks such as document extraction, drafting and routine analysis. Verify anything it returns before relying on it.`,
    `Use curl from your Bash tool:`,
    ``,
    `### Delegate task (returns a child task_id):`,
    `curl -s -X POST ${gatewayUrl}/internal/delegate \\`,
    `  -H "Content-Type: application/json" \\`,
    `  ${h} \\`,
    `  -d '{"objective":"<what hermes should do>","instructions":"<detailed instructions>","timeout":60}'`,
    ``,
    `### Check child status/result (poll until EXECUTION_COMPLETED or FAILED):`,
    `curl -s ${gatewayUrl}/internal/task/CHILD_TASK_ID ${h}`,
    ``,
    `### Cancel child:`,
    `curl -s -X POST ${gatewayUrl}/internal/task/CHILD_TASK_ID/cancel ${h}`,
    ``,
    `Limits: at most 5 children per task, no nested delegation, the token expires with this task.`,
  ].join("\n");
}
