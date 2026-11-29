import type { TaskStore, TaskRow } from "./task-store.js";
import { TaskStatus } from "./schemas.js";

/**
 * Atomically claims the oldest waiting claude task for a node and marks it RUNNING.
 * RUNNING is what lets the task obtain a Hermes delegation token, and it keeps
 * the task from being handed to another node.
 */
export function claimTaskForNode(store: TaskStore, nodeId: string): TaskRow | null {
  const claim = store.db.transaction((): string | null => {
    const row = store.db.prepare(`
      SELECT task_id FROM tasks
      WHERE status IN ('CREATED', 'QUEUED', 'VALIDATED')
        AND execution_mode = 'claude'
        AND (node_id = ? OR node_id IS NULL)
      ORDER BY created_at ASC LIMIT 1
    `).get(nodeId) as { task_id: string } | undefined;
    if (!row) return null;
    const changed = store.db.prepare(
      "UPDATE tasks SET node_id = ? WHERE task_id = ? AND (node_id = ? OR node_id IS NULL)"
    ).run(nodeId, row.task_id, nodeId).changes;
    return changed === 1 ? row.task_id : null;
  });

  const taskId = claim.immediate();
  if (!taskId) return null;
  store.updateStatus(taskId, TaskStatus.RUNNING);
  store.appendLog(taskId, "info", `Task claimed by node: ${nodeId}`);
  return store.getTask(taskId) ?? null;
}

export function ownsTask(store: TaskStore, nodeId: string, taskId: string): boolean {
  return store.getTask(taskId)?.node_id === nodeId;
}
