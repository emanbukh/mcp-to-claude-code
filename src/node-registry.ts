import Database from "better-sqlite3";

export interface NodeInfo {
  node_id: string;
  machine_name: string;
  os?: string;
  arch?: string;
  claude_available?: boolean;
  claude_version?: string;
  hermes_available?: boolean;
  workspace_path?: string;
}

export interface NodeRow {
  node_id: string;
  machine_name: string;
  os: string | null;
  arch: string | null;
  claude_available: number;
  claude_version: string | null;
  hermes_available: number;
  workspace_path: string | null;
  status: string;
  last_heartbeat: string | null;
  active_task_ids: string | null;
  registered_at: string;
  updated_at: string;
}

export class NodeRegistry {
  constructor(private db: Database.Database) {}

  register(info: NodeInfo): NodeRow {
    const now = new Date().toISOString();
    const existing = this.getNode(info.node_id);
    if (existing) {
      // Update existing node
      this.db.prepare(`UPDATE nodes SET machine_name=?, os=?, arch=?, claude_available=?, claude_version=?, hermes_available=?, workspace_path=?, status='ONLINE', last_heartbeat=?, updated_at=? WHERE node_id=?`)
        .run(info.machine_name, info.os ?? null, info.arch ?? null, info.claude_available ? 1 : 0, info.claude_version ?? null, info.hermes_available ? 1 : 0, info.workspace_path ?? null, now, now, info.node_id);
    } else {
      this.db.prepare(`INSERT INTO nodes (node_id, machine_name, os, arch, claude_available, claude_version, hermes_available, workspace_path, status, last_heartbeat, registered_at, updated_at) VALUES (?,?,?,?,?,?,?,?,'ONLINE',?,?,?)`)
        .run(info.node_id, info.machine_name, info.os ?? null, info.arch ?? null, info.claude_available ? 1 : 0, info.claude_version ?? null, info.hermes_available ? 1 : 0, info.workspace_path ?? null, now, now, now);
    }
    return this.getNode(info.node_id)!;
  }

  heartbeat(nodeId: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare("UPDATE nodes SET last_heartbeat=?, status='ONLINE', updated_at=? WHERE node_id=?").run(now, now, nodeId);
    return result.changes > 0;
  }

  getNode(nodeId: string): NodeRow | undefined {
    return this.db.prepare("SELECT * FROM nodes WHERE node_id=?").get(nodeId) as NodeRow | undefined;
  }

  listNodes(): NodeRow[] {
    return this.db.prepare("SELECT * FROM nodes ORDER BY updated_at DESC").all() as NodeRow[];
  }

  getOnlineNodes(): NodeRow[] {
    return this.db.prepare("SELECT * FROM nodes WHERE status='ONLINE'").all() as NodeRow[];
  }

  setOffline(nodeId: string): void {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE nodes SET status='OFFLINE', updated_at=? WHERE node_id=?").run(now, nodeId);
  }

  // Mark nodes as OFFLINE if no heartbeat in 5 minutes
  expireStaleNodes(maxAgeMs: number = 300000): string[] {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const stale = this.db.prepare("SELECT node_id FROM nodes WHERE status='ONLINE' AND last_heartbeat < ?").all(cutoff) as Array<{ node_id: string }>;
    for (const { node_id } of stale) {
      this.setOffline(node_id);
    }
    return stale.map(s => s.node_id);
  }

  acquireOwnership(nodeId: string, projectId: string): boolean {
    const now = new Date().toISOString();
    // Only one node can own a project at a time
    const existing = this.db.prepare("SELECT node_id FROM development_ownership WHERE project_id=? AND released_at IS NULL").get(projectId) as { node_id: string } | undefined;
    if (existing && existing.node_id !== nodeId) return false;
    if (!existing) {
      this.db.prepare("INSERT INTO development_ownership (node_id, project_id, acquired_at) VALUES (?,?,?)").run(nodeId, projectId, now);
    }
    return true;
  }

  releaseOwnership(nodeId: string, projectId: string): void {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE development_ownership SET released_at=? WHERE node_id=? AND project_id=? AND released_at IS NULL").run(now, nodeId, projectId);
  }

  getOwner(projectId: string): string | null {
    const row = this.db.prepare("SELECT node_id FROM development_ownership WHERE project_id=? AND released_at IS NULL").get(projectId) as { node_id: string } | undefined;
    return row?.node_id ?? null;
  }
}
