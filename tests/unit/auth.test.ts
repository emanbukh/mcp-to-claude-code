import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { initDatabase } from "../../src/db.js";
import { ProjectAuth } from "../../src/auth.js";

describe("ProjectAuth", () => {
  let db: Database.Database;
  let auth: ProjectAuth;

  beforeEach(() => {
    db = new Database(":memory:");
    initDatabase(db);
    auth = new ProjectAuth(db);
  });

  afterEach(() => {
    db.close();
  });

  it("rejects unregistered project", () => {
    expect(auth.isAuthorized("unknown-project")).toBe(false);
  });

  it("allows registered project", () => {
    auth.registerProject({ project_id: "my-proj", name: "My Project", owner: "local" });
    expect(auth.isAuthorized("my-proj")).toBe(true);
  });

  it("validates task-project match", () => {
    expect(auth.validateTaskProject("proj-a", "proj-a")).toBe(true);
    expect(auth.validateTaskProject("proj-a", "proj-b")).toBe(false);
  });

  it("lists active projects", () => {
    auth.registerProject({ project_id: "p1", name: "P1", owner: "local" });
    auth.registerProject({ project_id: "p2", name: "P2", owner: "local" });
    const projects = auth.listProjects();
    expect(projects).toHaveLength(2);
    expect(projects.map((p) => p.project_id).sort()).toEqual(["p1", "p2"]);
  });

  it("rejects duplicate registration", () => {
    auth.registerProject({ project_id: "dup", name: "Dup", owner: "local" });
    expect(() =>
      auth.registerProject({ project_id: "dup", name: "Dup2", owner: "local" })
    ).toThrow();
  });

  it("getProject returns undefined for missing project", () => {
    expect(auth.getProject("nope")).toBeUndefined();
  });

  it("getProject returns registered project", () => {
    auth.registerProject({ project_id: "found", name: "Found", owner: "local" });
    const p = auth.getProject("found");
    expect(p).toBeDefined();
    expect(p!.project_id).toBe("found");
    expect(p!.name).toBe("Found");
  });

  describe("token validation", () => {
    it("valid token passes", () => {
      const tokenAuth = new ProjectAuth(db, "my-secret-token");
      expect(tokenAuth.validateToken("my-secret-token")).toBe(true);
    });

    it("invalid token fails", () => {
      const tokenAuth = new ProjectAuth(db, "my-secret-token");
      expect(tokenAuth.validateToken("wrong-token")).toBe(false);
    });

    it("missing token fails when required", () => {
      const tokenAuth = new ProjectAuth(db, "my-secret-token");
      expect(tokenAuth.validateToken(undefined)).toBe(false);
    });

    it("no config = allow all (local dev mode)", () => {
      const noTokenAuth = new ProjectAuth(db);
      expect(noTokenAuth.validateToken(undefined)).toBe(true);
      expect(noTokenAuth.validateToken("any-token")).toBe(true);
    });

    it("null config = allow all", () => {
      const nullAuth = new ProjectAuth(db, null);
      expect(nullAuth.validateToken(undefined)).toBe(true);
    });
  });

  describe("live execution check", () => {
    it("mock mode always allowed", () => {
      const noLive = new ProjectAuth(db, null, false);
      expect(noLive.isLiveExecutionAllowed("mock")).toBe(true);
    });

    it("claude mode blocked when disabled", () => {
      const noLive = new ProjectAuth(db, null, false);
      expect(noLive.isLiveExecutionAllowed("claude")).toBe(false);
    });

    it("hermes mode blocked when disabled", () => {
      const noLive = new ProjectAuth(db, null, false);
      expect(noLive.isLiveExecutionAllowed("hermes")).toBe(false);
    });

    it("claude mode allowed when enabled", () => {
      const liveAuth = new ProjectAuth(db, null, true);
      expect(liveAuth.isLiveExecutionAllowed("claude")).toBe(true);
    });

    it("hermes mode allowed when enabled", () => {
      const liveAuth = new ProjectAuth(db, null, true);
      expect(liveAuth.isLiveExecutionAllowed("hermes")).toBe(true);
    });
  });
});
