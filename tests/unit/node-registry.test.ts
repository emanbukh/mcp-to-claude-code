import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { NodeRegistry } from "../../src/node-registry.js";

function createRegistry(): { db: Database.Database; registry: NodeRegistry } {
  const db = new Database(":memory:");
  initDatabase(db);
  const registry = new NodeRegistry(db);
  return { db, registry };
}

describe("NodeRegistry", () => {
  let db: Database.Database;
  let registry: NodeRegistry;

  beforeEach(() => {
    ({ db, registry } = createRegistry());
  });

  afterEach(() => {
    db.close();
  });

  it("registers a node and retrieves it", () => {
    const node = registry.register({
      node_id: "mac-mini",
      machine_name: "mac-mini",
      os: "darwin",
      arch: "arm64",
      claude_available: true,
      claude_version: "1.2.3",
      hermes_available: false,
      workspace_path: "/workspace",
    });

    expect(node.node_id).toBe("mac-mini");
    expect(node.machine_name).toBe("mac-mini");
    expect(node.os).toBe("darwin");
    expect(node.arch).toBe("arm64");
    expect(node.claude_available).toBe(1);
    expect(node.claude_version).toBe("1.2.3");
    expect(node.hermes_available).toBe(0);
    expect(node.workspace_path).toBe("/workspace");
    expect(node.status).toBe("ONLINE");
    expect(node.registered_at).toBeTruthy();

    const retrieved = registry.getNode("mac-mini");
    expect(retrieved).toBeDefined();
    expect(retrieved!.node_id).toBe("mac-mini");
  });

  it("re-registering an existing node updates it and keeps ONLINE status", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });
    registry.setOffline("mac-mini");

    const updated = registry.register({
      node_id: "mac-mini",
      machine_name: "mac-mini-updated",
      claude_available: true,
    });

    expect(updated.machine_name).toBe("mac-mini-updated");
    expect(updated.status).toBe("ONLINE");
    expect(updated.claude_available).toBe(1);
  });

  it("heartbeat updates timestamp and sets ONLINE", () => {
    registry.register({ node_id: "macbook", machine_name: "macbook" });
    registry.setOffline("macbook");

    const beforeHeartbeat = registry.getNode("macbook")!;
    expect(beforeHeartbeat.status).toBe("OFFLINE");

    const ok = registry.heartbeat("macbook");
    expect(ok).toBe(true);

    const after = registry.getNode("macbook")!;
    expect(after.status).toBe("ONLINE");
    expect(after.last_heartbeat).toBeTruthy();
  });

  it("heartbeat returns false for unknown node", () => {
    const ok = registry.heartbeat("nonexistent-node");
    expect(ok).toBe(false);
  });

  it("expireStaleNodes marks stale online nodes offline", () => {
    // Register a node
    registry.register({ node_id: "stale-node", machine_name: "stale" });

    // Manually set last_heartbeat to a past time (10 minutes ago)
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    db.prepare("UPDATE nodes SET last_heartbeat=? WHERE node_id=?").run(tenMinutesAgo, "stale-node");

    // Register a fresh node
    registry.register({ node_id: "fresh-node", machine_name: "fresh" });

    const expired = registry.expireStaleNodes(300000); // 5 minutes
    expect(expired).toContain("stale-node");
    expect(expired).not.toContain("fresh-node");

    expect(registry.getNode("stale-node")!.status).toBe("OFFLINE");
    expect(registry.getNode("fresh-node")!.status).toBe("ONLINE");
  });

  it("expireStaleNodes returns empty array when no stale nodes", () => {
    registry.register({ node_id: "fresh-node", machine_name: "fresh" });
    const expired = registry.expireStaleNodes(300000);
    expect(expired).toHaveLength(0);
  });

  it("listNodes returns all registered nodes", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });
    registry.register({ node_id: "macbook", machine_name: "macbook" });

    const nodes = registry.listNodes();
    expect(nodes).toHaveLength(2);
    const ids = nodes.map(n => n.node_id);
    expect(ids).toContain("mac-mini");
    expect(ids).toContain("macbook");
  });

  it("getOnlineNodes returns only ONLINE nodes", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });
    registry.register({ node_id: "macbook", machine_name: "macbook" });
    registry.setOffline("macbook");

    const online = registry.getOnlineNodes();
    expect(online).toHaveLength(1);
    expect(online[0].node_id).toBe("mac-mini");
  });

  it("development ownership: acquire, verify, release", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });

    const acquired = registry.acquireOwnership("mac-mini", "project-x");
    expect(acquired).toBe(true);

    const owner = registry.getOwner("project-x");
    expect(owner).toBe("mac-mini");

    registry.releaseOwnership("mac-mini", "project-x");
    const ownerAfterRelease = registry.getOwner("project-x");
    expect(ownerAfterRelease).toBeNull();
  });

  it("ownership conflict: second node cannot acquire owned project", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });
    registry.register({ node_id: "macbook", machine_name: "macbook" });

    const firstAcquired = registry.acquireOwnership("mac-mini", "project-y");
    expect(firstAcquired).toBe(true);

    const conflictAcquired = registry.acquireOwnership("macbook", "project-y");
    expect(conflictAcquired).toBe(false);

    // Owner is still mac-mini
    expect(registry.getOwner("project-y")).toBe("mac-mini");
  });

  it("same node can re-acquire its own owned project", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });

    registry.acquireOwnership("mac-mini", "project-z");
    const reacquired = registry.acquireOwnership("mac-mini", "project-z");
    expect(reacquired).toBe(true);
    expect(registry.getOwner("project-z")).toBe("mac-mini");
  });

  it("after release, another node can acquire ownership", () => {
    registry.register({ node_id: "mac-mini", machine_name: "mac-mini" });
    registry.register({ node_id: "macbook", machine_name: "macbook" });

    registry.acquireOwnership("mac-mini", "project-w");
    registry.releaseOwnership("mac-mini", "project-w");

    const acquired = registry.acquireOwnership("macbook", "project-w");
    expect(acquired).toBe(true);
    expect(registry.getOwner("project-w")).toBe("macbook");
  });
});
