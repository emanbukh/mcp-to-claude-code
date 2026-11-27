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
});
